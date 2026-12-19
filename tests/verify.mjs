// Automated verification suite for LaserBurn Studio core CAD/CAM engines
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createInitialState,
  MATERIAL_PRESETS,
  getEffectiveMaterials,
  saveMaterialOverride,
  resetMaterialOverride,
  deleteCustomMaterial,
  store,
} from '../src/state.js';
import { setLang, t, getMaterialDisplay } from '../src/i18n.js';
import { ELNA_830L_HOOPS, generateEmbroideryPlan, encodeJEF, decodeJEF, encodeDST, resolveObjectEmb } from '../src/embroidery.js';
import { runQualityAdvisor, computeIdealTextEmbroideryParams } from '../src/advisor.js';
import { buildVectorText, buildRichVectorText, getAllFonts } from '../src/font.js';
import {
  getWorldPolylines,
  getObjectBounds,
  offsetPolyline,
  generateFillHatch,
  optimizePathOrder,
  convexHull,
  createPathObjectFromWorldSubpaths,
  convertObjectToEditablePath,
  smoothPolylineChaikin,
  testMarqueeSelection,
  findNearestSnapPoint,
  findSnapAlongRay,
  inspectGeometryAtPoint,
  booleanPolygons,
  autoJoinPolylines,
  polygonSignedArea,
} from '../src/geometry.js';
import { importDXF, importGcode, importLightBurn, importInkscapeSVG, exportInkscapeSVG } from '../src/importers.js';
import { generateGcode, generateFrameGcode } from '../src/cam.js';
import { parseGcodeToSegments, buildResumeGcodeFromSegment, PreviewSimulator } from '../src/preview.js';
import { buildPatternTiles, computePrintCutAlignment } from '../src/printcut.js';
import { computeHomography, applyHomography } from '../src/camera.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

console.log('1. Verificare font vectorial (inclusiv diacritice romanesti)...');
const txt = buildVectorText('LASERBURN ĂÂÎȘȚăâîșț', 20);
assert.ok(txt.subpaths.length > 15, 'Text should generate vector strokes');
assert.ok(txt.width > 50 && txt.height >= 18, `Unexpected text dimensions: ${txt.width}x${txt.height}`);

console.log('2. Verificare Offset poligon (kerf / contur)...');
const sq = {
  closed: true,
  points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }],
};
const expanded = offsetPolyline(sq, 2);
const expXs = expanded.points.map(p => p.x);
const expYs = expanded.points.map(p => p.y);
assert.ok(Math.abs((Math.max(...expXs) - Math.min(...expXs)) - 24) < 0.05, 'Expanded square width should be 24mm');
assert.ok(Math.abs((Math.max(...expYs) - Math.min(...expYs)) - 24) < 0.05, 'Expanded square height should be 24mm');

console.log('3. Verificare Scanline Fill cu gol interior (even-odd)...');
const hole = {
  closed: true,
  points: [{ x: 6, y: 6 }, { x: 14, y: 6 }, { x: 14, y: 14 }, { x: 6, y: 14 }],
};
const hatch = generateFillHatch([sq, hole], { lineInterval: 1.0, scanAngle: 0, bidirectional: true, overscan: 2 });
assert.ok(hatch.length > 20, `Expected >20 hatch segments, got ${hatch.length}`);
// Check that scanline around y=10 splits into 2 segments swept in ONE continuous horizontal pass (overscan ONLY at outer row start & end!)
const midSegs = hatch.filter(s => Math.abs(s.a.y - 10.5) < 0.6);
assert.equal(midSegs.length, 2, 'Scanline passing through inner hole must split into 2 segments');
assert.ok(midSegs[0].leadIn && !midSegs[0].leadOut, 'Row start segment must have leadIn only (no mid-row overscan)');
assert.ok(midSegs[1].continuous && !midSegs[1].leadIn && midSegs[1].leadOut, 'Row continuation segment must glide continuously across gap with leadOut at row end');

console.log('4. Verificare optimizare ordine taiere (Cut Inner First)...');
const ordered = optimizePathOrder([sq, hole], { cutInnerFirst: true, optimizeTravel: true });
assert.equal(ordered[0].points[0].x >= 6 && ordered[0].points[0].x <= 14, true, 'Inner hole must be cut BEFORE outer square');

console.log('5. Verificare importer DXF (LINE, LWPOLYLINE cu bulge, CIRCLE, SPLINE)...');
const sampleDxf = [
  '0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC',
  '0','SECTION','2','ENTITIES',
  '0','LINE','8','CUT','62','1','10','0','20','0','11','100','21','0',
  '0','LWPOLYLINE','8','CUT','62','5','70','1',
    '10','10','20','10','42','0',
    '10','50','20','10','42','0.5',
    '10','50','20','40','42','0',
    '10','10','20','40','42','0',
  '0','CIRCLE','8','HOLE','62','3','10','30','20','25','40','8',
  '0','SPLINE','8','CURVE','62','7','70','0','71','3',
    '40','0','40','0','40','0','40','0','40','1','40','1','40','1','40','1',
    '10','0','20','0','10','20','20','40','10','60','20','40','10','80','20','0',
  '0','ENDSEC','0','EOF'
].join('\n');
const dxfObjs = importDXF(sampleDxf, { bedWidth: 400, bedHeight: 400, fileName: 'test_tipar' });
assert.ok(dxfObjs.length >= 3, `Expected >=3 color layers from DXF, got ${dxfObjs.length}`);

console.log('6. Verificare generator CAM G-code & Simulator parser...');
const state = createInitialState();
state.objects.push(
  { id: 'r1', type: 'rect', name: 'Outer', layerId: 'C02', cx: 100, cy: 100, w: 60, h: 40, rx: 4, rotation: 0 },
  { id: 'c1', type: 'ellipse', name: 'FillCircle', layerId: 'C03', cx: 100, cy: 100, w: 16, h: 16, rotation: 0 },
  { id: 't1', type: 'text', name: 'Txt', layerId: 'C00', text: 'TEST', fontSize: 10, cx: 100, cy: 100, w: 30, h: 10, rotation: 0 },
);
state.layers.C03.order = 0;
state.layers.C00.order = 1;
state.layers.C02.order = 2;

const cam = generateGcode(state);
assert.ok(cam.gcode.includes('G21'), 'G-code must set metric G21');
assert.ok(cam.gcode.includes('M4 S0'), 'G-code must use M4 dynamic laser mode');
assert.ok(cam.gcode.includes('M5'), 'G-code must turn off laser with M5');
assert.ok(cam.stats.cutDistMm > 200, `Expected >200mm cut distance, got ${cam.stats.cutDistMm}`);
assert.ok(cam.stats.estimatedSec > 5, 'Estimated time should be positive');

const parsed = parseGcodeToSegments(cam.gcode, state.machine.sMax);
const burnSegs = parsed.segments.filter(s => !s.rapid);
assert.ok(burnSegs.length > 50, `Expected >50 parsed burn segments, got ${burnSegs.length}`);

