#!/usr/bin/env python3
"""
BurnStitch Elna EmbroideryEditor Launcher for Inkscape / Ink/Stitch.
Finds the exported .JEF file (explicitly chosen, matching the SVG filename, or most recent .JEF)
and launches Elna EmbroideryEditor.exe directly for USB-B cable transfer to Elna eXpressive 830L!
"""
import glob
import os
import subprocess
import sys
import xml.etree.ElementTree as ET

EDITOR_CANDIDATES = [
    r"C:\Program Files (x86)\elna\EmbroideryEditor\EmbroideryEditor.exe",
    r"C:\Program Files\elna\EmbroideryEditor\EmbroideryEditor.exe",
    r"C:\Program Files (x86)\elna\Embroidery Editor\EmbroideryEditor.exe",
    r"C:\Program Files (x86)\Janome\EmbroideryEditor\EmbroideryEditor.exe",
    r"C:\Program Files\Janome\EmbroideryEditor\EmbroideryEditor.exe",
    r"C:\Program Files (x86)\elna\eXpressive\EmbroideryEditor.exe",
]


def find_embroidery_editor():
    for p in EDITOR_CANDIDATES:
        if os.path.isfile(p):
            return p
    return None


def find_matching_or_recent_jef(svg_text, explicit_jef):
    if explicit_jef and os.path.isfile(explicit_jef):
        return explicit_jef

    search_dirs = [
        r"G:\My Drive\Tipare croitorie",
        os.path.expanduser(r"~\Desktop"),
        os.path.expanduser(r"~\Documents"),
        os.path.expanduser(r"~\Downloads"),
    ]

    # 1. Look for .jef matching the Inkscape document name
    try:
        root = ET.fromstring(svg_text)
        docname = root.attrib.get("{http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd}docname") or ""
        if docname:
            base = os.path.splitext(os.path.basename(docname))[0]
            for d in search_dirs:
                cand = os.path.join(d, f"{base}.jef")
                if os.path.isfile(cand):
                    return cand
    except Exception:
        pass

    # 2. Fallback: find most recently modified .jef in common folders
    latest = None
    latest_mtime = 0
    for d in search_dirs:
        if not os.path.isdir(d):
            continue
        for p in glob.glob(os.path.join(d, "*.jef")) + glob.glob(os.path.join(d, "*.JEF")):
            mt = os.path.getmtime(p)
            if mt > latest_mtime:
                latest_mtime = mt
                latest = p
    return latest


def main():
    jef_arg = ""
    input_file = None
    for arg in sys.argv[1:]:
        if arg.startswith("--jef_path="):
            jef_arg = arg.split("=", 1)[1].strip().strip('"')
        elif not arg.startswith("-") and os.path.isfile(arg):
            input_file = arg

    svg_text = ""
    if input_file:
        with open(input_file, "r", encoding="utf-8", errors="replace") as f:
            svg_text = f.read()
        sys.stdout.write(svg_text)

    jef_file = find_matching_or_recent_jef(svg_text, jef_arg)
    if not jef_file:
        sys.stderr.write(
            "Nu am gasit niciun fisier .JEF.\n"
            "In Ink/Stitch salveaza mai intai broderia ca .JEF (File -> Save a Copy -> .jef), "
            "sau alege fisierul .JEF in campul de mai sus, apoi ruleaza din nou!\n"
        )
        return

    exe = find_embroidery_editor()
    creationflags = 0x00000008  # DETACHED_PROCESS
    if exe:
        subprocess.Popen([exe, jef_file], creationflags=creationflags)
    else:
        os.startfile(jef_file)


if __name__ == "__main__":
    main()
