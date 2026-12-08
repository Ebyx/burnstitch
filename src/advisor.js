// Smart Quality & Safety Advisor for LaserBrodery (Elna eXpressive 830L & Mecpow X5 Pro 30W/33W)
// Analyzes live design + layer parameters, warns about undesirable outcomes, and offers 1-click ideal fixes.

import { getCombinedBounds, getObjectBounds } from './geometry.js';
import { ELNA_830L_HOOPS, generateEmbroideryPlan, resolveObjectEmb } from './embroidery.js';
import { getAllFonts } from './font.js';
import { getLang } from './i18n.js';

const RO_DIACRITICS_RE = /[ĂÂÎȘȚŞŢăâîșțşţ]/;

/**
 * Computes ideal embroidery parameters for a given text height (mm) so small text never knots
 * or breaks needles and large text stays crisp and dense.
 */
export function computeIdealTextEmbroideryParams(heightMm, fontId = 'script') {
  const h = Math.max(3, Number(heightMm) || 20);
  if (h < 7 || fontId === 'hershey') {
    return {
      stitchType: 'running',
      fillType: 'none',
      strokeType: 'running',
      strokeWidth: 1.2,
      stitchLength: Math.max(1.2, Math.min(2.2, Number((h * 0.22).toFixed(1)))),
      density: 0.45,
      satinWidth: 1.4,
      underlay: false,
      pullComp: 0.1,
    };
  }
  if (h < 12) {
    const sw = Number(Math.max(1.4, Math.min(2.2, h * 0.18)).toFixed(1));
    return {
      stitchType: 'satin',
      fillType: 'none',
      strokeType: 'satin',
      strokeWidth: sw,
      stitchLength: 1.8,
      density: 0.48,
      satinWidth: sw,
      underlay: false,
      pullComp: 0.15,
    };
  }
  if (h <= 38) {
    const sw = Number(Math.max(2.2, Math.min(4.5, h * 0.14)).toFixed(1));
    return {
      stitchType: 'satin',
      fillType: 'none',
      strokeType: 'satin',
      strokeWidth: sw,
      stitchLength: 2.4,
      density: 0.42,
      satinWidth: sw,
      underlay: true,
      pullComp: 0.25,
    };
  }
  // Very large letters (> 38mm): Tatami fill prevents long snagging satin loops!
  return {
    stitchType: 'tatami',
    fillType: 'tatami',
    strokeType: 'none',
    strokeWidth: 4.5,
    stitchLength: 3.5,
    density: 0.42,
    satinWidth: 4.5,
    underlay: true,
    pullComp: 0.3,
  };
}

/**
 * Runs real-time quality & safety checks for Embroidery Mode (Elna eXpressive 830L).
 * Returns Array<{ id, severity: 'error'|'warn'|'tip', title, detail, fixLabel?, applyFix(store) }>
 */
