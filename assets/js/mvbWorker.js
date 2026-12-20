
import * as Comlink from 'comlink';
import { getVersionedWasmUrl } from '/src/stores/storeVersioning';

let _mvbpp = null;
let _initPromise = null;

// mvbpp.js is compiled with MODULARIZE=1 (UMD) without EXPORT_ES6.
// In a module worker there is no importScripts(), so we fetch the script
// text and wrap it in new Function() to capture the createMvbpp factory.
//
// Paths are anchored on Vite's BASE_URL (always ends with "/") so they
// resolve against the deployed sub-path (e.g. "/el-choker/") instead of
// the server root. Without this, dev returns the 404 page "The server is
// configured with a public base URL of …" which then crashes
// new Function() with "Unexpected identifier 'server'".
const BASE = import.meta.env.BASE_URL;
async function init() {
    if (_initPromise) return _initPromise;
    _initPromise = (async () => {
        try {
            const code = await (await fetch(getVersionedWasmUrl(`${BASE}wasm/mvbpp.js`))).text();
            const createMvbpp = new Function(code + '\nreturn createMvbpp;')();
            _mvbpp = await createMvbpp({
                locateFile: (f) => getVersionedWasmUrl(`${BASE}wasm/${f}`),
                // The engine's own output goes to the console as before; while a viewer draw
                // runs, its warnings are also collected (see buildTurnsSTL).
                print: (text) => { collectOutput(text); console.log(text); },
                printErr: (text) => { collectOutput(text); console.warn(text); },
            });
        } catch (e) {
            _initPromise = null;
            console.error('[MVB Worker] init failed:', e);
            throw e;
        }
    })();
    return _initPromise;
}

// What the engine reports, as a warning, while one viewer draw runs: MKF's log warnings
// ("[...] [WARNING] [Coil] ...") and MVB++'s collision findings ("[ConductorBuilder] FINDING ...",
// printed instead of thrown while the collision gate is skipped). Collected only during that draw,
// so an export's output never lands in the viewer's warnings.
let _collecting = null;
let _lastTurnsWarnings = [];
const ANSI_COLOUR = /\u001b\[[0-9;]*m/g;

function collectOutput(text) {
    if (_collecting == null) return;
    const line = String(text).replace(ANSI_COLOUR, '').trim();
    const warning = line.match(/\[WARNING\]\s*(?:\[[^\]]*\]\s*)?(.*)$/);
    if (warning) {
        _collecting.push(warning[1]);
        return;
    }
    const finding = line.match(/\[ConductorBuilder\] FINDING \([^)]*\):\s*(.*)$/);
    if (finding) {
        _collecting.push(`The conductors collide, drawn as they are: ${finding[1]}`);
    }
}

function toBuffer(u8) {
    if (!u8 || !u8.length) return null;
    return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
}

function decodeWasmException(mod, e) {
    if (typeof e === 'number') {
        const tries = [];
        if (mod) {
            if (typeof mod.getExceptionMessage === 'function') {
                try {
                    const r = mod.getExceptionMessage(e);
                    if (r) return Array.isArray(r) ? r.join(': ') : String(r);
                } catch (err) { tries.push(`getExceptionMessage:${err && err.message}`); }
            }
            if (typeof mod.getCppExceptionMessage === 'function') {
                try { const r = mod.getCppExceptionMessage(e); if (r) return String(r); }
                catch (err) { tries.push(`getCppExceptionMessage:${err && err.message}`); }
            }
            if (typeof mod.UTF8ToString === 'function') {
                try {
                    const msg = mod.UTF8ToString(e);
                    if (msg && msg.length > 0 && msg.length < 512 && /^[\x20-\x7e\n\t]+$/.test(msg)) {
                        return msg;
                    }
                } catch (err) { tries.push(`utf8:${err && err.message}`); }
            }
        }
        return `WASM exception ptr=${e}` + (tries.length ? ` [tries: ${tries.join(', ')}]` : '');
    }
    if (e instanceof Error) {
        const msg = e.message || '';
        if (msg && (msg.startsWith('[mvbpp]') || msg.startsWith('[MVB]')
                    || msg.includes('ctor failed') || msg.includes('schema'))) {
            return msg;
        }
        return msg || e.stack || String(e);
    }
    return String(e);
}

