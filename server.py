#!/usr/bin/env python3
"""
BurnStitch Local Bridge Server (Python 3 stdlib fallback — zero external dependencies).
Used automatically by the Inkscape extension when Node.js is not installed on the target PC!
Full parity with server.js: static files, Inkscape Ctrl+S Auto-Sync, linked image inlining,
and Elna EmbroideryEditor launcher.
"""
import base64
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "8765"))
ROOT = os.path.dirname(os.path.abspath(__file__))

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}

IMG_MIMES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
}

INK_STATE = {
    "version": 0,
    "filePath": "",
    "projectName": "",
    "svg": "",
    "lastMtimeMs": 0.0,
    "lastSize": 0,
    "updatedAt": 0,
    "lastPollAt": 0.0,
}


BS_SNAPSHOT = {
    "svg": "",
    "projectName": "BurnStitch_Design",
    "updatedAt": 0,
}


def find_inkscape_exe():
    local_app = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local")
    candidates = [
        os.path.join(local_app, "Microsoft", "WindowsApps", "inkscape.exe"),
        r"C:\Program Files\Inkscape\bin\inkscape.exe",
        r"C:\Program Files\Inkscape\inkscape.exe",
        r"C:\Program Files (x86)\Inkscape\bin\inkscape.exe",
    ]
    for p in candidates:
        if os.path.isfile(p):
            return p
    return None


def find_embroidery_editor():
    candidates = [
        r"C:\Program Files (x86)\elna\EmbroideryEditor\EmbroideryEditor.exe",
        r"C:\Program Files\elna\EmbroideryEditor\EmbroideryEditor.exe",
        r"C:\Program Files (x86)\elna\Embroidery Editor\EmbroideryEditor.exe",
        r"C:\Program Files (x86)\Janome\EmbroideryEditor\EmbroideryEditor.exe",
        r"C:\Program Files\Janome\EmbroideryEditor\EmbroideryEditor.exe",
        r"C:\Program Files (x86)\Janome\Embroidery Editor\EmbroideryEditor.exe",
        r"C:\Program Files (x86)\elna\eXpressive\EmbroideryEditor.exe",
    ]
    for p in candidates:
        if os.path.isfile(p):
            return p
    return None


def inline_linked_svg_images(svg_text, svg_file_path):
    if not svg_text or not svg_file_path or "<image" not in svg_text.lower():
        return svg_text
    base_dir = os.path.dirname(svg_file_path)

    def repl(m):
        prefix, quote, href = m.group(1), m.group(2), m.group(3).strip()
        if not href or re.match(r"^(data:|https?:)", href, re.I):
            return m.group(0)
        try:
            if href.lower().startswith("file://"):
                local_p = urllib.parse.unquote(re.sub(r"^file:///?", "", href, flags=re.I))
                if re.match(r"^[A-Za-z]:", local_p):
                    local_p = local_p.replace("/", os.sep)
            else:
                local_p = os.path.abspath(os.path.join(base_dir, urllib.parse.unquote(href)))
            if os.path.isfile(local_p):
                ext = os.path.splitext(local_p)[1].lower()
                mime = IMG_MIMES.get(ext, "image/png")
                with open(local_p, "rb") as f:
                    b64 = base64.b64encode(f.read()).decode("ascii")
                return f"{prefix}{quote}data:{mime};base64,{b64}{quote}"
        except Exception:
            pass
        return m.group(0)

    return re.sub(r'(<image\b[^>]*?(?:xlink:)?href\s*=\s*)(["\'])([^"\']+)\2', repl, svg_text, flags=re.I)


