// Single-line vector engraving font (Hershey-inspired Simplex + Romanian diacritics)
// Coordinates are defined in a normalized cell: x in [0, w], y in [0, 10] (baseline = 2, cap height = 10, x-height = 7)

const GLYPHS = {
  ' ': { w: 5, strokes: [] },
  'A': { w: 8, strokes: [[[0,2],[4,10],[8,2]], [[1.5,5],[6.5,5]]] },
  'B': { w: 7, strokes: [[[0,2],[0,10],[4.5,10],[6,9.2],[6.5,8],[6,6.8],[4.5,6],[0,6]], [[4.5,6],[6.3,5.2],[6.8,4],[6.3,2.8],[4.5,2],[0,2]]] },
  'C': { w: 7, strokes: [[[6.5,8.5],[5.5,9.6],[4,10],[2.2,10],[1,9],[0.3,7.5],[0.3,4.5],[1,3],[2.2,2],[4,2],[5.5,2.4],[6.5,3.5]]] },
  'D': { w: 7.5, strokes: [[[0,2],[0,10],[3.8,10],[5.5,9.2],[6.5,7.8],[6.8,6],[6.5,4.2],[5.5,2.8],[3.8,2],[0,2]]] },
  'E': { w: 6.5, strokes: [[[6,10],[0,10],[0,2],[6,2]], [[0,6.2],[4.8,6.2]]] },
  'F': { w: 6.5, strokes: [[[6,10],[0,10],[0,2]], [[0,6.2],[4.8,6.2]]] },
  'G': { w: 7.5, strokes: [[[6.8,8.5],[5.8,9.6],[4.2,10],[2.4,10],[1,9],[0.3,7.5],[0.3,4.5],[1,3],[2.4,2],[4.5,2],[6,2.8],[6.8,4.2],[6.8,5.8],[4,5.8]]] },
  'H': { w: 7, strokes: [[[0,2],[0,10]], [[6.5,2],[6.5,10]], [[0,6.2],[6.5,6.2]]] },
  'I': { w: 4, strokes: [[[0.5,10],[3.5,10]], [[2,10],[2,2]], [[0.5,2],[3.5,2]]] },
  'J': { w: 6, strokes: [[[5.5,10],[5.5,4.2],[4.8,2.6],[3.5,2],[2,2],[0.8,2.8],[0.3,4]]] },
  'K': { w: 7, strokes: [[[0,2],[0,10]], [[6.5,10],[0,5.2]], [[2.4,6.9],[6.5,2]]] },
  'L': { w: 6, strokes: [[[0,10],[0,2],[5.8,2]]] },
  'M': { w: 8.5, strokes: [[[0,2],[0,10],[4,4],[8,10],[8,2]]] },
  'N': { w: 7, strokes: [[[0,2],[0,10],[6.5,2],[6.5,10]]] },
  'O': { w: 8, strokes: [[[3.8,10],[2,9.6],[0.8,8.3],[0.3,6],[0.8,3.7],[2,2.4],[3.8,2],[5.6,2.4],[6.8,3.7],[7.3,6],[6.8,8.3],[5.6,9.6],[3.8,10]]] },
  'P': { w: 7, strokes: [[[0,2],[0,10],[4.5,10],[6,9.3],[6.5,8],[6,6.7],[4.5,6],[0,6]]] },
  'Q': { w: 8, strokes: [[[3.8,10],[2,9.6],[0.8,8.3],[0.3,6],[0.8,3.7],[2,2.4],[3.8,2],[5.6,2.4],[6.8,3.7],[7.3,6],[6.8,8.3],[5.6,9.6],[3.8,10]], [[4.5,4],[7.5,1.5]]] },
  'R': { w: 7, strokes: [[[0,2],[0,10],[4.5,10],[6,9.3],[6.5,8],[6,6.7],[4.5,6],[0,6]], [[3.8,6],[6.5,2]]] },
  'S': { w: 7, strokes: [[[6.2,8.8],[5,9.8],[3.2,10],[1.5,9.5],[0.5,8.4],[0.7,7.2],[2,6.4],[4.8,5.6],[6.2,4.6],[6.5,3.4],[5.6,2.3],[3.6,2],[1.6,2.3],[0.4,3.3]]] },
  'T': { w: 7, strokes: [[[0,10],[6.8,10]], [[3.4,10],[3.4,2]]] },
  'U': { w: 7, strokes: [[[0.3,10],[0.3,4.2],[1,2.6],[2.6,2],[4.2,2],[5.8,2.6],[6.5,4.2],[6.5,10]]] },
  'V': { w: 7.5, strokes: [[[0,10],[3.6,2],[7.2,10]]] },
  'W': { w: 9.5, strokes: [[[0,10],[2,2],[4.6,7.5],[7.2,2],[9.2,10]]] },
  'X': { w: 7, strokes: [[[0.3,10],[6.5,2]], [[6.5,10],[0.3,2]]] },
  'Y': { w: 7, strokes: [[[0,10],[3.4,5.8],[6.8,10]], [[3.4,5.8],[3.4,2]]] },
  'Z': { w: 7, strokes: [[[0.3,10],[6.5,10],[0.3,2],[6.5,2]]] },

  // Lowercase
  'a': { w: 6.5, strokes: [[[5.5,7],[5.5,2]], [[5.5,5.8],[4.4,6.8],[3,7],[1.6,6.6],[0.7,5.5],[0.5,4.2],[0.9,2.8],[2,2],[3.5,2],[4.8,2.6],[5.5,3.6]]] },
  'b': { w: 6.5, strokes: [[[0.5,10],[0.5,2]], [[0.5,5.8],[1.6,6.8],[3,7],[4.5,6.6],[5.5,5.4],[5.8,4.2],[5.3,2.8],[4.2,2],[2.6,2],[1.3,2.6],[0.5,3.6]]] },
  'c': { w: 6, strokes: [[[5.3,5.8],[4.4,6.7],[3.1,7],[1.7,6.6],[0.8,5.6],[0.5,4.2],[0.9,2.9],[2,2],[3.5,2],[4.7,2.5],[5.3,3.3]]] },
  'd': { w: 6.5, strokes: [[[5.5,10],[5.5,2]], [[5.5,5.8],[4.4,6.8],[3,7],[1.6,6.6],[0.7,5.5],[0.5,4.2],[0.9,2.8],[2,2],[3.5,2],[4.8,2.6],[5.5,3.6]]] },
  'e': { w: 6.2, strokes: [[[0.6,4.6],[5.6,4.6],[5.5,5.8],[4.7,6.7],[3.3,7],[1.9,6.6],[0.9,5.6],[0.5,4.2],[1,2.8],[2.2,2],[3.8,2],[5.1,2.7]]] },
  'f': { w: 4.8, strokes: [[[4.5,9.8],[3.5,10],[2.5,9.6],[2,8.5],[2,2]], [[0.5,7],[4.2,7]]] },
  'g': { w: 6.5, strokes: [[[5.5,7],[5.5,1.2],[5,0.2],[3.8,-0.5],[2.2,-0.5],[1,0.1]], [[5.5,5.8],[4.4,6.8],[3,7],[1.6,6.6],[0.7,5.5],[0.5,4.2],[0.9,2.8],[2,2],[3.5,2],[4.8,2.6],[5.5,3.6]]] },
  'h': { w: 6.5, strokes: [[[0.5,10],[0.5,2]], [[0.5,5.5],[1.8,6.7],[3.2,7],[4.6,6.6],[5.4,5.4],[5.4,2]]] },
  'i': { w: 3, strokes: [[[1.5,7],[1.5,2]], [[1.5,9.3],[1.5,8.7]]] },
  'j': { w: 3.8, strokes: [[[2.5,7],[2.5,0.8],[2,-0.2],[1,-0.5],[0.2,-0.3]], [[2.5,9.3],[2.5,8.7]]] },
  'k': { w: 6, strokes: [[[0.5,10],[0.5,2]], [[5.2,7],[0.5,3.8]], [[2.2,4.9],[5.5,2]]] },
  'l': { w: 3, strokes: [[[1.5,10],[1.5,2.5],[2,2]]] },
  'm': { w: 9.2, strokes: [[[0.5,7],[0.5,2]], [[0.5,5.6],[1.6,6.7],[2.8,7],[3.9,6.6],[4.5,5.5],[4.5,2]], [[4.5,5.6],[5.6,6.7],[6.8,7],[7.9,6.6],[8.5,5.5],[8.5,2]]] },
  'n': { w: 6.5, strokes: [[[0.5,7],[0.5,2]], [[0.5,5.5],[1.8,6.7],[3.2,7],[4.6,6.6],[5.4,5.4],[5.4,2]]] },
  'o': { w: 6.5, strokes: [[[3.1,7],[1.7,6.6],[0.8,5.6],[0.5,4.3],[0.9,2.9],[1.9,2],[3.4,2],[4.7,2.6],[5.5,3.7],[5.6,5],[5,6.2],[3.9,6.9],[3.1,7]]] },
  'p': { w: 6.5, strokes: [[[0.5,7],[0.5,-0.5]], [[0.5,5.8],[1.6,6.8],[3,7],[4.5,6.6],[5.5,5.4],[5.8,4.2],[5.3,2.8],[4.2,2],[2.6,2],[1.3,2.6],[0.5,3.6]]] },
  'q': { w: 6.5, strokes: [[[5.5,7],[5.5,-0.5]], [[5.5,5.8],[4.4,6.8],[3,7],[1.6,6.6],[0.7,5.5],[0.5,4.2],[0.9,2.8],[2,2],[3.5,2],[4.8,2.6],[5.5,3.6]]] },
  'r': { w: 4.8, strokes: [[[0.6,7],[0.6,2]], [[0.6,5.2],[1.4,6.4],[2.6,7],[3.8,7],[4.3,6.6]]] },
  's': { w: 5.8, strokes: [[[5,6.1],[4,6.8],[2.6,7],[1.3,6.6],[0.7,5.8],[1,5],[2.4,4.5],[4.2,4.1],[5.2,3.4],[5.1,2.5],[4,2],[2.3,2],[1,2.4],[0.5,3]]] },
  't': { w: 4.8, strokes: [[[2,9.5],[2,3],[2.5,2.2],[3.5,2],[4.2,2.2]], [[0.5,7],[4,7]]] },
  'u': { w: 6.5, strokes: [[[0.5,7],[0.5,3.5],[1.1,2.4],[2.3,2],[3.7,2],[4.9,2.6],[5.5,3.6]], [[5.5,7],[5.5,2]]] },
  'v': { w: 6.2, strokes: [[[0.4,7],[3,2],[5.6,7]]] },
  'w': { w: 8.6, strokes: [[[0.4,7],[2,2],[4.2,5.8],[6.4,2],[8,7]]] },
  'x': { w: 6, strokes: [[[0.5,7],[5.3,2]], [[5.3,7],[0.5,2]]] },
  'y': { w: 6.2, strokes: [[[0.4,7],[3,2]], [[5.6,7],[2.2,0.5],[1.3,-0.4],[0.5,-0.5]]] },
  'z': { w: 5.8, strokes: [[[0.5,7],[5.2,7],[0.5,2],[5.2,2]]] },

  // Digits
  '0': { w: 7, strokes: [[[3.4,10],[1.8,9.5],[0.8,8],[0.5,6],[0.8,4],[1.8,2.5],[3.4,2],[5,2.5],[6,4],[6.3,6],[6,8],[5,9.5],[3.4,10]], [[1.5,3.5],[5.3,8.5]]] },
  '1': { w: 5, strokes: [[[1,8.5],[2.8,10],[2.8,2]], [[1,2],[4.5,2]]] },
  '2': { w: 6.8, strokes: [[[0.6,8.2],[1.4,9.5],[3,10],[4.8,9.6],[5.8,8.5],[5.8,7],[4.8,5.6],[0.5,2],[6.2,2]]] },
  '3': { w: 6.8, strokes: [[[0.8,9.2],[2.2,10],[4.2,10],[5.5,9.2],[5.8,8],[5.2,6.8],[3.6,6.2],[2.2,6.2]], [[3.6,6.2],[5.4,5.6],[6.1,4.4],[5.8,3],[4.5,2],[2.4,2],[0.8,2.8]]] },
  '4': { w: 7, strokes: [[[5,2],[5,10],[0.4,4.5],[6.5,4.5]]] },
  '5': { w: 6.8, strokes: [[[5.8,10],[1.2,10],[0.8,6.4],[2.2,7],[4,7],[5.5,6.2],[6.1,4.8],[5.8,3.2],[4.6,2.2],[2.8,2],[1.2,2.4],[0.5,3.2]]] },
  '6': { w: 6.8, strokes: [[[5.6,9],[4.4,9.9],[2.8,10],[1.4,9.1],[0.6,7.2],[0.5,4.6],[1.2,2.8],[2.6,2],[4.2,2],[5.5,2.8],[6.1,4.2],[5.7,5.6],[4.5,6.5],[2.8,6.6],[1.3,5.8],[0.6,4.5]]] },
  '7': { w: 6.8, strokes: [[[0.5,10],[6.2,10],[2.2,2]]] },
  '8': { w: 6.8, strokes: [[[3.4,6.3],[1.8,6.8],[1,7.8],[1.2,9.1],[2.4,9.9],[4.4,9.9],[5.6,9.1],[5.8,7.8],[5,6.8],[3.4,6.3],[1.6,5.6],[0.6,4.5],[0.7,3.1],[1.8,2.1],[3.4,2],[5,2.1],[6.1,3.1],[6.2,4.5],[5.2,5.6],[3.4,6.3]]] },
  '9': { w: 6.8, strokes: [[[6,6.8],[5.2,5.7],[3.6,5.2],[2,5.6],[0.9,6.7],[0.7,8],[1.4,9.3],[2.8,10],[4.4,9.9],[5.6,9],[6.1,7.2],[6,4.5],[5.2,2.8],[3.8,2],[2,2],[0.9,2.8]]] },

  // Punctuation
  '.': { w: 2.5, strokes: [[[1,2.4],[1.5,2.4],[1.5,2],[1,2],[1,2.4]]] },
  ',': { w: 2.8, strokes: [[[1.4,2.5],[1.4,1.6],[0.8,0.8]]] },
  ':': { w: 2.5, strokes: [[[1.2,6.4],[1.2,5.9]], [[1.2,2.5],[1.2,2]]] },
  ';': { w: 2.8, strokes: [[[1.4,6.4],[1.4,5.9]], [[1.4,2.5],[1.4,1.6],[0.8,0.8]]] },
  '!': { w: 3, strokes: [[[1.5,10],[1.5,4]], [[1.5,2.6],[1.5,2]]] },
  '?': { w: 6, strokes: [[[0.8,8.4],[1.6,9.6],[3.2,10],[4.8,9.5],[5.5,8.3],[5.2,7],[4,6],[3,5.2],[3,4]], [[3,2.6],[3,2]]] },
  '-': { w: 5, strokes: [[[0.6,5.8],[4.4,5.8]]] },
  '_': { w: 6, strokes: [[[0.3,1.5],[5.7,1.5]]] },
  '+': { w: 6, strokes: [[[0.6,5.8],[5.4,5.8]], [[3,8.2],[3,3.4]]] },
  '=': { w: 6, strokes: [[[0.6,6.8],[5.4,6.8]], [[0.6,4.6],[5.4,4.6]]] },
  '/': { w: 5.5, strokes: [[[0.5,1.5],[5,10.2]]] },
  '\\': { w: 5.5, strokes: [[[0.5,10.2],[5,1.5]]] },
  '(': { w: 4, strokes: [[[3.3,10.2],[1.8,8.5],[1.2,6],[1.8,3.5],[3.3,1.5]]] },
  ')': { w: 4, strokes: [[[0.7,10.2],[2.2,8.5],[2.8,6],[2.2,3.5],[0.7,1.5]]] },
  '[': { w: 4, strokes: [[[3.2,10.2],[1.2,10.2],[1.2,1.5],[3.2,1.5]]] },
  ']': { w: 4, strokes: [[[0.8,10.2],[2.8,10.2],[2.8,1.5],[0.8,1.5]]] },
  '&': { w: 7.5, strokes: [[[6.8,2],[1.5,7.2],[1.2,8.6],[2,9.8],[3.4,10],[4.6,9.4],[4.8,8.2],[3.8,7],[1.2,4.8],[0.7,3.4],[1.5,2.2],[3.2,2],[4.8,2.6],[6.5,5.2]]] },
  '#': { w: 7, strokes: [[[2,10],[1,2]], [[5.2,10],[4.2,2]], [[0.5,7.2],[6.2,7.2]], [[0.2,4.4],[5.9,4.4]]] },
  '%': { w: 8, strokes: [[[1,2],[6.8,10]], [[1.8,9.8],[1,9],[1.8,8.2],[2.6,9],[1.8,9.8]], [[6,3.8],[5.2,3],[6,2.2],[6.8,3],[6,3.8]]] },
  '*': { w: 6, strokes: [[[3,9.2],[3,5.2]], [[1.2,8.2],[4.8,6.2]], [[4.8,8.2],[1.2,6.2]]] },
  '"': { w: 4, strokes: [[[1.2,10],[1.2,8]], [[2.8,10],[2.8,8]]] },
  "'": { w: 2.5, strokes: [[[1.2,10],[1.2,8]]] },
  '@': { w: 8.5, strokes: [[[5.8,4],[5.2,3.2],[4,3],[2.8,3.6],[2.5,5],[3,6.4],[4.2,7],[5.4,6.4],[5.8,4],[6.4,3.4],[7.2,4],[7.5,6],[7,8.2],[5.5,9.6],[3.5,10],[1.6,9.2],[0.6,7.2],[0.6,4.5],[1.6,2.6],[3.5,2],[5.6,2.2],[6.8,2.8]]] },
  '°': { w: 4, strokes: [[[2,10],[1.1,9.5],[1.1,8.5],[2,8],[2.9,8.5],[2.9,9.5],[2,10]]] },
};

