/* Repair light islands inside native-dark pages without a root filter.
   Changes are limited to paint: no layout, positioning, or media transforms. */
(() => {
    'use strict';
    const root = document.documentElement;
    const pending = new Set();
    const inkRules = new Set();
    const inkStyle = document.createElement('style');
    inkStyle.id = 'dme-readable-ink';
    root.appendChild(inkStyle);
    let scheduled = false;
    const selector = 'body, div, span, p, a, section, article, header, footer, main, nav, aside, blockquote, pre, code, table, tbody, tr, td, th, label, select, option, input, textarea, button, details, summary, h1, h2, h3, h4, h5, h6, li, ul, ol, strong, em, b, i, u, font, small, mark';
    function rgb(color) {
        const values = DME.color(color);
        return values?.length >= 3 ? values : null;
    }
    function luma(values) { return values[0] * .299 + values[1] * .587 + values[2] * .114; }
    function inspect(element) {
        if (!element.matches(selector) || element.closest('svg, picture, canvas, video, [role="img"]')) return;
        element.removeAttribute('data-dme-adaptive-bg');
        element.removeAttribute('data-dme-adaptive-ink');
        element.removeAttribute('data-dme-adaptive-border');
        const original = getComputedStyle(element);
        const background = rgb(original.backgroundColor);
        if (original.backgroundImage === 'none' && background && (background[3] ?? 1) > .5 && luma(background) > 180) {
            element.setAttribute('data-dme-adaptive-bg', '');
        }
        if (!element.closest('[data-dme-adaptive-bg]')) return;
        const foreground = rgb(getComputedStyle(element).color);
        if (!foreground) return;
        const ancestors = [];
        for (let node = element; node; node = node.parentElement) ancestors.unshift(node);
        let backdrop = [255, 255, 255];
        for (const ancestor of ancestors) {
            const computed = getComputedStyle(ancestor);
            // Photos/gradients cannot be safely evaluated as a solid canvas.
            if (computed.backgroundImage !== 'none') return;
            const c = rgb(computed.backgroundColor);
            if (c) backdrop = backdrop.map((v, i) => c[i] * c[3] + v * (1 - c[3]));
        }
        const readable = DME.readable(foreground, backdrop);
        if (readable.every((v, i) => v === foreground[i])) return;
        const key = readable.join('-');
        element.setAttribute('data-dme-adaptive-ink', key);
        if (!inkRules.has(key)) {
            inkRules.add(key);
            inkStyle.textContent += 'html[data-dme-scope="adaptive"] [data-dme-adaptive-ink="' + key + '"]{color:rgb(' + readable.join(',') + ')!important;}';
        }
    }
    function flush() {
        scheduled = false;
        if (root.getAttribute('data-dme-scope') !== 'adaptive') { pending.clear(); return; }
        const elements = new Set();
        for (const node of pending) {
            if (!node.isConnected) continue;
            if (node.matches(selector)) elements.add(node);
            for (const child of node.querySelectorAll(selector)) elements.add(child);
        }
        pending.clear();
        const iterator = elements.values();
        function batch() {
            if (root.getAttribute('data-dme-scope') !== 'adaptive') return;
            root.setAttribute('data-dme-inspecting', '');
            try { for (let i = 0; i < 80; i++) {
                const next = iterator.next();
                if (next.done) return;
                if (next.value.isConnected) inspect(next.value);
            }
            } finally { root.removeAttribute('data-dme-inspecting'); }
            requestAnimationFrame(batch);
        }
        batch();
    }
    function queue(node) {
        if (root.getAttribute('data-dme-scope') !== 'adaptive' || !node?.querySelectorAll) return;
        pending.add(node);
        if (!scheduled) { scheduled = true; requestAnimationFrame(flush); }
    }
    const scopeObserver = new MutationObserver(() => queue(document.body));
    scopeObserver.observe(root, { attributes: true, attributeFilter: ['data-dme-scope', 'data-dme-theme'] });
    function start() {
        const observer = new MutationObserver(records => {
            for (const record of records) {
                if (record.type === 'attributes') queue(record.target);
                else for (const node of record.addedNodes) if (node.nodeType === 1 && node.tagName !== 'STYLE' && node.tagName !== 'SCRIPT') queue(node);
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