def refresh_watched_ink_file():
    fp = INK_STATE["filePath"]
    if not fp:
        return
    try:
        st = os.stat(fp)
        mtime_ms = st.st_mtime * 1000.0
        if mtime_ms != INK_STATE["lastMtimeMs"] or st.st_size != INK_STATE["lastSize"]:
            with open(fp, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()
            if content and "<svg" in content:
                INK_STATE["svg"] = inline_linked_svg_images(content, fp)
                INK_STATE["lastMtimeMs"] = mtime_ms
                INK_STATE["lastSize"] = st.st_size
                INK_STATE["version"] += 1
                INK_STATE["updatedAt"] = int(time.time() * 1000)
    except Exception:
        pass


class BurnStitchHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        path_only = parsed.path

        if path_only == "/api/burnstitch-snapshot":
            return self._send_json(200, {
                "ok": bool(BS_SNAPSHOT["svg"]),
                "svg": BS_SNAPSHOT["svg"],
                "projectName": BS_SNAPSHOT["projectName"],
                "updatedAt": BS_SNAPSHOT["updatedAt"],
                "filePath": INK_STATE["filePath"],
            })

        if path_only == "/api/local-capabilities":
            exe = find_embroidery_editor()
            return self._send_json(200, {
                "localServer": True,
                "embroideryEditorFound": bool(exe),
                "embroideryEditorPath": exe,
            })

        if path_only == "/api/inkscape-sync/poll":
            INK_STATE["lastPollAt"] = time.time()
            refresh_watched_ink_file()
            qs = urllib.parse.parse_qs(parsed.query)
            since = int(qs.get("since", ["0"])[0] or "0")
            if INK_STATE["version"] > since and INK_STATE["svg"]:
                return self._send_json(200, {
                    "changed": True,
                    "version": INK_STATE["version"],
                    "filePath": INK_STATE["filePath"],
                    "projectName": INK_STATE["projectName"],
                    "svg": INK_STATE["svg"],
                    "updatedAt": INK_STATE["updatedAt"],
                })
            return self._send_json(200, {
                "changed": False,
                "version": INK_STATE["version"],
                "filePath": INK_STATE["filePath"],
                "projectName": INK_STATE["projectName"],
            })

        rel = "index.html" if path_only in ("/", "") else urllib.parse.unquote(path_only).lstrip("/")
        file_path = os.path.abspath(os.path.join(ROOT, rel))
        if not file_path.startswith(os.path.abspath(ROOT)) or not os.path.isfile(file_path):
            self.send_response(404)
            self.end_headers()
            self.wfile.write(b"Not Found")
            return

        ext = os.path.splitext(file_path)[1].lower()
        mime = MIME_TYPES.get(ext, "application/octet-stream")
        with open(file_path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        parsed = urllib.parse.urlsplit(self.path)
        path_only = parsed.path
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"

        if path_only == "/api/inkscape-sync":
            try:
                data = json.loads(raw.decode("utf-8", errors="replace") or "{}")
                fp = data.get("filePath") or ""
                if fp and os.path.isfile(fp):
                    INK_STATE["filePath"] = fp
                    st = os.stat(fp)
                    INK_STATE["lastMtimeMs"] = st.st_mtime * 1000.0
                    INK_STATE["lastSize"] = st.st_size
                svg = data.get("svg") or ""
                if svg.strip():
                    INK_STATE["svg"] = inline_linked_svg_images(svg, INK_STATE["filePath"])
                elif INK_STATE["filePath"] and os.path.isfile(INK_STATE["filePath"]):
                    with open(INK_STATE["filePath"], "r", encoding="utf-8", errors="replace") as f:
                        INK_STATE["svg"] = inline_linked_svg_images(f.read(), INK_STATE["filePath"])
                INK_STATE["projectName"] = data.get("projectName") or (
                    os.path.splitext(os.path.basename(INK_STATE["filePath"]))[0] if INK_STATE["filePath"] else "Inkscape"
                )
                INK_STATE["version"] += 1
                INK_STATE["updatedAt"] = int(time.time() * 1000)
                client_active = (time.time() - INK_STATE["lastPollAt"]) < 2.5
                return self._send_json(200, {
                    "ok": True,
                    "version": INK_STATE["version"],
                    "watching": bool(INK_STATE["filePath"]),
                    "filePath": INK_STATE["filePath"],
                    "clientActive": client_active,
                })
            except Exception as e:
                return self._send_json(400, {"ok": False, "error": str(e)})

        if path_only == "/api/inkscape-stop-watch":
            INK_STATE["filePath"] = ""
            return self._send_json(200, {"ok": True})

        if path_only == "/api/burnstitch-snapshot":
            try:
                data = json.loads(raw.decode("utf-8", errors="replace") or "{}")
                svg = str(data.get("svg") or "")
                if "<svg" in svg:
                    BS_SNAPSHOT["svg"] = svg
                    BS_SNAPSHOT["projectName"] = str(data.get("projectName") or "BurnStitch_Design")
                    BS_SNAPSHOT["updatedAt"] = int(time.time() * 1000)
                return self._send_json(200, {"ok": True, "updatedAt": BS_SNAPSHOT["updatedAt"]})
            except Exception as e:
                return self._send_json(400, {"ok": False, "error": str(e)})

        if path_only == "/api/open-in-inkscape":
            try:
                data = json.loads(raw.decode("utf-8", errors="replace") or "{}")
                svg = str(data.get("svg") or "")
                if "<svg" not in svg:
                    return self._send_json(400, {"ok": False, "error": "Continut SVG invalid."})
                raw_proj = re.sub(r"\.(lburn|svg)$", "", str(data.get("projectName") or "BurnStitch_Design"), flags=re.I)
                safe_name = re.sub(r'[<>:"/\\|?*]', "_", raw_proj).strip() or "BurnStitch_Design"
                pref_dir = str(data.get("preferredDir") or "")
                if pref_dir and os.path.isdir(pref_dir):
                    out_dir = pref_dir
                elif INK_STATE["filePath"] and os.path.isdir(os.path.dirname(INK_STATE["filePath"])):
                    out_dir = os.path.dirname(INK_STATE["filePath"])
                else:
                    out_dir = os.path.join(os.path.expanduser("~"), "Documents", "BurnStitch_Inkscape")
                    os.makedirs(out_dir, exist_ok=True)
                out_path = os.path.join(out_dir, f"{safe_name}.svg")
                with open(out_path, "w", encoding="utf-8") as f:
                    f.write(svg)
                st = os.stat(out_path)
                INK_STATE["filePath"] = out_path
                INK_STATE["projectName"] = safe_name
                INK_STATE["svg"] = svg
                INK_STATE["lastMtimeMs"] = st.st_mtime * 1000.0
                INK_STATE["lastSize"] = st.st_size
                BS_SNAPSHOT["svg"] = svg
                BS_SNAPSHOT["projectName"] = safe_name
                BS_SNAPSHOT["updatedAt"] = int(time.time() * 1000)

                ink_exe = find_inkscape_exe()
                creationflags = 0x00000008
                if ink_exe:
                    subprocess.Popen([ink_exe, out_path], creationflags=creationflags)
                else:
                    os.startfile(out_path)
                return self._send_json(200, {
                    "ok": True,
                    "filePath": out_path,
                    "projectName": safe_name,
                    "launchedVia": "Inkscape" if ink_exe else "default",
                })
            except Exception as e:
                return self._send_json(500, {"ok": False, "error": str(e)})

        if path_only == "/api/save-in-source-dir":
            try:
                data = json.loads(raw.decode("utf-8", errors="replace") or "{}")
                enc = "base64" if data.get("encoding") == "base64" else "utf8"
                out_path = ""
                tp = data.get("targetPath") or ""
                if tp and os.path.isdir(os.path.dirname(tp)):
                    out_path = tp
                if not out_path:
                    src_dir = os.path.dirname(INK_STATE["filePath"]) if INK_STATE["filePath"] else ""
                    if not src_dir or not os.path.isdir(src_dir):
                        return self._send_json(200, {"ok": False, "noSourceDir": True})
                    raw_name = os.path.basename(str(data.get("fileName") or "proiect.lburn"))
                    safe_name = re.sub(r'[<>:"/\\|?*]', "_", raw_name)
                    out_path = os.path.join(src_dir, safe_name)
                content = str(data.get("content") or "")
                buf = base64.b64decode(content) if enc == "base64" else content.encode("utf-8")
                with open(out_path, "wb") as f:
                    f.write(buf)
                return self._send_json(200, {
                    "ok": True,
                    "savedPath": out_path,
                    "dirPath": os.path.dirname(out_path),
                    "fileName": os.path.basename(out_path),
                })
            except Exception as e:
                return self._send_json(500, {"ok": False, "error": str(e)})

        if path_only == "/api/save-as-dialog":
            try:
                data = json.loads(raw.decode("utf-8", errors="replace") or "{}")
                init_dir = (
                    os.path.dirname(INK_STATE["filePath"])
                    if INK_STATE["filePath"] and os.path.isdir(os.path.dirname(INK_STATE["filePath"]))
                    else os.path.join(os.path.expanduser("~"), "Documents")
                )
                sugg = re.sub(r'[<>:"/\\|?*]', "_", os.path.basename(str(data.get("suggestedName") or "proiect.lburn")))
                flabel = re.sub(r"[|'\" ]+", " ", str(data.get("filterLabel") or "BurnStitch Project")).strip()
                fext = re.sub(r"[^a-zA-Z0-9]", "", str(data.get("filterExt") or "lburn")) or "lburn"
                enc = "base64" if data.get("encoding") == "base64" else "utf8"
                ps_cmd = (
                    "Add-Type -AssemblyName System.Windows.Forms; "
                    "$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; "
                    "$d = New-Object System.Windows.Forms.SaveFileDialog; "
                    "$d.InitialDirectory = $env:BS_INIT_DIR; $d.FileName = $env:BS_SUGG_NAME; "
                    f'$d.Filter = "{flabel} (*.{fext})|*.{fext}|All files (*.*)|*.*"; '
                    "$d.OverwritePrompt = $true; "
                    "if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }; "
                    "$f.Dispose()"
                )
                env = os.environ.copy()
                env["BS_INIT_DIR"] = init_dir
                env["BS_SUGG_NAME"] = sugg
                proc = subprocess.run(
                    ["powershell.exe", "-NoProfile", "-STA", "-Command", ps_cmd],
                    env=env, capture_output=True, text=True, creationflags=0x08000000
                )
                chosen = (proc.stdout or "").strip()
                if not chosen:
                    return self._send_json(200, {"ok": False, "cancelled": True})
                content = str(data.get("content") or "")
                buf = base64.b64decode(content) if enc == "base64" else content.encode("utf-8")
                with open(chosen, "wb") as f:
                    f.write(buf)
                return self._send_json(200, {
                    "ok": True,
                    "savedPath": chosen,
                    "dirPath": os.path.dirname(chosen),
                    "fileName": os.path.basename(chosen),
                })
            except Exception as e:
                return self._send_json(500, {"ok": False, "error": str(e)})

        if path_only == "/api/open-embroidery-editor":
            try:
                data = json.loads(raw.decode("utf-8", errors="replace") or "{}")
                b64 = data.get("base64") or ""
                if not b64:
                    return self._send_json(400, {"ok": False, "error": "Lipsesc datele fisierului .JEF."})
                raw_name = data.get("fileName") or "design_elna.jef"
                safe_name = re.sub(r"[^a-zA-Z0-9._-]", "_", raw_name)
                if not safe_name.lower().endswith(".jef"):
                    safe_name += ".jef"
                out_dir = os.path.join(os.path.expanduser("~"), "Documents", "BurnStitch_Elna")
                os.makedirs(out_dir, exist_ok=True)
                out_path = os.path.join(out_dir, safe_name)
                with open(out_path, "wb") as f:
                    f.write(base64.b64decode(b64))
                exe = find_embroidery_editor()
                creationflags = 0x00000008
                if exe:
                    subprocess.Popen([exe, out_path], creationflags=creationflags)
                    return self._send_json(200, {"ok": True, "launched": True, "savedPath": out_path, "exePath": exe})
                os.startfile(out_path)
                return self._send_json(200, {"ok": True, "launched": False, "savedPath": out_path})
            except Exception as e:
                return self._send_json(500, {"ok": False, "error": str(e)})

        self.send_response(404)
        self.end_headers()


def main():
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), BurnStitchHandler)
    print(f"BurnStitch (Python) ruleaza la http://localhost:{PORT}")
    if not os.environ.get("NO_OPEN"):
        try:
            os.startfile(f"http://localhost:{PORT}")
        except Exception:
            pass
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
