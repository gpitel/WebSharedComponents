// Electrical schematic of a MAS `magnetic.coil`, as a self-contained SVG.
//
//   drawCoilSchematic(coil)        -> { svg, notes }   notes: what the drawing had to assume, as { code, windings, message }
//   coilSchematicSvg(coil)         -> svg
//   checkCoilSchematic(svg, coil)  -> throws unless the drawing connects exactly what the coil connects
//   resolveConnectionEnds(conns)   -> { ends, assumed }   which winding end each connection is, for any text about them
//
// Automatic placement (primary windings left of the core, the others right, one vertical rail per shared node, hops
// where a wire crosses a rail) follows gpitel's coilToTikz (WebSharedComponents PR #11). The drawing style and the
// discipline follow Kirchhoff's schematics: the same coil humps, core bars and polarity dots, orthogonal wires only,
// junction dots derived from the finished wiring, and every drawing read back and compared with its input before it
// is returned. Anything that cannot be drawn truthfully throws.

const ISOLATION_SIDES = [
    'primary', 'secondary', 'tertiary', 'quaternary', 'quinary', 'senary',
    'septenary', 'octonary', 'nonary', 'denary', 'undenary', 'duodenary',
];
const CONNECTION_TYPES = ['pin', 'screw', 'smt', 'flyingLead', 'tht', 'pcbPad', 'chassis', 'junction'];
const CONNECTION_ENDS = ['start', 'finish', 'tap'];

export const NOTE = Object.freeze({
    POLARITY_FROM_ORDER: 'polarityFromOrder',
    END_BY_ELIMINATION: 'endByElimination',
    END_NOT_CONNECTED: 'endNotConnected',
    TAP_POSITION_NOT_STATED: 'tapPositionNotStated',
});

// Geometry, in viewBox units.
const AXIS = 24;            // coil axis, from the middle of the core
const CORE_HALF_GAP = 2.5;  // half the distance between the two core bars
const HUMP = 14;            // height of one coil hump
const BULGE = 8.4;          // control-point reach of a hump; the curve itself reaches 3/4 of it
const COIL_STUB = 7;        // straight lead at each end of a coil
const WINDING_GAP = 34;     // between the finish of a winding and the start of the next one
const GROUP_GAP = 16;       // added between windings of different isolation sides
const ROW_STEP = 20;        // between wires leaving the same winding end
const COLUMN_STEP = 18;     // minimum distance between rails
const LANE_STEP = 18;       // between wires that go round the core
const CORE_OVERHANG = 14;   // core bar beyond the outermost coil end
const HOP = 5;              // hop radius
const TERMINAL_R = 3.2;
const FONT = 11;
const CHAR = 6.7;           // advance of one monospace character at FONT
const MARGIN = 12;

const fail = (message) => { throw new Error(`coilSchematic: ${message}`); };

