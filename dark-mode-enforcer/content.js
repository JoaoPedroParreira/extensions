(() => {
    'use strict';
    let settings = {}, timer, status = 'loading', surface, ready = false;
    const root = document.documentElement, host = location.hostname;
    const isDocs = host === 'docs.google.com' && location.pathname.startsWith('/document/');
    const isSheets = host === 'docs.google.com' && location.pathname.startsWith('/spreadsheets/');
    const style = document.createElement('style');
    style.id = 'dme-custom-style';
    root.appendChild(style);
    const sampled = new Set();
    const gridSelector = '#waffle-grid-container, .grid-container';
    const overlaySelector = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="tooltip"], dialog, [popover]';
    function originalBrightness() {
        sampled.clear();
        let color = [255, 255, 255];
        for (const element of [root, document.body]) {
            if (!element) continue;
            const parts = DME.color(getComputedStyle(element).backgroundColor);
            if (!parts || parts.length < 3) continue;
            const alpha = parts.length > 3 ? Number(parts[3]) : 1;
            color = color.map((value, i) => Number(parts[i]) * alpha + value * (1 - alpha));
        }
        const base = color[0] * .299 + color[1] * .587 + color[2] * .114;
        if (!document.elementFromPoint || !window.innerWidth || !window.innerHeight) return base;
        // SPA applications often leave html/body transparent and paint their
        // dark theme on an inner container. Sample the visible page, not text.
        const values = [];
        for (const [x, y] of [[.2, .25], [.5, .25], [.8, .25], [.3, .65], [.7, .65]]) {
            const px = window.innerWidth * x, py = window.innerHeight * y;
            const stack = document.elementsFromPoint?.(px, py) || [document.elementFromPoint(px, py)];
            let element = stack.find(node => {
                for (let ancestor = node; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
                    if (ancestor.matches(overlaySelector) || getComputedStyle(ancestor).position === 'fixed') return false;
                }
                return node;
            });
            const ancestors = [];
            while (element) {
                sampled.add(element);
                ancestors.unshift(element);
                element = element.parentElement;
            }
            let sample = [255, 255, 255];
            for (const ancestor of ancestors) {
                const parts = DME.color(getComputedStyle(ancestor).backgroundColor);
                if (!parts) continue;
                sample = sample.map((v, i) => parts[i] * parts[3] + v * (1 - parts[3]));
            }
            values.push(sample[0] * .299 + sample[1] * .587 + sample[2] * .114);
        }
        values.sort((a, b) => a - b);
        return values[2];
    }
    function brightness() {
        const scope = root.getAttribute?.('data-dme-scope');
        root.setAttribute('data-dme-measuring', '');
        root.removeAttribute('data-dme-scope');
        try { return originalBrightness(); }
        finally {
            if (scope) root.setAttribute('data-dme-scope', scope);
            root.removeAttribute('data-dme-measuring');
        }
    }
    function apply() {
        if (!ready) return;
        const previousPaint = root.getAttribute?.('data-dme-sheet-paint');
        const previousSurface = surface;
        const mode = (settings.dme_sites || {})[host] || 'auto';
        const custom = DME.normalize(settings.dme_custom);
        const pageBrightness = !isDocs && settings.dme_enabled !== false && mode !== 'off' && mode !== 'force' ? brightness() : 255;
        root.removeAttribute('data-dme-theme');
        root.removeAttribute('data-dme-scope');
        root.removeAttribute('data-dme-media');
        root.removeAttribute('data-dme-sheet-paint');
        if (surface) surface.removeAttribute('data-dme-surface');
        surface = null;
        if (settings.dme_enabled === false) { status = 'disabled'; if (previousPaint) window.dispatchEvent?.(new window.Event('resize')); return; }
        if (mode === 'off') { status = 'excluded'; if (previousPaint) window.dispatchEvent?.(new window.Event('resize')); return; }
        // Docs document pages have an independent canvas adapter. Generic
        // recoloring must not classify or recolor the native application UI.
        if (isDocs) {
            status = custom.docs ? 'document' : 'editor-original';
            style.textContent = '';
            return;
        }
        if (isSheets && !custom.sheets) {
            status = 'editor-original';
            style.textContent = '';
            if (previousPaint) window.dispatchEvent?.(new window.Event('resize'));
            return;
        }
        // Automatic mode respects an existing dark theme before applying any
        // colors, including to inner panels. Only explicit force overrides it.
        if (mode !== 'force' && pageBrightness <= 180) {
            status = 'native';
            style.textContent = '';
            if (previousPaint) window.dispatchEvent?.(new window.Event('resize'));
            return;
        }
        // Convert the grid as one surface, including its canvas. Do not reverse
        // its canvas again: cells and text are painted into the same bitmap.
        if (isSheets) {
            surface = document.querySelector('#waffle-grid-container') || document.querySelector('.grid-container');
            if (!surface) {
                status = 'loading';
                style.textContent = '';
                if (previousPaint) window.dispatchEvent?.(new window.Event('resize'));
                return;
            }
        }
        const wholePage = mode === 'force' || pageBrightness > 180;
        {
            const theme = DME.themes.includes(settings.dme_theme) ? settings.dme_theme : 'default';
            const [background, raised, border] = DME.palette(theme, custom);
            style.textContent = 'html[data-dme-theme] { --dme-filter: ' + DME.filter(theme, custom) +
                '; --dme-background: ' + background + '; --dme-raised: ' + raised + '; --dme-border: ' + border + '; }';
            root.setAttribute('data-dme-theme', theme);
            root.setAttribute('data-dme-scope', surface ? 'sheets' : 'adaptive');
            if (custom.preserveMedia) root.setAttribute('data-dme-media', 'preserve');
            if (surface) {
                surface.setAttribute('data-dme-surface', '');
                const paint = JSON.stringify({ theme, brightness: custom.brightness, contrast: custom.contrast, saturation: custom.saturation });
                root.setAttribute('data-dme-sheet-paint', paint);
                if (paint !== previousPaint || surface !== previousSurface) window.dispatchEvent?.(new window.Event('resize'));
            }
            status = surface ? 'sheets' : (wholePage ? 'active' : 'native');
        }
        if (!surface && previousPaint) window.dispatchEvent?.(new window.Event('resize'));
    }
    function update() {
        const previous = status;
        apply();
        if (previous !== status) chrome.runtime.sendMessage?.({ action: 'dme-status-changed', host })?.catch(() => {});
    }
    function schedule() { clearTimeout(timer); timer = setTimeout(update, 120); }
    function firstPaint() {
        if (!ready) return;
        const mode = (settings.dme_sites || {})[host] || 'auto';
        if (document.body || (!isDocs && !isSheets && mode === 'force')) update();
    }
    chrome.storage.sync.get(DME.keys, result => {
        if (chrome.runtime.lastError || !result) return;
        settings = result;
        ready = true;
        if (document.readyState === 'loading') {
            requestAnimationFrame(firstPaint);
            document.addEventListener('DOMContentLoaded', update, { once: true });
        } else update();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'sync' || !DME.keys.some(key => changes[key])) return;
        for (const key of DME.keys) if (changes[key]) settings[key] = changes[key].newValue;
        firstPaint();
    });
    const bodyMount = new MutationObserver(() => {
        if (!document.body) return;
        bodyMount.disconnect();
        requestAnimationFrame(firstPaint);
    });
    if (!document.body) bodyMount.observe(root, { childList: true });
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
        if (message.action === 'getStatus') respond({ status, host });
    });
    const observer = new MutationObserver(records => {
        const mode = (settings.dme_sites || {})[host] || 'auto';
        if (!ready || isDocs || settings.dme_enabled === false || mode === 'off') return;
        if (isSheets && DME.normalize(settings.dme_custom).sheets &&
            (surface && !surface.isConnected || records.some(record => [...record.addedNodes].some(node =>
                node.matches?.(gridSelector) || node.querySelector?.(gridSelector))))) {
            schedule();
            return;
        }
        if (mode === 'force') return;
        if ([...sampled].some(node => !node.isConnected) || records.some(record => {
            if (record.type === 'attributes') return record.target === root ||
                record.target === document.body || sampled.has(record.target);
            return [...record.addedNodes].some(node => {
                if (!node.getBoundingClientRect || node.closest(overlaySelector)) return false;
                const bounds = node.getBoundingClientRect();
                return bounds.width >= window.innerWidth / 2 && bounds.height >= window.innerHeight / 2;
            });
        })) schedule();
    });
    observer.observe(root, { subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
    window.addEventListener('load', schedule, { once: true });
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', schedule);
})();










