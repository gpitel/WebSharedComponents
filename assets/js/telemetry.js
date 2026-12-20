// Fire-and-forget design telemetry. Initialised once by the host app (main.js
// via initTelemetry). Captures the magnetic DESIGN (MAS) the user produces,
// finalises, or exports — so we can analyse which topologies, inputs and
// magnetic designs people actually use, and tell intermediate working state
// apart from finished designs (see `stage`).
//
// Design goals:
//  - Never break the app: every path is guarded and swallows its own errors.
//  - No export blind spots: the shared download() helpers call recordExport()
//    so EVERY downloaded artifact is captured without per-component wiring.
//  - Privacy: only a tab-scoped session UUID is sent — no user/email/IP.

let _ctx = null;

// Event types that represent a FINISHED design: the user either reached a
// report/summary page (which they can simply screenshot) or exported a file.
// Everything else is intermediate working state.
const FINAL_EVENTS = new Set(['design_report', 'design_export']);

// ctx: { axios, sessionId, environment, appVersion, masProvider,
//        privatePartNamesProvider }
//   masProvider: () => the current global MAS object (or null).
//   privatePartNamesProvider (optional): () => names of the account's PRIVATE
//     inventory parts — designs referencing any of them are recorded WITHOUT
//     their MAS payload (see recordDesign).
export function initTelemetry(ctx) {
    _ctx = ctx;
}

function _post(body) {
    if (!_ctx || !_ctx.axios) return;                 // not in an app context (e.g. unit tests)
    const endpoint = import.meta.env.VITE_API_ENDPOINT;
    if (!endpoint) return;                            // no backend configured
    try {
        _ctx.axios.post(endpoint + '/telemetry', {
            session_id: _ctx.sessionId || 'unknown',
            environment: _ctx.environment || 'production',
            app_version: _ctx.appVersion || null,
            ...body,
        }).catch(() => {});                           // fire-and-forget
    } catch (_) { /* telemetry must never break the app */ }
}

function topologyOf(mas) {
    return (mas && mas.inputs && mas.inputs.designRequirements &&
            mas.inputs.designRequirements.topology) || null;
}

// Mirror a worthy interaction to Umami (product analytics), separate from the
// design DB above. Lightweight props only — never the full MAS. No-ops when
// Umami isn't loaded; and Umami's own `data-domains="openmagnetics.com"` means
// it only records on production, so dev/localhost is never tracked there.
function trackUmami(eventName, props) {
    try {
        if (typeof window !== 'undefined' && window.umami &&
            typeof window.umami.track === 'function') {
            window.umami.track(eventName, props);
        }
    } catch (_) { /* analytics must never break the app */ }
}

// Record a design event carrying the full MAS. `mas` defaults to the current
// design from the registered provider; pass it explicitly for tools that work
// on a local MAS (e.g. cross-referencers). `stage` is derived from the event
// type unless overridden.
export function recordDesign({ event_type, source, mas, stage, topology, result_count = null, error_code, error_message }) {
    let masData = (mas !== undefined)
        ? mas
        : (_ctx && _ctx.masProvider ? _ctx.masProvider() : null);
    const resolvedStage = stage || (FINAL_EVENTS.has(event_type) ? 'final' : 'intermediate');
    const resolvedTopology = topology || topologyOf(masData);
    // Privacy: a design that references any of the account's PRIVATE inventory
    // parts never ships its MAS to telemetry. The event itself is still
    // recorded (usage stats stay complete) with mas_data stripped.
    if (masData && _ctx && _ctx.privatePartNamesProvider) {
        try {
            const privateNames = _ctx.privatePartNamesProvider() || [];
            if (privateNames.length > 0) {
                const serialized = JSON.stringify(masData);
                if (privateNames.some((name) => serialized.includes(JSON.stringify(String(name))))) {
                    masData = null;
                }
            }
        } catch (_) {
            masData = null;  // if the privacy check itself fails, never leak
        }
    }
    _post({
        event_type,
        source,
        stage: resolvedStage,
        topology: resolvedTopology,
        result_count,
        error_code,
        error_message,
        mas_data: masData || undefined,
    });
    // Same worthy interaction, mirrored to Umami (production-only, lightweight).
    trackUmami(event_type, { source, stage: resolvedStage, topology: resolvedTopology });
}