export function analyzeEmbroideryQuality(state) {
  const isEn = getLang() === 'en';
  const issues = [];
  const { objects, layers, embroidery, machine } = state;

  const activeObjs = objects.filter(o => {
    const l = layers[o.layerId];
    return l && !l.isTool && l.output && l.show && o.type !== 'image';
  });
  if (!activeObjs.length) return issues;

  const hoop = ELNA_830L_HOOPS.find(h => h.id === embroidery.hoopId) || ELNA_830L_HOOPS[1];
  const bounds = getCombinedBounds(activeObjs);
  const allFonts = getAllFonts();

  // 1. Check Hoop Fit
  const hCx = machine.bedWidth / 2;
  const hCy = machine.bedHeight / 2;
  const exceedsSize = bounds.width > hoop.width + 0.5 || bounds.height > hoop.height + 0.5;
  const outsideHoopPos = !exceedsSize && (
    bounds.minX < hCx - hoop.width / 2 - 0.5 || bounds.maxX > hCx + hoop.width / 2 + 0.5 ||
    bounds.minY < hCy - hoop.height / 2 - 0.5 || bounds.maxY > hCy + hoop.height / 2 + 0.5
  );

  if (exceedsSize) {
    const biggerHoop = ELNA_830L_HOOPS
      .slice()
      .sort((a, b) => (a.width * a.height) - (b.width * b.height))
      .find(h => bounds.width <= h.width + 0.5 && bounds.height <= h.height + 0.5);

    if (biggerHoop) {
      issues.push({
        id: 'hoop-switch',
        severity: 'error',
        title: isEn ? `Design exceeds ${hoop.id} (${hoop.width}×${hoop.height}mm)` : `Modelul depaseste ghergheful ${hoop.id}`,
        detail: isEn
          ? `Size is ${bounds.width.toFixed(0)}×${bounds.height.toFixed(0)}mm. Switch to ${biggerHoop.id} (${biggerHoop.width}×${biggerHoop.height}mm).`
          : `Dimensiunea este ${bounds.width.toFixed(0)}×${bounds.height.toFixed(0)}mm. Incape in ghergheful ${biggerHoop.id} (${biggerHoop.width}×${biggerHoop.height}mm).`,
        fixLabel: isEn ? `Use ${biggerHoop.id}` : `Treci la ${biggerHoop.id}`,
        applyFix: (st) => {
          st.state.embroidery.hoopId = biggerHoop.id;
        },
      });
    } else {
      issues.push({
        id: 'hoop-scale',
        severity: 'error',
        title: isEn ? `Design exceeds ${hoop.id} hoop limits` : `Modelul depaseste limita gherghefului ${hoop.id}`,
        detail: isEn
          ? `Design (${bounds.width.toFixed(0)}×${bounds.height.toFixed(0)}mm) is larger than ${hoop.width}×${hoop.height}mm. Elna 830L will reject it.`
          : `Modelul (${bounds.width.toFixed(0)}×${bounds.height.toFixed(0)}mm) e mai mare decat ${hoop.width}×${hoop.height}mm si Elna 830L il va respinge.`,
        fixLabel: isEn ? 'Fit in Hoop (94%)' : 'Scaleaza in Gherghef',
        applyFix: (st) => {
          st.pushHistory();
          const scale = Math.min((hoop.width * 0.94) / bounds.width, (hoop.height * 0.94) / bounds.height);
          for (const o of activeObjs) {
            o.w *= scale;
            o.h *= scale;
            o.cx = hCx + (o.cx - bounds.cx) * scale;
            o.cy = hCy + (o.cy - bounds.cy) * scale;
            if (o.type === 'text' && o.fontSize) o.fontSize = Math.max(4, Math.round(o.fontSize * scale));
          }
        },
      });
    }
  } else if (outsideHoopPos) {
    issues.push({
      id: 'hoop-center',
      severity: 'warn',
      title: isEn ? 'Design is off-center from hoop' : 'Modelul iese din marginea gherghefului',
      detail: isEn ? 'Center the design inside the hoop area.' : 'Dimensiunea incape, dar trebuie centrat in gherghef.',
      fixLabel: isEn ? 'Center in Hoop' : 'Centreaza',
      applyFix: (st) => {
        st.pushHistory();
        const dx = hCx - bounds.cx, dy = hCy - bounds.cy;
        for (const o of activeObjs) { o.cx += dx; o.cy += dy; }
      },
    });
  }

  // Helper to apply a fix cleanly on the specific object (without altering unrelated objects on same layer!)
  const patchObjEmb = (st, obj, layer, patch) => {
    st.pushHistory();
    const cur = resolveObjectEmb(obj, layer);
    obj.emb = { ...cur, ...patch };
    if (patch.strokeWidth !== undefined) obj.emb.satinWidth = patch.strokeWidth;
    if (patch.satinWidth !== undefined && patch.strokeWidth === undefined) obj.emb.strokeWidth = patch.satinWidth;
  };

  // 2. Check Per-Object Text Sizing, Diacritics & Stitch Quality
  for (const obj of activeObjs) {
    const layer = layers[obj.layerId];
    if (!layer || layer.isTool) continue;
    const emb = resolveObjectEmb(obj, layer);
    const label = obj.name || `${obj.layerId}`;

    if (obj.type === 'text') {
      const fontMeta = allFonts.find(f => f.id === (obj.fontId || 'hershey'));

      // Diacritics mismatch check
      if (RO_DIACRITICS_RE.test(obj.text || '') && fontMeta && !fontMeta.diacritics && !fontMeta.isCustom) {
        issues.push({
          id: `ro-font-${obj.id}`,
          severity: 'warn',
          title: isEn ? `Font "${fontMeta.name}" lacks RO diacritics` : `Fontul „${fontMeta.name}” nu are diacritice RO`,
          detail: isEn
            ? 'Romanian letters (Ă Â Î Ș Ț) may render unevenly.'
            : 'Literele Ă Â Î Ș Ț pot arata diferit fata de restul cuvantului.',
          fixLabel: isEn ? 'Use RO Font' : 'Schimba pe Font RO',
          applyFix: (st) => {
            st.pushHistory();
            obj.fontId = 'script';
          },
        });
      }

      // Micro-text check (< 7mm)
      const isHeavyText = emb.fillType !== 'none' || emb.strokeType === 'satin' || emb.strokeType === 'triple';
      if (obj.h < 7 && isHeavyText) {
        const ideal = computeIdealTextEmbroideryParams(obj.h, obj.fontId);
        issues.push({
          id: `micro-text-${obj.id}`,
          severity: 'error',
          title: isEn ? `Text "${obj.text}" is very small (${obj.h.toFixed(1)}mm)` : `Textul „${obj.text}” e foarte mic (${obj.h.toFixed(1)}mm)`,
          detail: isEn
            ? 'Under 7mm, Satin/Tatami causes thread knots & needle breaks. Use Running stitch or increase height ≥ 9mm.'
            : 'Sub 7mm, Satin/Tatami face ghem de ata si poate rupe acul! Recomandat: cusatura Running (pas 1.5mm) fara Underlay.',
          fixLabel: isEn ? 'Apply Ideal Params' : 'Aplica Parametri Ideali',
          applyFix: (st) => patchObjEmb(st, obj, layer, ideal),
        });
      } else if (obj.h >= 7 && obj.h < 12 && (emb.strokeType === 'satin' || emb.fillType === 'tatami') && (emb.underlay !== false || emb.density < 0.46 || emb.strokeWidth > 2.3)) {
        const ideal = computeIdealTextEmbroideryParams(obj.h, obj.fontId);
        issues.push({
          id: `small-text-${obj.id}`,
          severity: 'warn',
          title: isEn ? `Small text (${obj.h.toFixed(0)}mm) needs lighter stitches` : `Text mic (${obj.h.toFixed(0)}mm) — risc de aglomerare ata`,
          detail: isEn
            ? `Recommended: Satin ${ideal.strokeWidth}mm, spacing ${ideal.density}mm, step ${ideal.stitchLength}mm, Underlay OFF.`
            : `Recomandat: Satin ${ideal.strokeWidth}mm, densitate ${ideal.density}mm, pas ${ideal.stitchLength}mm, fara Underlay.`,
          fixLabel: isEn ? 'Optimize Text' : 'Optimizeaza Textul',
          applyFix: (st) => patchObjEmb(st, obj, layer, ideal),
        });
      }
    }

    // Object has neither fill nor stroke enabled!
    if (emb.fillType === 'none' && emb.strokeType === 'none') {
      issues.push({
        id: `empty-emb-${obj.id}`,
        severity: 'tip',
        title: isEn ? `"${label}" has no fill or stroke` : `„${label}” nu are nici interior, nici contur`,
        detail: isEn ? 'This object will produce 0 stitches.' : 'Obiectul nu va genera impunsaturi la export.',
        fixLabel: isEn ? 'Enable Running' : 'Activeaza Running',
        applyFix: (st) => patchObjEmb(st, obj, layer, { strokeType: 'running', stitchType: 'running' }),
      });
    }

    // Satin stroke too wide (> 7.5mm) -> snagging risk!
    if ((emb.strokeType === 'satin' || emb.fillType === 'applique') && emb.strokeWidth > 7.5) {
      issues.push({
        id: `satin-wide-${obj.id}`,
        severity: 'warn',
        title: isEn ? `${label}: Satin width ${emb.strokeWidth}mm is too wide` : `${label}: Cordon Satin prea lat (${emb.strokeWidth}mm)`,
        detail: isEn
          ? 'Satin stitches wider than 7mm snag easily on clothes. Limit to 5.5mm or use Tatami.'
          : 'Peste 7mm firele sunt prea lungi si se agata la purtare. Limiteaza la 5.5mm.',
        fixLabel: isEn ? 'Set 5.5mm' : 'Seteaza 5.5mm',
        applyFix: (st) => patchObjEmb(st, obj, layer, { strokeWidth: 5.5, satinWidth: 5.5 }),
      });
    }

    const usesDensity = emb.fillType === 'tatami' || emb.fillType === 'applique' || emb.strokeType === 'satin';
    if (usesDensity && emb.density < 0.32) {
      issues.push({
        id: `dens-tight-${obj.id}`,
        severity: 'error',
        title: isEn ? `${label}: Density ${emb.density}mm is too dense` : `${label}: Densitate prea mare (${emb.density}mm)`,
        detail: isEn
          ? 'Risk of bulletproof stiffness, puckering, or needle breakage. Ideal: 0.40–0.45mm.'
          : 'Risc de rupere a acului, gaurire sau incretire a materialului! Ideal: 0.42mm.',
        fixLabel: isEn ? 'Set 0.42mm' : 'Seteaza 0.42mm',
        applyFix: (st) => patchObjEmb(st, obj, layer, { density: 0.42 }),
      });
    } else if (usesDensity && emb.density > 0.65) {
      issues.push({
        id: `dens-loose-${obj.id}`,
        severity: 'tip',
        title: isEn ? `${label}: Sparse stitch spacing (${emb.density}mm)` : `${label}: Densitate rara (${emb.density}mm)`,
        detail: isEn
          ? 'Fabric may show through between threads. Ideal full coverage: 0.42mm.'
          : 'Se va vedea materialul printre fire. Pentru acoperire plina foloseste 0.42mm.',
        fixLabel: isEn ? 'Set 0.42mm' : 'Seteaza 0.42mm',
        applyFix: (st) => patchObjEmb(st, obj, layer, { density: 0.42 }),
      });
    }

    const usesStep = emb.strokeType === 'running' || emb.strokeType === 'triple';
    if (usesStep && emb.stitchLength < 1.1) {
      issues.push({
        id: `len-short-${obj.id}`,
        severity: 'warn',
        title: isEn ? `${label}: Stitch length ${emb.stitchLength}mm too short` : `${label}: Pas ac prea mic (${emb.stitchLength}mm)`,
        detail: isEn ? 'Can cause birdnesting under needle plate. Ideal: 2.2–2.8mm.' : 'Risc de incalcire a atei sub placa. Ideal: 2.4mm.',
        fixLabel: isEn ? 'Set 2.4mm' : 'Seteaza 2.4mm',
        applyFix: (st) => patchObjEmb(st, obj, layer, { stitchLength: 2.4 }),
      });
    } else if (usesStep && emb.stitchLength > 6.0) {
      issues.push({
        id: `len-long-${obj.id}`,
        severity: 'warn',
        title: isEn ? `${label}: Stitch length ${emb.stitchLength}mm too long` : `${label}: Pas ac prea lung (${emb.stitchLength}mm)`,
        detail: isEn ? 'Long loose loops snag easily. Ideal: 2.5–3.5mm.' : 'Firele lungi se agata usor. Ideal: 3.0mm.',
        fixLabel: isEn ? 'Set 3.0mm' : 'Seteaza 3.0mm',
        applyFix: (st) => patchObjEmb(st, obj, layer, { stitchLength: 3.0 }),
      });
    }

    if (emb.fillType === 'tatami' && (!emb.underlay || emb.pullComp < 0.1)) {
      const ob = getObjectBounds(obj);
      if (ob && (ob.width > 22 || ob.height > 22)) {
        issues.push({
          id: `tatami-ul-${obj.id}`,
          severity: 'tip',
          title: isEn ? `${label}: Large Tatami without stabilization` : `${label}: Tatami mare fara Underlay / Pull Comp`,
          detail: isEn
            ? 'Enable Underlay + 0.25mm Pull Comp to prevent fabric puckering and gaps.'
            : 'Activeaza Underlay + Pull Comp 0.25mm ca sa nu se stranga materialul.',
          fixLabel: isEn ? 'Stabilize' : 'Activeaza',
          applyFix: (st) => patchObjEmb(st, obj, layer, { underlay: true, pullComp: 0.25 }),
        });
      }
    }
  }

  return issues;
}