const escapeXml = (s) => {
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/.test(s)) fail(`name ${JSON.stringify(s)} has a character that SVG cannot hold`);
    return s.replace(/[&<>"'\t\n\r]/g, (c) => `&#${c.charCodeAt(0)};`);
};
const unescapeXml = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

// East Asian and emoji glyphs take about two monospace cells.
const textWidth = (s) => [...s].reduce((w, c) => w + (c.codePointAt(0) >= 0x1100 ? 2 : 1), 0) * CHAR;

// ── reading the coil ────────────────────────────────────────────────────────

/**
 * Which end of the winding each connection belongs to: `ends`, an array of 'start' | 'finish' | 'tap' | null in the
 * order of `connections`, and `assumed`, the NOTE code of the rule that filled in what MAS does not state (or null).
 * This is the ONLY place where an unstated end is decided:
 *   - two connections, neither with an `end`: the first is the start (dot) and the last the finish (gpitel's order);
 *   - two connections, one stated start or finish: the other one is the opposite end.
 * Any other missing `end` cannot be known and stays null.
 */
export function resolveConnectionEnds(connections) {
    const ends = connections.map((c) => c.end ?? null);
    const missing = ends.filter((e) => e === null).length;
    if (ends.length === 2 && missing === 2) return { ends: ['start', 'finish'], assumed: NOTE.POLARITY_FROM_ORDER };
    if (ends.length === 2 && missing === 1 && !ends.includes('tap'))
        return { ends: ends.map((e) => e ?? (ends.includes('start') ? 'finish' : 'start')), assumed: NOTE.END_BY_ELIMINATION };
    return { ends, assumed: null };
}

// The same for a drawing, which needs every end: throws when one cannot be known.
function assignConnectionEnds(connections, windingName, assumptions) {
    const { ends, assumed } = resolveConnectionEnds(connections);
    const missing = ends.filter((e) => e === null).length;
    if (missing > 0) fail(`winding "${windingName}" has ${ends.length} connections and ${missing} without "end": ` +
                          'which are starts, finishes or taps cannot be known');
    if (assumed !== null) assumptions.push({ code: assumed, winding: windingName });
    return ends;
}

const quotedList = (names) => {
    const quoted = names.map((n) => `"${n}"`);
    return quoted.length === 1 ? quoted[0] : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`;
};

// [{ code, winding, kind? }] -> [{ code, windings, message }], one note for all the windings with the same assumption.
function describeAssumptions(assumptions) {
    const openEnds = (winding) => assumptions.filter((a) => a.code === NOTE.END_NOT_CONNECTED && a.winding === winding).map((a) => a.kind);
    const groups = new Map();
    for (const { code, winding } of assumptions) {
        const ends = code === NOTE.END_NOT_CONNECTED ? openEnds(winding) : [];
        const key = `${code}/${ends}`;
        const group = groups.get(key) ?? { code, ends, windings: new Set() };
        group.windings.add(winding);
        groups.set(key, group);
    }
    return [...groups.values()].map(({ code, ends, windings: set }) => {
        const windings = [...set];
        const names = quotedList(windings);
        const one = windings.length === 1;
        const message = () => {
            switch (code) {
                case NOTE.POLARITY_FROM_ORDER:
                    return `The data does not say which end of ${names} is the start; the first connection ${one ? '' : 'of each '}is drawn as the start (dot).`;
                case NOTE.END_BY_ELIMINATION:
                    return `Only one connection of ${names} states its end; the other is drawn as the opposite end.`;
                case NOTE.END_NOT_CONNECTED:
                    return ends.length === 2 ? `No connections are stated for ${names}; ${one ? 'its' : 'their'} ends are drawn open.`
                                             : `No connection is stated for the ${ends[0]} of ${names}; it is drawn open.`;
                case NOTE.TAP_POSITION_NOT_STATED:
                    return `The turn at which ${names} ${one ? 'is' : 'are'} tapped is not in the connection data; taps are drawn evenly spaced.`;
                default:
                    return fail(`no text for the note ${code}`);
            }
        };
        return { code, windings, message: message() };
    });
}

const readConnection = (c, where) => {
    if (c === null || typeof c !== 'object' || Array.isArray(c)) fail(`${where} is not an object`);
    const pinName = c.pinName ?? null;
    if (pinName !== null && typeof pinName !== 'string') fail(`${where}: pinName is not a string`);
    const type = c.type ?? null;
    if (type !== null && !CONNECTION_TYPES.includes(type)) fail(`${where}: unknown connection type ${JSON.stringify(type)}`);
    const end = c.end ?? null;
    if (end !== null && !CONNECTION_ENDS.includes(end)) fail(`${where}: unknown end ${JSON.stringify(end)}`);
    const parallel = c.parallel ?? null;
    if (parallel !== null && (!Number.isInteger(parallel) || parallel < 0)) fail(`${where}: parallel is not a strand index`);
    // A blank name names nothing.
    return { pin: pinName === null || pinName.trim() === '' ? null : pinName, type, end, parallel };
};

// -> [{ name, turns, side, points: [{ key, kind, links: [{ pin, type, open }] }] }], points ordered start, taps, finish.
// `key` identifies the winding end; `open` identifies an end without a name, which is never joined to anything.
function readCoil(coil, assumptions = []) {
    const list = coil?.functionalDescription;
    if (!Array.isArray(list) || list.length === 0) fail('the coil has no functionalDescription');
    const windings = list.map((w, i) => {
        if (w === null || typeof w !== 'object') fail(`winding ${i} is not an object`);
        if (typeof w.name !== 'string' || w.name.trim() === '') fail(`winding ${i} has no name`);
        if (!Number.isInteger(w.numberTurns) || w.numberTurns <= 0) fail(`winding "${w.name}" has no valid numberTurns`);
        if (!ISOLATION_SIDES.includes(w.isolationSide)) fail(`winding "${w.name}" has no valid isolationSide (${JSON.stringify(w.isolationSide)})`);
        const stated = w.connections ?? [];
        if (!Array.isArray(stated)) fail(`winding "${w.name}": connections is not a list`);
        const connections = stated.map((c, k) => readConnection(c, `winding "${w.name}" connection ${k}`));
        const ends = assignConnectionEnds(connections, w.name, assumptions);

        const point = (key, kind, conns) => {
            const links = [];
            for (const c of conns) {
                // Strands that share a pin are one lead; every unnamed strand is an open end of its own.
                const same = c.pin === null ? undefined : links.find((l) => l.pin === c.pin);
                if (same === undefined) links.push({ pin: c.pin, types: [c.type], open: c.pin === null ? `${key}/${links.length}` : null });
                else same.types.push(c.type);
            }
            if (links.length === 0) {
                links.push({ pin: null, types: [null], open: `${key}/0` });
                assumptions.push({ code: NOTE.END_NOT_CONNECTED, winding: w.name, kind });
            }
            return { key, kind, links };
        };
        const at = (kind) => connections.filter((_, k) => ends[k] === kind);

        const taps = at('tap');
        const strands = new Map();
        for (const t of taps) {
            const id = t.pin ?? Symbol('unnamed');
            strands.set(id, [...(strands.get(id) ?? []), t]);
        }
        if (strands.size > 1 && new Set(taps.map((t) => t.parallel)).size > 1)
            fail(`winding "${w.name}" has taps on different parallels with different pins: one tap or several cannot be known`);
        if (strands.size > 0) {
            assumptions.push({ code: NOTE.TAP_POSITION_NOT_STATED, winding: w.name });
        }
        return {
            name: w.name, turns: w.numberTurns, side: w.isolationSide,
            points: [
                point(`${i}:start`, 'start', at('start')),
                ...[...strands.values()].map((conns, t) => point(`${i}:tap${t}`, 'tap', conns)),
                point(`${i}:finish`, 'finish', at('finish')),
            ],
        };
    });

    // A name is either a terminal or a splice inside the part.
    const kinds = new Map();
    for (const w of windings) for (const p of w.points) for (const l of p.links) {
        if (l.pin === null) continue;
        for (const t of l.types) if (t !== null) kinds.set(l.pin, [...(kinds.get(l.pin) ?? []), t]);
    }
    for (const [pin, types] of kinds)
        if (types.includes('junction') && types.some((t) => t !== 'junction'))
            fail(`"${pin}" is stated both as a junction inside the part and as a ${types.find((t) => t !== 'junction')} terminal`);
    for (const w of windings) for (const p of w.points) for (const l of p.links)
        l.kind = l.pin === null ? 'open' : kinds.get(l.pin)?.includes('junction') ? 'junction' : 'terminal';
    return windings;
}

const unionFind = () => {
    const parent = new Map();
    const find = (a) => {
        if (!parent.has(a)) parent.set(a, a);
        while (parent.get(a) !== a) a = parent.get(a);
        return a;
    };
    return { find, union: (a, b) => parent.set(find(a), find(b)) };
};

// What the coil joins: winding ends, named terminals, named junctions and open ends, as one id -> net.
const itemId = (kind, name) => `${kind} ${JSON.stringify(name)}`;
const linkId = (l) => itemId(l.kind, l.pin ?? l.open);
function coilNets(windings) {
    const uf = unionFind();
    for (const w of windings) for (const p of w.points) for (const l of p.links) uf.union(itemId('end', p.key), linkId(l));
    return uf;
}

// ── layout ──────────────────────────────────────────────────────────────────

const overlaps = (a, b, margin = 0) => a[0] < b[1] + margin && b[0] < a[1] + margin;

// Windings of one side of the core, stacked: every coil and every wire row gets its y.
function stackSide(windings, sign) {
    let y = 0;
    const placed = windings.map((w, i) => {
        const row = new Map();      // link -> y of its own wire
        const [start, finish] = [w.points[0], w.points[w.points.length - 1]];
        // The wire of the first link runs straight out of the end, the others get a row each, away from the coil.
        // With a junction on the same end the terminals all get a row, so that the junction has a rail to sit on.
        const rows = (p) => {
            const out = p.links.filter((l) => l.kind !== 'junction');
            return { out, extra: p.links.length > out.length ? out.length : Math.max(0, out.length - 1) };
        };
        if (i > 0) y += WINDING_GAP + (w.side !== windings[i - 1].side ? GROUP_GAP : 0);
        const s = rows(start), f = rows(finish);
        s.out.forEach((l, k) => row.set(l, y + k * ROW_STEP));
        const top = y + s.extra * ROW_STEP;
        const segments = w.points.length - 1;
        const humps = segments === 1 ? 4 : 2;
        const ys = w.points.map((_, k) => top + (k === 0 ? 0 : COIL_STUB + k * humps * HUMP + (k === segments ? COIL_STUB : 0)));
        const bottom = ys[segments];
        f.out.forEach((l, k) => row.set(l, bottom + (f.extra - f.out.length + 1 + k) * ROW_STEP));
        w.points.slice(1, -1).forEach((p, k) => p.links.forEach((l) => row.set(l, ys[k + 1])));
        y = bottom + f.extra * ROW_STEP;
        return { w, sign, top, bottom, humps: humps * segments, labelY: (ys[0] + ys[1]) / 2, label: `${w.name}, ${w.turns} T`, ys, row };
    });
    return { placed, height: y, sign };
}

function layout(windings, nets, crossLane) {
    const left = stackSide(windings.filter((w) => w.side === 'primary'), -1);
    const right = stackSide(
        windings.filter((w) => w.side !== 'primary')
            .map((w, i) => [w, i])
            .sort((a, b) => ISOLATION_SIDES.indexOf(a[0].side) - ISOLATION_SIDES.indexOf(b[0].side) || a[1] - b[1])
            .map(([w]) => w), 1);
    // The shorter stack is centred on the taller one.
    const height = Math.max(left.height, right.height);
    for (const s of [left, right]) {
        const dy = Math.round((height - s.height) / 2);
        for (const p of s.placed) {
            p.top += dy; p.bottom += dy; p.labelY += dy;
            p.ys = p.ys.map((v) => v + dy);
            for (const [l, v] of p.row) p.row.set(l, v + dy);
        }
    }
    const coils = [...left.placed, ...right.placed];
    const coreTop = Math.min(...coils.map((p) => p.top)) - CORE_OVERHANG;
    const coreBottom = Math.max(...coils.map((p) => p.bottom)) + CORE_OVERHANG;

    // A name is drawn once, at the first connection that states it.
    const drawn = new Set();
    const sideNets = new Map([[left, new Map()], [right, new Map()]]);
    for (const w of windings) {
        const side = coils.find((p) => p.w === w).sign < 0 ? left : right;
        const p = coils.find((q) => q.w === w);
        w.points.forEach((pt, k) => {
            const id = nets.find(itemId('end', pt.key));
            const m = sideNets.get(side);
            if (!m.has(id)) m.set(id, { id, side, ends: [], outs: [], junctions: [] });
            const net = m.get(id);
            net.ends.push(p.ys[k]);
            for (const l of pt.links) {
                if (drawn.has(linkId(l))) continue;
                drawn.add(linkId(l));
                if (l.kind === 'junction') net.junctions.push(l.pin);
                else net.outs.push({ link: l, y: p.row.get(l) });
            }
        });
    }
    const laneY = new Map();
    const above = crossLane.filter(([, up]) => up), below = crossLane.filter(([, up]) => !up);
    const highest = Math.min(coreTop, ...coils.flatMap((p) => [...p.row.values()]));
    const lowest = Math.max(coreBottom, ...coils.flatMap((p) => [...p.row.values()]));
    above.forEach(([id], i) => laneY.set(id, highest - LANE_STEP * (i + 1)));
    below.forEach(([id], i) => laneY.set(id, lowest + LANE_STEP * (i + 1)));

    const wires = [];       // { net, pts }
    const labels = [];      // { x, y, anchor, text, cls, attrs }
    const marks = [];       // terminals, open ends, splice dots
    const railAt = new Map();
    for (const side of [left, right]) {
        if (side.placed.length === 0) continue;
        const { sign } = side;
        const X = (d) => sign * d;
        const anchor = sign < 0 ? 'end' : 'start';
        const nets_ = [...sideNets.get(side).values()];
        const labelAt = AXIS + BULGE + 5;
        for (const p of side.placed) labels.push({ x: X(labelAt), y: p.labelY, anchor, text: p.label, cls: 'sch-ref' });
        let column = labelAt + Math.max(...side.placed.map((p) => textWidth(p.label))) + 12;

        // A net needs a rail unless it is one winding end going straight out.
        const rails = [], lone = [];
        for (const net of nets_) {
            const ys = [...net.ends, ...net.outs.map((o) => o.y)];
            if (laneY.has(net.id)) ys.push(laneY.get(net.id));
            net.span = [Math.min(...ys), Math.max(...ys)];
            net.name = net.junctions.join(', ');
            if (net.span[0] !== net.span[1]) rails.push(net);
            else if (net.outs.length === 0) lone.push(net);
        }
        if (lone.length > 0) {
            for (const net of lone) {
                const [y] = net.ends;
                wires.push({ net: net.id, pts: [[X(AXIS), y], [X(column), y]] });
                marks.push({ kind: 'splice', names: net.junctions, x: X(column), y });
                labels.push({ x: X(column + 7), y, anchor, text: net.name, cls: 'sch-net' });
            }
            column += 7 + Math.max(...lone.map((n) => textWidth(n.name))) + 12;
        }
        // Shortest rails closest to the coils; rails that do not overlap share a column.
        const columns = [];
        for (const net of rails.sort((a, b) => (a.span[1] - a.span[0]) - (b.span[1] - b.span[0]) || a.span[0] - b.span[0])) {
            let c = columns.find((col) => col.every((n) => !overlaps(n.span, net.span, 2 * HOP + 4)));
            if (c === undefined) { c = []; columns.push(c); }
            c.push(net);
        }
        for (const col of columns) {
            for (const net of col) { net.x = column; railAt.set(`${sign}${net.id}`, column); }
            column += Math.max(COLUMN_STEP, ...col.map((n) => (n.name === '' ? 0 : 7 + textWidth(n.name) + 12)));
        }
        const terminalX = column + (columns.length > 0 ? 2 : 10);
        for (const net of nets_) {
            if (lone.includes(net)) continue;
            if (net.x === undefined) {
                wires.push({ net: net.id, pts: [[X(AXIS), net.ends[0]], [X(terminalX), net.ends[0]]] });
            } else {
                for (const y of net.ends) wires.push({ net: net.id, pts: [[X(AXIS), y], [X(net.x), y]] });
                for (const o of net.outs) wires.push({ net: net.id, pts: [[X(net.x), o.y], [X(terminalX), o.y]] });
                wires.push({ net: net.id, pts: [[X(net.x), net.span[0]], [X(net.x), net.span[1]]] });
            }
            for (const o of net.outs) {
                marks.push({ kind: o.link.kind, name: o.link.pin ?? o.link.open, types: o.link.types, x: X(terminalX), y: o.y, sign });
                if (o.link.pin !== null) labels.push({ x: X(terminalX + 2 * TERMINAL_R + 5), y: o.y, anchor, text: o.link.pin, cls: 'sch-pin' });
            }
        }
    }
    for (const [id, y] of laneY) wires.push({ net: id, pts: [[-railAt.get(`-1${id}`), y], [railAt.get(`1${id}`), y]] });

    // The name of a splice goes beside its rail, in the widest stretch that no wire touches.
    for (const side of [left, right]) for (const net of sideNets.get(side).values()) {
        if (net.x === undefined || net.junctions.length === 0) continue;
        const x = side.sign * net.x;
        const ys = wires.filter((w) => w.pts[0][1] === w.pts[1][1] && x >= Math.min(w.pts[0][0], w.pts[1][0]) && x <= Math.max(w.pts[0][0], w.pts[1][0]))
            .map((w) => w.pts[0][1]).filter((y) => y >= net.span[0] && y <= net.span[1]).sort((a, b) => a - b);
        let best = [ys[0], ys[0]];
        for (let i = 1; i < ys.length; i++) if (ys[i] - ys[i - 1] > best[1] - best[0]) best = [ys[i - 1], ys[i]];
        const y = (best[0] + best[1]) / 2;
        marks.push({ kind: 'splice', names: net.junctions, x, y });
        labels.push({ x: x + side.sign * 7, y, anchor: side.sign < 0 ? 'end' : 'start', text: net.name, cls: 'sch-net' });
    }
    const hops = routeHops(wires);
    const length = wires.reduce((s, { pts: [a, b] }) => s + Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]), 0);
    return { coils, coreTop, coreBottom, wires, labels, marks, cost: hops * 1000 + length };
}

// Every horizontal wire hops over the rails of other nets that it crosses.
function routeHops(wires) {
    let count = 0;
    const vertical = wires.filter(({ pts: [a, b] }) => a[0] === b[0]);
    for (const w of wires) {
        const [[x0, y], [x1, y1]] = w.pts;
        if (y !== y1) continue;
        w.hops = vertical.filter((v) => v.net !== w.net && v.pts[0][0] > Math.min(x0, x1) && v.pts[0][0] < Math.max(x0, x1) &&
                                        y > v.pts[0][1] && y < v.pts[1][1])
            .map((v) => v.pts[0][0]).sort((a, b) => (x1 > x0 ? a - b : b - a));
        count += w.hops.length;
    }
    return count;
}

// A net with ends on both sides of the core goes round it, above or below: the choice with the fewest crossings, then
// the least wire.
function bestLayout(windings, nets) {
    const sidesOf = new Map();
    for (const w of windings) for (const p of w.points) {
        const id = nets.find(itemId('end', p.key));
        sidesOf.set(id, (sidesOf.get(id) ?? new Set()).add(w.side === 'primary'));
    }
    const cross = [...sidesOf].filter(([, s]) => s.size === 2).map(([id]) => id);
    const exhaustive = Math.min(cross.length, 8);       // beyond 8 such nets the rest go below
    let best = null;
    for (let mask = 0; mask < 2 ** exhaustive; mask++) {
        for (const order of cross.length > 1 ? [cross, [...cross].reverse()] : [cross]) {
            const l = layout(windings, nets, order.map((id) => [id, cross.indexOf(id) < exhaustive && ((mask >> cross.indexOf(id)) & 1) === 0]));
            if (best === null || l.cost < best.cost) best = l;
        }
    }
    return best;
}

// ── drawing ─────────────────────────────────────────────────────────────────

const STYLE = [
    '.coil-schematic{color:var(--coil-schematic-ink,currentColor)}',
    '.coil-schematic .sch-sym{stroke:var(--coil-schematic-symbol,currentColor);stroke-width:1.6;fill:none;stroke-linecap:round;stroke-linejoin:round}',
    '.coil-schematic .sch-core{stroke:var(--coil-schematic-core,currentColor);stroke-width:1.6;fill:none}',
    '.coil-schematic .sch-wire{stroke:var(--coil-schematic-wire,currentColor);stroke-width:1.3;fill:none;stroke-linecap:round;stroke-linejoin:round}',
    '.coil-schematic .sch-term{stroke:var(--coil-schematic-wire,currentColor);stroke-width:1.3;fill:none}',
    '.coil-schematic .sch-open{stroke:var(--coil-schematic-open,currentColor);stroke-width:1.3;fill:none;stroke-dasharray:2.2 1.15}',
    '.coil-schematic .sch-fill{fill:var(--coil-schematic-symbol,currentColor)}',
    '.coil-schematic .sch-node{fill:var(--coil-schematic-wire,currentColor)}',
    `.coil-schematic text{font-family:"DejaVu Sans Mono",Menlo,Consolas,"Liberation Mono",monospace;font-size:${FONT}px;fill:var(--coil-schematic-text,currentColor);white-space:pre}`,
    '.coil-schematic .sch-net{font-style:italic}',
].join('');

// Coil humps as Kirchhoff draws them, bulging away from the core, with a straight stub at each end.
const coilPath = (x, y0, humps, sign) => {
    const h = BULGE * sign;
    return `M ${x} ${y0} L ${x} ${y0 + COIL_STUB}` +
        ` s ${h} 0 ${h} ${HUMP / 2} s ${-h} ${HUMP / 2} ${-h} ${HUMP / 2}`.repeat(humps) +
        ` L ${x} ${y0 + 2 * COIL_STUB + humps * HUMP}`;
};

const wirePath = ({ pts: [a, b], hops = [] }) => {
    const dir = Math.sign(b[0] - a[0]);
    // The sweep flag makes every hop bulge upwards.
    return `M ${a[0]} ${a[1]}` + hops.map((x) =>
        ` L ${x - dir * HOP} ${a[1]} A ${HOP} ${HOP} 0 0 ${dir > 0 ? 1 : 0} ${x + dir * HOP} ${a[1]}`).join('') + ` L ${b[0]} ${b[1]}`;
};

// Points where three or more conductors of the finished wiring meet.
function deriveDots(wires, coilEnds) {
    const at = new Map();
    const bump = (x, y, n) => at.set(`${x},${y}`, (at.get(`${x},${y}`) ?? 0) + n);
    for (const { pts } of wires) for (const [x, y] of pts) bump(x, y, 1);
    for (const [x, y] of coilEnds) bump(x, y, 1);
    for (const key of [...at.keys()]) {
        const [x, y] = key.split(',').map(Number);
        for (const { pts: [a, b] } of wires) if (strictlyInside([x, y], [a, b])) bump(x, y, 2);
    }
    return [...at].filter(([, n]) => n >= 3).map(([key]) => key.split(',').map(Number));
}

const strictlyInside = ([x, y], [a, b]) =>
    (a[0] === b[0] && x === a[0] && y > Math.min(a[1], b[1]) && y < Math.max(a[1], b[1])) ||
    (a[1] === b[1] && y === a[1] && x > Math.min(a[0], b[0]) && x < Math.max(a[0], b[0]));

function render({ coils, coreTop, coreBottom, wires, labels, marks }, title) {
    const out = [];
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    const grow = (x0, y0, x1, y1) => {
        box[0] = Math.min(box[0], x0, x1); box[1] = Math.min(box[1], y0, y1); box[2] = Math.max(box[2], x0, x1); box[3] = Math.max(box[3], y0, y1);
    };
    for (const x of [-CORE_HALF_GAP, CORE_HALF_GAP]) out.push(`<path class="sch-core" d="M ${x} ${coreTop} L ${x} ${coreBottom}"/>`);
    grow(-CORE_HALF_GAP, coreTop, CORE_HALF_GAP, coreBottom);
    const coilEnds = [];
    for (const p of coils) {
        const x = p.sign * AXIS;
        const keys = p.w.points.map((pt, k) => `${pt.key}@${p.ys[k]}`).join(' ');
        out.push(`<path class="sch-sym sch-coil" data-ends="${keys}" d="${coilPath(x, p.top, p.humps, p.sign)}"/>`);
        // The dot marks the start, in the strip between the coil and the core that the humps never enter.
        out.push(`<circle class="sch-fill sch-polarity" cx="${x - p.sign * 9}" cy="${p.top + COIL_STUB}" r="2.4"/>`);
        grow(x, p.top, x + p.sign * BULGE, p.bottom);
        for (const y of p.ys) coilEnds.push([x, y]);
    }
    for (const w of wires) {
        out.push(`<path class="sch-wire" d="${wirePath(w)}"/>`);
        for (const [x, y] of w.pts) grow(x, y - HOP, x, y);
    }
    const dots = deriveDots(wires, coilEnds);
    const dotted = (net) => dots.some(([x, y]) => wires.some((w) => w.net === net && w.pts.some((q) => q[0] === x && q[1] === y)));
    for (const m of marks) {
        if (m.kind !== 'splice') continue;
        // With two ends to join nothing branches, so the splice itself is marked.
        const net = wires.find((w) => strictlyInside([m.x, m.y], w.pts) || w.pts.some((q) => q[0] === m.x && q[1] === m.y)).net;
        if (!dotted(net)) dots.push([m.x, m.y]);
        for (const name of m.names) out.push(`<g class="sch-joint" data-name="${escapeXml(name)}" data-at="${m.x},${m.y}"/>`);
    }
    for (const [x, y] of dots) out.push(`<circle class="sch-node" cx="${x}" cy="${y}" r="2.8"/>`);
    for (const m of marks) {
        if (m.kind === 'splice') continue;
        const cls = m.kind === 'open' ? 'sch-open' : 'sch-term';
        out.push(`<circle class="${cls}" data-name="${escapeXml(m.name)}" data-at="${m.x},${m.y}" cx="${m.x + m.sign * TERMINAL_R}" cy="${m.y}" r="${TERMINAL_R}"/>`);
        grow(m.x, m.y - TERMINAL_R, m.x + m.sign * 2 * TERMINAL_R, m.y + TERMINAL_R);
    }
    for (const l of labels) {
        const w = textWidth(l.text);
        out.push(`<text class="${l.cls}" x="${l.x}" y="${l.y + 0.35 * FONT}" text-anchor="${l.anchor}">${escapeXml(l.text)}</text>`);
        grow(l.anchor === 'end' ? l.x - w : l.x, l.y - FONT / 2, l.anchor === 'end' ? l.x : l.x + w, l.y + FONT / 2);
    }
    const n = (v) => Number(v.toFixed(2));
    const viewBox = [box[0] - MARGIN, box[1] - MARGIN, box[2] - box[0] + 2 * MARGIN, box[3] - box[1] + 2 * MARGIN].map(n).join(' ');
    return `<svg xmlns="http://www.w3.org/2000/svg" class="coil-schematic" viewBox="${viewBox}" role="img" aria-label="${escapeXml(title)}">` +
           `<style>${STYLE}</style>${out.join('')}</svg>`;
}

// ── reading the drawing back ────────────────────────────────────────────────

const attribute = (tag, name) => {
    const m = tag.match(new RegExp(` ${name}="([^"]*)"`));
    if (m === null) fail(`self-check: a drawn element has no ${name}`);
    return unescapeXml(m[1]);
};