// Romanian diacritics derived cleanly from base glyphs
function withDiacritic(baseChar, extraStrokes) {
  const base = GLYPHS[baseChar] || GLYPHS[' '];
  return { w: base.w, strokes: [...base.strokes, ...extraStrokes] };
}

GLYPHS['Ă'] = withDiacritic('A', [[[2.4,11.8],[3.2,10.9],[4.8,10.9],[5.6,11.8]]]);
GLYPHS['Â'] = withDiacritic('A', [[[2.4,10.8],[4,12.1],[5.6,10.8]]]);
GLYPHS['Î'] = withDiacritic('I', [[[0.5,10.8],[2,12.1],[3.5,10.8]]]);
GLYPHS['Ș'] = withDiacritic('S', [[[3.5,1.2],[3.5,0.4],[2.8,-0.2]]]);
GLYPHS['Ş'] = GLYPHS['Ș'];
GLYPHS['Ț'] = withDiacritic('T', [[[3.4,1.2],[3.4,0.4],[2.7,-0.2]]]);
GLYPHS['Ţ'] = GLYPHS['Ț'];

GLYPHS['ă'] = withDiacritic('a', [[[1.6,8.8],[2.4,7.9],[4.0,7.9],[4.8,8.8]]]);
GLYPHS['â'] = withDiacritic('a', [[[1.6,7.8],[3.2,9.1],[4.8,7.8]]]);
GLYPHS['î'] = { w: 3.6, strokes: [[[1.8,7],[1.8,2]], [[0.4,7.8],[1.8,9.1],[3.2,7.8]]] };
GLYPHS['ș'] = withDiacritic('s', [[[2.9,1.2],[2.9,0.4],[2.2,-0.2]]]);
GLYPHS['ş'] = GLYPHS['ș'];
GLYPHS['ț'] = withDiacritic('t', [[[2.2,1.2],[2.2,0.4],[1.5,-0.2]]]);
GLYPHS['ţ'] = GLYPHS['ț'];

