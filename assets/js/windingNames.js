/**
 * The names the converter's windings get in the design (ABT #3580).
 *
 * Kirchhoff labels each excitation, counting the outputs from 0 ("Secondary 0", "Secondary 1"), and
 * writes the two halves of a centre-tapped secondary either as "Secondary 0a" / "0b" or as
 * "Secondary 0 Half 1" / "Half 2". People count from 1, and a single secondary needs no number:
 *   one output       Secondary                  Secondary Half 1, Secondary Half 2
 *   several outputs  Secondary 1, Secondary 2   Secondary 1 Half 1, Secondary 1 Half 2, ...
 * Every other name (Primary, Line, Neutral, Demagnetization winding) is kept as the engine gives it.
 *
 * Takes and returns the names of ALL the windings of one magnetic, in order: whether a secondary is
 * numbered depends on how many there are. A list that does not count from 0 already carries people's
 * names and is returned as it is, so applying this twice changes nothing.
 */
const ENGINE_SECONDARY = /^Secondary (\d+)(?:([ab])| (.+))?$/;

export function windingNamesFromEngine(engineNames) {
    const secondaries = engineNames.map((name) => ENGINE_SECONDARY.exec(name ?? ''));
    const outputs = new Set(secondaries.filter((match) => match != null).map((match) => Number(match[1])));
    if (!outputs.has(0)) return [...engineNames];
    return engineNames.map((name, index) => {
        const match = secondaries[index];
        if (match == null) return name;
        const [, output, letter, rest] = match;
        const half = letter != null ? `Half ${letter === 'a' ? 1 : 2}` : rest;
        return ['Secondary', outputs.size > 1 ? String(Number(output) + 1) : null, half].filter((part) => part != null).join(' ');
    });
}