assert.equal(state.job.startFrom, 'current', 'Default startFrom should be current (bottom-left of design)');
assert.equal(state.job.jobOrigin, 'bl', 'Default jobOrigin should be bottom-left (bl)');
state.machine.framePower = 3.0;
state.machine.frameFire = true;
const frameBox = generateFrameGcode(state, { hull: false });
const frameHull = generateFrameGcode(state, { hull: true });
assert.ok(frameBox.length >= 7 && frameHull.length >= 7, 'Framing G-code should be generated');
assert.ok(frameBox.includes('M3 S30'), 'Frame with 3% power (sMax=1000) must fire M3 S30');
assert.equal(frameBox[frameBox.length - 1], 'G90', 'Relative framing must always restore G90 mode');
state.machine.frameFire = false;
const frameNoFire = generateFrameGcode(state, { hull: false });
assert.ok(!frameNoFire.some(c => c.startsWith('M3')), 'Frame with beam OFF must not emit M3');
state.machine.frameFire = true;

// Single selected concave L-shape object: Frame (Contur) must trace its EXACT 6-vertex concave path (keeping full job origin!)
const lShape = createPathObjectFromWorldSubpaths([{
  closed: true,
  points: [{ x: 100, y: 50 }, { x: 140, y: 50 }, { x: 140, y: 70 }, { x: 120, y: 70 }, { x: 120, y: 100 }, { x: 100, y: 100 }],
}], { id: 'l_concave', name: 'L-Shape', layerId: 'C02' });
state.objects.push(lShape);
state.editor.selectedIds = ['l_concave'];
const frameSingleContour = generateFrameGcode(state, { hull: true });
const singleBurnMoves = frameSingleContour.filter(c => c.startsWith('G1 X'));
assert.equal(singleBurnMoves.length, 6, `Single selected L-shape contour frame must trace all 6 concave edges, got ${singleBurnMoves.length}`);
assert.equal(frameSingleContour[frameSingleContour.length - 1], 'G90');
state.editor.selectedIds = [];
state.objects.pop();

console.log('7. Verificare profil Mecpow X5 Pro 30W & Piele naturala/sintetica PU...');
assert.equal(state.machine.bedWidth, 600);
assert.equal(state.machine.bedHeight, 600);
assert.equal(state.machine.airAssistCmd, 'M7', 'Mecpow X5 Pro should default to M7 Air Assist');
assert.equal(state.layers.C02.airAssist, true, 'Line/Cut layer (C02) should default to Air Assist ON');
assert.equal(state.layers.C03.airAssist, false, 'Fill layer (C03) should default to Air Assist OFF');
const gcM7 = generateGcode(state).gcode;
assert.ok(gcM7.includes('\nM7\n'), 'G-code must emit M7 when airAssistCmd is M7');
state.machine.airAssistCmd = 'M8';
const gcM8 = generateGcode(state).gcode;
assert.ok(gcM8.includes('\nM8\n'), 'G-code must emit M8 when airAssistCmd is switched to M8');
state.machine.airAssistCmd = 'M7';
assert.ok(MATERIAL_PRESETS.some(m => m.id.startsWith('nat-leather')), 'Natural leather presets missing');
assert.ok(MATERIAL_PRESETS.some(m => m.id.startsWith('pu-leather')), 'Synthetic PU leather presets missing');

console.log('8. Verificare Node Editor (conversie la traseu & netezire Chaikin)...');
const editable = convertObjectToEditablePath(state.objects[0]);
assert.equal(editable.type, 'path');
const origCount = editable.subpaths[0].points.length;
const smoothed = smoothPolylineChaikin(editable.subpaths[0], 1);
assert.equal(smoothed.points.length, origCount * 2, 'Chaikin smoothing should double closed polyline vertices');

console.log('9. Verificare Print & Cut (Segmentare tipar 1100mm + Aliniere 2 tinte)...');
const bigState = createInitialState();
bigState.objects.push({
  id: 'big1', type: 'rect', name: 'Tipar Mare', layerId: 'C02',
  cx: 550, cy: 200, w: 1100, h: 400, rx: 0, rotation: 0,
});
const tilePlan = buildPatternTiles(bigState.objects, bigState.layers, { tileWidth: 560, tileHeight: 560, addMarks: true });
assert.equal(tilePlan.cols, 2, '1100mm pattern should split into 2 columns');
assert.equal(tilePlan.tiles.length, 2, 'Should create 2 tiles');
assert.equal(tilePlan.tiles[0].marks.length, 2, 'Each tile should have 2 registration crosshairs');

// Test exact 2-point rigid alignment recovery (30 deg rotation + offset)
const d1 = { x: 0, y: 0 }, d2 = { x: 100, y: 0 };
const rad30 = (30 * Math.PI) / 180;
const m1 = { x: 25, y: -15 };
const m2 = { x: 25 + 100 * Math.cos(rad30), y: -15 + 100 * Math.sin(rad30) };
const align = computePrintCutAlignment(d1, d2, m1, m2);
assert.ok(Math.abs(align.angleDeg - 30) < 1e-4, `Expected 30 deg, got ${align.angleDeg}`);
const testMapped = align.transformPoint(50, 0);
assert.ok(Math.abs(testMapped.x - (25 + 50 * Math.cos(rad30))) < 1e-3);
assert.ok(Math.abs(testMapped.y - (-15 + 50 * Math.sin(rad30))) < 1e-3);
const alignedCam = generateGcode(state, { alignTransform: align });
assert.ok(alignedCam.gcode.includes('G1'), 'Aligned Print & Cut G-code should generate cleanly');

console.log('10. Verificare Calibrare Camera (Homografie 3x3 pe 4 colturi)...');
const srcQuad = [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 600 }, { x: 0, y: 600 }];
const dstQuad = [{ x: 120, y: 80 }, { x: 880, y: 110 }, { x: 940, y: 700 }, { x: 60, y: 680 }];
const H = computeHomography(srcQuad, dstQuad);
for (let i = 0; i < 4; i++) {
  const mapped = applyHomography(H, srcQuad[i].x, srcQuad[i].y);
  assert.ok(Math.hypot(mapped.x - dstQuad[i].x, mapped.y - dstQuad[i].y) < 1e-3, `Homography corner ${i} mismatch`);
}

console.log('11. Verificare selectie directionala LightBurn (Stanga->Dreapta vs Dreapta->Stanga)...');
const frameObj = { id: 'f1', type: 'rect', cx: 100, cy: 100, w: 100, h: 100, rx: 0, rotation: 0 }; // [50..150, 50..150]
// Left->Right (enclosing): partial overlap must NOT select, full enclosure MUST select
assert.equal(testMarqueeSelection(frameObj, { minX: 40, maxX: 90, minY: 40, maxY: 160 }, 'enclosing', false), false);
assert.equal(testMarqueeSelection(frameObj, { minX: 40, maxX: 160, minY: 40, maxY: 160 }, 'enclosing', false), true);
// Right->Left (crossing): touching edge MUST select, box strictly inside hollow interior (Line mode) must NOT select
assert.equal(testMarqueeSelection(frameObj, { minX: 40, maxX: 60, minY: 90, maxY: 110 }, 'crossing', false), true);
assert.equal(testMarqueeSelection(frameObj, { minX: 80, maxX: 120, minY: 80, maxY: 120 }, 'crossing', false), false);
// In Fill mode, crossing inside the filled area MUST select
assert.equal(testMarqueeSelection(frameObj, { minX: 80, maxX: 120, minY: 80, maxY: 120 }, 'crossing', true), true);

