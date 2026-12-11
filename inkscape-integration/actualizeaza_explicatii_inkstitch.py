#!/usr/bin/env python3
"""
BurnStitch — Explicatii prietenoase in limba romana (Hover Tooltips) pentru Ink/Stitch!
Reformula tooltip-urile tehnice din Ink/Stitch pe intelesul unui incepator (ce face parametrul
+ valori recomandate pentru bumbac, tricou/elastic, piele, litere mici).
Ruleaza cu 1 click dupa instalarea sau actualizarea Ink/Stitch!
"""
import glob
import os
import shutil
import struct
import sys

FRIENDLY_RO_TOOLTIPS = {
    # --- FILL / UMPLERE (TATAMI / AUTO-FILL) ---
    "AutoFill": "Umplere automata (Tatami) — umple complet interiorul formei cu cusaturi dese, fara salturi inutile.",
    "Fill": "Umplere (Fill) — acopera suprafata formei cu cusaturi paralele.",
    "Fill method": "Metoda de umplere: Auto-Fill este cea mai buna pentru forme mari (umple curat fara sa sara ata aiurea).",
    "Angle of lines of stitches": "Unghiul firelor de broderie (0° = orizontal, 45° = diagonal, 90° = vertical). Schimba unghiul intre forme vecine pentru contrast frumos.",
    "Spacing between rows": "Cat de dese sunt randurile de cusatura (mm). Mai mic = mai des. Recomandat: 0.25–0.30 mm acoperire plina; sub 0.20 mm risca sa rupa acul!",
    "Maximum fill stitch length": "Lungimea maxima a unui pas de ac in umplere (mm). Recomandat: 3.0–3.5 mm. Peste 5 mm firele ies prea lungi si se agata la purtare.",
    "Running stitch length (traversal)": "Pasul cusaturii de legatura (ascunsa sub umplere) cand masina trece dintr-o parte in alta. Recomandat: 2.0–2.5 mm.",
    "Stagger rows this many times before repeating": "Decalarea randurilor ca la caramizi (impiedica aparitia dungilor in umplere). Recomandat: 4 (aspect uniform ca o tesatura).",
    "Expand": "Mareste (+) sau micsoreaza (-) usor umplerea (mm) ca sa nu ramana goluri albe intre interior si contur. Recomandat: 0.1–0.2 mm.",
    "Underlay": "Strat de baza (Underlay) cusut sub broderia principala. Fixeaza materialul pe intaritura ca sa nu se increteasca. Tine-l PORNIT la forme > 12 mm!",
    "AutoFill Underlay": "Strat de stabilizare (Underlay) sub umplere — previne strangerea materialului. Opreste-l doar la detalii foarte mici (< 8 mm).",
    "Fill Underlay": "Cusatura rara de baza care stabilizeaza materialul inainte de umplerea densa. Foarte importanta pe tricouri si bumbac!",
    "Inset": "Cat de mult intra stratul de baza (Underlay) in interior fata de margine, ca sa nu iasa pe afara. Recomandat: 0.5–1.0 mm.",
    "Row spacing": "Distanta intre randurile stratului de baza (mm). De obicei 3x–4x mai rara decat umplerea (ex. 1.0–1.5 mm).",
    "Skip last stitch in each row": "Sare ultima impunsatura pe margine pentru un contur mai moale (util pe materiale subtiri).",

    # --- RUNNING / CONTUR SIMPLU ---
    "Running stitch length": "Lungimea fiecarui pas de ac (mm). Recomandat: 2.0–2.5 mm pentru contururi normale; 1.2–1.5 mm pentru curbe stranse sau text foarte mic.",
    "Bean stitch number of repeats": "Cusatura groasa (Triple / Bean): acul trece de mai multe ori peste aceeasi linie. 0 = linie simpla; 1 = cusatura tripla (foarte clara si rezistenta!).",
    "Repeats": "De cate ori coase masina acelasi contur. 1 = o singura trecere; 2–3 = contur mai pronuntat.",
    "Manual stitch placement": "Fiecare nod al liniei devine o impunsatura exacta (doar pentru control manual avansat).",

    # --- SATIN (CORDON / LITERE / ECUSOANE) ---
    "Custom satin column": "Coloana Satin (zig-zag dens si lucios) — ideala pentru litere, monograme si margini de ecusoane (latime ideala: 1.5–6.5 mm).",
    "Satin Column": "Cusatura Satin (cordon lucios). Nu depasi 7 mm latime (firele lungi se agata) si nu cobori sub 1.2 mm (se incalceste ata).",
    "Zig-zag spacing (peak-to-peak)": "Densitatea cordonului Satin (mm). Recomandat: 0.40 mm acoperire plina lucioasa; 0.45–0.50 mm la litere mici ca sa nu incarce materialul.",
    "Pull compensation": "Compensarea tragerii atei (mm): ata strange materialul spre interior, asa ca acest parametru lateste usor Satinul. Bumbac: 0.2 mm | Tricou/Elastic: 0.3–0.4 mm | Piele: 0.1 mm.",
    "Center-walk underlay": "O linie simpla pe mijlocul Satinului inainte de zig-zag — fixeaza materialul. Ideal pentru coloane inguste (1.5–3 mm).",
    "Contour underlay": "Doua linii pe marginile interioare ale Satinului — da margini super drepte si clare. Recomandat la coloane > 2.5 mm.",
    "Zig-zag underlay": "Un zig-zag rar sub Satin — ridica broderia in relief (efect 3D frumos pe prosoape, fleece, ecusoane). Opreste-l la litere mici!",
    "Short stitch distance": "Scurteaza automat firele din interiorul curbelor stranse ca sa nu se aglomereze ata si sa nu rupa acul. Recomandat: 0.4–0.5 mm.",
    "Short stitch inset": "Cat de mult retrage impunsaturile scurte in curbe stranse (%). Recomandat: 15–25%.",
    "Split stitch": "Imparte automat firele de Satin mai lungi de aceasta valoare ca sa nu ramana bucle care se agata.",

    # --- FINISARE / TAIERE ATA / SIGURANTA ---
    "Stop after": "Opreste masina de brodat imediat dupa aceasta forma (util la Appliqué ca sa pui sau sa decupezi materialul).",
    "Trim after": "Comanda masinii sa taie ata automat dupa aceasta forma (evita firele lungi de legatura intre obiecte departate).",
    "Lock stitches": "Impunsaturi mici de siguranta (nod) la inceput si final, ca sa nu se destrame broderia la spalat. Lasa-l activ!",
    "Ties": "Noduri de blocare a atei la inceputul si sfarsitul cusaturii (previne destramarea).",
}


