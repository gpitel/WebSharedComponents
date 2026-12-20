// A coded engine refusal. Kirchhoff (src/ApiError.hpp) and MKF's current-sign refusal (WebLibMKF, ABT #3527) answer
// "Exception: " followed by one JSON envelope, {"error":{"code","codeNumber","message","data"}}. The legacy contract the
// wizards and stores read is "Exception: <text for people>", so every engine result is normalised here, once, to that
// text; the structured error is kept beside the exact string this function produced, for callers that act on it. They
// decide on error.code and error.data, never on the message, which the engine may reword freely. Plain-text refusals
// pass through unchanged.
const ERRORS_KEPT = 32;

/**
 * @param {string} engineName - for the message of a malformed envelope
 * @returns {{toLegacyResult: function(*): *, errorFor: function((string|Error)): ({code: string, codeNumber: number, message: string, data: Object}|null)}}
 */
export function createEngineErrorRegistry(engineName) {
    const errors = new Map();   // legacy "Exception: <message>" string -> {code, codeNumber, message, data}

    function toLegacyResult(raw) {
        if (typeof raw !== 'string' || !raw.startsWith('Exception: {')) return raw;
        let envelope;
        try {
            envelope = JSON.parse(raw.slice('Exception: '.length));
        } catch (e) {
            throw new Error(`${engineName} returned a malformed error envelope (${e.message}): ${raw.slice(0, 200)}`);
        }
        const error = envelope?.error;
        if (!error || typeof error.code !== 'string' || typeof error.message !== 'string') {
            throw new Error(`${engineName} returned an error envelope without code and message: ${raw.slice(0, 200)}`);
        }
        const legacy = `Exception: ${error.message}`;
        errors.delete(legacy);
        errors.set(legacy, { code: error.code, codeNumber: error.codeNumber, message: error.message, data: error.data || {} });
        while (errors.size > ERRORS_KEPT) errors.delete(errors.keys().next().value);
        return legacy;
    }

    function errorFor(messageOrError) {
        const text = typeof messageOrError === 'string' ? messageOrError : messageOrError?.message;
        if (typeof text !== 'string') return null;
        return errors.get(text) || null;
    }

    return { toLegacyResult, errorFor };
}