console.log('12. Verificare import G-code (G1 + arce G2/G3 + grupare straturi)...');
const sampleGcode = [
  'G21', 'G90', 'M4 S0',
  'G0 X10 Y10',
  'G1 X60 Y10 S800 F900',
  'G1 X60 Y50',
  'G1 X10 Y50',
  'G1 X10 Y10',
  'M5',
  'G0 X35 Y30',
  'M4 S200',
  'G2 X35 Y30 I10 J0 F4000',
  'M5',
].join('\n');
const gcImported = importGcode(sampleGcode, { bedWidth: 600, bedHeight: 600, sMax: 1000, fileName: 'test_gc' });
assert.equal(gcImported.objects.length, 2, 'Should separate 2 distinct (speed, power) G-code operations into 2 layers');
assert.equal(gcImported.layerHints[0].speed, 900);
assert.equal(gcImported.layerHints[0].maxPower, 80);
assert.equal(gcImported.layerHints[1].speed, 4000);
assert.equal(gcImported.layerHints[1].maxPower, 20);
const gcParsed = parseGcodeToSegments(sampleGcode, 1000, 8000);
assert.ok(gcParsed.segments.filter(s => !s.rapid).length > 30, 'G2 full circle arc should tessellate cleanly for Simulator');

console.log('13. Verificare import LightBurn (.lbrn2 XML: CutSettings, Group, Path Bezier, Rect, Ellipse, Text)...');
const sampleLbrn2 = `<?xml version="1.0" encoding="UTF-8"?>
<LightBurnProject AppVersion="1.6.00" FormatVersion="1">
  <CutSetting type="Cut">
    <index Value="2"/>
    <name Value="Taiere"/>
    <maxPower Value="85"/>
    <speed Value="15"/>
    <numPasses Value="2"/>
    <airAssist Value="1"/>
  </CutSetting>
  <CutSetting type="Scan">
    <index Value="3"/>
    <name Value="Gravare"/>
    <maxPower Value="20"/>
    <speed Value="70"/>
    <interval Value="0.1"/>
  </CutSetting>
  <Shape Type="Group" CutIndex="0">
    <XForm>1 0 0 1 50 50</XForm>
    <Children>
      <Shape Type="Rect" CutIndex="2" W="100" H="60" Cr="5">
        <XForm>1 0 0 1 0 0</XForm>
      </Shape>
      <Shape Type="Path" CutIndex="3">
        <XForm>1 0 0 1 0 0</XForm>
        <VertList>V0 0c0x0c0y0c1x10c1y0V30 0c0x20c0y0c1x30c1y10V30 30c0x30c0y20c1x20c1y30V0 30c0x10c0y30c1x0c1y20</VertList>
        <PrimList>B0 1B1 2B2 3B3 0</PrimList>
      </Shape>
      <Shape Type="Ellipse" CutIndex="3" Rx="12" Ry="12">
        <XForm>1 0 0 1 20 10</XForm>
      </Shape>
      <Shape Type="Text" CutIndex="0" Str="MECPOW" H="15">
        <XForm>1 0 0 1 0 0</XForm>
      </Shape>
    </Children>
  </Shape>
</LightBurnProject>`;
const lb = importLightBurn(sampleLbrn2, { bedWidth: 600, bedHeight: 600, fileName: 'proiect_test' });
assert.equal(lb.layerConfigs.length, 2, 'Should parse 2 CutSetting layers');
assert.equal(lb.layerConfigs[0].layerId, 'C02');
assert.equal(lb.layerConfigs[0].speed, 900, '15 mm/s must convert to 900 mm/min');
assert.equal(lb.layerConfigs[0].maxPower, 85);
assert.equal(lb.layerConfigs[1].mode, 'fill');
assert.equal(lb.objects.length, 3, 'Should import Rect + Bezier Path + Ellipse as 3 vector objects');
assert.equal(lb.textSpecs.length, 1, 'Should import Text shape');

console.log('14. Verificare stergere strat cu desene + traducere RO/EN (i18n)...');
store.state.objects = [
  { id: 'd1', type: 'rect', layerId: 'C02', cx: 50, cy: 50, w: 20, h: 20 },
  { id: 'd2', type: 'rect', layerId: 'C02', cx: 80, cy: 50, w: 20, h: 20 },
  { id: 'd3', type: 'rect', layerId: 'C03', cx: 120, cy: 50, w: 20, h: 20 },
];
const removedCount = store.deleteLayerObjects('C02');
assert.equal(removedCount, 2, 'Should delete all 2 shapes on layer C02');
assert.equal(store.state.objects.length, 1, 'Only layer C03 shape should remain');
assert.equal(store.getUsedLayers().length, 1);
store.undo();
assert.equal(store.state.objects.length, 3, 'Undo should restore deleted layer and shapes');

setLang('en');
assert.equal(t('tb_sim'), '▶ Preview');
assert.ok(getMaterialDisplay(MATERIAL_PRESETS[0]).name.includes('Natural Leather'));
setLang('ro');
assert.equal(t('tb_sim'), '▶ Simulare');

console.log('15. Verificare Rigla CAD (lungime latura, raza colt curbat, perimetru, snap la noduri)...');
const rrObj = { id: 'rr1', type: 'rect', layerId: 'C02', cx: 100, cy: 100, w: 120, h: 80, rx: 10, rotation: 0 };
// Straight top edge (at y = 140, x = 100) -> straight segment length = 120 - 2*10 = 100mm
const edgeHit = inspectGeometryAtPoint(100, 140, [rrObj], state.layers, 3);
assert.ok(edgeHit && edgeHit.kind === 'edge', 'Top straight side should be detected as straight edge');
assert.ok(Math.abs(edgeHit.lengthMm - 100) < 0.2, `Expected 100mm straight side, got ${edgeHit.lengthMm}`);
// Rounded top-right corner (center = (150, 130), radius = 10 -> point at 45deg = (157.07, 137.07))
const arcHit = inspectGeometryAtPoint(157.07, 137.07, [rrObj], state.layers, 3);
assert.ok(arcHit && arcHit.kind === 'arc', 'Rounded corner should be detected as arc');
assert.ok(Math.abs(arcHit.radiusMm - 10) < 0.15, `Expected R=10mm corner radius, got ${arcHit.radiusMm}`);
assert.ok(arcHit.perimeterMm > 380 && arcHit.perimeterMm < 385, `Expected ~382.8mm perimeter, got ${arcHit.perimeterMm}`);
// Vertex/center/edge snap & Shift ray-intersection snap between parallel vertical sides of a rectangle
const snapCenter = findNearestSnapPoint(101, 100.5, [rrObj], state.layers, 4);
assert.ok(snapCenter && snapCenter.kind === 'center' && snapCenter.x === 100 && snapCenter.y === 100);
// Left edge of rrObj is at x = 40, right parallel edge is at x = 160 (y in [70..130])
const snapLeftEdge = findNearestSnapPoint(41.2, 112, [rrObj], state.layers, 4);
assert.ok(snapLeftEdge && snapLeftEdge.kind === 'edge' && Math.abs(snapLeftEdge.x - 40) < 0.01);
// Shift-locked horizontal ray (angle=0) from (40, 112) toward cursor near (158.5, 118) must snap EXACTLY to (160, 112)!
const snapOppositeEdge = findSnapAlongRay(40, 112, 0, 158.5, 118, [rrObj], state.layers, 5);
assert.ok(snapOppositeEdge && Math.abs(snapOppositeEdge.x - 160) < 0.01 && Math.abs(snapOppositeEdge.y - 112) < 0.01);

