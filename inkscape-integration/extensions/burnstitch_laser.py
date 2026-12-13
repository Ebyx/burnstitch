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
    os.path.expandvars(r"%LOCALAPPDATA%\BurnStitch"),
    os.path.expandvars(r"%USERPROFILE%\BurnStitch"),
    r"G:\My Drive\Tipare croitorie\BurnStitch",
]


def find_burnstitch_dir():
    # 1. Path saved by BurnStitch_Setup.exe / instaleaza_in_inkscape.ps1 right beside this script
    cfg_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "burnstitch_path.txt")
    if os.path.isfile(cfg_path):
        try:
            with open(cfg_path, "r", encoding="utf-8-sig", errors="ignore") as f:
                saved = f.read().strip().strip('"')
            if saved and (os.path.isfile(os.path.join(saved, "server.js")) or os.path.isfile(os.path.join(saved, "server.py"))):
                return saved
        except Exception:
            pass
    env_dir = os.environ.get("BURNSTITCH_DIR")
    if env_dir and (os.path.isfile(os.path.join(env_dir, "server.js")) or os.path.isfile(os.path.join(env_dir, "server.py"))):
        return env_dir
    for d in BURNSTITCH_DIR_CANDIDATES:
        if os.path.isfile(os.path.join(d, "server.js")) or os.path.isfile(os.path.join(d, "server.py")):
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
    if node_exe and os.path.isfile(os.path.join(bdir, "server.js")):
        subprocess.Popen([node_exe, os.path.join(bdir, "server.js")], cwd=bdir, env=env, creationflags=creationflags)
    elif os.path.isfile(os.path.join(bdir, "server.py")):
        # Inkscape bundles its own Python 3 (sys.executable) — works on ANY PC even without Node.js!
        subprocess.Popen([sys.executable, os.path.join(bdir, "server.py")], cwd=bdir, env=env, creationflags=creationflags)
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


def focus_existing_burnstitch_window():
    """Brings an already-open BurnStitch browser/app window to the foreground on Windows."""
    try:
        import ctypes
        user32 = ctypes.windll.user32
        found = []

        @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        def enum_cb(hwnd, _lparam):
            if user32.IsWindowVisible(hwnd):
                length = user32.GetWindowTextLengthW(hwnd)
                if length > 0:
                    buf = ctypes.create_unicode_buffer(length + 1)
                    user32.GetWindowTextW(hwnd, buf, length + 1)
                    title = buf.value
                    if "burnstitch" in title.lower():
                        found.append(hwnd)
            return True

        user32.EnumWindows(enum_cb, 0)
        if found:
            hwnd = found[0]
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE if minimized
            user32.SetForegroundWindow(hwnd)
            return True
    except Exception:
        pass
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


def _find_in_recently_used(docname):
    """Checks GTK/Inkscape recently-used.xbel (MSIX & classic Windows) for the exact full path of docname."""
    if not docname:
        return ""
    import glob
    import urllib.parse
    xbel_candidates = [
        os.path.expandvars(r"%LOCALAPPDATA%\recently-used.xbel"),
        os.path.expandvars(r"%APPDATA%\recently-used.xbel"),
    ]
    local_pkgs = os.path.expandvars(r"%LOCALAPPDATA%\Packages")
    if os.path.isdir(local_pkgs):
        for pkg in glob.glob(os.path.join(local_pkgs, "*Inkscape*")):
            xbel_candidates.append(os.path.join(pkg, "LocalCache", "Local", "recently-used.xbel"))
            xbel_candidates.append(os.path.join(pkg, "LocalCache", "Roaming", "recently-used.xbel"))

    target_lower = os.path.basename(docname).lower()
    best_path = ""
    best_mtime = 0
    for xp in xbel_candidates:
        if not os.path.isfile(xp):
            continue
        try:
            tree = ET.parse(xp)
            for bm in tree.getroot().findall(".//bookmark"):
                href = bm.attrib.get("href", "")
                if not href.startswith("file:///"):
                    continue
                local_p = urllib.parse.unquote(href[8:]).replace("/", os.sep)
                if os.path.basename(local_p).lower() == target_lower and os.path.isfile(local_p):
                    mt = os.path.getmtime(local_p)
                    if mt >= best_mtime:
                        best_mtime = mt
                        best_path = local_p
        except Exception:
            pass
    return best_path


def detect_original_svg_path(svg_text, explicit_path):
    if explicit_path and os.path.isfile(explicit_path):
        return explicit_path

    # 1. Inkscape 1.3+ exposes exact full path in DOCUMENT_PATH env var!
    env_doc = os.environ.get("DOCUMENT_PATH", "").strip().strip('"')
    if env_doc and os.path.isfile(env_doc):
        return env_doc

    # 2. Extract sodipodi:docname from SVG header
    docname = ""
    try:
        root = ET.fromstring(svg_text)
        docname = (
            root.attrib.get("{http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd}docname")
            or root.attrib.get("docname")
            or ""
        )
    except Exception:
        pass

    if docname and os.path.isfile(docname):
        return docname

    # 3. Look up exact full path in Inkscape's recently-used.xbel!
    from_recent = _find_in_recently_used(docname)
    if from_recent:
        return from_recent

    # 4. Fast recursive search (max depth 4) across user folders for docname
    if docname and docname.lower().endswith(".svg"):
        target_lower = os.path.basename(docname).lower()
        search_roots = [
            r"G:\My Drive\Tipare croitorie",
            os.path.expanduser(r"~\Downloads"),
            os.path.expanduser(r"~\Desktop"),
            os.path.expanduser(r"~\Documents"),
        ]
        best_path = ""
        best_mtime = 0
        for sr in search_roots:
            if not os.path.isdir(sr):
                continue
            base_depth = sr.rstrip("\\/").count(os.sep)
            for cur_root, dirs, files in os.walk(sr):
                if cur_root.count(os.sep) - base_depth >= 4:
                    dirs[:] = []
                for fn in files:
                    if fn.lower() == target_lower:
                        full_p = os.path.join(cur_root, fn)
                        try:
                            mt = os.path.getmtime(full_p)
                            if mt >= best_mtime:
                                best_mtime = mt
                                best_path = full_p
                        except Exception:
                            pass
        if best_path:
            return best_path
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
    client_active = False
    try:
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            body = json.loads(resp.read().decode("utf-8", errors="ignore") or "{}")
            client_active = bool(body.get("clientActive"))
    except Exception as e:
        sys.stderr.write(f"BurnStitch sync error: {e}\n")
        return

    if open_window:
        if client_active:
            focus_existing_burnstitch_window()
        else:
            launch_app_window(f"{BASE_URL}/?inkscape=1")


if __name__ == "__main__":
    main()
