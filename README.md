# LaserBurn Studio

Software CAD/CAM și control live pentru gravare și tăiere cu laser **GRBL 1.1**, inspirat din LightBurn — cu profil și bibliotecă de materiale preconfigurate pentru **Mecpow X5 Pro (30W / 33W, 600×600 mm)**.

🌐 **Acces direct din browser (GitHub Pages):** `https://ebyx.github.io/laserburn-studio/` *(după activarea Pages în Settings → Pages → Branch: `main` / `/ (root)`)*

## Pornire locală (fără instalări)

1. Fă dublu-click pe **`start.bat`** din acest folder.
   - Folosește automat **Node.js**, **Python**, sau **Windows PowerShell** (`server.ps1` — preinstalat pe orice Windows 10/11, zero instalări necesare!).
2. Aplicația se deschide automat la **`http://localhost:8765`**.
3. Pentru conectarea directă prin **USB la laserul GRBL**, folosește **Google Chrome** sau **Microsoft Edge** (Web Serial API).

## Funcționalități incluse

- **Editor CAD 2D complet**:
  - Forme: Dreptunghi (cu rază colț), Cerc/Elipsă, Poligon, Linie/Polilinie, **Text vectorial cu diacritice românești (`ĂÂÎȘȚăâîșț`)**.
  - **Selecție direcțională tip LightBurn**: Stânga → Dreapta (roșu continuu — doar obiecte întregi) vs Dreapta → Stânga (verde punctat — tot ce atinge).
  - **Editare Noduri / Curbe (`N`)**: mutare noduri, inserare nod pe mijlocul laturii, ștergere nod (click dreapta), netezire curbe Chaikin (`S`), închidere/deschidere contur (`C`).
  - Aliniere, oglindire, **Contur Offset** (`±mm`), multiplicare în grilă (Array), riglă de măsurare, Undo/Redo.
  - Interfață aerisită pentru laptop cu panouri pliabile (`Tab`, `[`, `F2` Mod Focus) și redimensionare prin tragere.
- **Import SVG, DXF & Imagini Raster** (buton sau Drag & Drop pe masă):
  - **SVG** (trasee complete cu curbe Bezier/arce, transformări, dimensiuni reale în `mm`, mapare automată culori pe straturi).
  - **DXF** (`LINE`, `LWPOLYLINE` cu arce *bulge*, `POLYLINE`, `CIRCLE`, `ARC`, `ELLIPSE`, `SPLINE`, `BLOCK/INSERT`) — ideal pentru piese CAD și tipare de croitorie.
  - **PNG / JPG / BMP / WebP** cu previzualizare live pentru **Floyd-Steinberg**, **Atkinson**, **Jarvis**, **Threshold** și **Grayscale (M4 PWM)**.
- **Print & Cut — Tipare Mari & Aliniere 2 Ținte (`✂`)**:
  - Segmentare automată (*Tiling*) pentru tipare mai mari decât masa de 600×600 mm, cu marcaje cruce (`+`) și aliniere rigidă în 2 puncte după mutarea materialului.
- **Cameră Web pentru Aliniere (`Cam`)**:
  - Suprapunere live a mesei laser sub grilă + calibrare de perspectivă în 4 colțuri (Homografie 3×3).
- **Straturi (Layers) tip LightBurn (`C00`–`C15` + `T1`) & Bibliotecă Mecpow X5 Pro 30W/33W**:
  - Moduri `Line`, `Fill`, `Fill+Line`, `Image`, `Tool`, Kerf, Cross-hatch, Overscan, Air Assist (`M8/M9`).
  - Presets pentru **Piele naturală**, **Piele sintetică PU (fără PVC!)**, Placaj 3/5/8mm, MDF, Textile/Tipare croitorie, Acrilic și Metal.
- **Control Live USB GRBL 1.1 & Simulator Traseu**:
  - Streaming rapid cu buffer de 128 bytes, Start / Pauză (`!`) / Reluare (`~`) / STOP (`Ctrl+X` + `M5`), Frame Pătrat & Contur Elastic (Convex Hull), Move/Jog, Fire Test `1%`, consolă GRBL și export G-code (`.nc`) / proiecte (`.lburn`).
