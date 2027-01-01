/* Catch light UI surfaces whose generated Sheets class names change.
   No pixel processing, canvas filtering, or image modification. */
(() => {
    'use strict';
    const root = document.documentElement;
    const pending = new Set();
    let scheduled = false;
    function bright(color) {
        const values = globalThis.DME?.color ? DME.color(color) : color.match(/[\d.]+/g)?.map(Number);
        return values?.length >= 3 && (values[3] ?? 1) > .5 &&
            values[0] * .299 + values[1] * .587 + values[2] * .114 > 180;
    }
    function inspect(element) {
        if (!element.matches('div, span, section, header, footer, main, nav, aside, table, tbody, thead, tfoot, tr, td, th, label, select, option, input, textarea, button')) return;
        if (element.closest('[role="img"], .docs-icon, .docs-icon-img') ||
            element.matches('[data-dme-surface], [contenteditable="true"]')) return;
        element.removeAttribute('data-dme-ui-light');
        element.removeAttribute('data-dme-ui-gradient');
        element.removeAttribute('data-dme-ui-panel');
        element.removeAttribute('data-dme-ui-before');
        element.removeAttribute('data-dme-ui-after');
        const original = getComputedStyle(element);
        // A background image may be a photo, icon, or intentional artwork.
        if (original.backgroundImage !== 'none') {
            // CSS gradients are UI paint, but URL backgrounds may be artwork.
            if (/gradient\(/.test(original.backgroundImage) && !/url\(/.test(original.backgroundImage)) {
                element.setAttribute('data-dme-ui-gradient', '');
            }
            return;
        }
        // Some Google callouts lack a stable class or ARIA dialog role.
        if (['fixed', 'absolute'].includes(original.position) && original.boxShadow !== 'none' &&
            element.offsetWidth > 120 && element.offsetHeight > 60) {
            element.setAttribute('data-dme-ui-panel', '');
        }
        if (bright(original.backgroundColor)) element.setAttribute('data-dme-ui-light', '');
        for (const [pseudo, attribute] of [['::before', 'data-dme-ui-before'], ['::after', 'data-dme-ui-after']]) {
            const style = getComputedStyle(element, pseudo);
            if (style.content !== 'none' && style.backgroundImage === 'none' && bright(style.backgroundColor)) element.setAttribute(attribute, '');
        }
    }
    function flush() {
        scheduled = false;
        if (root.getAttribute('data-dme-scope') !== 'sheets') { pending.clear(); return; }
        const elements = new Set();
        for (const node of pending) {
            if (!node.isConnected) continue;
            elements.add(node);
            for (const child of node.querySelectorAll('div, span, section, header, footer, main, nav, aside, table, tbody, thead, tfoot, tr, td, th, label, select, option, input, textarea, button')) elements.add(child);
        }
        pending.clear();
        const iterator = elements.values();
        function batch() {
            if (root.getAttribute('data-dme-scope') !== 'sheets') return;
            for (let count = 0; count < 100; count++) {
                const next = iterator.next();
                if (next.done) return;
                if (next.value.isConnected) inspect(next.value);
            }
            requestAnimationFrame(batch);
        }
        batch();
    }
    function queue(node) {
        if (root.getAttribute('data-dme-scope') !== 'sheets' || !node?.querySelectorAll) return;
        pending.add(node);
        if (!scheduled) { scheduled = true; requestAnimationFrame(flush); }
    }
    const scopeObserver = new MutationObserver(() => queue(document.body));
    scopeObserver.observe(root, { attributes: true, attributeFilter: ['data-dme-scope', 'data-dme-theme'] });
    function start() {
        if (!document.body) return;
        const observer = new MutationObserver(records => {
            for (const record of records) {
                if (record.type === 'attributes') queue(record.target);
                else for (const node of record.addedNodes) if (node.nodeType === 1) queue(node);
            }
        });
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
        queue(document.body);
    }
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
})();