console.log('16. Verificare Motor Broderie Elna eXpressive 830L (Running, Satin, Tatami, Applique + Export binar .JEF & .DST)...');
assert.equal(ELNA_830L_HOOPS.length, 4, 'Must include all 4 official Elna 830L hoops');
assert.equal(ELNA_830L_HOOPS[0].width, 200);
assert.equal(ELNA_830L_HOOPS[0].height, 360);

const embState = createInitialState();
embState.appMode = 'embroidery';
embState.embroidery.hoopId = 'SQ20b';
embState.layers.C03.emb.stitchType = 'tatami';
embState.layers.C02.emb.stitchType = 'applique';
embState.layers.C00.emb.stitchType = 'running';
embState.objects.push(
  { id: 'e1', type: 'rect', layerId: 'C02', cx: 300, cy: 300, w: 80, h: 50, rx: 6, rotation: 0 },
  { id: 'e2', type: 'ellipse', layerId: 'C03', cx: 280, cy: 300, w: 20, h: 20, rotation: 0 },
  { id: 'e3', type: 'text', layerId: 'C00', text: 'ELNA', fontSize: 12, cx: 315, cy: 300, w: 34, h: 12, rotation: 0 },
);
const embPlan = generateEmbroideryPlan(embState);
assert.ok(embPlan.stats.stitchCount > 300, `Expected >300 stitches, got ${embPlan.stats.stitchCount}`);
// 1 color (C00) + 3 colors (C02 Applique: Placement + Tack-Down + Satin) + 1 color (C03 Tatami) = 5 thread stops!
assert.equal(embPlan.stats.colorCount, 5, `Expected 5 thread stops (incl. 3-step Applique), got ${embPlan.stats.colorCount}`);
assert.equal(embPlan.stats.fitsHoop, true, '80x50mm design must fit SQ20b 200x200mm hoop');

// Binary .JEF round-trip encode -> decode verification!
const jefBytes = encodeJEF(embPlan);
assert.ok(jefBytes.length > 200, 'JEF binary output should be non-empty');
assert.equal(jefBytes[jefBytes.length - 2], 0x80, 'JEF must end with 0x80 0x10');
assert.equal(jefBytes[jefBytes.length - 1], 0x10, 'JEF must end with 0x80 0x10');
const jefDecoded = decodeJEF(jefBytes);
assert.equal(jefDecoded.colorCount, 5, 'Decoded JEF color count must match');
assert.ok(jefDecoded.stitches.filter(s => s.type === 'stitch').length >= embPlan.stats.stitchCount - 5, 'Decoded JEF stitch count must match');

// Binary .DST verification!
const dstBytes = encodeDST(embPlan, 'ELNA_TEST');
assert.ok(dstBytes.length > 515, 'DST must have 512-byte header + stitch triplets');
const dstHeader = new TextDecoder().decode(dstBytes.slice(0, 64));
assert.ok(dstHeader.startsWith('LA:ELNA_TEST'), 'DST header must start with LA:');
assert.equal(dstBytes[dstBytes.length - 1], 0xF3, 'DST must end with 0xF3 EOF');

console.log('17. Verificare Fonturi Broderie (galerie + curbare text pe arc)...');
assert.ok(getAllFonts().length >= 5, 'Must provide >=5 built-in embroidery font styles');
const flatTxt = buildRichVectorText('ATELIER', { fontId: 'hershey', fontSize: 20, letterSpacing: 1.5, arcDeg: 0 });
const curvedTxt = buildRichVectorText('ATELIER', { fontId: 'hershey', fontSize: 20, letterSpacing: 1.5, arcDeg: 60 });
assert.ok(curvedTxt.subpaths.length === flatTxt.subpaths.length, 'Arc warping must preserve all strokes');
assert.ok(curvedTxt.height > flatTxt.height * 1.15, `Curved 60° arc text should be taller than flat (${curvedTxt.height} vs ${flatTxt.height})`);

console.log('18. Verificare Asistent Inteligent Calitate (Broderie + Laser + Auto-Adapt text)...');
// Micro-text auto-adapt (<7mm -> running stitch, no underlay)
const microIdeal = computeIdealTextEmbroideryParams(5.5, 'script');
assert.equal(microIdeal.stitchType, 'running');
assert.equal(microIdeal.underlay, false);
// Medium text (20mm -> satin with proportional width & underlay)
const medIdeal = computeIdealTextEmbroideryParams(20, 'script');
assert.equal(medIdeal.stitchType, 'satin');
assert.equal(medIdeal.underlay, true);
// Very large text (50mm -> tatami to avoid snagging loops)
const bigIdeal = computeIdealTextEmbroideryParams(50, 'block');
assert.equal(bigIdeal.stitchType, 'tatami');

// Advisor catches micro-text on satin, wide satin (>7.5mm), too-dense (<0.32mm), non-RO font with diacritics, and hoop overflow
const advState = createInitialState();
advState.appMode = 'embroidery';
advState.embroidery.hoopId = 'SQ20b';
advState.layers.C02.emb = { stitchType: 'satin', stitchLength: 2.5, density: 0.25, satinWidth: 9.0, angle: 0, pullComp: 0.25, underlay: true };
advState.objects.push({
  id: 'txt_bad', type: 'text', layerId: 'C02', text: 'Țesătură', fontId: 'bungee',
  fontSize: 5, cx: 300, cy: 300, w: 22, h: 5.2, rotation: 0,
});
const embIssues = runQualityAdvisor(advState);
assert.ok(embIssues.some(i => i.id.startsWith('micro-text-')), 'Should warn on micro-text with Satin');
assert.ok(embIssues.some(i => i.id.startsWith('ro-font-')), 'Should warn on Romanian diacritics with non-RO font');
assert.ok(embIssues.some(i => i.id.startsWith('satin-wide-')), 'Should warn on Satin width > 7.5mm');
assert.ok(embIssues.some(i => i.id.startsWith('dens-tight-')), 'Should warn on density < 0.32mm');