/**
 * Derive the connectivity from the finished SVG (its wires, dots, terminals and coils; nothing of the layout) and
 * compare it with the nodes of the coil. Throws on a missing join, an accidental join, or a drawing that reads wrong.
 */
export function checkCoilSchematic(svg, coil) {
    const windings = readCoil(coil);
    const bad = (message) => fail(`self-check: ${message}`);
    const tags = (cls) => [...svg.matchAll(/<(?:path|circle|g)\b[^>]*>/g)].map((m) => m[0])
        .filter((t) => attribute(t, 'class').split(' ').includes(cls));

    const segments = [];        // { a, b, wire }
    const hops = [];            // { x, y, wire }
    const wireEnds = [];        // { p, wire }
    tags('sch-wire').forEach((tag, wire) => {
        const d = attribute(tag, 'd');
        let at = null;
        for (const [, op, args] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
            const v = args.trim().split(/\s+/).map(Number);
            if (v.some(Number.isNaN) || !'MLA'.includes(op) || (at === null) !== (op === 'M')) bad(`cannot read wire "${d}"`);
            const to = op === 'A' ? [v[5], v[6]] : v;
            if (op === 'M') wireEnds.push({ p: to, wire });
            if (op === 'L') {
                if (at[0] !== to[0] && at[1] !== to[1]) bad(`diagonal wire "${d}"`);
                if (at[0] === to[0] && at[1] === to[1]) bad(`wire without length "${d}"`);
                segments.push({ a: at, b: to, wire });
            }
            if (op === 'A') {
                if (at[1] !== to[1] || Math.abs(to[0] - at[0]) !== 2 * v[0]) bad(`cannot read the hop in "${d}"`);
                hops.push({ x: (at[0] + to[0]) / 2, y: at[1], r: v[0], wire });
            }
            at = to;
        }
        wireEnds.push({ p: at, wire });
    });
    const dots = tags('sch-node').map((t) => [Number(attribute(t, 'cx')), Number(attribute(t, 'cy'))]);
    const same = (p, q) => p[0] === q[0] && p[1] === q[1];
    const isDot = (p) => dots.some((q) => same(p, q));
    const touches = (p, s) => same(p, s.a) || same(p, s.b) || strictlyInside(p, [s.a, s.b]);
    const uf = unionFind();
    const join = (i, j) => uf.union(`wire ${i}`, `wire ${j}`);

    for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
        const [s, t] = [segments[i], segments[j]];
        const range = (u, k) => [Math.min(u.a[k], u.b[k]), Math.max(u.a[k], u.b[k])];
        const [sv, tv] = [s.a[0] === s.b[0], t.a[0] === t.b[0]];
        if (sv === tv) {
            const [across, along] = sv ? [0, 1] : [1, 0];
            if (s.a[across] === t.a[across] && overlaps(range(s, along), range(t, along))) bad(`two wires run on top of each other at ${s.a}`);
        } else {
            const [v, h] = sv ? [s, t] : [t, s];
            const p = [v.a[0], h.a[1]];
            if (strictlyInside(p, [v.a, v.b]) && strictlyInside(p, [h.a, h.b]) && !isDot(p)) bad(`wires cross at ${p} without a hop or a dot`);
        }
    }
    for (const { p, wire } of wireEnds) for (const s of segments) {
        if (s.wire === wire || !touches(p, s)) continue;
        if (strictlyInside(p, [s.a, s.b]) && !isDot(p)) bad(`a wire ends on another at ${p} without a dot`);
        join(wire, s.wire);
    }
    for (const p of dots) {
        const on = segments.filter((s) => touches(p, s));
        if (on.length === 0) bad(`the dot at ${p} is on no wire`);
        for (const s of on) join(on[0].wire, s.wire);
    }
    for (const h of hops) {
        const over = segments.filter((s) => s.wire !== h.wire && strictlyInside([h.x, h.y], [s.a, s.b]));
        if (over.length !== 1 || over[0].a[0] !== over[0].b[0]) bad(`the hop at ${h.x},${h.y} does not cross exactly one rail`);
        if (dots.some((p) => Math.hypot(p[0] - h.x, p[1] - h.y) <= h.r)) bad(`there is a dot on the hop at ${h.x},${h.y}`);
        if (wireEnds.some(({ p }) => Math.abs(p[0] - h.x) <= h.r && p[1] <= h.y && p[1] >= h.y - h.r)) bad(`a wire ends under the hop at ${h.x},${h.y}`);
    }

    // Symbols: each takes exactly one wire end.
    const taken = new Set();
    const attach = (id, p) => {
        const ends = wireEnds.filter((e) => same(e.p, p));
        if (ends.length !== 1) bad(`${id} has ${ends.length} wire ends on it instead of one`);
        if (segments.some((s) => strictlyInside(p, [s.a, s.b]))) bad(`a wire runs over ${id}`);
        taken.add(ends[0]);
        uf.union(`wire ${ends[0].wire}`, id);
    };
    const found = [];
    const see = (id) => { if (found.includes(id)) bad(`${id} is drawn twice`); found.push(id); };
    const clear = (what, x0, y0, x1, y1) => {
        for (const s of segments) {
            if (Math.max(s.a[0], s.b[0]) > x0 && Math.min(s.a[0], s.b[0]) < x1 && Math.max(s.a[1], s.b[1]) > y0 && Math.min(s.a[1], s.b[1]) < y1)
                bad(`a wire runs through ${what}`);
        }
    };
    const point = (tag) => attribute(tag, 'data-at').split(',').map(Number);
    for (const [cls, kind] of [['sch-term', 'terminal'], ['sch-open', 'open']]) for (const tag of tags(cls)) {
        const id = itemId(kind, attribute(tag, 'data-name'));
        const [cx, cy, r] = ['cx', 'cy', 'r'].map((k) => Number(attribute(tag, k)));
        const p = point(tag);
        if (p[1] !== cy || Math.abs(Math.abs(p[0] - cx) - r) > 1e-6) bad(`${id} is not drawn where it connects`);
        see(id);
        attach(id, p);
        clear(id, cx - r + 0.01, cy - r, cx + r - 0.01, cy + r);
    }
    for (const tag of tags('sch-joint')) {
        const id = itemId('junction', attribute(tag, 'data-name'));
        const on = segments.filter((s) => touches(point(tag), s));
        if (on.length === 0) bad(`${id} is on no wire`);
        see(id);
        for (const e of wireEnds) if (same(e.p, point(tag))) taken.add(e);
        uf.union(`wire ${on[0].wire}`, id);
    }
    const polarity = tags('sch-polarity').map((t) => [Number(attribute(t, 'cx')), Number(attribute(t, 'cy'))]);
    const coils = tags('sch-coil');
    if (polarity.length !== coils.length) bad(`${polarity.length} polarity dots for ${coils.length} coils`);
    for (const tag of coils) {
        const d = attribute(tag, 'd');
        const m = d.match(/^M (\S+) (\S+) L \S+ (\S+)((?: s \S+ 0 \S+ \S+ s \S+ \S+ \S+ \S+)+) L \S+ (\S+)$/);
        if (m === null) bad(`cannot read coil "${d}"`);
        const x = Number(m[1]), top = Number(m[2]), bottom = Number(m[5]);
        const halves = [...m[4].matchAll(/ s (\S+) \S+ \S+ (\S+)/g)];
        const cusps = [];       // where the curve is back on the axis
        halves.reduce((y, [, , dy], k) => { const next = y + Number(dy); if (k % 2 === 1) cusps.push(next); return next; }, Number(m[3]));
        const ends = attribute(tag, 'data-ends').split(' ').map((e) => e.split('@')).map(([key, y]) => [key, Number(y)]);
        ends.forEach(([key, y]) => {
            const id = itemId('end', key);
            const where = key.endsWith(':start') ? y === top : key.endsWith(':finish') ? y === bottom : cusps.slice(0, -1).includes(y);
            if (!where) bad(`${id} is not on its coil`);
            see(id);
            attach(id, [x, y]);
        });
        const start = ends.find(([key]) => key.endsWith(':start'));
        const near = (y) => polarity.filter((p) => Math.abs(Math.abs(p[0]) - Math.abs(x)) < AXIS && Math.sign(p[0]) === Math.sign(x) && Math.abs(p[1] - y) <= HUMP);
        if (start === undefined || near(start[1]).length !== 1) bad(`the polarity dot of a coil is not at its start`);
        const reach = x + Math.sign(Number(halves[0][1])) * BULGE * 0.75;
        // Only the leads attached above may leave the coil; nothing may pass through it.
        for (const s of segments) {
            if (ends.some(([, y]) => same(s.a, [x, y]) || same(s.b, [x, y]))) continue;
            if (Math.max(s.a[0], s.b[0]) >= Math.min(x, reach) && Math.min(s.a[0], s.b[0]) <= Math.max(x, reach) &&
                Math.max(s.a[1], s.b[1]) >= top && Math.min(s.a[1], s.b[1]) <= bottom) bad(`a wire runs through a coil`);
        }
    }
    for (const tag of tags('sch-core')) {
        const [, x, y0, y1] = attribute(tag, 'd').match(/^M (\S+) (\S+) L \S+ (\S+)$/).map(Number);
        clear('the core', x - 0.5, y0, x + 0.5, y1);
    }
    for (const e of wireEnds) {
        if (!taken.has(e) && !segments.some((s) => s.wire !== e.wire && touches(e.p, s))) bad(`the wire end at ${e.p} touches nothing`);
    }

    for (const tag of tags('sch-joint')) {
        const id = itemId('junction', attribute(tag, 'data-name'));
        if (!dots.some((p) => segments.some((s) => touches(p, s) && uf.find(`wire ${s.wire}`) === uf.find(id)))) bad(`${id} has no dot`);
    }

    // The same items, split the same way.
    const nets = coilNets(windings);
    const wanted = [...new Set(windings.flatMap((w) => w.points.flatMap((p) => [itemId('end', p.key), ...p.links.map(linkId)])))];
    for (const id of wanted) if (!found.includes(id)) bad(`${id} is not drawn`);
    for (const id of found) if (!wanted.includes(id)) bad(`${id} is drawn but not in the coil`);
    for (let i = 0; i < wanted.length; i++) for (let j = i + 1; j < wanted.length; j++) {
        const [should, does] = [nets, uf].map((u) => u.find(wanted[i]) === u.find(wanted[j]));
        if (should && !does) bad(`${wanted[i]} and ${wanted[j]} are one node but are not joined in the drawing`);
        if (!should && does) bad(`${wanted[i]} and ${wanted[j]} are joined in the drawing but are not one node`);
    }
}

// ── entry points ────────────────────────────────────────────────────────────

export function drawCoilSchematic(coil) {
    const assumptions = [];
    const windings = readCoil(coil, assumptions);
    const svg = render(bestLayout(windings, coilNets(windings)),
                       `Electrical schematic: ${windings.map((w) => `${w.name}, ${w.turns} T`).join('; ')}`);
    checkCoilSchematic(svg, coil);
    return { svg, notes: describeAssumptions(assumptions) };
}

export const coilSchematicSvg = (coil) => drawCoilSchematic(coil).svg;