// ── Unified-API plumbing ────────────────────────────────────────────────────
// New MVB++ binding signature for every drawXxx (STEP/STL builder):
//   drawXxx(json, mode, plane, offset, format, scale, polygonSegments, symmetry, side)
//
// The frontend's old worker exposed STL-specific helpers
// (buildCoreSTL/buildSpacersSTL/...). We keep those names but route them
// through the unified API so call-sites do not need to be rewritten.

const DEFAULTS = {
    scale:   1.0,
    // ABT #211 / #860: 0 means "analytic profile" -- MVB++ sweeps the conductor as a
    // cylinder/torus and lets OCC tessellate from deflection, instead of building a
    // wireSeg-gon profile with one BSpline face per side and a pole per spine sample.
    // That polygon profile costs 120-280 MB PER TURN natively; on a 193-turn design it
    // takes the browser past its memory cap and drawTurns dies with "memory access out
    // of bounds" while drawMagnetic dies with bad_alloc -- core and bobbin render, turns
    // vanish, no console error. That is bug_reports row 145, "3d visualization of
    // transformer is not working".
    //
    // MVB++ made analytic its own default in e595e8d; this worker was still passing 16
    // explicitly, so no browser ever got it. Measured on row 145's design with the
    // current engine: at 16 both calls die; at 0 drawTurns returns a 36.6 MB STL in
    // 5.4 s and full real-winding drawMagnetic returns 38.3 MB in 11.6 s.
    wireSeg: 0,
    coreSeg: 32,
    binary:  true,            // STL only — kept for API compatibility
};

function o(opts) { return { ...DEFAULTS, ...opts }; }

function symmetryToken(planes) {
    // 0 = full, 1 = half, 2 = quarter (matches old buildXxxSTL semantics).
    if (!planes) return 'none';
    if (planes === 1) return 'half';
    if (planes === 2) return 'quarter';
    return 'none';
}

function callDraw(name, fn, args, { quiet = false } = {}) {
    try {
        return toBuffer(fn(...args));
    } catch (e) {
        const msg = decodeWasmException(_mvbpp, e);
        if (!quiet) {
            console.error(`[MVB Worker] ${name} failed:`, msg, 'raw:', e);
        }
        const err = new Error(`[MVB] ${name}: ${msg}`);
        err.mvbMessage = msg;
        throw err;
    }
}

// "Optional component absent" markers thrown by deliver()/builders when the
// magnetic legitimately has no spacers / no PCB / etc. Treated as null by
// callers, not as errors.
const ABSENT_PATTERNS = [
    'STL export produced empty output',
    'filtered out all geometry',
    'no SPACER',
    'no PCB',
    'no FR4',
];
function isAbsentGeometry(e) {
    const m = String(e && (e.mvbMessage || e.message) || e);
    return ABSENT_PATTERNS.some(p => m.includes(p));
}

function hasSpacerEntries(magnetic) {
    const gd = magnetic?.core?.geometricalDescription
            ?? magnetic?.core?.geometrical_description;
    if (!Array.isArray(gd)) return false;
    return gd.some(e => {
        const t = (e?.type || '').toString().toLowerCase();
        return t === 'spacer' || t.includes('spacer');
    });
}

function hasPrintedWinding(magnetic) {
    const groups = magnetic?.coil?.groupsDescription
                ?? magnetic?.coil?.groups_description;
    if (!Array.isArray(groups) || !groups.length) return false;
    const t = (groups[0]?.type || '').toString().toLowerCase();
    return t === 'printed';
}

function inlineBobbin(magnetic) {
    const b = magnetic?.coil?.bobbin;
    if (!b || typeof b !== 'object') return null;
    if (!b.processedDescription && !b.processed_description) return null;
    return b;
}

