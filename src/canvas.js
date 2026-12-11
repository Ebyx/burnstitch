// Interactive High-DPI 2D CAD Workspace Canvas (LightBurn-inspired)
import { store, genId } from './state.js';
import {
  getWorldPolylines,
  getObjectBounds,
  getCombinedBounds,
  hitTestObject,
  testMarqueeSelection,
  createPathObjectFromWorldSubpaths,
  convertObjectToEditablePath,
  smoothPolylineChaikin,
  transformWorldToLocal,
  transformLocalToWorld,
  findNearestSnapPoint,
  findSnapAlongRay,
  inspectGeometryAtPoint,
} from './geometry.js';
import { getLang } from './i18n.js';
import { ELNA_830L_HOOPS, resolveObjectEmb } from './embroidery.js';
import { getOriginAnchor } from './cam.js';
import { buildVectorText } from './font.js';
import { processRasterImage } from './importers.js';

const RULER_SIZE = 24;

export class CadCanvas {
  constructor(canvas, { onCursorMove, onJogClick, onTextRequested, onContextMenu }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onCursorMove = onCursorMove || (() => {});
    this.onJogClick = onJogClick || (() => {});
    this.onTextRequested = onTextRequested || (() => {});
    this.onContextMenu = onContextMenu || (() => {});

    // Viewport state (world mm -> screen px)
    this.zoom = 1.4; // px per mm
    this.panX = 60;  // screen x of world x=0
    this.panY = 600; // screen y of world y=0
    this.viewW = 800;
    this.viewH = 600;

    // Interaction state
    this.mode = null; // null | 'pan' | 'drag' | 'marquee' | 'resize' | 'rotate' | 'draw' | 'polyline' | 'measure'
    this.spacePressed = false;
    this.navMode = 'auto'; // 'auto' | 'touchpad' | 'mouse'
    this.snapGuides = null; // { x?: number, y?: number } while dragging onto bed origin/edges
    this.dragStartScreen = null;
    this.dragStartWorld = null;
    this.curWorld = { x: 0, y: 0 };
    this.marqueeEnd = null;
    this.activeHandle = null;
    this.initialObjStates = [];
    this.initialBounds = null;
    this.draftShape = null;
    this.polyPoints = [];
    this.measureLine = null;
    this.measureDragMoved = false;
    this.measureStartScreen = null;
    this.hoverSnap = null;       // { x, y, kind: 'vertex'|'midpoint'|'center' }
    this.hoverInspect = null;    // CAD edge/arc inspection result on hover
    this.pinnedInspect = null;   // Locked inspection result after click
    this.shiftPressed = false;
    this.lastMouseScreen = null;
    this.lastMouseMods = { shiftKey: false, altKey: false };
    this._autoPanRaf = null;

    // Node Editor state
    this.selectedNode = null; // { objId, spIdx, ptIdx }
    this.draggingNode = null;

    // Camera Underlay & Tile Preview Overlay
    this.cameraOverlay = null;
    this.cameraOpacity = 0.55;
    this.tileOverlay = null; // { tiles: [...] } or null

    this._bindEvents();
    if (typeof ResizeObserver !== 'undefined' && this.canvas.parentElement) {
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(this.canvas.parentElement);
    }
    this.resize();
    this.fitBed();
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.viewW = Math.max(100, rect.width);
    this.viewH = Math.max(100, rect.height);
    this.canvas.width = Math.floor(this.viewW * dpr);
    this.canvas.height = Math.floor(this.viewH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  }

  fitBed() {
    const { machine, appMode, embroidery } = store.state;
    const availW = Math.max(100, this.viewW - RULER_SIZE - 48);
    const availH = Math.max(100, this.viewH - RULER_SIZE - 48);

    if (appMode === 'embroidery') {
      const hoop = ELNA_830L_HOOPS.find(h => h.id === embroidery.hoopId) || ELNA_830L_HOOPS[1];
      const cx = machine.bedWidth / 2;
      const cy = machine.bedHeight / 2;
      this.zoom = Math.min(availW / (hoop.width + 20), availH / (hoop.height + 20));
      this.panX = RULER_SIZE + (this.viewW - RULER_SIZE) / 2 - cx * this.zoom;
      this.panY = RULER_SIZE + (this.viewH - RULER_SIZE) / 2 + cy * this.zoom;
      this.render();
      return;
    }

    this.zoom = Math.min(availW / machine.bedWidth, availH / machine.bedHeight);
    this.panX = RULER_SIZE + (this.viewW - RULER_SIZE - machine.bedWidth * this.zoom) / 2;
    this.panY = RULER_SIZE + (this.viewH - RULER_SIZE + machine.bedHeight * this.zoom) / 2;
    this.render();
  }

  fitSelection() {
    const sel = store.getSelectedObjects();
    const targets = sel.length ? sel : store.state.objects;
    const b = getCombinedBounds(targets);
    if (!b) return this.fitBed();
    const availW = Math.max(100, this.viewW - RULER_SIZE - 80);
    const availH = Math.max(100, this.viewH - RULER_SIZE - 80);
    this.zoom = Math.min(availW / Math.max(10, b.width), availH / Math.max(10, b.height), 12);
    this.panX = RULER_SIZE + (this.viewW - RULER_SIZE) / 2 - b.cx * this.zoom;
    this.panY = RULER_SIZE + (this.viewH - RULER_SIZE) / 2 + b.cy * this.zoom;
    this.render();
  }

  worldToScreen(wx, wy) {
    return {
      x: this.panX + wx * this.zoom,
      y: this.panY - wy * this.zoom,
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.panX) / this.zoom,
      y: (this.panY - sy) / this.zoom,
    };
  }

  snap(val) {
    const { snapToGrid, gridStep } = store.state.editor;
    if (!snapToGrid || !gridStep) return val;
    return Math.round(val / gridStep) * gridStep;
  }

  _getSelectionHandles(bounds) {
    if (!bounds) return [];
    const tl = this.worldToScreen(bounds.minX, bounds.maxY);
    const tr = this.worldToScreen(bounds.maxX, bounds.maxY);
    const bl = this.worldToScreen(bounds.minX, bounds.minY);
    const br = this.worldToScreen(bounds.maxX, bounds.minY);
    const mx = (tl.x + tr.x) / 2;
    const my = (tl.y + bl.y) / 2;
    return [
      { id: 'nw', x: tl.x, y: tl.y, cursor: 'nwse-resize' },
      { id: 'n',  x: mx,   y: tl.y, cursor: 'ns-resize' },
      { id: 'ne', x: tr.x, y: tr.y, cursor: 'nesw-resize' },
      { id: 'e',  x: tr.x, y: my,   cursor: 'ew-resize' },
      { id: 'se', x: br.x, y: br.y, cursor: 'nwse-resize' },
      { id: 's',  x: mx,   y: bl.y, cursor: 'ns-resize' },
      { id: 'sw', x: bl.x, y: bl.y, cursor: 'nesw-resize' },
      { id: 'w',  x: tl.x, y: my,   cursor: 'ew-resize' },
      { id: 'rot', x: mx,  y: tl.y - 24, cursor: 'grab' },
    ];
  }

  _hitHandle(sx, sy) {
    const sel = store.getSelectedObjects();
    if (!sel.length) return null;
    const b = getCombinedBounds(sel);
    const handles = this._getSelectionHandles(b);
    for (const h of handles) {
      if (Math.hypot(sx - h.x, sy - h.y) <= 8) return h;
    }
    return null;
  }

  _ensureEditablePath(obj) {
    if (!obj || obj.type === 'image') return null;
    if (obj.type === 'path' && !obj.rotation && !obj.flipX && !obj.flipY &&
        Math.abs((obj.baseW || obj.w) - obj.w) < 1e-4 && Math.abs((obj.baseH || obj.h) - obj.h) < 1e-4) {
      return obj;
    }
    const idx = store.state.objects.findIndex(o => o.id === obj.id);
    if (idx < 0) return null;
    const conv = convertObjectToEditablePath(obj);
    if (!conv) return null;
    store.state.objects[idx] = conv;
    return conv;
  }