/**
 * Generates local-space vector polylines for multi-line text using the single-line Hershey font.
 * Centered at (0,0), with total unscaled dimensions { subpaths, width, height }.
 */
export function buildVectorText(text, capHeightMm = 20, letterSpacing = 1.2, lineSpacing = 1.35) {
  const scale = capHeightMm / 8; // cap height in glyph units is 8 (2..10)
  const lines = String(text || 'LASER').split('\n');
  const rawPolylines = [];

  const lineHeights = lines.length;
  const lineStep = 10 * lineSpacing * scale;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

  lines.forEach((line, lineIdx) => {
    let cursorX = 0;
    const baseY = -lineIdx * lineStep;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const glyph = GLYPHS[ch] || GLYPHS[ch.toUpperCase()] || GLYPHS[' '];
      for (const stroke of glyph.strokes) {
        const pts = stroke.map(([gx, gy]) => {
          const x = (cursorX + gx) * scale;
          const y = baseY + (gy - 2) * scale;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          return { x, y };
        });
        if (pts.length >= 2) {
          rawPolylines.push({ points: pts, closed: false });
        }
      }
      cursorX += (glyph.w + letterSpacing);
    }
  });

  if (!rawPolylines.length) {
    return { subpaths: [], width: capHeightMm, height: capHeightMm };
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const subpaths = rawPolylines.map(sp => ({
    closed: sp.closed,
    points: sp.points.map(p => ({ x: p.x - cx, y: p.y - cy })),
  }));

  return {
    subpaths,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

// ---------- Extended Embroidery & Laser Font Catalog (18 Styles) + Custom .TTF/.OTF + Curved Arc Text ----------
export const EMBROIDERY_FONTS = [
  // Fonts with full Romanian diacritics (ĂÂÎȘȚăâîșț)
  { id: 'script',      name: 'Caligrafic (Script)', css: '400 100px "Pacifico", "Brush Script MT", "Segoe Script", cursive',           diacritics: true },
  { id: 'dancing',     name: 'Caligrafic Fin',      css: '700 100px "Dancing Script", "Segoe Script", cursive',                         diacritics: true },
  { id: 'greatvibes',  name: 'Caligrafic Nunta',    css: '400 100px "Great Vibes", "Brush Script MT", cursive',                         diacritics: true },
  { id: 'caveat',      name: 'Scriere Mana',        css: '700 100px "Caveat", "Segoe Print", cursive',                                  diacritics: true },
  { id: 'lobster',     name: 'Retro Script',        css: '400 100px "Lobster", "Brush Script MT", cursive',                             diacritics: true },
  { id: 'block',       name: 'Bloc Satin',          css: '900 100px "Montserrat", "Arial Black", "Segoe UI", sans-serif',               diacritics: true },
  { id: 'oswald',      name: 'Bloc Sport',          css: '700 100px "Oswald", "Impact", "Arial Narrow", sans-serif',                    diacritics: true },
  { id: 'serif',       name: 'Monogram Serif',      css: '700 100px "Playfair Display", Georgia, "Times New Roman", serif',             diacritics: true },
  { id: 'cinzel',      name: 'Serif Regal',         css: '700 100px "Cinzel", Georgia, serif',                                          diacritics: true },
  { id: 'rounded',     name: 'Rotunjit (Copii)',    css: '600 100px "Fredoka", "Trebuchet MS", "Comic Sans MS", sans-serif',            diacritics: true },
  { id: 'hershey',     name: 'Single-Line (Rapid)', css: '500 100px "Consolas", monospace',                                             diacritics: true, isSingleLine: true },

  // Stylized / Decorative Embroidery Fonts (without full Romanian diacritics)
  { id: 'alexbrush',   name: 'Script Clasic',       css: '400 100px "Alex Brush", "Brush Script MT", cursive',                          diacritics: false },
  { id: 'bungee',      name: 'Varsity / Ecuson',    css: '400 100px "Bungee", "Impact", sans-serif',                                    diacritics: false },
  { id: 'bangers',     name: 'Comic / Jucaus',      css: '400 100px "Bangers", "Impact", cursive',                                      diacritics: false },
  { id: 'gothic',      name: 'Gotic / Blazon',      css: '400 100px "UnifrakturMaguntia", "Old English Text MT", serif',                diacritics: false },
  { id: 'western',     name: 'Western / Piele',     css: '400 100px "Rye", Georgia, serif',                                             diacritics: false },
  { id: 'stencil',     name: 'Stencil / Militar',   css: '400 100px "Black Ops One", "Stencil", sans-serif',                            diacritics: false },
  { id: 'artdeco',     name: 'Art Deco',            css: '400 100px "Poiret One", "Century Gothic", sans-serif',                        diacritics: false },
];

export function clearFontTraceCache() {
  textTraceCache.clear();
}

const customFonts = [];
const textTraceCache = new Map();

export function getAllFonts() {
  return [...EMBROIDERY_FONTS, ...customFonts];
}

export async function registerCustomFont(file) {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') {
    throw new Error('FontFace API indisponibil.');
  }
  const buf = await file.arrayBuffer();
  const base = file.name.replace(/\.[^.]+$/, '');
  const id = 'custom_' + base.replace(/[^a-z0-9]/gi, '_') + '_' + (customFonts.length + 1);
  const familyName = `LBFont_${id}`;
  const ff = new FontFace(familyName, buf);
  await ff.load();
  document.fonts.add(ff);

  const entry = {
    id,
    name: base.slice(0, 22),
    css: `700 100px "${familyName}", sans-serif`,
    sample: 'Atelier',
    isCustom: true,
  };
  customFonts.push(entry);
  textTraceCache.clear();
  return entry;
}

/**
 * Warps local polylines along a circular arc of total angle arcDeg (-180..+180).
 * Positive arcDeg arches upward (rainbow / badge top); negative arches downward (badge bottom).
 */
export function warpSubpathsToArc(subpaths, width, arcDeg) {
  if (!arcDeg || Math.abs(arcDeg) < 1 || width < 1) return subpaths;
  const radTotal = (arcDeg * Math.PI) / 180;
  const radius = width / Math.abs(radTotal);
  const sign = Math.sign(radTotal); // +1 = arch up (center below), -1 = arch down (center above)

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const warped = subpaths.map(sp => ({
    closed: sp.closed,
    points: sp.points.map(p => {
      const theta = (p.x / width) * radTotal;
      const r = radius + sign * p.y;
      const nx = r * Math.sin(theta);
      const ny = sign * (r * Math.cos(theta) - radius);
      if (nx < minX) minX = nx;
      if (nx > maxX) maxX = nx;
      if (ny < minY) minY = ny;
      if (ny > maxY) maxY = ny;
      return { x: nx, y: ny };
    }),
  }));

  if (!isFinite(minX)) return subpaths;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return warped.map(sp => ({
    closed: sp.closed,
    points: sp.points.map(p => ({ x: p.x - cx, y: p.y - cy })),
  }));
}

function simplifyDP(pts, eps) {
  if (pts.length <= 3) return pts;
  let maxD = 0, idx = 0;
  const a = pts[0], b = pts[pts.length - 1];
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  for (let i = 1; i < pts.length - 1; i++) {
    let d;
    if (len2 < 1e-9) {
      d = Math.hypot(pts[i].x - a.x, pts[i].y - a.y);
    } else {
      const t = Math.max(0, Math.min(1, ((pts[i].x - a.x) * dx + (pts[i].y - a.y) * dy) / len2));
      d = Math.hypot(pts[i].x - (a.x + t * dx), pts[i].y - (a.y + t * dy));
    }
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > eps) {
    const left = simplifyDP(pts.slice(0, idx + 1), eps);
    const right = simplifyDP(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  }
  return [a, b];
}

/**
 * Exact Marching Squares contour extractor on a binary alpha buffer -> closed vector polylines.
 */
function traceBinaryMaskContours(mask, w, h) {
  const segs = [];
  // Edge midpoints for each cell (x,y): top(0), right(1), bottom(2), left(3)
  const edgePt = (x, y, e) => {
    if (e === 0) return [x + 0.5, y];
    if (e === 1) return [x + 1, y + 0.5];
    if (e === 2) return [x + 0.5, y + 1];
    return [x, y + 0.5];
  };
  const TABLE = [
    [], [[3,2]], [[2,1]], [[3,1]],
    [[1,0]], [[3,0],[1,2]], [[2,0]], [[3,0]],
    [[0,3]], [[0,2]], [[0,1],[2,3]], [[0,1]],
    [[1,3]], [[1,2]], [[2,3]], [],
  ];

  for (let y = 0; y < h - 1; y++) {
    const r0 = y * w, r1 = (y + 1) * w;
    for (let x = 0; x < w - 1; x++) {
      const idx =
        (mask[r0 + x] ? 8 : 0) |
        (mask[r0 + x + 1] ? 4 : 0) |
        (mask[r1 + x + 1] ? 2 : 0) |
        (mask[r1 + x] ? 1 : 0);
      const pairs = TABLE[idx];
      for (const [e0, e1] of pairs) {
        segs.push([edgePt(x, y, e0), edgePt(x, y, e1)]);
      }
    }
  }

  // Stitch tiny segments into closed contour loops via hashed endpoint map
  const keyOf = (p) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
  const adj = new Map();
  segs.forEach((s, i) => {
    const k = keyOf(s[0]);
    if (!adj.has(k)) adj.set(k, []);
    adj.get(k).push(i);
  });

  const used = new Uint8Array(segs.length);
  const loops = [];

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const pts = [{ x: segs[i][0][0], y: segs[i][0][1] }, { x: segs[i][1][0], y: segs[i][1][1] }];
    let curEnd = segs[i][1];

    while (true) {
      const cands = adj.get(keyOf(curEnd));
      if (!cands) break;
      let nextIdx = -1;
      for (const ci of cands) {
        if (!used[ci]) { nextIdx = ci; break; }
      }
      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      curEnd = segs[nextIdx][1];
      pts.push({ x: curEnd[0], y: curEnd[1] });
      if (Math.hypot(curEnd[0] - pts[0].x, curEnd[1] - pts[0].y) < 0.6 && pts.length > 3) {
        pts.pop();
        break;
      }
    }
    if (pts.length >= 6) loops.push(pts);
  }
  return loops;
}

/**
 * Universal vector text builder supporting:
 * - Hershey single-line font (works in Node.js + Browser)
 * - Rich TrueType/OpenType/System/Custom .TTF/.OTF fonts (traced cleanly to closed vector outlines)
 * - Letter spacing (mm) and Curved Arc Text (arcDeg)
 */
export function buildRichVectorText(text, {
  fontId = 'hershey',
  fontSize = 20,
  letterSpacing = 1.2,
  arcDeg = 0,
} = {}) {
  const safeText = String(text || 'Atelier');
  const hMm = Math.max(3, Number(fontSize) || 20);
  const spacingMm = Number(letterSpacing) || 0;
  const arc = Number(arcDeg) || 0;

  const fontMeta = getAllFonts().find(f => f.id === fontId) || EMBROIDERY_FONTS[0];

  // Fallback to Hershey if requested OR running headless (Node.js verification)
  if (fontMeta.isSingleLine || typeof document === 'undefined') {
    const base = buildVectorText(safeText, hMm, Math.max(0.2, 1.2 + spacingMm * 0.4));
    const subpaths = arc ? warpSubpathsToArc(base.subpaths, base.width, arc) : base.subpaths;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const sp of subpaths) {
      for (const p of sp.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
    return {
      subpaths,
      width: isFinite(minX) ? Math.max(1, maxX - minX) : base.width,
      height: isFinite(minY) ? Math.max(1, maxY - minY) : base.height,
    };
  }

  const cacheKey = `${safeText}|${fontMeta.id}|${hMm.toFixed(1)}|${spacingMm.toFixed(2)}|${arc.toFixed(1)}`;
  if (textTraceCache.has(cacheKey)) return textTraceCache.get(cacheKey);

  // Render high-res glyph bitmap on offscreen canvas and extract clean closed contours
  const pxPerMm = Math.max(2.5, Math.min(6.0, 96 / Math.max(8, hMm)));
  const fontPx = Math.round(hMm * 1.25 * pxPerMm);
  const cssFont = fontMeta.css.replace('100px', `${fontPx}px`);
  const spacingPx = spacingMm * pxPerMm;

  const measCanvas = document.createElement('canvas');
  const mctx = measCanvas.getContext('2d');
  mctx.font = cssFont;

  const chars = Array.from(safeText);
  let totalWpx = 0;
  const charWidths = chars.map(ch => {
    const w = mctx.measureText(ch).width;
    totalWpx += w;
    return w;
  });
  totalWpx += Math.max(0, chars.length - 1) * spacingPx;

  const pad = Math.ceil(fontPx * 0.45);
  const cw = Math.min(1800, Math.max(32, Math.ceil(totalWpx + pad * 2)));
  const ch = Math.min(600, Math.max(32, Math.ceil(fontPx * 1.8 + pad)));
  const scaleDown = Math.min(1, 1750 / Math.max(1, totalWpx + pad * 2));

  const off = document.createElement('canvas');
  off.width = cw;
  off.height = ch;
  const ctx = off.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, cw, ch);
  ctx.save();
  ctx.scale(scaleDown, scaleDown);
  ctx.font = cssFont;
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';

  let cursor = pad;
  const baselineY = ch / (2 * scaleDown);
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], cursor, baselineY);
    cursor += charWidths[i] + spacingPx;
  }
  ctx.restore();

  const img = ctx.getImageData(0, 0, cw, ch).data;
  const mask = new Uint8Array(cw * ch);
  for (let i = 0; i < mask.length; i++) {
    mask[i] = img[i * 4 + 3] >= 120 ? 1 : 0;
  }

  const rawLoops = traceBinaryMaskContours(mask, cw, ch);
  const mmPerPx = 1 / (pxPerMm * scaleDown);

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const simplified = [];
  for (const loop of rawLoops) {
    const ptsMm = loop.map(p => ({ x: p.x * mmPerPx, y: -p.y * mmPerPx }));
    const simp = simplifyDP(ptsMm, Math.max(0.12, hMm * 0.008));
    if (simp.length < 3) continue;
    for (const p of simp) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    simplified.push({ closed: true, points: simp });
  }

  if (!simplified.length || !isFinite(minX)) {
    const fb = buildVectorText(safeText, hMm);
    return fb;
  }

  // Normalize centered at (0,0) and scale to exact target height hMm
  const rawW = Math.max(1, maxX - minX);
  const rawH = Math.max(1, maxY - minY);
  const normScale = hMm / rawH;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  let subpaths = simplified.map(sp => ({
    closed: true,
    points: sp.points.map(p => ({ x: (p.x - cx) * normScale, y: (p.y - cy) * normScale })),
  }));
  let outW = rawW * normScale;
  let outH = hMm;

  if (arc) {
    subpaths = warpSubpathsToArc(subpaths, outW, arc);
    let aMinX = Infinity, aMaxX = -Infinity, aMinY = Infinity, aMaxY = -Infinity;
    for (const sp of subpaths) {
      for (const p of sp.points) {
        if (p.x < aMinX) aMinX = p.x;
        if (p.x > aMaxX) aMaxX = p.x;
        if (p.y < aMinY) aMinY = p.y;
        if (p.y > aMaxY) aMaxY = p.y;
      }
    }
    if (isFinite(aMinX)) {
      outW = Math.max(1, aMaxX - aMinX);
      outH = Math.max(1, aMaxY - aMinY);
    }
  }

  const result = { subpaths, width: outW, height: outH };
  if (textTraceCache.size > 40) textTraceCache.clear();
  textTraceCache.set(cacheKey, result);
  return result;
}
