// node --test tests/coilSchematic.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { drawCoilSchematic, coilSchematicSvg, checkCoilSchematic, resolveConnectionEnds, NOTE } from '../assets/js/coilSchematic.js';

const coil = (...windings) => ({ functionalDescription: windings });
const winding = (name, isolationSide, connections, numberTurns = 10) =>
    ({ name, isolationSide, numberTurns, numberParallels: 1, connections });
const pin = (pinName, end) => ({ type: 'pin', pinName, ...(end && { end }) });
const junction = (pinName, end) => ({ type: 'junction', pinName, ...(end && { end }) });

// Topologies of gpitel's mockCoils.js (WebSharedComponents PR #11), with his 'Pin' / 'Blind' written as the MAS
// connection types 'pin' / 'junction', and a turns count, which his mocks did not need.
const P = 'primary', S = 'secondary', T = 'tertiary';
const GPITEL = {
    basic: coil(winding('P', P, [pin('1'), pin('2')]), winding('S', S, [pin('3'), pin('4')])),
    dual_secondary: coil(winding('P', P, [pin('1'), pin('2')]), winding('S1', S, [pin('3'), pin('4')]), winding('S2', T, [pin('5'), pin('6')])),
    star_b1: coil(...['1', '2', '3'].map((n) => winding(`P${n}`, P, [pin(n), junction('B1')])), winding('S', S, [pin('S1'), pin('S2')])),
    primary_two_blinds: coil(...[['1', 'B1'], ['2', 'B1'], ['3', 'B2'], ['4', 'B2']].map(([n, b]) => winding(`P${n}`, P, [pin(n), junction(b)])),
                             winding('S', S, [pin('S1'), pin('S2')])),
    dual_blind_stars: coil(...['1', '2', '3'].map((n) => winding(`P${n}`, P, [pin(n), junction('B1')])), winding('S', S, [pin('S1'), pin('S2')]),
                           ...['4', '5', '6'].map((n, i) => winding(`T${i + 1}`, T, [pin(n), junction('B2')]))),
    cross_blind: coil(winding('P', P, [pin('1'), junction('J1')]), winding('S', S, [junction('J1'), pin('2')])),
    blind_chain: coil(winding('P1', P, [pin('1'), junction('B1')]), winding('P2', P, [junction('B1'), junction('B2')]),
                      winding('P3', P, [junction('B2'), pin('2')]), winding('S', S, [pin('3'), pin('4')])),
    triple_blind_chain: coil(winding('P1', P, [pin('1'), junction('B1')]), winding('P2', P, [junction('B1'), junction('B2')]),
                             winding('P3', P, [junction('B2'), junction('B3')]), winding('P4', P, [junction('B3'), pin('2')]),
                             winding('S', S, [pin('3'), pin('4')])),
};

const count = (svg, cls) => [...svg.matchAll(new RegExp(`<(?:path|circle|g) class="(?:[^"]* )?${cls}(?: [^"]*)?"`, 'g'))].length;
const hops = (svg) => [...svg.matchAll(/ A 5 5 /g)].length;