function timed(name, fn) {
    return async (...args) => {
        const t0 = performance.now();
        const result = await fn(...args);
        console.log(`[MVB] ${name} took ${(performance.now() - t0).toFixed(0)}ms`);
        return result;
    };
}

// ── STL/STEP builders (legacy names → unified API) ──────────────────────────

Comlink.expose({
    waitReady: () => init(),

    // Whole magnetic in one call.
    //
    // drawMagnetic takes TWELVE arguments — the two trailing ones are the real-winding
    // pair, and embind enforces exact arity, so they must be PASSED even to select the
    // default (`undefined` does that). Sending ten throws
    //   "function drawMagnetic called with 10 arguments, expected 12"
    // which is what happened the moment the engine was brought current: this is the
    // only worker call whose arity the newer mvbpp changed.
    //
    //   useRealWindingGeometry  false/undefined -> idealised per-turn closed loops (fast, the
    //                           default the frontend has always drawn)
    //                           true -> ONE continuous copper body per (winding, parallel):
    //                           real leads, pitch and dragbacks
    //   femReady                only meaningful with useRealWindingGeometry=true. false ->
    //                           fast drawing compound; true -> slow one-piece conformal body
    //                           for meshing.
    // Both are drawMagnetic-only: drawTurns has no real-winding form, so the interactive
    // 3D viewer (which builds core + turns separately) cannot show it yet.
    buildMagneticSTL: timed('buildMagneticSTL', async (magnetic, opts = {}) => {
        await init();
        const d = o(opts);
        const sym = symmetryToken(opts.symmetryPlanes);
        const side = opts.side ?? '';
        // wireSeg, not coreSeg: drawMagnetic includes the TURNS, and its single
        // polygonSegments argument governs the conductor profile (ABT #211).
        return callDraw('drawMagnetic[stl]', _mvbpp.drawMagnetic, [
            JSON.stringify(magnetic), '3D', 'XY', 0.0, 'stl',
            d.scale, d.wireSeg, sym, side,
            true,  // paintCoating: draw turns at OUTER (insulation) diameter (ABT #7)
            opts.useRealWindingGeometry ?? undefined,
            opts.femReady ?? undefined,
        ]);
    }),

    buildMagneticSTEP: async (magnetic, opts = {}) => {
        await init();
        const d = o(opts);
        const sym = symmetryToken(opts.symmetryPlanes);
        const side = opts.side ?? '';
        // drawMagnetic/drawTurns take three TRAILING options the other draw entry points do
        // not: paintCoating, useRealWindingGeometry, femReady. embind checks arity exactly, so
        // omitting them is not "using the defaults" — it throws
        //   BindingError: function drawTurns called with 9 arguments, expected 12
        // and the 3D render silently loses its turns. They are passed explicitly here;
        // undefined selects the documented legacy behaviour (coating painted, per-turn-loop
        // geometry, fast non-meshable compound), so this changes nothing about what is drawn.
        return callDraw('drawMagnetic[step]', _mvbpp.drawMagnetic, [
            JSON.stringify(magnetic), '3D', 'XY', 0.0, 'step',
            d.scale, d.wireSeg, sym, side,
            true,  // paintCoating: draw turns at OUTER (insulation) diameter (ABT #7)
            opts.useRealWindingGeometry ?? undefined,
            opts.femReady ?? undefined,
        ]);
    },

    // FEM-ready STEP: the geometry a mesher (gmsh / OMFEM) takes, not the one the viewer draws.
    // Same product as `mvbpp_step_generator --real --fem --segments 12`: real winding (one
    // continuous copper body per winding and parallel, with its leads), femReady (one-piece,
    // fused, conformal bodies), the CONDUCTING footprint (no enamel coating: the enamel is air
    // in the mesh), wire and core faceted together at 12 segments, and the geometry checks
    // skipped (the collision proofs are for the drawing; this is a long build already). The
    // solids keep MVB++'s names. Slow on purpose.
    buildMagneticFemSTEP: timed('buildMagneticFemSTEP', async (magnetic) => {
        await init();
        const femSegments = 12;
        _mvbpp.mvbppSetSkipChecks(true);
        try {
            return callDraw('drawMagnetic[fem step]', _mvbpp.drawMagnetic, [
                JSON.stringify(magnetic), '3D', 'XY', 0.0, 'step',
                1.0, femSegments, 'none', '',
                false,  // paintCoating: conducting (copper) footprint, no coating
                true,   // useRealWindingGeometry
                true,   // femReady
            ]);
        }
        finally {
            _mvbpp.mvbppSetSkipChecks(false);
        }
    }),

    // Core only (drawCore now accepts a Magnetic JSON and enriches itself)
    // The magnetic-epoxy shell of a semi-shielded drum, as its own product so it can be
    // drawn translucent over the opaque drum. drawCoreShell returns null for every other
    // family, so this may be called unconditionally.
    buildCoreShellSTL: timed('buildCoreShellSTL', async (magnetic, opts = {}) => {
        await init();
        if (typeof _mvbpp.drawCoreShell !== 'function') return null;   // older engine
        const d = o(opts);
        const sym = symmetryToken(opts.symmetryPlanes);
        const side = opts.side ?? '';
        return callDraw('drawCoreShell[stl]', _mvbpp.drawCoreShell, [
            JSON.stringify(magnetic), '3D', 'XY', 0.0, 'stl',
            d.scale, d.coreSeg, sym, side,
        ], { quiet: true });
    }),

    buildCoreSTL: timed('buildCoreSTL', async (magnetic, opts = {}) => {
        await init();
        const d = o(opts);
        const sym = symmetryToken(opts.symmetryPlanes);
        const side = opts.side ?? '';
        return callDraw('drawCore[stl]', _mvbpp.drawCore, [
            JSON.stringify(magnetic), '3D', 'XY', 0.0, 'stl',
            d.scale, d.coreSeg, sym, side,
        ]);
    }),

    // Single physical piece of the core (one half-set of a two-piece concentric
    // set; the whole ring for a toroid). Takes a CoreShape (with dimensions),
    // not a magnetic — drawCorePiece builds exactly one piece from the shape.
    buildCorePieceSTL: timed('buildCorePieceSTL', async (shape, opts = {}) => {
        await init();
        const d = o(opts);
        return callDraw('drawCorePiece[stl]', _mvbpp.drawCorePiece, [
            JSON.stringify(shape), '3D', 'XY', 0.0, 'stl',
            d.scale, d.coreSeg, 'none', '',
        ]);
    }),

    buildSpacersSTL: timed('buildSpacersSTL', async (magnetic, opts = {}) => {
        await init();
        // Most magnetics have no spacers — short-circuit before touching WASM
        // so we don't trigger the "filtered out all geometry" exception path.
        if (!hasSpacerEntries(magnetic)) return null;
        const d = o(opts);
        const sym = symmetryToken(opts.symmetryPlanes);
        const side = opts.side ?? '';
        try {
            return callDraw('drawSpacer[stl]', _mvbpp.drawSpacer, [
                JSON.stringify(magnetic), '3D', 'XY', 0.0, 'stl',
                d.scale, d.coreSeg, sym, side,
            ], { quiet: true });
        } catch (e) {
            if (isAbsentGeometry(e)) return null;
            throw e;
        }
    }),

    buildBobbinSTL: timed('buildBobbinSTL', async (magnetic, opts = {}) => {
        await init();
        // Pull the bobbin sub-object directly. We deliberately do NOT enrich
        // the whole magnetic here — enrichment can fail for unrelated reasons
        // (missing wire references, incomplete coil, etc.) and a missing
        // bobbin is a legitimate "nothing to draw" state, not an error.
        const bobbin = inlineBobbin(magnetic);
        if (!bobbin) return null;
        const d = o(opts);
        const sym = symmetryToken(opts.symmetryPlanes);
        const side = opts.side ?? '';
        try {
            return callDraw('drawBobbin[stl]', _mvbpp.drawBobbin, [
                JSON.stringify(bobbin), '3D', 'XY', 0.0, 'stl',
                d.scale, d.coreSeg, sym, side,
            ], { quiet: true });
        } catch (e) {
            if (isAbsentGeometry(e)) return null;
            throw e;
        }
    }),

    buildTurnsSTL: timed('buildTurnsSTL', async (magnetic, opts = {}) => {
        await init();
        const d = o(opts);
        const sym = symmetryToken(opts.symmetryPlanes);
        const side = opts.side ?? '';
        // drawTurns now accepts either a JSON array of MAS::Turn objects
        // (concentric only) or a full Magnetic JSON (required for toroidal
        // turns since they need bobbin context). Always pass the magnetic
        // so both layouts work uniformly.
        const turns = magnetic?.coil?.turnsDescription
                   ?? magnetic?.coil?.turns_description;
        if (!turns || !turns.length) return null;
        // drawMagnetic/drawTurns take three TRAILING options the other draw entry points do
        // not: paintCoating, useRealWindingGeometry, femReady. embind checks arity exactly, so
        // omitting them is not "using the defaults" — it throws
        //   BindingError: function drawTurns called with 9 arguments, expected 12
        // and the 3D render silently loses its turns. They are passed explicitly here;
        // undefined selects the documented legacy behaviour (coating painted, per-turn-loop
        // geometry, fast non-meshable compound), so this changes nothing about what is drawn.
        // skipCollisionCheck (the 3D viewer, real winding only): MVB++ draws colliding
        // conductors as they are and reports each collision instead of refusing the whole
        // winding (Alf, 2026-11-06). Set for this one draw only; exports keep the gate.
        const skipCollisionCheck = !!opts.skipCollisionCheck && !!opts.useRealWindingGeometry;
        _collecting = [];
        if (skipCollisionCheck) _mvbpp.mvbppSetSkipChecks(true);
        try {
            return callDraw('drawTurns[stl]', _mvbpp.drawTurns, [
                JSON.stringify(magnetic), '3D', 'XY', 0.0, 'stl',
                d.scale, d.wireSeg, sym, side,
                true,  // paintCoating: draw turns at OUTER (insulation) diameter (ABT #7)
                // Real winding: ONE continuous copper body per (winding, parallel) with the
                // real leads, pitch and dragbacks, instead of one closed loop per turn. Same
                // conductors the whole-magnetic export builds — drawTurns and drawMagnetic go
                // through one implementation in MagneticBuilder, so the viewer and the STEP
                // cannot show different copper. Much slower; opt-in.
                opts.useRealWindingGeometry ?? undefined,
                opts.femReady ?? undefined,
            ]);
        }
        finally {
            if (skipCollisionCheck) _mvbpp.mvbppSetSkipChecks(false);
            _lastTurnsWarnings = [...new Set(_collecting)];
            _collecting = null;
        }
    }),

    // The warnings of the last buildTurnsSTL, once.
    takeTurnsWarnings: async () => {
        const warnings = _lastTurnsWarnings;
        _lastTurnsWarnings = [];
        return warnings;
    },

    buildFR4BoardSTL: timed('buildFR4BoardSTL', async (magnetic, opts = {}) => {
        await init();
        // Only PRINTED (planar) coils have an FR4 board — short-circuit
        // otherwise to avoid noisy "filtered out all geometry" exceptions.
        if (!hasPrintedWinding(magnetic)) return null;
        const d = o(opts);
        const sym = symmetryToken(opts.symmetryPlanes);
        const side = opts.side ?? '';
        try {
            return callDraw('drawBoard[stl]', _mvbpp.drawBoard, [
                JSON.stringify(magnetic), '3D', 'XY', 0.0, 'stl',
                d.scale, d.coreSeg, sym, side,
            ], { quiet: true });
        } catch (e) {
            if (isAbsentGeometry(e)) return null;
            throw e;
        }
    }),

    // ── Metadata ─────────────────────────────────────────────────────────────

    getSupportedFamilies: async () => {
        await init();
        return Array.from(_mvbpp.getSupportedFamilies());
    },

    // ── 2D dimensioned drawings (SVG strings) ───────────────────────────────
    // The new API has a single drawView(json, dimensions, plane, offset,
    // widthPx, format) — old plane-specific helpers map to it.
    // MVB++ convention: front view = XZ plane, top view = XY plane.

    drawDimensionedFrontView: async (magnetic, widthPx = 800, labelPx = 14, projColor = '#000000', dimColor = '#1976d2') => {
        await init();
        try {
            return _mvbpp.drawDimensionedView(JSON.stringify(magnetic), 'XZ', widthPx, labelPx, projColor, dimColor);
        } catch (e) {
            const msg = decodeWasmException(_mvbpp, e);
            console.error('[MVB Worker] drawView[front] failed:', msg, 'raw:', e);
            throw new Error('[MVB] drawDimensionedFrontView: ' + msg);
        }
    },

    drawDimensionedTopView: async (magnetic, widthPx = 800, labelPx = 14, projColor = '#000000', dimColor = '#1976d2') => {
        await init();
        try {
            return _mvbpp.drawDimensionedView(JSON.stringify(magnetic), 'XY', widthPx, labelPx, projColor, dimColor);
        } catch (e) {
            const msg = decodeWasmException(_mvbpp, e);
            console.error('[MVB Worker] drawView[top] failed:', msg, 'raw:', e);
            throw new Error('[MVB] drawDimensionedTopView: ' + msg);
        }
    },

    // No dedicated gapping technical drawing in the new API — emit the
    // dimensioned front view, which now also annotates gaps.
    drawCoreGappingTechnicalDrawing: async (magnetic, widthPx = 800, labelPx = 14, projColor = '#000000', dimColor = '#1976d2') => {
        await init();
        try {
            return _mvbpp.drawDimensionedView(JSON.stringify(magnetic), 'XZ', widthPx, labelPx, projColor, dimColor);
        } catch (e) {
            const msg = decodeWasmException(_mvbpp, e);
            console.error('[MVB Worker] drawView[gapping] failed:', msg, 'raw:', e);
            throw new Error('[MVB] drawCoreGappingTechnicalDrawing: ' + msg);
        }
    },

    drawCoreProjection: async (magnetic, plane = 'XZ', _coreSeg = 32, widthPx = 800, _strokeWidth = 1.5, _strokeColor = '#000000') => {
        await init();
        return _mvbpp.drawView(JSON.stringify(magnetic), false, plane, 0.0, widthPx, 'svg');
    },

    drawCoreCrossSection: async (magnetic, plane = 'XZ', sectionOffset = 0, _coreSeg = 32, widthPx = 800, _strokeWidth = 1.5, _strokeColor = '#000000') => {
        await init();
        return _mvbpp.drawView(JSON.stringify(magnetic), false, plane, sectionOffset, widthPx, 'svg');
    },

    drawAssemblyProjection: async (magnetic, plane = 'XZ', _components = 7, _symmetryPlanes = 0, _wireSeg = 16, _coreSeg = 32, widthPx = 800, _strokeWidth = 1.5, _strokeColor = '#000000') => {
        await init();
        return _mvbpp.drawView(JSON.stringify(magnetic), false, plane, 0.0, widthPx, 'svg');
    },

    drawAssemblyCrossSection: async (magnetic, plane = 'XZ', sectionOffset = 0, _components = 7, _symmetryPlanes = 0, _wireSeg = 16, _coreSeg = 32, widthPx = 800, _strokeWidth = 1.5, _strokeColor = '#000000') => {
        await init();
        return _mvbpp.drawView(JSON.stringify(magnetic), false, plane, sectionOffset, widthPx, 'svg');
    },
});

init().catch(() => {});