// Laser advisor catches Cut-before-Engrave order
const laserAdvState = createInitialState();
laserAdvState.appMode = 'laser';
laserAdvState.layers.C02.order = 0; // Heavy Cut first (bad!)
laserAdvState.layers.C02.mode = 'line';
laserAdvState.layers.C02.maxPower = 90;
laserAdvState.layers.C02.speed = 600;
laserAdvState.layers.C03.order = 1; // Fill second (bad!)
laserAdvState.layers.C03.mode = 'fill';
laserAdvState.objects.push(
  { id: 'lo1', type: 'rect', layerId: 'C02', cx: 300, cy: 300, w: 80, h: 60 },
  { id: 'lo2', type: 'ellipse', layerId: 'C03', cx: 300, cy: 300, w: 20, h: 20 },
);
const laserIssues = runQualityAdvisor(laserAdvState);
assert.ok(laserIssues.some(i => i.id === 'laser-order'), 'Should warn when Cut runs before Fill/Engrave');

console.log('19. Verificare Cusaturi independente per obiect & Fill + Stroke separat (grosime + culoare)...');
const perObjState = createInitialState();
perObjState.appMode = 'embroidery';
// Two shapes on the SAME layer C02 with completely independent stitch types!
const shapeA = {
  id: 'po_a', type: 'rect', layerId: 'C02', cx: 260, cy: 300, w: 30, h: 30, rotation: 0,
  emb: { fillType: 'tatami', strokeType: 'none', density: 0.5, stitchLength: 3.0, underlay: false },
};
const shapeB = {
  id: 'po_b', type: 'rect', layerId: 'C02', cx: 340, cy: 300, w: 30, h: 30, rotation: 0,
  emb: { fillType: 'none', strokeType: 'running', strokeWidth: 1.5, stitchLength: 3.0, underlay: false },
};
perObjState.objects.push(shapeA, shapeB);
assert.equal(resolveObjectEmb(shapeA, perObjState.layers.C02).fillType, 'tatami');
assert.equal(resolveObjectEmb(shapeA, perObjState.layers.C02).strokeType, 'none');
assert.equal(resolveObjectEmb(shapeB, perObjState.layers.C02).fillType, 'none');
assert.equal(resolveObjectEmb(shapeB, perObjState.layers.C02).strokeType, 'running');

const planOnlyA = generateEmbroideryPlan({ ...perObjState, objects: [shapeA] });
const planOnlyB = generateEmbroideryPlan({ ...perObjState, objects: [shapeB] });
const planBothSameLayer = generateEmbroideryPlan(perObjState);
assert.ok(planOnlyA.stats.stitchCount > planOnlyB.stats.stitchCount * 4, 'Tatami fill A must have far more stitches than Running B on same layer');
assert.equal(planBothSameLayer.stats.colorCount, 1, 'Same thread color C02 for A & B should emit 1 color stop');

// Single shape with Tatami interior + independent Satin stroke (width 4.0mm) in contrasting color C00!
const badgeObj = {
  id: 'po_badge', type: 'rect', layerId: 'C02', cx: 300, cy: 300, w: 30, h: 30, rotation: 0,
  emb: { fillType: 'tatami', strokeType: 'satin', strokeWidth: 4.0, strokeLayerId: 'C00', density: 0.5, stitchLength: 3.0, underlay: false },
};
const badgePlan = generateEmbroideryPlan({ ...perObjState, objects: [badgeObj] });
assert.equal(badgePlan.stats.colorCount, 2, 'Tatami fill (C02) + contrasting Satin stroke (C00) must emit 2 color stops');
assert.ok(badgePlan.stats.stitchCount > planOnlyA.stats.stitchCount + 150, 'Fill + Satin stroke must generate fill stitches + satin border stitches');
assert.ok(badgePlan.stats.widthMm > 32.5, `4.0mm Satin border around 30mm rect should span ~34mm (got ${badgePlan.stats.widthMm.toFixed(1)}mm)`);

console.log('20. Verificare Grupare / Degrupare (Ctrl+G / Ctrl+U, grupuri imbricate, duplicare & Undo)...');
store.state = createInitialState();
store.addObjects([
  { id: 'g1', type: 'rect', layerId: 'C02', cx: 100, cy: 100, w: 30, h: 20, rotation: 0 },
  { id: 'g2', type: 'ellipse', layerId: 'C03', cx: 120, cy: 100, w: 15, h: 15, rotation: 0 },
  { id: 'g3', type: 'rect', layerId: 'C00', cx: 200, cy: 100, w: 20, h: 20, rotation: 0 },
], false, false);
store.setSelection(['g1', 'g2']);
const grpA = store.groupSelected();
assert.ok(grpA, 'Grouping 2 selected objects must return a groupId');
// Clicking only g1 must automatically expand selection to both g1 & g2!
store.setSelection(['g1']);
assert.equal(store.state.editor.selectedIds.length, 2, 'Clicking 1 member of a group must select all group members');
// Nested group: Group(g1, g2) + g3
store.setSelection(['g1', 'g3']);
const grpOuter = store.groupSelected();
assert.ok(grpOuter && grpOuter !== grpA, 'Nested grouping must create a new outer groupId');
store.setSelection(['g3']);
assert.equal(store.state.editor.selectedIds.length, 3, 'Clicking g3 must select all 3 members of outer group');
// Duplicating must assign brand-new groupIds (never linked to original!)
const clones = store.cloneObjectsWithFreshGroups(store.getSelectedObjects(), 20, 0);
assert.equal(clones.length, 3);
assert.notEqual(store.getOutermostGroupId(clones[0]), grpOuter, 'Cloned group must have fresh groupId');
assert.equal(store.getOutermostGroupId(clones[0]), store.getOutermostGroupId(clones[2]), 'Cloned group members must share the same new groupId');
// First Ungroup pops outer group, leaving inner Group(g1, g2) intact!
assert.equal(store.ungroupSelected(), 1, 'First ungroup should dissolve outer group');
store.setSelection(['g1']);
assert.equal(store.state.editor.selectedIds.length, 2, 'Inner group (g1, g2) must remain grouped after outer ungroup');
// Second Ungroup dissolves inner group; Undo restores it!
assert.equal(store.ungroupSelected(), 1);
store.setSelection(['g1']);
assert.equal(store.state.editor.selectedIds.length, 1, 'g1 must be independent after second ungroup');
store.undo();
store.setSelection(['g1']);
assert.equal(store.state.editor.selectedIds.length, 2, 'Undo must restore inner group');

console.log('21. Verificare Operatii Design LightBurn (Boolean Weld/Subtract/Intersect, Auto-Join, Lock)...');
// Two overlapping 20x20 squares: A=[0..20, 0..20] (area 400), B=[10..30, 0..20] (area 400), overlap=[10..20, 0..20] (area 200)
const sqA = [{ closed: true, points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }] }];
const sqB = [{ closed: true, points: [{ x: 10, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }, { x: 10, y: 20 }] }];
const totalAbsArea = (loops) => loops.reduce((s, sp) => s + Math.abs(polygonSignedArea(sp.points)), 0);

const uRes = booleanPolygons(sqA, sqB, 'union');
assert.equal(uRes.length, 1, 'Union of overlapping squares should be 1 closed loop');
assert.ok(Math.abs(totalAbsArea(uRes) - 600) < 0.5, `Union area must be ~600mm² (got ${totalAbsArea(uRes).toFixed(2)})`);