def find_inkstitch_dirs():
    candidates = [
        os.path.expandvars(r"%APPDATA%\inkscape\extensions\inkstitch"),
    ]
    local_pkgs = os.path.expandvars(r"%LOCALAPPDATA%\Packages")
    if os.path.isdir(local_pkgs):
        for pkg in glob.glob(os.path.join(local_pkgs, "*Inkscape*")):
            candidates.append(os.path.join(pkg, "LocalCache", "Roaming", "inkscape", "extensions", "inkstitch"))
            candidates.append(os.path.join(pkg, "LocalCache", "Roaming", "inkscape", "extensions"))
    found = []
    for c in candidates:
        if os.path.isdir(c) and os.path.isdir(os.path.join(c, "locales")):
            found.append(c)
        elif os.path.isdir(os.path.join(c, "inkstitch", "locales")):
            found.append(os.path.join(c, "inkstitch"))
    return list(dict.fromkeys(found))


def read_mo(path):
    """Minimal GNU gettext .mo reader -> dict[str, str]."""
    if not os.path.isfile(path):
        return {}
    with open(path, "rb") as f:
        buf = f.read()
    if len(buf) < 28:
        return {}
    magic = struct.unpack("<I", buf[:4])[0]
    endian = "<" if magic == 0x950412DE else ">" if magic == 0xDE120495 else None
    if not endian:
        return {}
    _, count, orig_off, trans_off = struct.unpack(endian + "IIII", buf[4:20])
    out = {}
    for i in range(count):
        olen, ooff = struct.unpack(endian + "II", buf[orig_off + i * 8:orig_off + i * 8 + 8])
        tlen, toff = struct.unpack(endian + "II", buf[trans_off + i * 8:trans_off + i * 8 + 8])
        k = buf[ooff:ooff + olen].decode("utf-8", errors="replace")
        v = buf[toff:toff + tlen].decode("utf-8", errors="replace")
        out[k] = v
    return out


def write_mo(path, catalog):
    """Pure-Python GNU gettext .mo binary writer (zero external tools required!)."""
    if "" not in catalog:
        catalog[""] = (
            "Project-Id-Version: Ink/Stitch BurnStitch RO\n"
            "Content-Type: text/plain; charset=UTF-8\n"
            "Content-Transfer-Encoding: 8bit\n"
            "Language: ro\n"
        )
    keys = sorted(catalog.keys())
    kbytes = [k.encode("utf-8") for k in keys]
    vbytes = [catalog[k].encode("utf-8") for k in keys]

    count = len(keys)
    keystart = 7 * 4 + count * 16
    valuestart = keystart + sum(len(b) + 1 for b in kbytes)

    koffsets = []
    cur = keystart
    for b in kbytes:
        koffsets.append((len(b), cur))
        cur += len(b) + 1

    voffsets = []
    cur = valuestart
    for b in vbytes:
        voffsets.append((len(b), cur))
        cur += len(b) + 1

    header = struct.pack("<7I", 0x950412DE, 0, count, 7 * 4, 7 * 4 + count * 8, 0, 0)
    ktable = b"".join(struct.pack("<II", l, o) for l, o in koffsets)
    vtable = b"".join(struct.pack("<II", l, o) for l, o in voffsets)
    kblob = b"".join(b + b"\x00" for b in kbytes)
    vblob = b"".join(b + b"\x00" for b in vbytes)

    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(header + ktable + vtable + kblob + vblob)


def patch_inkstitch(inkstitch_dir):
    # Patch Romanian locale (and English fallback if user runs Inkscape in English!)
    patched = 0
    for lang in ("ro", "en_US"):
        mo_path = os.path.join(inkstitch_dir, "locales", lang, "LC_MESSAGES", "inkstitch.mo")
        if os.path.isfile(mo_path):
            bak = mo_path + ".burnstitch.bak"
            if not os.path.isfile(bak):
                shutil.copy2(mo_path, bak)
            cat = read_mo(bak)
        else:
            if lang != "ro":
                continue
            cat = {}
        for k, v in FRIENDLY_RO_TOOLTIPS.items():
            cat[k] = v
        write_mo(mo_path, cat)
        patched += 1
        print(f"  [OK] Actualizat {mo_path} ({len(FRIENDLY_RO_TOOLTIPS)} explicatii prietenoase RO)")
    return patched


def main():
    dirs = find_inkstitch_dirs()
    if not dirs:
        print("Ink/Stitch nu este instalat inca in folderul de extensii Inkscape.")
        print("Dupa ce instalezi Ink/Stitch (https://inkstitch.org/), ruleaza din nou acest script!")
        return 0
    for d in dirs:
        print(f"Gasit Ink/Stitch in: {d}")
        patch_inkstitch(d)
    print("Gata! Reporneste Inkscape ca sa vezi explicatiile prietenoase in Ink/Stitch.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