// Auto-called by the shared download()/downloadBase64asPDF() helpers so every
// exported artifact is captured as a final design — no export path is a blind
// spot. Skips when there is no meaningful design on screen.
export function recordExport(fileName) {
    const mas = _ctx && _ctx.masProvider ? _ctx.masProvider() : null;
    if (!mas || (!mas.magnetic && !mas.inputs)) return;
    const ext = (fileName && fileName.includes('.'))
        ? fileName.split('.').pop().toLowerCase()
        : 'file';
    recordDesign({ event_type: 'design_export', source: 'export/' + ext, mas });
}

// What failed, as a fixed code (ABT #3504). The backend refuses any other value (WebBackend api.py
// TELEMETRY_ERROR_CODES, the same list), so failures are counted by code, never by the engine's message text.
export const TELEMETRY_ERROR_CODES = Object.freeze({
    ADVISER_NO_CANDIDATES: 'ADVISER_NO_CANDIDATES',          // an adviser ran and proposed nothing
    ADVISER_FAILED: 'ADVISER_FAILED',                        // an adviser threw
    WIZARD_RUN_FAILED: 'WIZARD_RUN_FAILED',                  // Analytical / Simulated / Design Magnetic threw
    BUILDER_SIMULATION_FAILED: 'BUILDER_SIMULATION_FAILED',  // the builder / bench simulation was rejected
    BUILDER_WIND_FAILED: 'BUILDER_WIND_FAILED',              // the builder / bench wind was rejected
});
const _errorCodes = new Set(Object.values(TELEMETRY_ERROR_CODES));

function messageOf(error) {
    if (error == null) return null;
    return String(error.message ?? error);
}

// One failure: `error_code` says what failed (one of TELEMETRY_ERROR_CODES; anything else is a programming
// error and throws), `error` is kept as the human message. The design is attached as in recordDesign.
export function recordFailure({ error_code, source, error, mas, topology, result_count = null }) {
    if (!_errorCodes.has(error_code)) {
        throw new Error(`recordFailure: unknown telemetry error code '${error_code}'`);
    }
    recordDesign({ event_type: 'failure', source, mas, topology, result_count, error_code, error_message: messageOf(error) });
}

// An adviser run, recorded whatever its outcome (ABT #3504): its number of results (0 included), or the failure.
// `run` is the adviser call; `countOf(result)` how many candidates it returned. The result (or the error) is
// passed on unchanged. An adviser that reports "no candidate" by throwing an error with `noCandidate` set counts
// as ADVISER_NO_CANDIDATES with result_count 0, not as a failed adviser.
export async function recordAdviserRun({ source, mas, run, countOf }) {
    let result;
    try {
        result = await run();
    }
    catch (error) {
        try {
            const noCandidate = error?.noCandidate === true;
            recordFailure({
                error_code: noCandidate ? TELEMETRY_ERROR_CODES.ADVISER_NO_CANDIDATES : TELEMETRY_ERROR_CODES.ADVISER_FAILED,
                source, mas, error, result_count: noCandidate ? 0 : null,
            });
        } catch (_) { /* telemetry must never change what the adviser threw */ }
        throw error;
    }
    try {
        const count = countOf(result);
        if (count === 0) {
            recordFailure({ error_code: TELEMETRY_ERROR_CODES.ADVISER_NO_CANDIDATES, source, mas, result_count: 0 });
        }
        else {
            recordDesign({ event_type: 'adviser_result', source, mas, result_count: count });
        }
    } catch (_) { /* telemetry must never break the app */ }
    return result;
}

// Runs `run` and records a failure with `error_code` if it throws; the result or the error is passed on unchanged.
export async function recordFailureOf({ error_code, source, mas, run }) {
    try {
        return await run();
    }
    catch (error) {
        try { recordFailure({ error_code, source, mas, error }); } catch (_) { /* never change what `run` threw */ }
        throw error;
    }
}