const sRes = booleanPolygons(sqA, sqB, 'subtract');
assert.equal(sRes.length, 1, 'Subtract A-B should be 1 closed loop');
assert.ok(Math.abs(totalAbsArea(sRes) - 200) < 0.5, `Subtract area must be ~200mm² (got ${totalAbsArea(sRes).toFixed(2)})`);

const iRes = booleanPolygons(sqA, sqB, 'intersect');
assert.equal(iRes.length, 1, 'Intersect A∩B should be 1 closed loop');
assert.ok(Math.abs(totalAbsArea(iRes) - 200) < 0.5, `Intersect area must be ~200mm² (got ${totalAbsArea(iRes).toFixed(2)})`);

// Auto-Join 4 separate open edges of a square -> 1 closed loop!
const joinedSq = autoJoinPolylines([
  { closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] },
  { closed: false, points: [{ x: 10, y: 10 }, { x: 10, y: 0.1 }] }, // reversed + 0.1mm gap!
  { closed: false, points: [{ x: 10, y: 10 }, { x: 0, y: 10 }] },
  { closed: false, points: [{ x: 0, y: 10 }, { x: 0, y: 0 }] },
], 0.5);
assert.equal(joinedSq.length, 1, 'Auto-Join should stitch 4 edges into 1 loop');
assert.equal(joinedSq[0].closed, true, 'Auto-Joined square must be closed');

// Lock protection prevents accidental deletion
store.state = createInitialState();
store.addObject({ id: 'lk1', type: 'rect', layerId: 'C02', cx: 50, cy: 50, w: 20, h: 20, rotation: 0 }, true, false);
assert.equal(store.toggleLockSelected(), true);
assert.equal(store.deleteSelected(), 0, 'Locked object must NOT be deleted');
assert.equal(store.state.objects.length, 1);
assert.equal(store.toggleLockSelected(), false);
assert.equal(store.deleteSelected(), 1, 'Unlocked object should delete cleanly');

// Hidden layer objects MUST NEVER be selectable (via Ctrl+A / setSelection / group expansion / hiding active selection)
store.state = createInitialState();
store.addObjects([
  { id: 'vis1', type: 'rect', layerId: 'C02', cx: 40, cy: 40, w: 20, h: 20, rotation: 0, groupIds: ['grp_cross'] },
  { id: 'hid1', type: 'rect', layerId: 'C03', cx: 80, cy: 40, w: 20, h: 20, rotation: 0, groupIds: ['grp_cross'] },
], false, false);
store.state.layers.C03.show = false;
store.setSelection(['vis1', 'hid1']);
assert.deepEqual(store.state.editor.selectedIds, ['vis1'], 'setSelection must NEVER select objects on hidden layers');
store.setSelection(['hid1'], { expandGroups: false });
assert.equal(store.state.editor.selectedIds.length, 0, 'Hidden layer object must stay unselected even with expandGroups:false');
store.state.layers.C03.show = true;
store.setSelection(['vis1', 'hid1']);
assert.equal(store.state.editor.selectedIds.length, 2);
store.state.layers.C03.show = false;
store.pruneHiddenSelection();
assert.deepEqual(store.state.editor.selectedIds, ['vis1'], 'Hiding a layer must immediately prune its objects from selection');

console.log('22. Verificare Integrare Inkscape (Layere Taiere/Gravare, Grupuri, Text) & Simulator Start Here...');
const sampleInkSvg = `<?xml version="1.0"?>
<svg width="600mm" height="600mm" viewBox="0 0 600 600"
  xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
  xmlns="http://www.w3.org/2000/svg">
  <g inkscape:groupmode="layer" id="l_grav" inkscape:label="Gravare Logo">
    <g id="grp_badge">
      <rect id="r_in" x="50" y="500" width="40" height="30" style="fill:#22c55e;stroke:none" />
      <circle id="c_in" cx="70" cy="515" r="8" style="fill:#22c55e;stroke:none" />
    </g>
    <text id="txt1" x="60" y="480" style="font-size:14mm;fill:#22c55e">ATELIER</text>
  </g>
  <g inkscape:groupmode="layer" id="l_cut" inkscape:label="Taiere Contur">
    <rect id="r_cut" x="40" y="490" width="60" height="50" rx="5" style="fill:none;stroke:#ef4444" />
    <rect id="r_offpage" x="-60" y="490" width="30" height="30" style="fill:none;stroke:#ef4444" />
    <image id="img_embed" x="200" y="450" width="80" height="40" xlink:href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" />
  </g>
  <g inkscape:groupmode="layer" id="l_hid" inkscape:label="Ghid ascuns" style="display:none">
    <rect id="r_hid" x="10" y="10" width="20" height="20" style="fill:none;stroke:#000" />
  </g>
</svg>`;
const inkRes = importInkscapeSVG(sampleInkSvg, { bedWidth: 600, bedHeight: 600, fileName: 'test_ink' });
assert.equal(inkRes.objects.length, 4, `Expected 4 visible vector shapes (hidden layer skipped), got ${inkRes.objects.length}`);
assert.equal(inkRes.textSpecs.length, 1, 'Expected 1 Inkscape text element');
assert.equal(inkRes.textSpecs[0].text, 'ATELIER');
assert.equal(inkRes.bitmapSpecs.length, 1, 'Expected 1 embedded raster <image> element');
assert.ok(Math.abs(inkRes.bitmapSpecs[0].cx - 240) < 0.1 && Math.abs(inkRes.bitmapSpecs[0].cy - 130) < 0.1, 'Raster image center must preserve exact 1:1 mm page coords');
assert.ok(Math.abs(inkRes.bitmapSpecs[0].w - 80) < 0.1 && Math.abs(inkRes.bitmapSpecs[0].h - 40) < 0.1, 'Raster image dimensions must match exact mm width & height');
const imgLayerCfg = inkRes.layerConfigs.find(l => l.layerId === inkRes.bitmapSpecs[0].layerId);
assert.equal(imgLayerCfg.mode, 'image', 'Raster image must get a dedicated image-mode layer');
assert.equal(imgLayerCfg.airAssist, false, 'Raster image layer must have Air Assist OFF');
const gravLayer = inkRes.layerConfigs.find(l => l.name === 'Gravare Logo');
const cutLayer = inkRes.layerConfigs.find(l => l.name === 'Taiere Contur');
const hidLayer = inkRes.layerConfigs.find(l => l.name === 'Ghid ascuns');
assert.equal(gravLayer.mode, 'fill', 'Gravare layer must auto-detect Fill mode');
assert.equal(gravLayer.airAssist, false, 'Gravare Fill layer must have Air Assist OFF');
assert.equal(cutLayer.mode, 'line', 'Taiere layer must auto-detect Line mode');
assert.equal(cutLayer.airAssist, true, 'Taiere Line layer must have Air Assist ON');
assert.equal(hidLayer.show, false, 'Hidden Inkscape layer must stay hidden');
// Group preservation check: r_in & c_in share grp_badge, r_cut is ungrouped!
assert.ok(inkRes.objects[0].groupIds?.includes('inkgrp_grp_badge'), 'Grouped shape 1 must keep Inkscape groupId');
assert.equal(inkRes.objects[0].groupIds[0], inkRes.objects[1].groupIds[0], 'Group siblings must share same groupId');
assert.equal(inkRes.objects[2].groupIds, undefined, 'Ungrouped cut outline must have no groupIds');
// Exact 1:1 page coordinate preservation even when an element is parked outside the page (x = -60)!
assert.ok(Math.abs(inkRes.objects[2].cx - 70) < 0.1, `On-page cut rect must stay at exact X=70 even with off-page shape (got ${inkRes.objects[2].cx})`);
assert.ok(Math.abs(inkRes.objects[3].cx - (-45)) < 0.1, `Off-page shape must stay at X=-45 on pasteboard (got ${inkRes.objects[3].cx})`);

