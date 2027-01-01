/* Recolor light surfaces and keep their text readable without a root filter. */
(() => {
    'use strict';
    const root = document.documentElement;
    const pending = new Set();
    const inkRules = new Set();
    const inkStyle = document.createElement('style');
    inkStyle.id = 'dme-readable-ink';
    root.appendChild(inkStyle);
    let frame = 0, walk, signature, prunePending = false;
    const selector = 'body, div, span, p, a, section, article, header, footer, main, nav, aside, blockquote, pre, code, table, tbody, tr, td, th, label, select, option, input, textarea, button, details, summary, h1, h2, h3, h4, h5, h6, li, ul, ol, strong, em, b, i, u, font, small, mark';
    function rgb(color) {
        const values = DME.color(color);
        return values?.length >= 3 ? values : null;
    }
    function luma(values) { return values[0] * .299 + values[1] * .587 + values[2] * .114; }
    function effectiveBackground(element) {
        const backdrop = [0, 0, 0];
        let uncovered = 1;
        // Work from the text outward so an opaque surface shields artwork behind it.
        for (let node = element; node && uncovered > 0; node = node.parentElement) {
            const computed = getComputedStyle(node);
            if (computed.backgroundImage !== 'none') return null;
            const color = rgb(computed.backgroundColor);
            if (!color) continue;
            const alpha = color[3] ?? 1;
            for (let i = 0; i < 3; i++) backdrop[i] += color[i] * alpha * uncovered;
            uncovered *= 1 - alpha;
        }
        return uncovered === 0 ? backdrop : null;
    }
    function inspect(element) {
        if (!element.matches(selector) || element.closest('svg, picture, canvas, video, [role="img"]')) return;
        const transition = getComputedStyle(element).transitionDuration;
        const moving = transition.split(',').some(duration => parseFloat(duration) > 0);
        if (moving) element.setAttribute('data-dme-inspecting', '');
        try { paint(element); }
        finally { if (moving) element.removeAttribute('data-dme-inspecting'); }
    }
    function paint(element) {
        element.removeAttribute('data-dme-adaptive-bg');
        element.removeAttribute('data-dme-adaptive-ink');
        const original = getComputedStyle(element);
        const background = rgb(original.backgroundColor);
        if (original.backgroundImage === 'none' && background && (background[3] ?? 1) > .5 && luma(background) > 180) {
            element.setAttribute('data-dme-adaptive-bg', '');
        }
        const foreground = rgb(getComputedStyle(element).color);
        if (!foreground) return;
        const backdrop = effectiveBackground(element);
        if (!backdrop) return;
        const alpha = foreground[3] ?? 1;
        const visible = backdrop.map((channel, i) => foreground[i] * alpha + channel * (1 - alpha));
        if (DME.contrast(visible, backdrop) >= 4.5) return;
        const readable = DME.readable(foreground, backdrop);
        const key = readable.join('-');
        element.setAttribute('data-dme-adaptive-ink', key);
        if (!inkRules.has(key)) {
            inkRules.add(key);
            const sheet = inkStyle.sheet;
            sheet.insertRule('html[data-dme-scope="adaptive"] [data-dme-adaptive-ink="' + key + '"]{color:rgb(' + readable.join(',') + ')!important;}', sheet.cssRules.length);
        }
    }
    function flush() {
        frame = 0;
        if (root.getAttribute('data-dme-scope') !== 'adaptive') return;
        const deadline = performance.now() + 8;
        for (let count = 0; count < 80 && (count === 0 || performance.now() < deadline); count++) {
            if (!walk) {
                const node = pending.values().next().value;
                if (!node) break;
                pending.delete(node);
                if (!node.isConnected) continue;
                walk = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
                inspect(node);
                continue;
            }
            const node = walk.root.isConnected && walk.nextNode();
            if (node) inspect(node);
            else walk = null;
        }
        if (walk || pending.size) schedule();
        else if (prunePending) {
            prunePending = false;
            const used = new Set([...document.querySelectorAll('[data-dme-adaptive-ink]')].map(node =>
                node.getAttribute('data-dme-adaptive-ink')));
            const sheet = inkStyle.sheet;
            for (let index = sheet.cssRules.length - 1; index >= 0; index--) {
                const key = sheet.cssRules[index].selectorText.match(/data-dme-adaptive-ink="([^"]+)"/)?.[1];
                if (key && !used.has(key)) {
                    sheet.deleteRule(index);
                    inkRules.delete(key);
                }
            }
        }
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(flush); }
    function queue(node) {
        if (root.getAttribute('data-dme-scope') !== 'adaptive' || !node?.querySelectorAll) return;
        for (let parent = node; parent; parent = parent.parentElement) if (pending.has(parent)) return;
        for (const previous of pending) if (node.contains(previous)) pending.delete(previous);
        pending.add(node);
        schedule();
    }
    const scopeObserver = new MutationObserver(() => {
        const current = root.getAttribute('data-dme-scope') === 'adaptive' ?
            document.getElementById('dme-custom-style').textContent : null;
        if (current === signature) return;
        signature = current;
        cancelAnimationFrame(frame);
        frame = 0;
        pending.clear();
        walk = null;
        prunePending = true;
        queue(document.body);
    });
    scopeObserver.observe(root, { attributes: true, attributeFilter: ['data-dme-scope', 'data-dme-theme'] });
    function start() {
        const observer = new MutationObserver(records => {
            for (const record of records) {
                if (record.type === 'attributes') queue(record.target);
                else {
                    for (const node of record.addedNodes) if (node.nodeType === 1 && node.tagName !== 'STYLE' && node.tagName !== 'SCRIPT') queue(node);
                    if (root.getAttribute('data-dme-scope') === 'adaptive' && record.removedNodes.length) {
                        prunePending = true;
                        schedule();
                    }
                }
            }
        });
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'open', 'aria-expanded'] });
        document.addEventListener('toggle', event => queue(event.target), true);
        document.addEventListener('transitionend', event => queue(event.target), true);
        queue(document.body);
    }
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
})();