/**
 * Runs real-time quality & safety checks for Laser Mode (Mecpow X5 Pro 30W/33W).
 */
export function analyzeLaserQuality(state) {
  const isEn = getLang() === 'en';
  const issues = [];
  const { objects, layers, machine } = state;

  const activeObjs = objects.filter(o => {
    const l = layers[o.layerId];
    return l && !l.isTool && l.output && l.show;
  });
  if (!activeObjs.length) return issues;

  // 1. Out of bed bounds check
  const bounds = getCombinedBounds(activeObjs);
  if (bounds.minX < -0.5 || bounds.minY < -0.5 || bounds.maxX > machine.bedWidth + 0.5 || bounds.maxY > machine.bedHeight + 0.5) {
    issues.push({
      id: 'laser-oob',
      severity: 'error',
      title: isEn ? 'Design extends outside laser bed' : 'Modelul iese in afara mesei laser',
      detail: isEn
        ? `Bed is ${machine.bedWidth}×${machine.bedHeight}mm. Out-of-bounds moves trigger GRBL Alarm:2.`
        : `Masa este ${machine.bedWidth}×${machine.bedHeight}mm. Va declansa alarma Soft Limit GRBL.`,
      fixLabel: isEn ? 'Center on Bed' : 'Centreaza pe masa',
      applyFix: (st) => {
        st.pushHistory();
        const dx = machine.bedWidth / 2 - bounds.cx;
        const dy = machine.bedHeight / 2 - bounds.cy;
        for (const o of activeObjs) { o.cx += dx; o.cy += dy; }
      },
    });
  }

  const usedLayers = Object.values(layers)
    .filter(l => !l.isTool && l.output && l.show && activeObjs.some(o => o.layerId === l.id))
    .sort((a, b) => a.order - b.order);

  // 2. Cut-Before-Engrave ordering warning
  let seenHeavyCut = false;
  for (const l of usedLayers) {
    const isHeavyCut = l.mode === 'line' && l.maxPower >= 60 && l.speed <= 1500;
    const isEngrave = l.mode === 'fill' || l.mode === 'image';
    if (isHeavyCut) seenHeavyCut = true;
    if (isEngrave && seenHeavyCut) {
      issues.push({
        id: 'laser-order',
        severity: 'warn',
        title: isEn ? 'Cut layer runs BEFORE Engrave/Fill' : 'Taierea ruleaza INAINTEA gravarii',
        detail: isEn
          ? 'Cut pieces can drop or shift before engraving finishes.'
          : 'Piesa taiata se poate misca inainte sa se termine gravarea.',
        fixLabel: isEn ? 'Fix Cut Order' : 'Reordoneaza (Gravare → Taiere)',
        applyFix: (st) => {
          st.pushHistory();
          const sorted = [...usedLayers].sort((a, b) => {
            const rank = (x) => (x.mode === 'image' ? 0 : x.mode === 'fill' ? 1 : (x.maxPower >= 60 && x.speed <= 1500 ? 3 : 2));
            return rank(a) - rank(b);
          });
          sorted.forEach((lay, i) => { lay.order = i; });
        },
      });
      break;
    }
  }

  // 3. Per-layer Mecpow 30W/33W parameter warnings
  for (const l of usedLayers) {
    if (l.mode === 'line' && l.maxPower >= 85 && l.speed < 250 && !l.airAssist) {
      issues.push({
        id: `laser-air-${l.id}`,
        severity: 'warn',
        title: isEn ? `${l.id}: High power (${l.maxPower}%) without Air Assist` : `${l.id}: Putere mare (${l.maxPower}%) fara Air Assist`,
        detail: isEn
          ? 'On Mecpow 30W, slow high-power cuts risk scorching/flare-ups without Air Assist.'
          : 'Pe Mecpow 30W, taierea lenta la putere mare fara Air Assist arde marginile.',
        fixLabel: isEn ? 'Enable Air Assist' : 'Activeaza Air Assist',
        applyFix: (st) => { st.pushHistory(); l.airAssist = true; },
      });
    }
    if ((l.mode === 'fill' || l.mode === 'fill+line') && l.speed >= 2500 && (l.overscan || 0) < 1.5) {
      issues.push({
        id: `laser-overscan-${l.id}`,
        severity: 'tip',
        title: isEn ? `${l.id}: Fast Fill without Overscan` : `${l.id}: Gravare rapida fara Overscan`,
        detail: isEn
          ? 'Add 3mm Overscan to prevent darkened edges during laser deceleration.'
          : 'Adauga 3mm Overscan ca sa eviti marginile arse la franarea capului.',
        fixLabel: isEn ? 'Set 3.0mm' : 'Seteaza 3.0mm',
        applyFix: (st) => { st.pushHistory(); l.overscan = 3.0; },
      });
    }
    if ((l.mode === 'fill' || l.mode === 'fill+line') && (l.lineInterval || 0.12) < 0.06) {
      issues.push({
        id: `laser-interval-${l.id}`,
        severity: 'warn',
        title: isEn ? `${l.id}: Line interval ${l.lineInterval}mm too fine` : `${l.id}: Interval linii prea fin (${l.lineInterval}mm)`,
        detail: isEn
          ? '30W diode spot is ~0.08–0.10mm; finer spacing over-burns wood/leather.'
          : 'Spotul diodei de 30W este ~0.08–0.10mm; sub 0.06mm arde excesiv.',
        fixLabel: isEn ? 'Set 0.10mm' : 'Seteaza 0.10mm',
        applyFix: (st) => { st.pushHistory(); l.lineInterval = 0.10; },
      });
    }
  }

  return issues;
}

export function runQualityAdvisor(state) {
  return state.appMode === 'embroidery'
    ? analyzeEmbroideryQuality(state)
    : analyzeLaserQuality(state);
}