  _recomputePathBounds(obj) {
    if (!obj || obj.type !== 'path' || !obj.subpaths) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const sp of obj.subpaths) {
      for (const p of sp.points) {
        const wx = p.x + obj.cx, wy = p.y + obj.cy;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wy < minY) minY = wy;
        if (wy > maxY) maxY = wy;
      }
    }
    if (!isFinite(minX)) return;
    const ncx = (minX + maxX) / 2;
    const ncy = (minY + maxY) / 2;
    const dx = ncx - obj.cx, dy = ncy - obj.cy;
    for (const sp of obj.subpaths) {
      for (const p of sp.points) { p.x -= dx; p.y -= dy; }
    }
    obj.cx = ncx;
    obj.cy = ncy;
    obj.w = obj.baseW = Math.max(0.1, maxX - minX);
    obj.h = obj.baseH = Math.max(0.1, maxY - minY);
  }

  _hitNodeOrMidpoint(sx, sy) {
    const sel = store.getSelectedObjects();
    if (sel.length !== 1 || sel[0].type === 'image') return null;
    const obj = sel[0];
    const polys = getWorldPolylines(obj);

    // First check exact vertex handles
    for (let spIdx = 0; spIdx < polys.length; spIdx++) {
      const pts = polys[spIdx].points;
      for (let ptIdx = 0; ptIdx < pts.length; ptIdx++) {
        const sp = this.worldToScreen(pts[ptIdx].x, pts[ptIdx].y);
        if (Math.hypot(sx - sp.x, sy - sp.y) <= 8) {
          return { kind: 'vertex', obj, spIdx, ptIdx };
        }
      }
    }

    // Next check segment midpoint insert handles (+)
    for (let spIdx = 0; spIdx < polys.length; spIdx++) {
      const poly = polys[spIdx];
      const pts = poly.points;
      const count = poly.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const midW = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const midS = this.worldToScreen(midW.x, midW.y);
        if (Math.hypot(sx - midS.x, sy - midS.y) <= 7) {
          return { kind: 'midpoint', obj, spIdx, insertAfter: i, worldPt: midW };
        }
      }
    }
    return null;
  }

  smoothSelectedPath() {
    const sel = store.getSelectedObjects();
    if (sel.length !== 1 || sel[0].type === 'image') return false;
    store.pushHistory();
    const pathObj = this._ensureEditablePath(sel[0]);
    if (!pathObj) return false;
    pathObj.subpaths = pathObj.subpaths.map(sp => smoothPolylineChaikin(sp, 1));
    this._recomputePathBounds(pathObj);
    store.notify('objects');
    this.render();
    return true;
  }

  deleteSelectedNode() {
    if (!this.selectedNode) return false;
    const obj = store.state.objects.find(o => o.id === this.selectedNode.objId);
    if (!obj) return false;
    store.pushHistory();
    const pathObj = this._ensureEditablePath(obj);
    const sp = pathObj?.subpaths?.[this.selectedNode.spIdx];
    if (!sp || sp.points.length <= (sp.closed ? 3 : 2)) return false;
    sp.points.splice(this.selectedNode.ptIdx, 1);
    this._recomputePathBounds(pathObj);
    this.selectedNode = null;
    store.notify('objects');
    this.render();
    return true;
  }

  toggleCloseSelectedPath() {
    const sel = store.getSelectedObjects();
    if (sel.length !== 1 || sel[0].type === 'image') return false;
    store.pushHistory();
    const pathObj = this._ensureEditablePath(sel[0]);
    if (!pathObj || !pathObj.subpaths.length) return false;
    const spIdx = this.selectedNode?.spIdx ?? 0;
    const sp = pathObj.subpaths[spIdx];
    if (sp && sp.points.length >= 3) {
      sp.closed = !sp.closed;
      store.notify('objects');
      this.render();
      return true;
    }
    return false;
  }

  _constrainAngle(x0, y0, x1, y1, stepDeg = 15) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return { x: x1, y: y1, angleRad: 0 };
    const stepRad = (stepDeg * Math.PI) / 180;
    const snappedAngle = Math.round(Math.atan2(dy, dx) / stepRad) * stepRad;
    return {
      x: x0 + Math.cos(snappedAngle) * len,
      y: y0 + Math.sin(snappedAngle) * len,
      angleRad: snappedAngle,
    };
  }

  /**
   * Resolves a snapped target point from (x0, y0) toward wRaw.
   * When Shift is held, locks to 15° increments AND intersects the locked ray with
   * opposite edges/vertices so parallel-edge measurements snap with 0.00mm accuracy!
   */
  _resolveSnappedEndpoint(x0, y0, wRaw, { shift = false, alt = false } = {}) {
    const snapRad = 12 / this.zoom;
    if (shift) {
      const constrained = this._constrainAngle(x0, y0, wRaw.x, wRaw.y, 15);
      if (!alt) {
        const raySnap = findSnapAlongRay(
          x0, y0, constrained.angleRad, wRaw.x, wRaw.y,
          store.state.objects, store.state.layers, snapRad
        );
        if (raySnap) {
          return { x: raySnap.x, y: raySnap.y, snap: raySnap, shiftLocked: true };
        }
      }
      return { x: constrained.x, y: constrained.y, snap: null, shiftLocked: true };
    }

    if (!alt) {
      const snapPt = findNearestSnapPoint(
        wRaw.x, wRaw.y, store.state.objects, store.state.layers, snapRad
      );
      if (snapPt) {
        return { x: snapPt.x, y: snapPt.y, snap: snapPt, shiftLocked: false };
      }
    }
    return { x: wRaw.x, y: wRaw.y, snap: null, shiftLocked: false };
  }

  _updateAutoPan() {
    const autoPanModes = ['measure', 'polyline', 'draw', 'drag', 'drag-node', 'resize', 'marquee'];
    if (!this.mode || !autoPanModes.includes(this.mode) || !this.lastMouseScreen) {
      this._stopAutoPan();
      return;
    }

    const { x: sx, y: sy } = this.lastMouseScreen;
    const margin = 34;
    const leftEdge = RULER_SIZE + margin;
    const topEdge = RULER_SIZE + margin;
    const rightEdge = this.viewW - margin;
    const bottomEdge = this.viewH - margin;

    let vx = 0, vy = 0;
    if (sx < leftEdge) vx = Math.min(20, Math.max(3, (leftEdge - sx) * 0.35));
    else if (sx > rightEdge) vx = -Math.min(20, Math.max(3, (sx - rightEdge) * 0.35));

    if (sy < topEdge) vy = Math.min(20, Math.max(3, (topEdge - sy) * 0.35));
    else if (sy > bottomEdge) vy = -Math.min(20, Math.max(3, (sy - bottomEdge) * 0.35));

    if (vx === 0 && vy === 0) {
      this._stopAutoPan();
      return;
    }

    if (!this._autoPanRaf) {
      const step = () => {
        if (!this.mode || !this.lastMouseScreen) {
          this._autoPanRaf = null;
          return;
        }
        const { x: mx, y: my } = this.lastMouseScreen;
        let dx = 0, dy = 0;
        if (mx < leftEdge) dx = Math.min(22, Math.max(3, (leftEdge - mx) * 0.32));
        else if (mx > rightEdge) dx = -Math.min(22, Math.max(3, (mx - rightEdge) * 0.32));
        if (my < topEdge) dy = Math.min(22, Math.max(3, (topEdge - my) * 0.32));
        else if (my > bottomEdge) dy = -Math.min(22, Math.max(3, (my - bottomEdge) * 0.32));

        if (dx === 0 && dy === 0) {
          this._autoPanRaf = null;
          return;
        }

        this.panX += dx;
        this.panY += dy;
        const wRaw = this.screenToWorld(mx, my);
        this.curWorld = wRaw;
        this.onCursorMove(wRaw.x, wRaw.y);
        this._applyActiveModeMove(wRaw, this.lastMouseMods);
        this.render();
        this._autoPanRaf = requestAnimationFrame(step);
      };
      this._autoPanRaf = requestAnimationFrame(step);
    }
  }

  _stopAutoPan() {
    if (this._autoPanRaf) {
      cancelAnimationFrame(this._autoPanRaf);
      this._autoPanRaf = null;
    }
  }

  _applyActiveModeMove(wRaw, mods) {
    const shift = !!(mods.shiftKey || this.shiftPressed);
    const alt = !!mods.altKey;

    if (this.mode === 'measure' && this.measureLine) {
      const res = this._resolveSnappedEndpoint(
        this.measureLine.x0, this.measureLine.y0, wRaw, { shift, alt }
      );
      this.hoverSnap = res.snap;
      this.measureLine.x1 = res.x;
      this.measureLine.y1 = res.y;
      this.measureLine.shiftLocked = res.shiftLocked;
    } else if (this.mode === 'polyline' && this.polyPoints.length) {
      const prev = this.polyPoints[this.polyPoints.length - 1];
      const res = this._resolveSnappedEndpoint(prev.x, prev.y, wRaw, { shift, alt });
      this.hoverSnap = res.snap;
    } else if (this.mode === 'draw' && this.draftShape) {
      const wCur = { x: this.snap(wRaw.x), y: this.snap(wRaw.y) };
      let dx = wCur.x - this.dragStartWorld.x;
      let dy = wCur.y - this.dragStartWorld.y;
      if (shift) {
        const s = Math.max(Math.abs(dx), Math.abs(dy));
        dx = Math.sign(dx || 1) * s;
        dy = Math.sign(dy || 1) * s;
      }
      this.draftShape.cx = this.dragStartWorld.x + dx / 2;
      this.draftShape.cy = this.dragStartWorld.y + dy / 2;
      this.draftShape.w = Math.abs(dx);
      this.draftShape.h = Math.abs(dy);
    } else if (this.mode === 'drag-node' && this.draggingNode) {
      const wx = alt ? wRaw.x : this.snap(wRaw.x);
      const wy = alt ? wRaw.y : this.snap(wRaw.y);
      const { obj, spIdx, ptIdx } = this.draggingNode;
      const pt = obj.subpaths?.[spIdx]?.points?.[ptIdx];
      if (pt) {
        pt.x = wx - obj.cx;
        pt.y = wy - obj.cy;
      }
    } else if (this.mode === 'drag') {
      let dx = wRaw.x - this.dragStartWorld.x;
      let dy = wRaw.y - this.dragStartWorld.y;
      const guides = {};
      const machine = store.state.machine;
      const b0 = this.initialBounds;

      if (b0 && !alt) {
        const edgeTol = Math.max(0.8, 10 / this.zoom);
        const step = (store.state.editor.snapToGrid && store.state.editor.gridStep) ? store.state.editor.gridStep : 0;

        // X Axis: First check magnetic snap to Bed Origin (X=0) or Right Bed Edge (X=bedWidth)
        const rawMinX = b0.minX + dx;
        const rawMaxX = b0.maxX + dx;
        if (Math.abs(rawMinX - 0) <= edgeTol) {
          dx = -b0.minX;
          guides.x = 0;
        } else if (Math.abs(rawMaxX - machine.bedWidth) <= edgeTol) {
          dx = machine.bedWidth - b0.maxX;
          guides.x = machine.bedWidth;
        } else if (step > 0) {
          // Snap object's LEFT or RIGHT edge (preferring Left edge) to exact grid lines (0, step, 2*step...)
          const sMinX = Math.round(rawMinX / step) * step;
          const sMaxX = Math.round(rawMaxX / step) * step;
          const dMin = Math.abs(sMinX - rawMinX);
          const dMax = Math.abs(sMaxX - rawMaxX);
          dx = dMin <= dMax ? (sMinX - b0.minX) : (sMaxX - b0.maxX);
          if (Math.abs(b0.minX + dx) < 1e-4) guides.x = 0;
        }

        // Y Axis: First check magnetic snap to Bed Origin (Y=0) or Top Bed Edge (Y=bedHeight)
        const rawMinY = b0.minY + dy;
        const rawMaxY = b0.maxY + dy;
        if (Math.abs(rawMinY - 0) <= edgeTol) {
          dy = -b0.minY;
          guides.y = 0;
        } else if (Math.abs(rawMaxY - machine.bedHeight) <= edgeTol) {
          dy = machine.bedHeight - b0.maxY;
          guides.y = machine.bedHeight;
        } else if (step > 0) {
          // Snap object's BOTTOM or TOP edge (preferring Bottom edge) to exact grid lines (0, step, 2*step...)
          const sMinY = Math.round(rawMinY / step) * step;
          const sMaxY = Math.round(rawMaxY / step) * step;
          const dMin = Math.abs(sMinY - rawMinY);
          const dMax = Math.abs(sMaxY - rawMaxY);
          dy = dMin <= dMax ? (sMinY - b0.minY) : (sMaxY - b0.maxY);
          if (Math.abs(b0.minY + dy) < 1e-4) guides.y = 0;
        }
      } else if (store.state.editor.snapToGrid && store.state.editor.gridStep && !alt) {
        const step = store.state.editor.gridStep;
        dx = Math.round(dx / step) * step;
        dy = Math.round(dy / step) * step;
      }

      this.snapGuides = (guides.x !== undefined || guides.y !== undefined) ? guides : null;

      if (!this._dragHistoryPushed && (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01)) {
        store.pushHistory();
        this._dragHistoryPushed = true;
      }
      const byId = new Map(store.state.objects.map(o => [o.id, o]));
      for (const init of this.initialObjStates) {
        const obj = byId.get(init.id);
        if (obj) {
          obj.cx = init.cx + dx;
          obj.cy = init.cy + dy;
        }
      }
      store.notify('transform');
    } else if (this.mode === 'marquee') {
      this.marqueeEnd = wRaw;
    }
  }

  _bindEvents() {
    window.addEventListener('resize', () => this.resize());

    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      if (e.key === 'Shift') {
        this.shiftPressed = true;
        if (this.mode === 'polyline' || this.mode === 'measure') {
          this._applyActiveModeMove(this.curWorld, { ...this.lastMouseMods, shiftKey: true });
          this.render();
        }
      }
      if (e.code === 'Space' && !this.spacePressed) {
        this.spacePressed = true;
        this.canvas.style.cursor = 'grab';
      }
      if (e.key === 'Escape') {
        if (this.mode === 'polyline') {
          this._finishPolyline(false);
        } else {
          this.draftShape = null;
          this.measureLine = null;
          this.hoverInspect = null;
          this.pinnedInspect = null;
          this.hoverSnap = null;
          this.mode = null;
          store.state.editor.tool = 'select';
          store.notify('tool');
        }
        this.render();
      }
      if (e.key === 'Enter' && this.mode === 'polyline') {
        this._finishPolyline(false);
      }

      // Arrow keys: smooth Canvas Pan/Navigation (Shift = fast pan; Alt+Arrow = micro-nudge selected object)
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (e.altKey) {
          const sel = store.getSelectedObjects();
          if (sel.length) {
            const stepMm = e.shiftKey ? 0.1 : 1.0;
            const dx = e.key === 'ArrowRight' ? stepMm : e.key === 'ArrowLeft' ? -stepMm : 0;
            const dy = e.key === 'ArrowUp' ? stepMm : e.key === 'ArrowDown' ? -stepMm : 0;
            store.pushHistory();
            for (const o of sel) { o.cx += dx; o.cy += dy; }
            store.notify('transform');
            this.render();
          }
          return;
        }
        const panPx = e.shiftKey ? 180 : 65;
        if (e.key === 'ArrowLeft') this.panX += panPx;
        if (e.key === 'ArrowRight') this.panX -= panPx;
        if (e.key === 'ArrowUp') this.panY += panPx;
        if (e.key === 'ArrowDown') this.panY -= panPx;
        this.render();
        return;
      }

      // Keyboard Zoom (+ / - / 0) for effortless touchpad-friendly zooming!
      if ((e.key === '+' || e.key === '=' || e.key === '-') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        this.zoomBy(e.key === '-' ? 1 / 1.2 : 1.2);
        return;
      }
      if (e.key === '0' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        this.fitBed();
        return;
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.key === 'Shift') {
        this.shiftPressed = false;
        if (this.mode === 'polyline' || this.mode === 'measure') {
          this._applyActiveModeMove(this.curWorld, { ...this.lastMouseMods, shiftKey: false });
          this.render();
        }
      }
      if (e.code === 'Space') {
        this.spacePressed = false;
        this.canvas.style.cursor = 'default';
      }
    });

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      // 1. Touchpad Pinch-to-Zoom (Windows Precision Touchpad / macOS sends ctrlKey=true on pinch)
      if (e.ctrlKey) {
        const factor = Math.exp(-e.deltaY * 0.008);
        this.zoomAt(sx, sy, factor);
        return;
      }

      // 2. Smart Touchpad Two-Finger Pan vs Discrete Mouse Wheel Zoom
      const looksLikeTouchpad = e.deltaX !== 0 || (e.deltaMode === 0 && Math.abs(e.deltaY) < 48);
      const shouldPan = this.navMode === 'touchpad' || (this.navMode === 'auto' && looksLikeTouchpad);

      if (shouldPan) {
        this.panX -= e.deltaX;
        this.panY -= e.deltaY;
        this.render();
        return;
      }

      // 3. Mouse Wheel Zoom (with Shift/Alt pan modifiers)
      if (e.shiftKey) {
        this.panX -= e.deltaY;
        this.render();
        return;
      }
      if (e.altKey) {
        this.panY -= e.deltaY;
        this.render();
        return;
      }
      const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
      this.zoomAt(sx, sy, factor);
    }, { passive: false });

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('mousedown', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const wRaw = this.screenToWorld(sx, sy);
      const wSnap = { x: this.snap(wRaw.x), y: this.snap(wRaw.y) };
      const tool = store.state.editor.tool;

      // Right-click on vertex in Node Editor deletes that node!
      if (e.button === 2 && tool === 'node') {
        const hit = this._hitNodeOrMidpoint(sx, sy);
        if (hit && hit.kind === 'vertex') {
          this.selectedNode = { objId: hit.obj.id, spIdx: hit.spIdx, ptIdx: hit.ptIdx };
          this.deleteSelectedNode();
          return;
        }
      }

      // Middle click, Right click, Space+click, or Pan tool -> Pan (short Right-click opens LightBurn Context Menu!)
      if (e.button === 1 || e.button === 2 || this.spacePressed || tool === 'pan') {
        this.mode = 'pan';
        this.dragStartScreen = { x: sx, y: sy, panX: this.panX, panY: this.panY };
        this._rightClickCtx = e.button === 2
          ? { sx, sy, clientX: e.clientX, clientY: e.clientY, world: wRaw, dragged: false }
          : null;
        this.canvas.style.cursor = 'grabbing';
        return;
      }

      if (e.button !== 0) return;

      // Node Editor tool (drag vertices, click midpoint + to insert vertex)
      if (tool === 'node') {
        const hit = this._hitNodeOrMidpoint(sx, sy);
        if (hit && hit.kind === 'vertex') {
          store.pushHistory();
          const pathObj = this._ensureEditablePath(hit.obj);
          if (pathObj) {
            this.selectedNode = { objId: pathObj.id, spIdx: hit.spIdx, ptIdx: hit.ptIdx };
            this.draggingNode = { obj: pathObj, spIdx: hit.spIdx, ptIdx: hit.ptIdx };
            this.mode = 'drag-node';
            this.render();
            return;
          }
        } else if (hit && hit.kind === 'midpoint') {
          store.pushHistory();
          const pathObj = this._ensureEditablePath(hit.obj);
          if (pathObj) {
            const sp = pathObj.subpaths[hit.spIdx];
            const newIdx = hit.insertAfter + 1;
            sp.points.splice(newIdx, 0, {
              x: hit.worldPt.x - pathObj.cx,
              y: hit.worldPt.y - pathObj.cy,
            });
            this.selectedNode = { objId: pathObj.id, spIdx: hit.spIdx, ptIdx: newIdx };
            this.draggingNode = { obj: pathObj, spIdx: hit.spIdx, ptIdx: newIdx };
            this.mode = 'drag-node';
            this.render();
            return;
          }
        }
        // Otherwise pick a vector object to edit its nodes
        const tolMm = Math.max(1.5, 8 / this.zoom);
        const objs = store.state.objects;
        for (let i = objs.length - 1; i >= 0; i--) {
          const o = objs[i];
          const l = store.state.layers[o.layerId];
          if (!l || !l.show || o.type === 'image') continue;
          if (hitTestObject(wRaw.x, wRaw.y, o, tolMm, true)) {
            store.setSelection([o.id], { expandGroups: false });
            this.selectedNode = null;
            this.render();
            return;
          }
        }
        this.selectedNode = null;
        this.render();
        return;
      }

      // Click-to-jog laser head
      if (tool === 'jog') {
        this.onJogClick(wRaw.x, wRaw.y);
        return;
      }

      // Measure tool: click inspects edge/curved corner (radius/length/perimeter), drag measures point-to-point with snap & Shift angle lock
      if (tool === 'measure') {
        const snapRad = 11 / this.zoom;
        const snapPt = e.altKey ? null : findNearestSnapPoint(wRaw.x, wRaw.y, store.state.objects, store.state.layers, snapRad);
        const startPt = snapPt ? { x: snapPt.x, y: snapPt.y } : wRaw;
        this.mode = 'measure';
        this.measureDragMoved = false;
        this.measureStartScreen = { x: sx, y: sy };
        this.measureLine = { x0: startPt.x, y0: startPt.y, x1: startPt.x, y1: startPt.y, shiftLocked: false };
        this.render();
        return;
      }

      // Text placement tool
      if (tool === 'text') {
        this.onTextRequested(wSnap.x, wSnap.y);
        return;
      }

      // Polyline drawing tool (supports vertex/edge snap + Shift 15° angle constraint)
      if (tool === 'line') {
        const snapRad = 12 / this.zoom;
        if (this.mode !== 'polyline') {
          const snapPt = e.altKey ? null : findNearestSnapPoint(wRaw.x, wRaw.y, store.state.objects, store.state.layers, snapRad);
          const firstPt = snapPt ? { x: snapPt.x, y: snapPt.y } : wSnap;
          this.mode = 'polyline';
          this.polyPoints = [firstPt];
        } else {
          const prev = this.polyPoints[this.polyPoints.length - 1];
          const res = this._resolveSnappedEndpoint(prev.x, prev.y, wRaw, { shift: e.shiftKey, alt: e.altKey });
          const nextPt = res.snap || res.shiftLocked ? { x: res.x, y: res.y } : wSnap;
          // Close if clicking near first vertex
          if (this.polyPoints.length >= 3 && Math.hypot(nextPt.x - this.polyPoints[0].x, nextPt.y - this.polyPoints[0].y) < 8 / this.zoom) {
            this._finishPolyline(true);
            return;
          }
          this.polyPoints.push(nextPt);
        }
        this.render();
        return;
      }

      // Primitive shape drawing tools
      if (tool === 'rect' || tool === 'ellipse' || tool === 'polygon') {
        this.mode = 'draw';
        this.dragStartWorld = wSnap;
        this.draftShape = {
          type: tool,
          layerId: store.state.editor.activeLayerId,
          cx: wSnap.x,
          cy: wSnap.y,
          w: 0,
          h: 0,
          rotation: 0,
          rx: store.state.editor.rectRadius || 0,
          sides: store.state.editor.polygonSides || 6,
        };
        return;
      }

      // Select tool
      const handle = this._hitHandle(sx, sy);
      if (handle) {
        const sel = store.getSelectedObjects();
        if (sel.some(o => o.locked)) return; // Locked shapes cannot be resized or rotated!
        this.initialBounds = getCombinedBounds(sel);
        this.initialObjStates = sel.map(o => ({
          id: o.id, cx: o.cx, cy: o.cy, w: o.w, h: o.h, rotation: o.rotation || 0,
        }));
        this.dragStartWorld = wRaw;
        this.activeHandle = handle.id;
        store.pushHistory();
        this.mode = handle.id === 'rot' ? 'rotate' : 'resize';
        return;
      }

      // Hit test objects (topmost first)
      const tolMm = Math.max(1.5, 7 / this.zoom);
      let hitObj = null;
      const objs = store.state.objects;
      for (let i = objs.length - 1; i >= 0; i--) {
        const o = objs[i];
        const l = store.state.layers[o.layerId];
        if (!l || !l.show) continue;
        const fillHit = l.mode === 'fill' || l.mode === 'fill+line' || o.type === 'image' || o.type === 'text';
        if (hitTestObject(wRaw.x, wRaw.y, o, tolMm, fillHit)) {
          hitObj = o;
          break;
        }
      }

      if (hitObj) {
        let selIds = [...store.state.editor.selectedIds];
        const hitGroupMembers = store.expandGroupSelection([hitObj.id]);
        if (e.shiftKey) {
          if (selIds.includes(hitObj.id)) {
            const removeSet = new Set(hitGroupMembers);
            selIds = selIds.filter(id => !removeSet.has(id));
          } else {
            selIds = [...new Set([...selIds, ...hitGroupMembers])];
          }
          store.setSelection(selIds);
        } else if (!selIds.includes(hitObj.id)) {
          store.setSelection([hitObj.id]);
          this._pendingClickNarrowId = null;
        } else {
          // Clicking an object inside a multi-selection without dragging isolates it on mouseup (Illustrator/LightBurn UX)
          this._pendingClickNarrowId = selIds.length > hitGroupMembers.length ? hitObj.id : null;
        }
        const selObjs = store.getSelectedObjects();
        if (!selObjs.some(o => o.locked)) {
          this.initialBounds = getCombinedBounds(selObjs);
          this.initialObjStates = selObjs.map(o => ({ id: o.id, cx: o.cx, cy: o.cy }));
          this.dragStartWorld = wRaw;
          this.mode = 'drag';
          this._dragHistoryPushed = false;
        }
      } else {
        if (!e.shiftKey) store.setSelection([]);
        this.mode = 'marquee';
        this.marqueeShift = e.shiftKey;
        this.dragStartWorld = wRaw;
        this.marqueeEnd = wRaw;
      }
      this.render();
    });

    this.canvas.addEventListener('dblclick', () => {
      if (this.mode === 'polyline') {
        this._finishPolyline(false);
      }
    });

    window.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const wRaw = this.screenToWorld(sx, sy);
      this.curWorld = wRaw;
      this.lastMouseScreen = { x: sx, y: sy };
      this.lastMouseMods = { shiftKey: e.shiftKey, altKey: e.altKey };
      this.onCursorMove(wRaw.x, wRaw.y);

      if (!this.mode) {
        if (store.state.editor.tool === 'select' && !this.spacePressed) {
          const h = this._hitHandle(sx, sy);
          this.canvas.style.cursor = h ? h.cursor : 'default';
        } else if ((store.state.editor.tool === 'measure' || store.state.editor.tool === 'line') && !this.spacePressed) {
          this.canvas.style.cursor = 'crosshair';
          const snapRad = 12 / this.zoom;
          this.hoverSnap = e.altKey ? null : findNearestSnapPoint(wRaw.x, wRaw.y, store.state.objects, store.state.layers, snapRad);
          if (store.state.editor.tool === 'measure') {
            const tolMm = Math.max(1.5, 9 / this.zoom);
            this.hoverInspect = inspectGeometryAtPoint(wRaw.x, wRaw.y, store.state.objects, store.state.layers, tolMm);
          } else {
            this.hoverInspect = null;
          }
          this.render();
        } else if (this.hoverSnap || this.hoverInspect) {
          this.hoverSnap = null;
          this.hoverInspect = null;
          this.render();
        }
        return;
      }

      if (this.mode === 'pan') {
        if (this._rightClickCtx && Math.hypot(sx - this._rightClickCtx.sx, sy - this._rightClickCtx.sy) > 4) {
          this._rightClickCtx.dragged = true;
        }
        this.panX = this.dragStartScreen.panX + (sx - this.dragStartScreen.x);
        this.panY = this.dragStartScreen.panY + (sy - this.dragStartScreen.y);
        this.render();
        return;
      }

      if (this.mode === 'measure') {
        if (this.measureStartScreen && Math.hypot(sx - this.measureStartScreen.x, sy - this.measureStartScreen.y) > 4) {
          this.measureDragMoved = true;
          this.pinnedInspect = null;
        }
        this._applyActiveModeMove(wRaw, e);
        this._updateAutoPan();
        this.render();
        return;
      }

      if (this.mode === 'polyline') {
        this._applyActiveModeMove(wRaw, e);
        this._updateAutoPan();
        this.render();
        return;
      }

      if (this.mode === 'draw' || this.mode === 'drag-node' || this.mode === 'drag' || this.mode === 'marquee') {
        this._applyActiveModeMove(wRaw, e);
        this._updateAutoPan();
        this.render();
        return;
      }

      if (this.mode === 'resize' && this.initialBounds) {
        const b = this.initialBounds;
        const h = this.activeHandle;
        let minX = b.minX, maxX = b.maxX, minY = b.minY, maxY = b.maxY;
        const wx = this.snap(wRaw.x), wy = this.snap(wRaw.y);

        if (h.includes('e')) maxX = Math.max(minX + 1, wx);
        if (h.includes('w')) minX = Math.min(maxX - 1, wx);
        if (h.includes('n')) maxY = Math.max(minY + 1, wy);
        if (h.includes('s')) minY = Math.min(maxY - 1, wy);

        let scaleX = (maxX - minX) / Math.max(0.1, b.width);
        let scaleY = (maxY - minY) / Math.max(0.1, b.height);

        const isCorner = h.length === 2;
        if (isCorner && (store.state.editor.aspectLock || e.shiftKey)) {
          const uni = Math.max(scaleX, scaleY);
          scaleX = scaleY = uni;
          if (h.includes('w')) minX = maxX - b.width * uni;
          else maxX = minX + b.width * uni;
          if (h.includes('s')) minY = maxY - b.height * uni;
          else maxY = minY + b.height * uni;
        }

        const anchorX = h.includes('w') ? b.maxX : h.includes('e') ? b.minX : b.cx;
        const anchorY = h.includes('s') ? b.maxY : h.includes('n') ? b.minY : b.cy;

        const byId = new Map(store.state.objects.map(o => [o.id, o]));
        for (const init of this.initialObjStates) {
          const obj = byId.get(init.id);
          if (!obj) continue;
          obj.w = Math.max(0.5, init.w * scaleX);
          obj.h = Math.max(0.5, init.h * scaleY);
          obj.cx = anchorX + (init.cx - anchorX) * scaleX;
          obj.cy = anchorY + (init.cy - anchorY) * scaleY;
        }
        store.notify('transform');
        this.render();
        return;
      }

      if (this.mode === 'rotate' && this.initialBounds) {
        const cx = this.initialBounds.cx;
        const cy = this.initialBounds.cy;
        const a0 = Math.atan2(this.dragStartWorld.y - cy, this.dragStartWorld.x - cx);
        const a1 = Math.atan2(wRaw.y - cy, wRaw.x - cx);
        let deltaDeg = ((a1 - a0) * 180) / Math.PI;
        if (e.shiftKey) deltaDeg = Math.round(deltaDeg / 15) * 15;

        const rad = (deltaDeg * Math.PI) / 180;
        const cos = Math.cos(rad), sin = Math.sin(rad);
        const byId = new Map(store.state.objects.map(o => [o.id, o]));

        for (const init of this.initialObjStates) {
          const obj = byId.get(init.id);
          if (!obj) continue;
          const rx = init.cx - cx, ry = init.cy - cy;
          obj.cx = cx + rx * cos - ry * sin;
          obj.cy = cy + rx * sin + ry * cos;
          obj.rotation = Math.round((init.rotation + deltaDeg) * 10) / 10;
        }
        store.notify('transform');
        this.render();
        return;
      }

      if (this.mode === 'marquee') {
        this.marqueeEnd = wRaw;
        this.render();
      }
    });

    window.addEventListener('mouseup', () => {
      this._stopAutoPan();
      if (!this.mode || this.mode === 'polyline') return;

      if (this.mode === 'pan') {
        this.canvas.style.cursor = this.spacePressed ? 'grab' : 'default';
        if (this._rightClickCtx && !this._rightClickCtx.dragged) {
          const ctxInfo = this._rightClickCtx;
          // If right-clicked on an unselected object, select it first (LightBurn behavior!)
          const tolMm = Math.max(1.5, 7 / this.zoom);
          const objs = store.state.objects;
          for (let i = objs.length - 1; i >= 0; i--) {
            const o = objs[i];
            const l = store.state.layers[o.layerId];
            if (!l || !l.show) continue;
            const fillHit = l.mode === 'fill' || l.mode === 'fill+line' || o.type === 'image' || o.type === 'text';
            if (hitTestObject(ctxInfo.world.x, ctxInfo.world.y, o, tolMm, fillHit)) {
              if (!store.state.editor.selectedIds.includes(o.id)) {
                store.setSelection([o.id]);
              }
              break;
            }
          }
          this.onContextMenu(ctxInfo.clientX, ctxInfo.clientY, ctxInfo.world);
        }
        this._rightClickCtx = null;
      } else if (this.mode === 'measure') {
        if (!this.measureDragMoved) {
          // Pure click in Measure tool: pin/lock the hovered edge or curved corner inspection!
          this.measureLine = null;
          const tolMm = Math.max(1.5, 9 / this.zoom);
          this.pinnedInspect = inspectGeometryAtPoint(
            this.curWorld.x, this.curWorld.y, store.state.objects, store.state.layers, tolMm
          );
        }
      } else if (this.mode === 'drag-node' && this.draggingNode) {
        this._recomputePathBounds(this.draggingNode.obj);
        this.draggingNode = null;
        store.notify('transform');
      } else if (this.mode === 'draw' && this.draftShape) {
        if (this.draftShape.w >= 0.5 && this.draftShape.h >= 0.5) {
          const names = { rect: 'Dreptunghi', ellipse: 'Elipsa', polygon: 'Poligon' };
          store.addObject({
            ...this.draftShape,
            id: genId(this.draftShape.type),
            name: names[this.draftShape.type] || 'Forma',
            flipX: false,
            flipY: false,
          });
        }
        this.draftShape = null;
        store.state.editor.tool = 'select';
        store.notify('tool');
      } else if (this.mode === 'marquee' && this.marqueeEnd) {
        const minX = Math.min(this.dragStartWorld.x, this.marqueeEnd.x);
        const maxX = Math.max(this.dragStartWorld.x, this.marqueeEnd.x);
        const minY = Math.min(this.dragStartWorld.y, this.marqueeEnd.y);
        const maxY = Math.max(this.dragStartWorld.y, this.marqueeEnd.y);
        if (maxX - minX > 1 || maxY - minY > 1) {
          // LightBurn convention:
          // Left -> Right (Red solid box): Enclosing selection (only objects 100% inside)
          // Right -> Left (Green dashed box): Crossing selection (any object touched/crossed)
          const isCrossing = this.marqueeEnd.x < this.dragStartWorld.x;
          const selectMode = isCrossing ? 'crossing' : 'enclosing';
          const rect = { minX, maxX, minY, maxY };
          const hits = this.marqueeShift ? [...store.state.editor.selectedIds] : [];
          const hitSet = new Set(hits);

          for (const obj of store.state.objects) {
            const l = store.state.layers[obj.layerId];
            if (!l || !l.show) continue;
            const treatFilled = l.mode === 'fill' || l.mode === 'fill+line' || obj.type === 'image';
            if (testMarqueeSelection(obj, rect, selectMode, treatFilled)) {
              if (!hitSet.has(obj.id)) {
                hitSet.add(obj.id);
                hits.push(obj.id);
              }
            }
          }
          store.setSelection(hits);
        }
        this.marqueeEnd = null;
        this.marqueeShift = false;
      } else if (this.mode === 'drag' && !this._dragHistoryPushed && this._pendingClickNarrowId) {
        store.setSelection([this._pendingClickNarrowId]);
      }

      this._pendingClickNarrowId = null;
      this.mode = null;
      this.activeHandle = null;
      this.snapGuides = null;
      this.render();
    });
  }

  zoomAt(sx, sy, factor) {
    const before = this.screenToWorld(sx, sy);
    this.zoom = Math.max(0.15, Math.min(40, this.zoom * factor));
    const after = this.worldToScreen(before.x, before.y);
    this.panX += sx - after.x;
    this.panY += sy - after.y;
    this.render();
  }

  zoomBy(factor) {
    const cx = RULER_SIZE + (this.viewW - RULER_SIZE) / 2;
    const cy = RULER_SIZE + (this.viewH - RULER_SIZE) / 2;
    this.zoomAt(cx, cy, factor);
  }

  _finishPolyline(closed) {
    this._stopAutoPan();
    if (this.polyPoints.length >= 2) {
      const obj = createPathObjectFromWorldSubpaths(
        [{ points: this.polyPoints, closed }],
        { name: closed ? 'Poligon liber' : 'Linie', layerId: store.state.editor.activeLayerId }
      );
      if (obj) store.addObject(obj);
    }
    this.polyPoints = [];
    this.mode = null;
    store.state.editor.tool = 'select';
    store.notify('tool');
    this.render();
  }

  // ---------- Cached Live Dither Preview for Raster Images ----------
  _getRasterPreviewCanvas(obj, layer) {
    const key = [
      layer.dither, layer.brightness, layer.contrast, layer.gamma,
      layer.invert, layer.threshold, layer.dpi, obj.flipX, obj.flipY,
      Math.round(obj.w), Math.round(obj.h),
    ].join('|');

    if (obj._previewCanvas && obj._previewKey === key) {
      return obj._previewCanvas;
    }

    const res = processRasterImage(obj, layer, { maxDim: 550 });
    if (!res) return null;

    const c = document.createElement('canvas');
    c.width = res.widthPx;
    c.height = res.heightPx;
    const cctx = c.getContext('2d');
    const imgData = cctx.createImageData(res.widthPx, res.heightPx);
    const d = imgData.data;

    for (let i = 0; i < res.burn.length; i++) {
      const b = res.burn[i];
      const p = i * 4;
      if (b === 0) {
        d[p] = 240; d[p + 1] = 244; d[p + 2] = 248; d[p + 3] = 28;
      } else {
        // Warm charred-wood / amber-white visual representation on dark bed
        const inv = 255 - b;
        d[p] = Math.round(255 - b * 0.15);
        d[p + 1] = Math.round(230 - b * 0.45);
        d[p + 2] = Math.round(200 - b * 0.65);
        d[p + 3] = Math.max(40, b);
      }
    }
    cctx.putImageData(imgData, 0, 0);
    obj._previewCanvas = c;
    obj._previewKey = key;
    return c;
  }

  // ---------- Main Render Loop ----------
  render() {
    const ctx = this.ctx;
    const { machine, editor, layers, objects, laser } = store.state;
    const w = this.viewW, h = this.viewH;

    // Background
    ctx.fillStyle = '#11161f';
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER_SIZE, RULER_SIZE, w - RULER_SIZE, h - RULER_SIZE);
    ctx.clip();

    // Workspace Bed Rectangle
    const bedBL = this.worldToScreen(0, 0);
    const bedTR = this.worldToScreen(machine.bedWidth, machine.bedHeight);
    const bedX = bedBL.x;
    const bedY = bedTR.y;
    const bedW = bedTR.x - bedBL.x;
    const bedH = bedBL.y - bedTR.y;

    ctx.fillStyle = '#161c27';
    ctx.fillRect(bedX, bedY, bedW, bedH);

    // Camera Alignment Overlay (Rectified Top-Down Bed Snapshot)
    if (this.cameraOverlay) {
      ctx.save();
      ctx.globalAlpha = Math.max(0.05, Math.min(1, this.cameraOpacity));
      ctx.drawImage(this.cameraOverlay, bedX, bedY, bedW, bedH);
      ctx.restore();
    }

    // Adaptive Grid (strictly anchored to exact Bed Origin 0,0 & synced with user Snap step when zoomed in!)
    if (editor.showGrid) {
      const snapStep = Math.max(0.5, Number(editor.gridStep) || 5);
      let minorStep, majorStep;
      if (this.zoom < 0.7) {
        majorStep = 100; minorStep = 20;
      } else if (this.zoom < 2.2) {
        majorStep = 50; minorStep = 10;
      } else if (snapStep * this.zoom >= 10) {
        minorStep = snapStep;
        majorStep = snapStep * (snapStep <= 2 ? 5 : 2);
      } else {
        majorStep = 10; minorStep = 2;
      }

      // Minor grid (crisp half-pixel aligned so (0,0) matches bed border & ruler ticks exactly!)
      if (minorStep * this.zoom >= 6) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x <= machine.bedWidth + 1e-6; x += minorStep) {
          const sx = Math.round(this.worldToScreen(x, 0).x) + 0.5;
          ctx.moveTo(sx, bedY); ctx.lineTo(sx, bedY + bedH);
        }
        for (let y = 0; y <= machine.bedHeight + 1e-6; y += minorStep) {
          const sy = Math.round(this.worldToScreen(0, y).y) + 0.5;
          ctx.moveTo(bedX, sy); ctx.lineTo(bedX + bedW, sy);
        }
        ctx.stroke();
      }

      // Major grid
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= machine.bedWidth + 1e-6; x += majorStep) {
        const sx = Math.round(this.worldToScreen(x, 0).x) + 0.5;
        ctx.moveTo(sx, bedY); ctx.lineTo(sx, bedY + bedH);
      }
      for (let y = 0; y <= machine.bedHeight + 1e-6; y += majorStep) {
        const sy = Math.round(this.worldToScreen(0, y).y) + 0.5;
        ctx.moveTo(bedX, sy); ctx.lineTo(bedX + bedW, sy);
      }
      ctx.stroke();
    }

    // Bed border (or Elna eXpressive 830L Embroidery Hoop frame!)
    if (store.state.appMode === 'embroidery') {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
      ctx.lineWidth = 1;
      ctx.strokeRect(bedX, bedY, bedW, bedH);

      const hoop = ELNA_830L_HOOPS.find(h => h.id === store.state.embroidery.hoopId) || ELNA_830L_HOOPS[1];
      const hCx = machine.bedWidth / 2;
      const hCy = machine.bedHeight / 2;
      const hMinX = hCx - hoop.width / 2, hMaxX = hCx + hoop.width / 2;
      const hMinY = hCy - hoop.height / 2, hMaxY = hCy + hoop.height / 2;

      const activeObjs = objects.filter(o => {
        const l = layers[o.layerId];
        return l && !l.isTool && l.output && l.show && o.type !== 'image';
      });
      const ob = getCombinedBounds(activeObjs);
      const fits = !ob || (ob.width <= hoop.width + 0.5 && ob.height <= hoop.height + 0.5 &&
        ob.minX >= hMinX - 0.5 && ob.maxX <= hMaxX + 0.5 && ob.minY >= hMinY - 0.5 && ob.maxY <= hMaxY + 0.5);

      const hTL = this.worldToScreen(hMinX, hMaxY);
      const hBR = this.worldToScreen(hMaxX, hMinY);
      const hwPx = hBR.x - hTL.x, hhPx = hBR.y - hTL.y;
      const rad = Math.min(34, hwPx * 0.12, hhPx * 0.12);

      const drawRoundRect = (x, y, rw, rh, r) => {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + rw - r, y);
        ctx.quadraticCurveTo(x + rw, y, x + rw, y + r);
        ctx.lineTo(x + rw, y + rh - r);
        ctx.quadraticCurveTo(x + rw, y + rh, x + rw - r, y + rh);
        ctx.lineTo(x + r, y + rh);
        ctx.quadraticCurveTo(x, y + rh, x, y + rh - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
      };

      ctx.save();
      // Outer realistic double-rim hoop frame (like Elna eXpressive 830L hoop!)
      const rim = Math.max(8, Math.min(18, hwPx * 0.045));
      drawRoundRect(hTL.x - rim, hTL.y - rim, hwPx + rim * 2, hhPx + rim * 2, rad + rim * 0.6);
      ctx.fillStyle = 'rgba(30, 41, 59, 0.55)';
      ctx.fill();
      ctx.strokeStyle = fits ? 'rgba(148, 163, 184, 0.45)' : 'rgba(239, 68, 68, 0.65)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Inner stitchable hoop area
      drawRoundRect(hTL.x, hTL.y, hwPx, hhPx, rad);
      ctx.fillStyle = fits ? 'rgba(15, 23, 42, 0.55)' : 'rgba(239, 68, 68, 0.08)';
      ctx.fill();
      ctx.strokeStyle = fits ? 'rgba(52, 211, 153, 0.85)' : '#ef4444';
      ctx.lineWidth = 2;
      ctx.setLineDash(fits ? [] : [8, 5]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Hoop Center Crosshair
      const hCenterS = this.worldToScreen(hCx, hCy);
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hCenterS.x - 10, hCenterS.y); ctx.lineTo(hCenterS.x + 10, hCenterS.y);
      ctx.moveTo(hCenterS.x, hCenterS.y - 10); ctx.lineTo(hCenterS.x, hCenterS.y + 10);
      ctx.stroke();

      // Centered Hoop Header Label (matches mockup!)
      const badge = `Elna eXpressive 830L · ${hoop.id} (${hoop.width} × ${hoop.height} mm)${fits ? '' : ' — ⚠ EXCEEDS HOOP'}`;
      ctx.font = 'bold 12px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = fits ? '#4ade80' : '#fca5a5';
      ctx.textAlign = 'center';
      ctx.fillText(badge, hTL.x + hwPx / 2, hTL.y - rim - 8);
      ctx.restore();
    } else {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(Math.round(bedX) + 0.5, Math.round(bedY) + 0.5, Math.round(bedW), Math.round(bedH));
    }

    // Visual Snap-to-Origin Alignment Guides while dragging!
    if (this.snapGuides) {
      ctx.save();
      ctx.strokeStyle = '#22c55e';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      if (this.snapGuides.x !== undefined) {
        const gx = Math.round(this.worldToScreen(this.snapGuides.x, 0).x) + 0.5;
        ctx.moveTo(gx, RULER_SIZE); ctx.lineTo(gx, h);
      }
      if (this.snapGuides.y !== undefined) {
        const gy = Math.round(this.worldToScreen(0, this.snapGuides.y).y) + 0.5;
        ctx.moveTo(RULER_SIZE, gy); ctx.lineTo(w, gy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Machine Home Origin Marker (0,0) — Red crosshair (Laser Mode)
    if (store.state.appMode !== 'embroidery') {
      const homePos = machine.originCorner === 'top-left'
        ? this.worldToScreen(0, machine.bedHeight)
        : this.worldToScreen(0, 0);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(homePos.x - 8, homePos.y); ctx.lineTo(homePos.x + 8, homePos.y);
      ctx.moveTo(homePos.x, homePos.y - 8); ctx.lineTo(homePos.x, homePos.y + 8);
      ctx.stroke();

      // LightBurn-style Green Square Origin Marker:
      // In 'current' / 'user' mode, automatically anchors on the active design's Job Origin (Bottom-Left by default!),
      // instead of staying stuck at (0,0) of the 600x600 bed!
      const job = store.state.job;
      const activeLaserObjs = objects.filter(o => {
        const l = layers[o.layerId];
        return l && !l.isTool && l.show && l.output;
      });
      if (job.startFrom !== 'absolute' && activeLaserObjs.length) {
        const b = getCombinedBounds(activeLaserObjs);
        const anc = getOriginAnchor(b, job.jobOrigin || 'bl');
        const ap = this.worldToScreen(anc.x, anc.y);
        ctx.save();
        ctx.fillStyle = '#22c55e';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.fillRect(ap.x - 5.5, ap.y - 5.5, 11, 11);
        ctx.strokeRect(ap.x - 5.5, ap.y - 5.5, 11, 11);
        ctx.font = 'bold 10px monospace';
        ctx.fillStyle = '#86efac';
        ctx.textAlign = 'left';
        ctx.fillText('Origin', ap.x + 8, ap.y + 3);
        ctx.restore();
      }
      // If User Origin was explicitly saved on the bed, show a subtle secondary marker too
      const uo = job.userOrigin;
      if (job.startFrom === 'user' && uo && (uo.x !== 0 || uo.y !== 0)) {
        const uy = machine.originCorner === 'top-left' ? (machine.bedHeight - uo.y) : uo.y;
        const up = this.worldToScreen(uo.x, uy);
        ctx.save();
        ctx.strokeStyle = '#22c55e';
        ctx.lineWidth = 1.4;
        ctx.strokeRect(up.x - 4, up.y - 4, 8, 8);
        ctx.font = '10px monospace';
        ctx.fillStyle = '#86efac';
        ctx.textAlign = 'left';
        ctx.fillText(`UO (${uo.x.toFixed(0)},${uo.y.toFixed(0)})`, up.x + 7, up.y + 3);
        ctx.restore();
      }
    }

    // Render Objects
    const selectedSet = new Set(editor.selectedIds);
    for (const obj of objects) {
      const layer = layers[obj.layerId];
      if (!layer || !layer.show) continue;
      this._renderObject(ctx, obj, layer, selectedSet.has(obj.id));
    }

    // Draft Shape Preview
    if (this.draftShape && this.draftShape.w > 0.1) {
      const layer = layers[this.draftShape.layerId] || layers.C00;
      ctx.save();
      ctx.setLineDash([5, 4]);
      this._renderObject(ctx, this.draftShape, layer, false);
      ctx.restore();
    }

    // Active Polyline Preview (with snap + Shift 15° ray snap & live mm readout)
    if (this.mode === 'polyline' && this.polyPoints.length) {
      const layer = layers[editor.activeLayerId] || layers.C00;
      const lastPt = this.polyPoints[this.polyPoints.length - 1];
      const res = this._resolveSnappedEndpoint(lastPt.x, lastPt.y, this.curWorld, {
        shift: this.shiftPressed,
        alt: this.lastMouseMods.altKey,
      });
      const nextW = (res.snap || res.shiftLocked)
        ? { x: res.x, y: res.y }
        : { x: this.snap(this.curWorld.x), y: this.snap(this.curWorld.y) };
      ctx.save();
      ctx.strokeStyle = layer.color;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      const p0 = this.worldToScreen(this.polyPoints[0].x, this.polyPoints[0].y);
      ctx.moveTo(p0.x, p0.y);
      for (let i = 1; i < this.polyPoints.length; i++) {
        const pi = this.worldToScreen(this.polyPoints[i].x, this.polyPoints[i].y);
        ctx.lineTo(pi.x, pi.y);
      }
      const cur = this.worldToScreen(nextW.x, nextW.y);
      ctx.lineTo(cur.x, cur.y);
      ctx.stroke();

      // Live segment length & angle tag while drawing
      const segD = Math.hypot(nextW.x - lastPt.x, nextW.y - lastPt.y);
      if (segD > 0.2) {
        const segAng = (Math.atan2(nextW.y - lastPt.y, nextW.x - lastPt.x) * 180) / Math.PI;
        const lbl = `${segD.toFixed(1)} mm · ${segAng.toFixed(0)}°${this.shiftPressed ? ' [Shift]' : ''}`;
        ctx.font = '11px monospace';
        const tw = ctx.measureText(lbl).width + 10;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.fillRect(cur.x + 10, cur.y - 22, tw, 18);
        ctx.strokeStyle = this.shiftPressed ? '#fbbf24' : '#38bdf8';
        ctx.lineWidth = 1;
        ctx.strokeRect(cur.x + 10, cur.y - 22, tw, 18);
        ctx.fillStyle = this.shiftPressed ? '#fbbf24' : '#e2e8f0';
        ctx.textAlign = 'left';
        ctx.fillText(lbl, cur.x + 15, cur.y - 9);
      }
      ctx.restore();
    }

    // Selection Bounding Box & Handles (or Node Editor Vertex Handles!)
    const selObjs = store.getSelectedObjects();
    if (selObjs.length === 1 && editor.tool === 'node' && selObjs[0].type !== 'image') {
      const obj = selObjs[0];
      const polys = getWorldPolylines(obj);
      ctx.save();
      for (let spIdx = 0; spIdx < polys.length; spIdx++) {
        const poly = polys[spIdx];
        const pts = poly.points;
        const count = poly.closed ? pts.length : pts.length - 1;

        // Midpoint (+) insert handles
        for (let i = 0; i < count; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          const aS = this.worldToScreen(a.x, a.y);
          const bS = this.worldToScreen(b.x, b.y);
          if (Math.hypot(bS.x - aS.x, bS.y - aS.y) < 18) continue;
          const mx = (aS.x + bS.x) / 2, my = (aS.y + bS.y) / 2;
          ctx.fillStyle = 'rgba(34, 197, 94, 0.85)';
          ctx.beginPath();
          ctx.arc(mx, my, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }

        // Vertex handles
        for (let ptIdx = 0; ptIdx < pts.length; ptIdx++) {
          const ps = this.worldToScreen(pts[ptIdx].x, pts[ptIdx].y);
          const isCur = this.selectedNode &&
            this.selectedNode.objId === obj.id &&
            this.selectedNode.spIdx === spIdx &&
            this.selectedNode.ptIdx === ptIdx;
          ctx.fillStyle = isCur ? '#f97316' : '#0f172a';
          ctx.strokeStyle = isCur ? '#ffffff' : '#38bdf8';
          ctx.lineWidth = 1.6;
          ctx.fillRect(ps.x - 4, ps.y - 4, 8, 8);
          ctx.strokeRect(ps.x - 4, ps.y - 4, 8, 8);
        }
      }
      ctx.restore();
    } else if (selObjs.length) {
      const b = getCombinedBounds(selObjs);
      if (b) {
        const tl = this.worldToScreen(b.minX, b.maxY);
        const br = this.worldToScreen(b.maxX, b.minY);
        const outerGroups = new Set(selObjs.map(o => store.getOutermostGroupId(o)).filter(Boolean));
        const isSingleGroup = outerGroups.size === 1 && selObjs.every(o => store.getOutermostGroupId(o) === [...outerGroups][0]);
        const anyLocked = selObjs.some(o => o.locked);
        const boxColor = anyLocked ? '#f59e0b' : (isSingleGroup ? '#a78bfa' : '#38bdf8');
        ctx.save();
        ctx.strokeStyle = boxColor;
        ctx.lineWidth = (isSingleGroup || anyLocked) ? 1.5 : 1.2;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
        ctx.setLineDash([]);

        if (isSingleGroup || anyLocked) {
          const parts = [];
          if (anyLocked) parts.push('🔒');
          if (isSingleGroup) parts.push(`${getLang() === 'en' ? 'Group' : 'Grup'} (${selObjs.length})`);
          else if (anyLocked) parts.push(getLang() === 'en' ? 'Locked' : 'Blocat');
          const tag = parts.join(' ');
          ctx.font = 'bold 10px monospace';
          const tw = ctx.measureText(tag).width + 10;
          ctx.fillStyle = anyLocked ? 'rgba(120, 53, 15, 0.9)' : 'rgba(88, 28, 135, 0.88)';
          ctx.fillRect(tl.x, tl.y - 18, tw, 15);
          ctx.strokeStyle = boxColor;
          ctx.lineWidth = 1;
          ctx.strokeRect(tl.x, tl.y - 18, tw, 15);
          ctx.fillStyle = anyLocked ? '#fef3c7' : '#ede9fe';
          ctx.textAlign = 'left';
          ctx.fillText(tag, tl.x + 5, tl.y - 7);
        }

        // Line to rotation handle
        const mx = (tl.x + br.x) / 2;
        ctx.beginPath();
        ctx.moveTo(mx, tl.y);
        ctx.lineTo(mx, tl.y - 24);
        ctx.stroke();

        const handles = this._getSelectionHandles(b);
        for (const h of handles) {
          ctx.fillStyle = h.id === 'rot' ? '#f97316' : '#0f172a';
          ctx.strokeStyle = h.id === 'rot' ? '#fff' : '#38bdf8';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          if (h.id === 'rot') {
            ctx.arc(h.x, h.y, 5, 0, Math.PI * 2);
          } else {
            ctx.rect(h.x - 4, h.y - 4, 8, 8);
          }
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Marquee Selection Box (LightBurn style: Left->Right = Red solid Enclosing, Right->Left = Green dashed Crossing)
    if (this.mode === 'marquee' && this.marqueeEnd) {
      const p1 = this.worldToScreen(this.dragStartWorld.x, this.dragStartWorld.y);
      const p2 = this.worldToScreen(this.marqueeEnd.x, this.marqueeEnd.y);
      const isCrossing = this.marqueeEnd.x < this.dragStartWorld.x;
      ctx.save();
      if (isCrossing) {
        ctx.fillStyle = 'rgba(34, 197, 94, 0.14)';
        ctx.strokeStyle = '#22c55e';
        ctx.setLineDash([6, 4]);
      } else {
        ctx.fillStyle = 'rgba(239, 68, 68, 0.12)';
        ctx.strokeStyle = '#ef4444';
        ctx.setLineDash([]);
      }
      ctx.lineWidth = 1.4;
      ctx.fillRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
      ctx.strokeRect(p1.x, p1.y, p2.x - p1.x, p2.y - p1.y);
      ctx.restore();
    }

    // CAD Geometry Inspector Overlay (Edge Length / Curved Corner Radius / Perimeter / Area)
    const activeInspect = (editor.tool === 'measure' && !this.measureLine)
      ? (this.hoverInspect || this.pinnedInspect)
      : this.pinnedInspect;
    if (activeInspect) {
      this._renderInspectOverlay(ctx, activeInspect);
    }

    // Measure Tool Point-to-Point Ruler Overlay (with Snap & Shift 15° indicator)
    if (this.measureLine && Math.hypot(this.measureLine.x1 - this.measureLine.x0, this.measureLine.y1 - this.measureLine.y0) > 0.05) {
      const { x0, y0, x1, y1, shiftLocked } = this.measureLine;
      const p0 = this.worldToScreen(x0, y0);
      const p1 = this.worldToScreen(x1, y1);
      const d = Math.hypot(x1 - x0, y1 - y0);
      const ang = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
      ctx.save();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y);
      ctx.stroke();

      // Endpoint ticks
      for (const ep of [p0, p1]) {
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }

      const label = `${d.toFixed(2)} mm  (ΔX ${(x1 - x0).toFixed(1)}, ΔY ${(y1 - y0).toFixed(1)}, ${ang.toFixed(1)}°)${shiftLocked ? ' [15°]' : ''}`;
      const mx = (p0.x + p1.x) / 2, my = (p0.y + p1.y) / 2 - 14;
      ctx.font = 'bold 11px monospace';
      const tw = ctx.measureText(label).width + 14;
      ctx.fillStyle = 'rgba(11, 15, 23, 0.94)';
      ctx.fillRect(mx - tw / 2, my - 13, tw, 20);
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(mx - tw / 2, my - 13, tw, 20);
      ctx.fillStyle = '#fbbf24';
      ctx.textAlign = 'center';
      ctx.fillText(label, mx, my + 1);
      ctx.restore();
    }

    // Magnetic Snap Indicator (Vertex / Midpoint / Center / Edge)
    if (this.hoverSnap && (editor.tool === 'measure' || editor.tool === 'line')) {
      const sp = this.worldToScreen(this.hoverSnap.x, this.hoverSnap.y);
      ctx.save();
      ctx.lineWidth = 1.8;
      if (this.hoverSnap.kind === 'vertex') {
        ctx.strokeStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 6, 0, Math.PI * 2);
        ctx.stroke();
      } else if (this.hoverSnap.kind === 'midpoint') {
        ctx.strokeStyle = '#22c55e';
        ctx.beginPath();
        ctx.moveTo(sp.x, sp.y - 6); ctx.lineTo(sp.x + 6, sp.y);
        ctx.lineTo(sp.x, sp.y + 6); ctx.lineTo(sp.x - 6, sp.y);
        ctx.closePath();
        ctx.stroke();
      } else if (this.hoverSnap.kind === 'edge') {
        ctx.strokeStyle = '#fbbf24';
        ctx.strokeRect(sp.x - 5, sp.y - 5, 10, 10);
      } else {
        ctx.strokeStyle = '#f97316';
        ctx.beginPath();
        ctx.moveTo(sp.x - 6, sp.y); ctx.lineTo(sp.x + 6, sp.y);
        ctx.moveTo(sp.x, sp.y - 6); ctx.lineTo(sp.x, sp.y + 6);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Print & Cut Tile Boundaries Overlay
    if (this.tileOverlay && this.tileOverlay.tiles?.length) {
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([8, 5]);
      ctx.font = 'bold 12px monospace';
      for (const t of this.tileOverlay.tiles) {
        const tl = this.worldToScreen(t.rect.minX, t.rect.maxY);
        const br = this.worldToScreen(t.rect.maxX, t.rect.minY);
        ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
        ctx.fillStyle = 'rgba(251, 191, 36, 0.9)';
        ctx.fillText(`Seg ${t.index} (R${t.row}C${t.col})`, tl.x + 8, tl.y + 18);
        for (const mk of t.marks) {
          const mp = this.worldToScreen(mk.x, mk.y);
          ctx.beginPath();
          ctx.arc(mp.x, mp.y, 6, 0, Math.PI * 2);
          ctx.moveTo(mp.x - 10, mp.y); ctx.lineTo(mp.x + 10, mp.y);
          ctx.moveTo(mp.x, mp.y - 10); ctx.lineTo(mp.x, mp.y + 10);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Live Laser Head Position Crosshair (when connected)
    if (laser.connected) {
      const lx = laser.wpos.x;
      const ly = machine.originCorner === 'top-left' ? (machine.bedHeight - laser.wpos.y) : laser.wpos.y;
      const lp = this.worldToScreen(lx, ly);
      ctx.save();
      ctx.strokeStyle = laser.firing ? '#f97316' : '#22c55e';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(lp.x, lp.y, 7, 0, Math.PI * 2);
      ctx.moveTo(lp.x - 13, lp.y); ctx.lineTo(lp.x + 13, lp.y);
      ctx.moveTo(lp.x, lp.y - 13); ctx.lineTo(lp.x, lp.y + 13);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    // Draw Top & Left Millimeter Rulers
    this._renderRulers(ctx, w, h, machine);
  }

  _renderInspectOverlay(ctx, info) {
    const isEn = getLang() === 'en';
    ctx.save();

    const lines = [];
    if (info.kind === 'arc') {
      // Highlight curved corner / arc in bright orange + radius line to center
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      const pts = info.arcPoints || [];
      if (pts.length >= 2) {
        const s0 = this.worldToScreen(pts[0].x, pts[0].y);
        ctx.moveTo(s0.x, s0.y);
        for (let i = 1; i < pts.length; i++) {
          const si = this.worldToScreen(pts[i].x, pts[i].y);
          ctx.lineTo(si.x, si.y);
        }
        ctx.stroke();
      }
      if (info.center && info.anchor) {
        const sc = this.worldToScreen(info.center.x, info.center.y);
        const sa = this.worldToScreen(info.anchor.x, info.anchor.y);
        ctx.strokeStyle = 'rgba(249, 115, 22, 0.8)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sc.x, sc.y);
        ctx.lineTo(sa.x, sa.y);
        ctx.stroke();
        ctx.setLineDash([]);
        // Center cross
        ctx.beginPath();
        ctx.moveTo(sc.x - 5, sc.y); ctx.lineTo(sc.x + 5, sc.y);
        ctx.moveTo(sc.x, sc.y - 5); ctx.lineTo(sc.x, sc.y + 5);
        ctx.stroke();
      }

      lines.push(isEn
        ? `Radius R: ${info.radiusMm.toFixed(2)} mm  |  Ø: ${info.diameterMm.toFixed(2)} mm`
        : `Raza R: ${info.radiusMm.toFixed(2)} mm  |  Ø: ${info.diameterMm.toFixed(2)} mm`);
      lines.push(isEn
        ? `Arc: ${info.arcLengthMm.toFixed(2)} mm  (${info.sweepDeg.toFixed(1)}°)`
        : `Lungime arc: ${info.arcLengthMm.toFixed(2)} mm  (${info.sweepDeg.toFixed(1)}°)`);
    } else {
      // Highlight straight edge in bright cyan
      const s0 = this.worldToScreen(info.p0.x, info.p0.y);
      const s1 = this.worldToScreen(info.p1.x, info.p1.y);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(s0.x, s0.y);
      ctx.lineTo(s1.x, s1.y);
      ctx.stroke();
      for (const ep of [s0, s1]) {
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      lines.push(isEn
        ? `Edge: ${info.lengthMm.toFixed(2)} mm  (${info.angleDeg.toFixed(1)}°)`
        : `Latura: ${info.lengthMm.toFixed(2)} mm  (${info.angleDeg.toFixed(1)}°)`);
      lines.push(`ΔX: ${Math.abs(info.dx).toFixed(2)} mm  |  ΔY: ${Math.abs(info.dy).toFixed(2)} mm`);
    }

    const perimCm = (info.perimeterMm / 10).toFixed(2);
    const areaPart = info.areaMm2 > 0.1
      ? `  |  ${isEn ? 'Area' : 'Arie'}: ${(info.areaMm2 / 100).toFixed(2)} cm²`
      : '';
    lines.push(`${isEn ? 'Perimeter' : 'Perimetru'}: ${info.perimeterMm.toFixed(1)} mm (${perimCm} cm)${areaPart}`);

    // Draw clean HUD card near anchor (clamped inside canvas bounds)
    const anc = this.worldToScreen(info.anchor.x, info.anchor.y);
    ctx.font = 'bold 11px monospace';
    const maxW = Math.max(...lines.map(l => ctx.measureText(l).width));
    const boxW = maxW + 18;
    const lineH = 16;
    const boxH = lines.length * lineH + 12;

    let bx = anc.x - boxW / 2;
    let by = anc.y - boxH - 14;
    if (by < RULER_SIZE + 6) by = anc.y + 16;
    bx = Math.max(RULER_SIZE + 6, Math.min(this.viewW - boxW - 8, bx));

    const borderCol = info.kind === 'arc' ? '#f97316' : '#38bdf8';
    ctx.fillStyle = 'rgba(11, 15, 23, 0.94)';
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(bx, by, boxW, boxH);

    ctx.textAlign = 'left';
    lines.forEach((line, idx) => {
      ctx.fillStyle = idx === 0 ? borderCol : '#e2e8f0';
      ctx.fillText(line, bx + 9, by + 16 + idx * lineH);
    });
    ctx.restore();
  }

  _renderObject(ctx, obj, layer, isSelected) {
    if (obj.type === 'image') {
      const prev = this._getRasterPreviewCanvas(obj, layer);
      const center = this.worldToScreen(obj.cx, obj.cy);
      const pw = obj.w * this.zoom;
      const ph = obj.h * this.zoom;
      ctx.save();
      ctx.translate(center.x, center.y);
      ctx.rotate(-((obj.rotation || 0) * Math.PI) / 180);
      if (prev) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(prev, -pw / 2, -ph / 2, pw, ph);
      } else if (obj._imgEl) {
        ctx.save();
        if (obj.flipX || obj.flipY) ctx.scale(obj.flipX ? -1 : 1, obj.flipY ? -1 : 1);
        ctx.drawImage(obj._imgEl, -pw / 2, -ph / 2, pw, ph);
        ctx.restore();
      }
      ctx.strokeStyle = isSelected ? '#38bdf8' : layer.color;
      ctx.lineWidth = isSelected ? 1.8 : 1;
      ctx.strokeRect(-pw / 2, -ph / 2, pw, ph);
      ctx.restore();
      return;
    }

    const polys = getWorldPolylines(obj);
    if (!polys.length) return;

    ctx.save();
    const isEmb = store.state.appMode === 'embroidery';

    ctx.beginPath();
    for (const sp of polys) {
      if (sp.points.length < 2) continue;
      const p0 = this.worldToScreen(sp.points[0].x, sp.points[0].y);
      ctx.moveTo(p0.x, p0.y);
      for (let i = 1; i < sp.points.length; i++) {
        const pi = this.worldToScreen(sp.points[i].x, sp.points[i].y);
        ctx.lineTo(pi.x, pi.y);
      }
      if (sp.closed) ctx.closePath();
    }

    if (isEmb && !layer.isTool) {
      const emb = resolveObjectEmb(obj, layer);
      const strokeLayer = (emb.strokeLayerId && store.state.layers[emb.strokeLayerId]) || layer;
      const strokeCol = strokeLayer.color;

      // 1. Interior Fill preview (independent of stroke!)
      if (emb.fillType === 'tatami') {
        ctx.fillStyle = this._hexWithAlpha(layer.color, 0.72);
        ctx.fill('evenodd');
      } else if (emb.fillType === 'applique') {
        ctx.fillStyle = this._hexWithAlpha(layer.color, 0.25);
        ctx.fill('evenodd');
      } else if (obj.type === 'text' && emb.strokeType === 'satin') {
        ctx.fillStyle = this._hexWithAlpha(layer.color, 0.78);
        ctx.fill('evenodd');
      }

      // 2. Contour / Stroke preview with true proportional mm thickness & stitch pattern
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (emb.strokeType !== 'none') {
        ctx.strokeStyle = strokeCol;
        if (emb.strokeType === 'satin') {
          ctx.lineWidth = obj.type === 'text'
            ? Math.max(1.5, Math.min(8, emb.strokeWidth * this.zoom * 0.45))
            : Math.max(2.2, Math.min(32, emb.strokeWidth * this.zoom));
        } else if (emb.strokeType === 'triple') {
          ctx.lineWidth = Math.max(2.2, Math.min(12, emb.strokeWidth * this.zoom * 0.55));
        } else {
          // Running stitch
          ctx.lineWidth = Math.max(1.4, Math.min(8, emb.strokeWidth * this.zoom * 0.4));
          ctx.setLineDash([6, 4]);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (emb.fillType === 'none') {
        // Neither fill nor stroke: faint dashed guide so object stays visible & selectable
        ctx.strokeStyle = this._hexWithAlpha(layer.color, 0.45);
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Crisp selection highlight hairline on top (never hides actual stroke color/thickness)
      if (isSelected) {
        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
      }
    } else {
      ctx.strokeStyle = isSelected ? '#60a5fa' : layer.color;
      ctx.lineWidth = isSelected ? 2.2 : 1.5;
      if (layer.isTool) ctx.setLineDash([6, 4]);
      const showFill = (layer.mode === 'fill' || layer.mode === 'fill+line') && !layer.isTool;
      if (showFill) {
        ctx.fillStyle = this._hexWithAlpha(layer.color, 0.28);
        ctx.fill('evenodd');
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  _hexWithAlpha(hex, alpha) {
    if (!hex || !hex.startsWith('#') || hex.length < 7) return `rgba(255,255,255,${alpha})`;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  _renderRulers(ctx, w, h, machine) {
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, w, RULER_SIZE);
    ctx.fillRect(0, 0, RULER_SIZE, h);

    ctx.strokeStyle = '#2d3748';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(RULER_SIZE, RULER_SIZE); ctx.lineTo(w, RULER_SIZE);
    ctx.moveTo(RULER_SIZE, RULER_SIZE); ctx.lineTo(RULER_SIZE, h);
    ctx.stroke();

    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500];
    const step = steps.find(s => s * this.zoom >= 46) || 500;
    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px monospace';

    // Horizontal ruler
    const minWx = Math.floor(this.screenToWorld(RULER_SIZE, 0).x / step) * step;
    const maxWx = Math.ceil(this.screenToWorld(w, 0).x / step) * step;
    ctx.textAlign = 'left';
    for (let x = minWx; x <= maxWx; x += step) {
      const sx = Math.round(this.worldToScreen(x, 0).x) + 0.5;
      if (sx < RULER_SIZE) continue;
      ctx.beginPath();
      ctx.moveTo(sx, RULER_SIZE - 8); ctx.lineTo(sx, RULER_SIZE);
      ctx.stroke();
      ctx.fillText(String(x), sx + 3, 12);
    }

    // Vertical ruler
    const minWy = Math.floor(this.screenToWorld(0, h).y / step) * step;
    const maxWy = Math.ceil(this.screenToWorld(0, RULER_SIZE).y / step) * step;
    for (let y = minWy; y <= maxWy; y += step) {
      const sy = Math.round(this.worldToScreen(0, y).y) + 0.5;
      if (sy < RULER_SIZE) continue;
      const dispY = machine.originCorner === 'top-left' ? (machine.bedHeight - y) : y;
      ctx.beginPath();
      ctx.moveTo(RULER_SIZE - 8, sy); ctx.lineTo(RULER_SIZE, sy);
      ctx.stroke();
      ctx.save();
      ctx.translate(12, sy - 3);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(String(Math.round(dispY)), 0, 0);
      ctx.restore();
    }

    // Corner mm badge
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, RULER_SIZE, RULER_SIZE);
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 9px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('mm', RULER_SIZE / 2, 15);
  }
}
