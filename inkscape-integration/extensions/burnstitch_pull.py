#!/usr/bin/env python3
"""
BurnStitch -> Inkscape 1-Click Pull Extension (Inkscape 1.4+, pure stdlib).
Pulls the live active design from BurnStitch (http://127.0.0.1:8765/api/burnstitch-snapshot)
directly into the current Inkscape canvas, preserving layers, groups, vectors, text & raster images!
"""
import json
import os
import sys
import urllib.request

PORT = 8765
BASE_URL = f"http://127.0.0.1:{PORT}"


def main():
    input_file = None
    for arg in sys.argv[1:]:
        if not arg.startswith("-") and os.path.isfile(arg):
            input_file = arg

    original_svg = ""
    if input_file:
        with open(input_file, "r", encoding="utf-8", errors="replace") as f:
            original_svg = f.read()

    try:
        with urllib.request.urlopen(f"{BASE_URL}/api/burnstitch-snapshot", timeout=2.5) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace") or "{}")
    except Exception:
        if original_svg:
            sys.stdout.write(original_svg)
        sys.stderr.write(
            "BurnStitch nu este pornit pe localhost:8765.\n"
            "Deschide mai intai BurnStitch (sau ruleaza Extensions -> BurnStitch -> Panou Laser) "
            "ca sa poata prelua desenul activ.\n"
        )
        return

    svg = data.get("svg") or ""
    if not data.get("ok") or "<svg" not in svg:
        if original_svg:
            sys.stdout.write(original_svg)
        sys.stderr.write(
            "Nu exista inca niciun desen activ in BurnStitch.\n"
            "Deschide un proiect .lburn / desen in BurnStitch si incearca din nou.\n"
        )
        return

    # Replace current Inkscape canvas with the exact 1:1 mm SVG snapshot from BurnStitch!
    sys.stdout.write(svg)


if __name__ == "__main__":
    main()