// Top-level <g id="Layer_..."> (without inkscape:groupmode) -> recognized as Layers, NOT wrapper groups; nested groups pop outermost first; text-anchor preserved!
const namedLayerSvg = `<?xml version="1.0"?>
<svg width="300mm" height="150mm" viewBox="0 0 300 150" xmlns="http://www.w3.org/2000/svg">
  <g id="Layer_1_Gauri" stroke="#0000FF" fill="none">
    <g id="grp_outer"><g id="grp_inner"><line x1="10" y1="10" x2="20" y2="10"/></g></g>
  </g>
  <g id="Layer_2_Contur" stroke="#FF0000" fill="none">
    <rect id="p1" x="10" y="20" width="50" height="40"/>
  </g>
  <g id="Layer_3_Ghid_Etichete_NU_TAIA" fill="#00AA00" font-size="3.2">
    <text x="10" y="12">Left Text</text>
    <text x="60" y="40" text-anchor="middle">Centered</text>
  </g>
</svg>`;
const namedRes = importInkscapeSVG(namedLayerSvg, { bedWidth: 600, bedHeight: 600, fileName: 'named' });
assert.equal(namedRes.layerConfigs.length, 3, 'Top-level Layer_* groups must map to 3 distinct layers');
assert.equal(namedRes.layerConfigs[2].mode, 'tool', 'Layer_3_Ghid_Etichete_NU_TAIA must map to non-output Tool layer');
assert.equal(namedRes.objects[1].groupIds, undefined, 'Direct shapes inside Layer_2_Contur must NOT be wrapped in a giant group');

