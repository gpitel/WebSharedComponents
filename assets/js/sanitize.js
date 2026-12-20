import DOMPurify from 'dompurify';

// Engine-generated SVG (MKF painter, MVB++ technical drawings) carries text taken
// straight from the design: turn and winding names end up in <title> and <text>
// elements without any escaping. Every SVG string goes through here before it is
// written into the DOM, including copies restored from persisted state.
//
// DOMPurify's svg profile keeps the drawing (shapes, <style>, <title>, <text>,
// classes, transforms, viewBox) and drops scripts, event-handler attributes,
// foreignObject and javascript: URLs.
export function sanitizeSvg(svg) {
    if (typeof svg !== 'string') {
        throw new TypeError(`sanitizeSvg expects an SVG string, got ${svg === null ? 'null' : typeof svg}`);
    }
    return DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } });
}

// Engine SVGs that move over the period (MKF's B-H loop and waveform animations, design-flow P10) animate with SMIL
// <animate>, which the svg profile drops. SMIL can also animate an href into a javascript: link, so only <animate>
// that moves geometry or paint is kept; any other is removed. A separate DOMPurify instance, so this hook never
// touches the app's other sanitizing.
const ANIMATED_ATTRIBUTES = new Set(['cx', 'cy', 'r', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'points', 'd',
    'stroke-dashoffset', 'stroke-dasharray', 'opacity', 'fill-opacity', 'stroke-opacity', 'visibility', 'fill', 'stroke']);
const ANIMATION_TIMING = ['attributeName', 'calcMode', 'dur', 'repeatCount', 'values', 'keyTimes', 'begin', 'from', 'to', 'by'];
let animationPurifier = null;

function purifierForAnimations() {
    if (animationPurifier != null) return animationPurifier;
    animationPurifier = DOMPurify(window);
    animationPurifier.addHook('uponSanitizeElement', (node, data) => {
        if (data.tagName !== 'animate') return;
        const attribute = node.getAttribute('attributeName');
        // A colour animation may only take plain values, never a url().
        const values = `${node.getAttribute('values') ?? ''}${node.getAttribute('from') ?? ''}${node.getAttribute('to') ?? ''}`;
        if (!ANIMATED_ATTRIBUTES.has(attribute) || /url\s*\(|javascript:/i.test(values)) node.parentNode?.removeChild(node);
    });
    return animationPurifier;
}

/** sanitizeSvg, keeping the SMIL <animate> that moves the drawing (see ANIMATED_ATTRIBUTES). */
export function sanitizeAnimatedSvg(svg) {
    if (typeof svg !== 'string') {
        throw new TypeError(`sanitizeAnimatedSvg expects an SVG string, got ${svg === null ? 'null' : typeof svg}`);
    }
    return purifierForAnimations().sanitize(svg, {
        USE_PROFILES: { svg: true, svgFilters: true },
        ADD_TAGS: ['animate'],
        ADD_ATTR: ANIMATION_TIMING,
    });
}
