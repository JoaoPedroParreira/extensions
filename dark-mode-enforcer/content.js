(() => {
    'use strict';
    let settings = {}, timer, status = 'loading', surface;
    const root = document.documentElement, host = location.hostname;
    const isDocs = host === 'docs.google.com' && location.pathname.startsWith('/document/');
    const isSheets = host === 'docs.google.com' && location.pathname.startsWith('/spreadsheets/');
    const style = document.createElement('style');
    style.id = 'dme-custom-style';
    root.appendChild(style);
    function originalBrightness() {
        let color = [255, 255, 255];
        for (const element of [root, document.body]) {
            if (!element) continue;
            const parts = DME.color(getComputedStyle(element).backgroundColor);
            if (!parts || parts.length < 3) continue;
            const alpha = parts.length > 3 ? Number(parts[3]) : 1;
            color = color.map((value, i) => Number(parts[i]) * alpha + value * (1 - alpha));
        }
        const base = color[0] * .299 + color[1] * .587 + color[2] * .114;
        if (base <= 180 || !document.elementFromPoint || !window.innerWidth || !window.innerHeight) return base;
        // SPA applications often leave html/body transparent and paint their
        // dark theme on an inner container. Sample the visible page, not text.
        const values = [];
        for (const [x, y] of [[.2, .25], [.5, .25], [.8, .25], [.3, .65], [.7, .65]]) {
            let element = document.elementFromPoint(window.innerWidth * x, window.innerHeight * y);
            const ancestors = [];
            while (element) { ancestors.unshift(element); element = element.parentElement; }
            let sample = [255, 255, 255];
            for (const ancestor of ancestors) {
                const parts = DME.color(getComputedStyle(ancestor).backgroundColor);
                if (!parts) continue;
                sample = sample.map((v, i) => parts[i] * parts[3] + v * (1 - parts[3]));
            }
            values.push(sample[0] * .299 + sample[1] * .587 + sample[2] * .114);
        }
        values.sort((a, b) => a - b);
        return Math.min(base, values[2]);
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
        const previousPaint = root.getAttribute?.('data-dme-sheet-paint');
        const mode = (settings.dme_sites || {})[host] || 'auto';
        const custom = DME.normalize(settings.dme_custom);
        const pageBrightness = settings.dme_enabled !== false && mode !== 'off' && mode !== 'force' ? brightness() : 255;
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
            status = 'document';
            style.textContent = '';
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
        if (isSheets && custom.sheets) {
            surface = document.querySelector('#waffle-grid-container') ||
                document.querySelector('.grid-container') || document.querySelector('#docs-editor');
        }
        const wholePage = mode === 'force' || pageBrightness > 180;
        {
            const theme = DME.themes.includes(settings.dme_theme) ? settings.dme_theme : 'default';
            const palettes = {
                black: ['#000000', '#101010', '#272727'],
                default: ['#121317', '#1c1e24', '#343742'],
                purple: ['#1e1528', '#2a2037', '#493959'],
                blue: ['#0f192a', '#19283d', '#33445d'],
                warm: ['#201913', '#30271f', '#504237'],
                yellow: ['#231c0d', '#342a17', '#534528']
            };
            const [background, raised, border] = palettes[theme].map(hex => DME.adjust(hex, custom));
            style.textContent = 'html[data-dme-theme] { --dme-filter: ' + DME.filter(theme, custom) +
                '; --dme-background: ' + background + '; --dme-raised: ' + raised + '; --dme-border: ' + border + '; }';
            root.setAttribute('data-dme-theme', theme);
            root.setAttribute('data-dme-scope', surface ? 'sheets' : 'adaptive');
            if (custom.preserveMedia) root.setAttribute('data-dme-media', 'preserve');
            if (surface) {
                surface.setAttribute('data-dme-surface', '');
                const paint = JSON.stringify({ theme, brightness: custom.brightness, contrast: custom.contrast, saturation: custom.saturation });
                root.setAttribute('data-dme-sheet-paint', paint);
                if (paint !== previousPaint) window.dispatchEvent?.(new window.Event('resize'));
            }
            status = surface ? 'sheets' : (wholePage ? 'active' : 'native');
        }
        if (!surface && previousPaint) window.dispatchEvent?.(new window.Event('resize'));
    }
    function schedule() { clearTimeout(timer); timer = setTimeout(apply, 120); }
    chrome.storage.sync.get(DME.keys, result => {
        settings = result;
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply, { once: true });
        else apply();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'sync') return;
        for (const key of DME.keys) if (changes[key]) settings[key] = changes[key].newValue;
        apply();
    });
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
        if (message.action === 'getStatus') respond({ status, host });
    });
    const observer = new MutationObserver(schedule);
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
    function observeBody() {
        if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
        // Sheets mounts its editor asynchronously; stop watching once it exists.
        if (isSheets && document.body) {
            const mountObserver = new MutationObserver(() => {
                if (document.querySelector('#waffle-grid-container, .grid-container')) {
                    mountObserver.disconnect();
                    schedule();
                }
            });
            mountObserver.observe(document.body, { childList: true, subtree: true });
            setTimeout(() => mountObserver.disconnect(), 15000);
        }
    }
    if (document.body) observeBody();
    else document.addEventListener('DOMContentLoaded', observeBody, { once: true });
    window.addEventListener('load', schedule, { once: true });
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', schedule);
})();










