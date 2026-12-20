import { mkfEngineErrorFor } from './mkfRuntime.js'

// MKF's ErrorCode for an operating point whose current in a winding has the opposite sign to the MAS convention.
const CURRENT_SIGN_CODE = 'OPERATING_POINT_CURRENT_SIGN_CONVENTION';

/**
 * The windings whose current MKF refused for its sign, or null when `error` is anything else. Also null when the engine
 * was handed the operating point alone and cannot say which of the design's it is: there is then nothing to act on.
 * @param {string|Error} error - what the engine call failed with
 * @returns {{operatingPointIndex: number, windingIndices: number[]}|null}
 */
export function currentSignRefusalOf(error) {
    const engineError = mkfEngineErrorFor(error);
    if (engineError?.code !== CURRENT_SIGN_CODE) return null;
    const { operatingPointIndex, windingIndices } = engineError.data;
    if (operatingPointIndex == null) return null;
    if (!Number.isInteger(operatingPointIndex) || !Array.isArray(windingIndices) || windingIndices.length === 0) {
        throw new Error(`MKF refused a current's sign without saying which windings: ${JSON.stringify(engineError.data)}`);
    }
    return { operatingPointIndex, windingIndices };
}

/**
 * The calculation that was refused: MKF judges a current with the inductance that calculation uses
 * (WebLibMKF CurrentSignCalculation, argument of assess_current_sign_convention).
 */
export const CurrentSignCalculation = Object.freeze({
    simulation: 'SIMULATION',
    coilAdviser: 'COIL_ADVISER',
    inputsAdviser: 'INPUTS_ADVISER',
});

/**
 * assess_current_sign_convention's answer, checked: it must hold every operating point with indices, and the refused one
 * among them.
 * @param {*} violations - the engine's answer, parsed
 * @param {{operatingPointIndex: number, windingIndices: number[]}} refusal
 * @returns {{operatingPointIndex: number, windingIndices: number[]}[]}
 */
export function requireCurrentSignViolations(violations, refusal) {
    const wellFormed = Array.isArray(violations) && violations.every(({ operatingPointIndex, windingIndices }) =>
        Number.isInteger(operatingPointIndex) && Array.isArray(windingIndices) && windingIndices.length > 0);
    if (!wellFormed) {
        throw new Error(`the engine's list of wrong currents cannot be read: ${JSON.stringify(violations)}`);
    }
    if (!violations.some(({ operatingPointIndex }) => operatingPointIndex === refusal.operatingPointIndex)) {
        throw new Error('the engine\'s list of wrong currents leaves out the operating point it refused');
    }
    return violations;
}