// Two-way BurnStitch <-> Inkscape SVG round-trip verification (0.00mm drift, layers, groups, text & raster!)
const rtState = createInitialState();
rtState.projectName = 'RoundTripDemo';
rtState.layers.C02.mode = 'line';
rtState.layers.C03.mode = 'fill';
rtState.objects = [
  { id: 'rt_r1', type: 'rect', name: 'CutBox', layerId: 'C02', cx: 120, cy: 85, w: 60, h: 40, rotation: 0, groupIds: ['grp_rt'] },
  { id: 'rt_e1', type: 'ellipse', name: 'FillDot', layerId: 'C03', cx: 120, cy: 85, w: 20, h: 20, rotation: 0 },
  { id: 'rt_t1', type: 'text', name: 'Label', layerId: 'C03', text: 'BURN', fontSize: 12, cx: 200, cy: 150, w: 40, h: 12, rotation: 0 },
  { id: 'rt_i1', type: 'image', name: 'Photo', layerId: 'C15', cx: 300, cy: 200, w: 50, h: 30, rotation: 0, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' },
];
const exportedSvg = exportInkscapeSVG(rtState);
const rtBack = importInkscapeSVG(exportedSvg, { bedWidth: 600, bedHeight: 600, fileName: 'rt', preservePageCoords: true });
assert.equal(rtBack.objects.length, 2, 'Round-trip SVG must restore both vector shapes');
assert.equal(rtBack.textSpecs.length, 1, 'Round-trip SVG must restore text');
assert.equal(rtBack.bitmapSpecs.length, 1, 'Round-trip SVG must restore embedded raster image');
assert.ok(Math.abs(rtBack.objects[0].cx - 120) < 0.05 && Math.abs(rtBack.objects[0].cy - 85) < 0.05, 'Round-trip rect must have 0.00mm coordinate drift');
assert.ok(Math.abs(rtBack.bitmapSpecs[0].cx - 300) < 0.05 && Math.abs(rtBack.bitmapSpecs[0].cy - 200) < 0.05, 'Round-trip raster image must keep exact coordinates');
assert.ok(rtBack.objects[0].groupIds?.length === 1, 'Round-trip must preserve object groups');
assert.deepEqual(namedRes.objects[0].groupIds, ['inkgrp_grp_inner', 'inkgrp_grp_outer'], 'Nested groupIds must be [innermost, ..., outermost] so .pop() ungroups outermost first');
assert.equal(namedRes.textSpecs[0].textAnchor, 'start');
assert.equal(namedRes.textSpecs[1].textAnchor, 'middle');
assert.ok(namedRes.textSpecs[0].fontSize < 3.0 && namedRes.textSpecs[0].fontSize > 2.0, `Unitless 3.2 font-size in mm viewBox must scale cleanly (~2.4mm), got ${namedRes.textSpecs[0].fontSize}`);
// Every imported path object MUST have a non-empty unique id so selection, drag & ungroup work independently!
assert.ok(inkRes.objects.every(o => typeof o.id === 'string' && o.id.length > 0), 'Every Inkscape-imported object must have a valid string id');
assert.equal(new Set(inkRes.objects.map(o => o.id)).size, inkRes.objects.length, 'Every Inkscape-imported object must have a unique id');

// Simulator "Start Here" resume G-code verification
const resumeSample = buildResumeGcodeFromSegment(cam.gcode, parsed, Math.floor(parsed.segments.length / 2));
assert.ok(resumeSample.lines.length > 5 && resumeSample.lines.length < cam.lines.length, 'Resume G-code must slice cleanly from midpoint');
assert.ok(resumeSample.lines.some(l => l.startsWith('G0 X')), 'Resume G-code must rapid to exact start point');
assert.ok(resumeSample.lines.some(l => l.startsWith('G1 F')), 'Resume G-code must restore active feed rate');

// GRBL "Stop After Current Layer" boundary test (stops cleanly right before Layer 2 starts!)
const { GrblController } = await import('../src/grbl.js');
const sentCmds = [];
let stoppedLayerResult = null;
const mockGrbl = new GrblController({
  onLog: () => {},
  onProgress: (p) => { if (p.stoppedAfterLayer) stoppedLayerResult = p.stoppedAfterLayer; },
});
mockGrbl.connected = true;
mockGrbl.sendRaw = async (str) => { sentCmds.push(str); };
await mockGrbl.streamGcode([
  'G21',
  '; === Layer C01: Gauri (LINE) F1200 S500 x1 ===',
  'G0 X10 Y10',
  'G1 X20 Y10 S500 F1200',
  '; === Layer C02: Contur (LINE) F600 S900 x1 ===',
  'G0 X0 Y0',
  'G1 X50 Y0 S900 F600',
]);
// Arm stopAfterLayer while Layer 1 is in progress (simulate by checking boundary map & firing ok)
assert.equal(mockGrbl._layerBoundaries.size, 2, 'GRBL streamer must detect both layer boundaries');
const mockGrbl2 = new GrblController({
  onLog: () => {},
  onProgress: (p) => { if (p.stoppedAfterLayer) stoppedLayerResult = p.stoppedAfterLayer; },
});
const sent2 = [];
mockGrbl2.connected = true;
mockGrbl2.sendRaw = async (str) => { sent2.push(str); };
mockGrbl2.queue = ['G0 X10 Y10', 'G1 X20 Y10', 'G0 X99 Y99'];
mockGrbl2.queueIdx = 0;
mockGrbl2.inFlightLengths = [];
mockGrbl2.inFlightBytes = 0;
mockGrbl2.streaming = true;
mockGrbl2.paused = false;
mockGrbl2.abortRequested = false;
mockGrbl2._layerBoundaries = new Map([[0, 'C01: Gauri'], [2, 'C02: Contur']]);
mockGrbl2.currentLayerName = '';
mockGrbl2.stopAfterLayer = true;
await mockGrbl2._pumpStream();
// Layer 1 (2 lines) sent, Layer 2 ('G0 X99 Y99') NOT sent!
assert.ok(!sent2.some(s => s.includes('X99')), 'Stop-after-layer must NOT send commands from next layer');
// Acknowledge both Layer 1 commands -> triggers safe M5/M9/G90 shutdown!
mockGrbl2._handleLine('ok');
mockGrbl2._handleLine('ok');
await new Promise(r => setTimeout(r, 10));
assert.equal(mockGrbl2.streaming, false, 'Streamer must finish cleanly after Layer 1 completes');
assert.equal(stoppedLayerResult, 'C01: Gauri', 'Progress callback must report finished layer name');
assert.ok(sent2.some(s => s.includes('M5') && s.includes('M9')), 'Clean shutdown must turn laser & air assist OFF');

console.log('23. Verificare Preview Real-Time (timp cumulat, interpolare, step ±1, viteza) & Materiale Editabile...');
const simGcode = [
  'G21', 'G90', 'M5',
  'G0 X0 Y0',
  'M4 S500',
  'G1 X60 Y0 F600',   // 60mm @ 600mm/min = 6.0s
  'G1 X60 Y60 F1200', // 60mm @ 1200mm/min = 3.0s
  'M5',
].join('\n');
const simParsed = parseGcodeToSegments(simGcode);
assert.equal(simParsed.segments.length, 2, 'Expected 2 G1 laser segments');
assert.ok(Math.abs(simParsed.segments[0].segTime - 6.0) < 0.05, `Expected seg0 ~6s, got ${simParsed.segments[0].segTime}`);
assert.ok(Math.abs(simParsed.segments[1].cumTime - 9.0) < 0.05, `Expected total cumTime ~9s, got ${simParsed.segments[1].cumTime}`);

const noopCtx = {
  setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
  stroke() {}, arc() {}, fill() {}, fillText() {}, setLineDash() {}, save() {}, restore() {},
};
const mockCanvas = {
  width: 800, height: 600,
  getBoundingClientRect: () => ({ width: 800, height: 600 }),
  getContext: () => noopCtx,
  addEventListener() {},
};
const sim = new PreviewSimulator(mockCanvas);
sim.load(simGcode);
// At 50% of 9.0s = 4.5s -> 75% along segment 0 (0..60mm) = X45, Y0!
sim.setProgress(0.5);
const midPos = sim.getCurrentHeadPosition();
assert.ok(Math.abs(midPos.x - 45) < 0.5 && Math.abs(midPos.y - 0) < 0.5, `Expected head at (45,0) at t=4.5s, got (${midPos.x.toFixed(2)}, ${midPos.y.toFixed(2)})`);
// Step forward 1 segment -> lands at end of seg 1 (60, 60)
sim.setProgress(0);
sim.stepSegments(1);
const step1Pos = sim.getCurrentHeadPosition();
assert.ok(Math.abs(step1Pos.x - 60) < 0.1 && Math.abs(step1Pos.y - 0) < 0.1, `Step +1 from 0 should land at (60,0), got (${step1Pos.x}, ${step1Pos.y})`);
sim.stepSegments(1);
const step2Pos = sim.getCurrentHeadPosition();
assert.ok(Math.abs(step2Pos.x - 60) < 0.1 && Math.abs(step2Pos.y - 60) < 0.1, `Step +2 should land at (60,60), got (${step2Pos.x}, ${step2Pos.y})`);

// Editable / overwritable material presets (localStorage mock in Node)
const memStore = new Map();
const prevLS = globalThis.localStorage;
globalThis.localStorage = {
  getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => memStore.set(k, String(v)),
  removeItem: (k) => memStore.delete(k),
};
try {
  const baseFirst = MATERIAL_PRESETS[0];
  saveMaterialOverride(baseFirst.id, { speed: 777, maxPower: 77, passes: 2 });
  const afterEdit = getEffectiveMaterials().find(m => m.id === baseFirst.id);
  assert.equal(afterEdit.speed, 777);
  assert.equal(afterEdit.maxPower, 77);
  assert.equal(afterEdit.passes, 2);
  assert.equal(afterEdit._modified, true);

  resetMaterialOverride(baseFirst.id);
  const afterReset = getEffectiveMaterials().find(m => m.id === baseFirst.id);
  assert.equal(afterReset.speed, baseFirst.speed);
  assert.equal(afterReset._modified, false);

  saveMaterialOverride('custom_mat_test', {
    name: 'Test Piele Custom', category: 'Piele', mode: 'line',
    speed: 1200, maxPower: 65, passes: 1, airAssist: true,
  });
  assert.ok(getEffectiveMaterials().some(m => m.id === 'custom_mat_test' && m._custom === true), 'Custom material must appear in effective list');
  deleteCustomMaterial('custom_mat_test');
  assert.ok(!getEffectiveMaterials().some(m => m.id === 'custom_mat_test'), 'Deleted custom material must be removed');
} finally {
  if (prevLS === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = prevLS;
}

console.log('24. Verificare integritate HTML (tag-uri <div> echilibrate & ID-uri unice)...');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const openDivs = (html.match(/<div\b/gi) || []).length;
const closeDivs = (html.match(/<\/div>/gi) || []).length;
assert.equal(openDivs, closeDivs, `Unbalanced <div> tags in index.html: ${openDivs} open vs ${closeDivs} close!`);
const idMatches = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
const dupIds = idMatches.filter((id, i) => idMatches.indexOf(id) !== i);
assert.equal(dupIds.length, 0, `Duplicate HTML IDs found: ${dupIds.join(', ')}`);
assert.ok(fs.existsSync(path.join(root, 'styles.css')));
assert.ok(fs.existsSync(path.join(root, 'server.js')));
assert.ok(fs.existsSync(path.join(root, 'start.bat')));

console.log('ALL TESTS PASSED SUCCESSFULLY!');
