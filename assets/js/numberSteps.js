/**
 * The +/- step of a number field. PrimeVue steps by 1 whatever the value, so 100 kHz became 101 kHz and users
 * clicked the buttons 10 to 16 times in a row (Hotjar, openmagnetics.com, 2026-12-09).
 *
 * The adaptive step moves the value's second significant digit: 100 -> 10, 25 -> 1, 0.857 -> 0.01, 250 -> 10.
 * It never goes below the field's last shown decimal, and a whole-number field (0 decimals) never steps below 1.
 *
 * Off unless the host app provides ADAPTIVE_NUMBER_STEPS = true (app.provide), so apps that embed these
 * components keep the step of 1 they had.
 */
export const ADAPTIVE_NUMBER_STEPS = 'om-adaptive-number-steps';

export function adaptiveNumberStep(value, numberDecimals) {
    if (!Number.isInteger(numberDecimals) || numberDecimals < 0) {
        throw new Error(`adaptiveNumberStep: numberDecimals must be a whole number >= 0, got ${numberDecimals}`);
    }
    const smallest = Math.pow(10, -numberDecimals);
    if (value == null || !Number.isFinite(value) || value === 0) return Math.max(1, smallest);
    const step = Math.pow(10, Math.floor(Math.log10(Math.abs(value))) - 1);
    // Rounded to the decimals it can show, so 10^-2 is 0.01 and not 0.010000000000000002.
    return Number(Math.max(step, smallest).toFixed(Math.max(0, numberDecimals)));
}
