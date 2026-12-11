#!/usr/bin/env python3
"""
BurnStitch Laser Bridge Extension for Inkscape 1.4+ (Windows ARM64 & x64).
Zero external Python dependencies (pure stdlib) — sends the active Inkscape SVG
(preserving Layers, Groups, Cut/Fill modes) to BurnStitch and activates real-time
Ctrl+S file watching!
"""
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
import urllib.error
import xml.etree.ElementTree as ET

PORT = 8765
BASE_URL = f"http://127.0.0.1:{PORT}"
BURNSTITCH_DIR_CANDIDATES = [
    r"G:\My Drive\Tipare croitorie\BurnStitch",
    os.path.expandvars(r"%USERPROFILE%\BurnStitch"),
]


def find_burnstitch_dir():
    env_dir = os.environ.get("BURNSTITCH_DIR")
    if env_dir and os.path.isfile(os.path.join(env_dir, "server.js")):
        return env_dir
    for d in BURNSTITCH_DIR_CANDIDATES:
        if os.path.isfile(os.path.join(d, "server.js")):
            return d
    return None


def server_is_running():
    try:
        with urllib.request.urlopen(f"{BASE_URL}/api/local-capabilities", timeout=0.6) as resp:
            return resp.status == 200
    except Exception:
        return False


def start_local_server():
    if server_is_running():
        return True
    bdir = find_burnstitch_dir()
    if not bdir:
        return False

    env = os.environ.copy()
    env["NO_OPEN"] = "1"
    creationflags = 0x08000000 | 0x00000008  # CREATE_NO_WINDOW | DETACHED_PROCESS

    node_exe = shutil.which("node")
    if node_exe:
        subprocess.Popen([node_exe, os.path.join(bdir, "server.js")], cwd=bdir, env=env, creationflags=creationflags)
    else:
        ps = shutil.which("powershell") or "powershell.exe"
        subprocess.Popen(
            [ps, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", os.path.join(bdir, "server.ps1")],
            cwd=bdir, env=env, creationflags=creationflags,
        )

    for _ in range(25):
        time.sleep(0.15)
        if server_is_running():
            return True
    return False


def launch_app_window(url):
    """Opens BurnStitch as a clean desktop-style app window (no browser tabs/address bar!)."""
    browsers = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ]
    creationflags = 0x00000008  # DETACHED_PROCESS
    for exe in browsers:
        if os.path.isfile(exe):
            subprocess.Popen([exe, f"--app={url}", "--window-size=1280,820"], creationflags=creationflags)
            return
    os.startfile(url)


def detect_original_svg_path(svg_text, explicit_path):
    if explicit_path and os.path.isfile(explicit_path):
        return explicit_path
    # Check Inkscape's sodipodi:docname or export-filename attributes for auto-detection!
    try:
        root = ET.fromstring(svg_text)
        docname = (
            root.attrib.get("{http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd}docname")
            or root.attrib.get("docname")
            or ""
        )
        if docname and os.path.isfile(docname):
            return docname
        # Also search common user folders (Google Drive Tipare croitorie, Desktop, Documents)
        if docname and docname.lower().endswith(".svg"):
            search_roots = [
                r"G:\My Drive\Tipare croitorie",
                os.path.expanduser(r"~\Desktop"),
                os.path.expanduser(r"~\Documents"),
            ]
            for sr in search_roots:
                cand = os.path.join(sr, docname)
                if os.path.isfile(cand):
                    return cand
    except Exception:
        pass
    return ""


def main():
    svg_path_arg = ""
    open_window = True
    input_file = None

    for arg in sys.argv[1:]:
        if arg.startswith("--svg_path="):
            svg_path_arg = arg.split("=", 1)[1].strip().strip('"')
        elif arg.startswith("--open_window="):
            open_window = arg.split("=", 1)[1].strip().lower() != "false"
        elif not arg.startswith("-") and os.path.isfile(arg):
            input_file = arg

    if not input_file:
        sys.stderr.write("BurnStitch: nu s-a primit fisierul SVG de la Inkscape.\n")
        return

    with open(input_file, "r", encoding="utf-8", errors="replace") as f:
        svg_text = f.read()

    # Keep Inkscape document untouched by writing original SVG back to stdout
    sys.stdout.write(svg_text)

    if not start_local_server():
        sys.stderr.write("BurnStitch: nu am putut porni serverul local (verifica folderul BurnStitch).\n")
        return

    real_path = detect_original_svg_path(svg_text, svg_path_arg)
    proj_name = os.path.splitext(os.path.basename(real_path))[0] if real_path else "Inkscape_Design"

    payload = json.dumps({
        "filePath": real_path,
        "projectName": proj_name,
        "svg": svg_text,
    }).encode("utf-8")

    req = urllib.request.Request(
        f"{BASE_URL}/api/inkscape-sync",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            resp.read()
    except Exception as e:
        sys.stderr.write(f"BurnStitch sync error: {e}\n")
        return

    if open_window:
        launch_app_window(f"{BASE_URL}/?inkscape=1")


if __name__ == "__main__":
    main()