// No label may touch another label, a wire, a coil or a terminal.
function assertLabelsClear(svg) {
    const num = (t, k) => Number(t.match(new RegExp(` ${k}="([^"]+)"`))[1]);
    const texts = [...svg.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map(([tag, raw]) => {
        const w = [...raw.replace(/&#\d+;/g, '.')].reduce((s, c) => s + (c.codePointAt(0) >= 0x1100 ? 13.4 : 6.7), 0);
        const x = num(tag, 'x'), y = num(tag, 'y');
        return { raw, x0: tag.includes('"end"') ? x - w : x, x1: tag.includes('"end"') ? x : x + w, y0: y - 9, y1: y + 2 };
    });
    const boxes = [];
    for (const [, d] of svg.matchAll(/<path class="sch-wire" d="([^"]+)"/g)) {
        const n = [...d.matchAll(/(?:[ML]|A 5 5 0 0 [01]) (\S+) (\S+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
        for (let i = 1; i < n.length; i++) boxes.push({ raw: `wire ${d}`, x0: Math.min(n[i][0], n[i - 1][0]), x1: Math.max(n[i][0], n[i - 1][0]), y0: Math.min(n[i][1], n[i - 1][1]), y1: Math.max(n[i][1], n[i - 1][1]) });
    }
    for (const [tag] of svg.matchAll(/<circle [^>]+>/g)) {
        const [x, y, r] = ['cx', 'cy', 'r'].map((k) => num(tag, k));
        boxes.push({ raw: tag, x0: x - r, x1: x + r, y0: y - r, y1: y + r });
    }
    const [vx, vy, vw, vh] = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
    texts.forEach((t, i) => {
        assert.ok(t.x0 >= vx && t.x1 <= vx + vw && t.y0 >= vy && t.y1 <= vy + vh, `"${t.raw}" is cut off`);
        for (const b of [...texts.slice(i + 1), ...boxes])
            assert.ok(t.x1 <= b.x0 || b.x1 <= t.x0 || t.y1 <= b.y0 || b.y1 <= t.y0, `"${t.raw}" touches ${b.raw}`);
    });
}
const draw = (c) => {
    const r = drawCoilSchematic(c);
    assertLabelsClear(r.svg);
    return r;
};

test('one winding', () => {
    const { svg, notes } = draw(coil(winding('Main', 'primary', [pin('1', 'start'), pin('2', 'finish')], 24)));
    assert.equal(count(svg, 'sch-coil'), 1);
    assert.equal(count(svg, 'sch-term'), 2);
    assert.equal(count(svg, 'sch-node'), 0);
    assert.match(svg, />Main, 24 T</);
    assert.deepEqual(notes, []);
});

test('two windings sit on opposite sides of the core', () => {
    const { svg } = draw(coil(winding('A', 'primary', [pin('1', 'start'), pin('2', 'finish')]), winding('B', 'secondary', [pin('3', 'start'), pin('4', 'finish')])));
    const xs = [...svg.matchAll(/sch-coil"[^>]* d="M (\S+)/g)].map((m) => Number(m[1]));
    assert.ok(xs[0] < 0 && xs[1] > 0);
});

test('the polarity dot is at the connection stated as start, wherever it is in the list', () => {
    const { svg, notes } = draw(coil(winding('A', 'primary', [pin('last', 'finish'), pin('first', 'start')])));
    const dotY = Number(svg.match(/sch-polarity" cx="\S+" cy="(\S+)"/)[1]);
    const y = (name) => Number(svg.match(new RegExp(`data-name="${name}" data-at="[^,]+,([^"]+)"`))[1]);
    assert.ok(Math.abs(dotY - y('first')) < 10 && Math.abs(dotY - y('last')) > 40);
    assert.deepEqual(notes, []);
});

test('ends that are not stated: the order is used for two connections, and said; anything else is not known', () => {
    assert.deepEqual(resolveConnectionEnds([{}, {}]), { ends: ['start', 'finish'], assumed: NOTE.POLARITY_FROM_ORDER });
    assert.deepEqual(resolveConnectionEnds([{ end: 'finish' }, {}]), { ends: ['finish', 'start'], assumed: NOTE.END_BY_ELIMINATION });
    assert.deepEqual(resolveConnectionEnds([{ end: 'finish' }, { end: 'start' }]), { ends: ['finish', 'start'], assumed: null });
    for (const connections of [[{}, {}, {}], [{}], [{ end: 'tap' }, {}], [{ end: 'start' }, {}, {}]]) {
        assert.deepEqual(resolveConnectionEnds(connections), { ends: connections.map((c) => c.end ?? null), assumed: null });
        assert.throws(() => drawCoilSchematic(coil(winding('A', 'primary', connections.map((c, i) => ({ type: 'pin', pinName: `${i}`, ...c }))))), /cannot be known/);
    }
});

test('windings with the same assumption share one note', () => {
    const open = draw(coil(winding('A', 'primary', []), winding('B', 'secondary', []), winding('C', 'tertiary', [])));
    assert.deepEqual(open.notes, [{ code: NOTE.END_NOT_CONNECTED, windings: ['A', 'B', 'C'],
                                    message: 'No connections are stated for "A", "B" and "C"; their ends are drawn open.' }]);
    const mixed = draw(coil(winding('A', 'primary', []), winding('B', 'secondary', [pin('1', 'start')]),
                            winding('C', 'tertiary', [pin('2'), pin('3')]), winding('D', 'tertiary', [pin('4'), pin('5')])));
    assert.deepEqual(mixed.notes.map((n) => [n.code, n.windings]),
                     [[NOTE.END_NOT_CONNECTED, ['A']], [NOTE.END_NOT_CONNECTED, ['B']], [NOTE.POLARITY_FROM_ORDER, ['C', 'D']]]);
    assert.match(mixed.notes[1].message, /the finish of "B"/);
});

test('centre tap, and several taps', () => {
    const { svg, notes } = draw(coil(winding('P', 'primary', [pin('1', 'start'), pin('2', 'finish')]),
                                     winding('S', 'secondary', [pin('3', 'start'), pin('4', 'tap'), pin('5', 'finish')])));
    assert.equal(count(svg, 'sch-term'), 5);
    assert.deepEqual(notes.map((n) => n.code), [NOTE.TAP_POSITION_NOT_STATED]);
    draw(coil(winding('S', 'secondary', [pin('3', 'start'), pin('a', 'tap'), pin('b', 'tap'), pin('c', 'tap'), pin('5', 'finish')])));
});

test('a tap shared with the end of another winding is one node', () => {
    const { svg } = draw(coil(winding('A', 'secondary', [pin('3', 'start'), pin('4', 'tap'), pin('5', 'finish')]),
                              winding('B', 'secondary', [pin('4', 'start'), pin('6', 'finish')])));
    assert.equal(count(svg, 'sch-term'), 4);
});

test('gpitel\'s topologies', () => {
    for (const [name, c] of Object.entries(GPITEL)) assert.doesNotThrow(() => draw(c), name);
});

test('three primaries joined at one junction: dots, a name, no terminal', () => {
    const { svg } = draw(GPITEL.star_b1);
    assert.equal(count(svg, 'sch-joint'), 1);
    assert.equal(count(svg, 'sch-term'), 5);
    assert.ok(count(svg, 'sch-node') >= 1);
    assert.equal([...svg.matchAll(/>B1</g)].length, 1);
    assert.ok(hops(svg) >= 1);
});

test('primaries in series through two junctions: each splice is marked although nothing branches', () => {
    const { svg } = draw(GPITEL.blind_chain);
    assert.equal(count(svg, 'sch-joint'), 2);
    assert.equal(count(svg, 'sch-node'), 2);
    assert.equal(count(svg, 'sch-term'), 4);
});

test('a node shared by primary and secondary is a wire round the core', () => {
    for (const c of [GPITEL.cross_blind, coil(winding('P', 'primary', [pin('1'), pin('G')]), winding('S', 'secondary', [pin('3'), pin('G')]))]) {
        const { svg } = draw(c);
        const [top, bottom] = svg.match(/sch-core" d="M \S+ (\S+) L \S+ (\S+)"/).slice(1).map(Number);
        const round = [...svg.matchAll(/sch-wire" d="M (\S+) (\S+)[^"]* L (\S+) (\S+)"/g)].map((m) => m.slice(1).map(Number)).filter(([x0, , x1]) => x0 * x1 < 0);
        assert.equal(round.length, 1);
        assert.ok(round[0][1] < top || round[0][1] > bottom);
    }
});

test('several nodes shared across the core', () => {
    draw(coil(winding('P1', 'primary', [pin('a'), pin('b')]), winding('P2', 'primary', [pin('c'), pin('d')]),
              winding('S1', 'secondary', [pin('c'), pin('a')]), winding('S2', 'tertiary', [pin('b'), pin('d')])));
});

test('unnamed ends are open and never joined', () => {
    const { svg } = draw(coil(winding('P', 'primary', [{ type: 'pin' }, { type: 'pin' }]), winding('S', 'primary', [{ type: 'pin', pinName: '' }, { type: 'junction' }])));
    assert.equal(count(svg, 'sch-open'), 4);
    assert.equal(count(svg, 'sch-term'), 0);
    assert.equal(count(svg, 'sch-node'), 0);
    assert.doesNotMatch(svg, />\?</);
});

test('missing and null-filled connections', () => {
    const nulls = { type: null, pinName: null, end: null, parallel: null, length: null, metric: null };
    for (const connections of [undefined, null, [], [nulls, nulls]]) {
        const { svg } = draw(coil(winding('P', 'primary', connections)));
        assert.equal(count(svg, 'sch-open'), 2);
    }
    assert.equal(draw(coil(winding('P', 'primary', [pin('1', 'start')]))).notes[0].code, NOTE.END_NOT_CONNECTED);
});

test('strands of one end on different pins are joined at that end', () => {
    const strand = (p, end, parallel) => ({ ...pin(p, end), parallel });
    const { svg } = draw(coil(winding('P', 'primary', [strand('1', 'start', 0), strand('2', 'start', 1), strand('3', 'finish', 0), strand('3', 'finish', 1)])));
    assert.equal(count(svg, 'sch-term'), 3);
    draw(coil(winding('P', 'primary', [junction('J', 'start'), pin('1', 'start'), pin('2', 'start'), pin('3', 'finish'), pin('4', 'finish'), pin('5', 'finish')]),
              winding('Q', 'primary', [junction('J', 'start'), junction('K', 'finish')])));
});

test('a winding with both ends on one pin', () => {
    const { svg } = draw(coil(winding('Ring', 'primary', [pin('1', 'start'), pin('1', 'finish')], 1)));
    assert.equal(count(svg, 'sch-term'), 1);
});

test('eight windings on eight isolation sides', () => {
    const sides = ['primary', 'secondary', 'tertiary', 'quaternary', 'quinary', 'senary', 'septenary', 'octonary'];
    const { svg } = draw(coil(...sides.map((s, i) => winding(`Winding ${i + 1}`, s, [pin(`${2 * i + 1}`), pin(`${2 * i + 2}`)]))));
    assert.equal(count(svg, 'sch-coil'), 8);
    assert.equal(count(svg, 'sch-term'), 16);
});

test('names are escaped', () => {
    const svg = coilSchematicSvg(coil(winding('<script>"P" & \'Q\'', 'primary', [pin('A<1>&"'), pin('B"2')])));
    assertLabelsClear(svg);
    assert.doesNotMatch(svg, /<script/);
    assert.match(svg, />A&#60;1&#62;&#38;&#34;</);
    assert.throws(() => coilSchematicSvg(coil(winding('P\u0001', 'primary', null))), /cannot hold/);
});

test('data that cannot be drawn truthfully throws', () => {
    const ok = winding('P', 'primary', [pin('1'), pin('2')]);
    const bad = (patch, message) => assert.throws(() => drawCoilSchematic(coil({ ...ok, ...patch })), message);
    assert.throws(() => drawCoilSchematic({}), /functionalDescription/);
    assert.throws(() => drawCoilSchematic(coil()), /functionalDescription/);
    bad({ name: undefined }, /has no name/);
    bad({ numberTurns: undefined }, /numberTurns/);
    bad({ isolationSide: undefined }, /isolationSide/);
    bad({ connections: [null, null] }, /not an object/);
    bad({ connections: [{ type: 'Blind', pinName: '1' }, pin('2')] }, /unknown connection type "Blind"/);
    bad({ connections: [{ ...pin('1'), end: 'middle' }, pin('2')] }, /unknown end/);
    bad({ connections: [pin('1'), pin('2'), pin('3'), pin('4')] }, /cannot be known/);
    bad({ connections: [pin('1', 'start'), { ...pin('2', 'tap'), parallel: 0 }, { ...pin('3', 'tap'), parallel: 1 }, pin('4', 'finish')] }, /one tap or several/);
    assert.throws(() => drawCoilSchematic(coil(ok, winding('S', 'secondary', [junction('1'), pin('3')]))), /both as a junction/);
});

test('the self-check catches a wrong drawing', () => {
    const wrong = (c, change, message) => {
        const { svg } = drawCoilSchematic(c);
        const changed = change(svg);
        assert.notEqual(changed, svg);
        assert.throws(() => checkCoilSchematic(changed, c), message);
    };
    const add = (d, dot = '') => (svg) => svg.replace('</svg>', `<path class="sch-wire" d="${d}"/>${dot}</svg>`);
    const { basic, star_b1: star, blind_chain: chain, cross_blind: cross } = GPITEL;
    const rows = [...drawCoilSchematic(basic).svg.matchAll(/data-at="(\S+),(\S+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
    const [[x1, y1], [, y2]] = rows;
    // a wire that joins pins 1 and 2, with and without its dots
    const dots = [y1, y2].map((y) => `<circle class="sch-node" cx="${x1 + 5}" cy="${y}" r="2.8"/>`).join('');
    wrong(basic, add(`M ${x1 + 5} ${y1} L ${x1 + 5} ${y2}`, dots), /joined in the drawing but are not one node/);
    wrong(basic, add(`M ${x1 + 5} ${y1} L ${x1 + 5} ${y2}`), /without a dot/);
    wrong(basic, add(`M ${x1 + 5} ${y1 - 9} L ${x1 + 5} ${y2 + 9}`), /without a hop/);
    wrong(basic, add(`M ${x1 + 5} ${y1} L ${x1 + 9} ${y1}`), /on top of each other/);
    wrong(basic, add(`M ${x1} ${y1 - 9} L ${x1} ${y1 + 9}`), /without a dot|runs over/);
    wrong(basic, add('M -24 20 L -24 30'), /runs through a coil/);
    wrong(basic, add('M -300 -300 L -310 -300'), /touches nothing/);
    // missing joins
    wrong(basic, (s) => s.replace(/<path class="sch-wire"[^>]+>/, ''), /0 wire ends/);
    wrong(chain, (s) => s.replace(/<path class="sch-wire" d="M (\S+) \S+ L \1 \S+"\/>/, ''), /is on no wire|touches nothing/);
    wrong(cross, (s) => s.replace(/<path class="sch-wire" d="M -\S+ (\S+) L [^-]\S+ \1"\/>/, ''), /touches nothing/);
    // a hop turned into a join, and a hop flattened into a crossing
    wrong(star, (s) => { const [, x, y] = s.match(/L (\S+) (\S+) A/); return s.replace('</svg>', `<circle class="sch-node" cx="${Number(x) - 5}" cy="${y}" r="2.8"/></svg>`); }, /dot on the hop/);
    wrong(star, (s) => s.replace(/ L \S+ \S+ A 5 5 0 0 \d \S+ \S+/, ''), /without a hop/);
    wrong(star, (s) => s.replace(/<circle class="sch-node"[^>]+>/, ''), /without a dot/);
    // symbols
    wrong(basic, (s) => s.replace('data-name="1"', 'data-name="9"'), /not drawn/);
    wrong(basic, (s) => s.replace(/(sch-polarity" cx="\S+" cy=)"[^"]+"/, `$1"${y2}"`), /polarity dot/);
    // a correct drawing of another coil
    assert.throws(() => checkCoilSchematic(coilSchematicSvg(GPITEL.dual_secondary), basic), /not in the coil/);
});

test('random coils draw, with no label touching anything', () => {
    let seed = 7;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    const sides = ['primary', 'primary', 'secondary', 'tertiary'];
    for (let i = 0; i < 1500; i++) {
        const pool = 2 + rnd(10);
        const link = (end) => { const n = rnd(pool); return n === 0 ? { end } : n % 3 === 0 ? junction(`J${n}`, end) : pin(`${n}`, end); };
        const c = coil(...Array.from({ length: 1 + rnd(7) }, (_, w) => winding(`W${w}`, sides[rnd(4)], [
            ...Array.from({ length: 1 + rnd(1.5) + (rnd(5) === 0 ? 1 : 0) }, () => link('start')),
            ...Array.from({ length: rnd(4) === 0 ? 1 + rnd(2) : 0 }, () => link('tap')),
            ...Array.from({ length: 1 + (rnd(5) === 0 ? 1 : 0) }, () => link('finish'))])));
        try { draw(c); } catch (e) { assert.fail(`${e.message}\n${JSON.stringify(c)}`); }
    }
});
