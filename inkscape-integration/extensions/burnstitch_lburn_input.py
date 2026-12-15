#!/usr/bin/env python3
"""
Native Inkscape Input Extension for BurnStitch Project files (.lburn).
Allows File -> Open -> *.lburn directly inside Inkscape (pure Python stdlib, zero dependencies!),
preserving 1:1 mm bed coordinates, Layers, visibility, Cut/Fill/Tool styling, nested Groups,
rects/ellipses/polygons/paths, text, and embedded raster images!
"""
import json
import math
import os
import sys
from xml.sax.saxutils import escape


def esc_attr(s):
    return escape(str(s), {'"': "&quot;"})


def fmt(n):
    v = 0.0 if abs(n) < 1e-4 else float(n)
    s = f"{v:.3f}".rstrip("0").rstrip(".")
    return s if s and s != "-0" else "0"


def rot_pt(x, y, deg):
    if not deg:
        return x, y
    r = math.radians(deg)
    c, s = math.cos(r), math.sin(r)
    return x * c - y * s, x * s + y * c


def local_to_world(lx, ly, obj):
    sx = -1.0 if obj.get("flipX") else 1.0
    sy = -1.0 if obj.get("flipY") else 1.0
    rx, ry = rot_pt(lx * sx, ly * sy, obj.get("rotation") or 0.0)
    return rx + float(obj.get("cx") or 0.0), ry + float(obj.get("cy") or 0.0)


def object_world_polylines(obj):
    t = obj.get("type")
    w = max(0.01, float(obj.get("w") or 10.0))
    h = max(0.01, float(obj.get("h") or 10.0))
    hw, hh = w / 2.0, h / 2.0
    local = []

    if t == "rect":
        rx = min(hw, hh, max(0.0, float(obj.get("rx") or 0.0)))
        if rx > 0.01:
            pts = []
            corners = [
                (hw - rx, hh - rx, 0.0, math.pi / 2),
                (-hw + rx, hh - rx, math.pi / 2, math.pi),
                (-hw + rx, -hh + rx, math.pi, math.pi * 1.5),
                (hw - rx, -hh + rx, math.pi * 1.5, math.pi * 2),
            ]
            for cx, cy, a0, a1 in corners:
                for i in range(9):
                    a = a0 + (a1 - a0) * (i / 8.0)
                    pts.append((cx + math.cos(a) * rx, cy + math.sin(a) * rx))
            local.append((True, pts))
        else:
            local.append((True, [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]))
    elif t == "ellipse":
        pts = [(math.cos(i / 64.0 * math.pi * 2) * hw, math.sin(i / 64.0 * math.pi * 2) * hh) for i in range(64)]
        local.append((True, pts))
    elif t == "polygon":
        sides = max(3, int(obj.get("sides") or 6))
        if obj.get("star"):
            ratio = float(obj.get("starRatio") or 0.45)
            total = sides * 2
            pts = []
            for i in range(total):
                a = math.pi / 2 + (i / float(total)) * math.pi * 2
                m = 1.0 if i % 2 == 0 else ratio
                pts.append((math.cos(a) * hw * m, math.sin(a) * hh * m))
            local.append((True, pts))
        else:
            pts = [
                (math.cos(math.pi / 2 + (i / float(sides)) * math.pi * 2) * hw,
                 math.sin(math.pi / 2 + (i / float(sides)) * math.pi * 2) * hh)
                for i in range(sides)
            ]
            local.append((True, pts))
    elif t == "path" and isinstance(obj.get("subpaths"), list):
        bw = float(obj.get("baseW") or w or 1.0)
        bh = float(obj.get("baseH") or h or 1.0)
        sx = (w / bw) if bw > 1e-6 else 1.0
        sy = (h / bh) if bh > 1e-6 else 1.0
        for sp in obj["subpaths"]:
            pts = [(float(p["x"]) * sx, float(p["y"]) * sy) for p in sp.get("points") or []]
            if len(pts) >= 2:
                local.append((bool(sp.get("closed")), pts))

    world = []
    for closed, pts in local:
        world.append((closed, [local_to_world(x, y, obj) for x, y in pts]))
    return world


def style_for_layer(layer):
    col = layer.get("color") or "#000000"
    mode = layer.get("mode") or "line"
    if layer.get("isTool") or mode == "tool":
        return f"fill:none;stroke:{col};stroke-width:0.25;stroke-dasharray:2,2"
    if mode == "fill":
        return f"fill:{col};stroke:none"
    if mode == "fill+line":
        return f"fill:{col};fill-opacity:0.35;stroke:{col};stroke-width:0.25"
    return f"fill:none;stroke:{col};stroke-width:0.25;stroke-linecap:round;stroke-linejoin:round"


def convert_lburn_to_svg(data, file_path=""):
    machine = data.get("machine") or {}
    bed_w = max(10.0, float(machine.get("bedWidth") or 600.0))
    bed_h = max(10.0, float(machine.get("bedHeight") or 600.0))
    objects = data.get("objects") or []
    layers = data.get("layers") or {}

    def flip_y(y):
        return bed_h - y

    used_ids = {o.get("layerId") for o in objects if o.get("layerId")}
    used_layers = sorted(
        [l for lid, l in layers.items() if lid in used_ids],
        key=lambda l: float(l.get("order") or 0),
    )

    def render_obj(obj, layer, pad):
        oid = esc_attr(obj.get("id") or "obj")
        lbl = f' inkscape:label="{esc_attr(obj["name"])}"' if obj.get("name") else ""
        t = obj.get("type")

        if t == "image" and obj.get("dataUrl"):
            w = max(0.5, float(obj.get("w") or 10.0))
            h = max(0.5, float(obj.get("h") or 10.0))
            cx_s = float(obj.get("cx") or 0.0)
            cy_s = flip_y(float(obj.get("cy") or 0.0))
            x, y = cx_s - w / 2.0, cy_s - h / 2.0
            trs = []
            rot = float(obj.get("rotation") or 0.0)
            if abs(rot) > 1e-4:
                trs.append(f"rotate({fmt(-rot)} {fmt(cx_s)} {fmt(cy_s)})")
            if obj.get("flipX") or obj.get("flipY"):
                sx = -1 if obj.get("flipX") else 1
                sy = -1 if obj.get("flipY") else 1
                trs.append(f"translate({fmt(cx_s)} {fmt(cy_s)}) scale({sx} {sy}) translate({fmt(-cx_s)} {fmt(-cy_s)})")
            tr_attr = f' transform="{" ".join(trs)}"' if trs else ""
            href = esc_attr(obj["dataUrl"])
            return f'{pad}<image id="{oid}"{lbl} x="{fmt(x)}" y="{fmt(y)}" width="{fmt(w)}" height="{fmt(h)}" preserveAspectRatio="none"{tr_attr} xlink:href="{href}" />'

        if t == "text" and obj.get("text"):
            col = layer.get("color") or "#000000"
            fs_em = max(1.6, float(obj.get("fontSize") or 12.0) / 0.75)
            x_s = float(obj.get("cx") or 0.0)
            h_est = float(obj.get("h") or obj.get("fontSize") or 12.0)
            y_s = flip_y(float(obj.get("cy") or 0.0) - h_est * 0.45)
            rot = float(obj.get("rotation") or 0.0)
            tr_attr = f' transform="rotate({fmt(-rot)} {fmt(x_s)} {fmt(y_s)})"' if abs(rot) > 1e-4 else ""
            txt = escape(str(obj["text"]))
            return f'{pad}<text id="{oid}"{lbl} x="{fmt(x_s)}" y="{fmt(y_s)}" text-anchor="middle"{tr_attr} style="font-size:{fmt(fs_em)}px;font-family:Arial,sans-serif;fill:{col};stroke:none">{txt}</text>'

        polys = object_world_polylines(obj)
        d_parts = []
        for closed, pts in polys:
            if len(pts) < 2:
                continue
            d_parts.append(f"M {fmt(pts[0][0])} {fmt(flip_y(pts[0][1]))}")
            for px, py in pts[1:]:
                d_parts.append(f"L {fmt(px)} {fmt(flip_y(py))}")
            if closed:
                d_parts.append("Z")
        if not d_parts:
            return ""
        st = style_for_layer(layer)
        return f'{pad}<path id="{oid}"{lbl} d="{" ".join(d_parts)}" style="{st}" />'

    def emit_group_tree(layer_objs, layer, pad):
        root = {"items": [], "children": {}}
        for o in layer_objs:
            gids = list(reversed(o.get("groupIds") or []))
            cur = root
            for gid in gids:
                if gid not in cur["children"]:
                    cur["children"][gid] = {"items": [], "children": {}}
                cur = cur["children"][gid]
            cur["items"].append(o)

        out_lines = []

        def walk(node, indent):
            for o in node["items"]:
                line = render_obj(o, layer, indent)
                if line:
                    out_lines.append(line)
            for gid, ch in node["children"].items():
                sgid = esc_attr(gid)
                out_lines.append(f'{indent}<g id="{sgid}">')
                walk(ch, indent + "  ")
                out_lines.append(f"{indent}</g>")

        walk(root, pad)
        return out_lines

    proj_name = data.get("projectName") or (os.path.splitext(os.path.basename(file_path))[0] if file_path else "BurnStitch_Design")
    doc_name = esc_attr(proj_name if proj_name.lower().endswith(".svg") else f"{proj_name}.svg")

    lines = [
        '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
        '<svg xmlns="http://www.w3.org/2000/svg"',
        '     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"',
        '     xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"',
        '     xmlns:xlink="http://www.w3.org/1999/xlink"',
        f'     width="{fmt(bed_w)}mm" height="{fmt(bed_h)}mm"',
        f'     viewBox="0 0 {fmt(bed_w)} {fmt(bed_h)}"',
        '     version="1.1"',
        f'     sodipodi:docname="{doc_name}">',
        '  <sodipodi:namedview id="namedview1" pagecolor="#ffffff" bordercolor="#666666" inkscape:document-units="mm" units="mm" showgrid="true" />',
    ]

    for layer in used_layers:
        lid = str(layer.get("id") or "C00")
        l_objs = [o for o in objects if o.get("layerId") == lid]
        if not l_objs:
            continue
        raw_name = str(layer.get("name") or lid)
        clean_lbl = raw_name[len(lid):].strip() if raw_name.startswith(lid + " ") else raw_name
        clean_lbl = esc_attr(clean_lbl or lid)
        disp = ' style="display:none"' if layer.get("show") is False else ""
        lines.append(f'  <g inkscape:groupmode="layer" id="bs_layer_{escape(lid)}" inkscape:label="{clean_lbl}"{disp}>')
        lines.extend(emit_group_tree(l_objs, layer, "    "))
        lines.append("  </g>")

    lines.append("</svg>")
    return "\n".join(lines)


def main():
    input_file = None
    for arg in sys.argv[1:]:
        if not arg.startswith("-") and os.path.isfile(arg):
            input_file = arg
            break
    if not input_file:
        sys.stderr.write("BurnStitch: lipseste fisierul .lburn.\n")
        sys.exit(1)

    with open(input_file, "r", encoding="utf-8", errors="replace") as f:
        data = json.load(f)

    svg = convert_lburn_to_svg(data, input_file)
    sys.stdout.write(svg)


if __name__ == "__main__":
    main()
