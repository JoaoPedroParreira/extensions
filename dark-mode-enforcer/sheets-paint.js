/* Runs before Sheets captures canvas methods. Theme solid drawing operations,
   leaving drawImage untouched so photographs retain their original pixels. */
(() => {
    'use strict';
    if (!globalThis.CanvasRenderingContext2D) return;
    const proto = CanvasRenderingContext2D.prototype;
    const colors = new Map();
    let config = null, signature = '';
    const root = document.documentElement;
    function read() {
        const next = root.getAttribute('data-dme-sheet-paint') || '';
        if (next === signature) return config;
        signature = next;
        colors.clear();
        try { config = next ? JSON.parse(next) : null; } catch { config = null; }
        return config;
    }
    function eligible(context) {
        const canvas = context.canvas;
        return canvas && (!canvas.isConnected || canvas.closest('[data-dme-surface]'));
    }
    function parse(value) {
        if (typeof value !== 'string') return null;
        const hex = value.match(/^#([a-f\d]{6}|[a-f\d]{3})$/i);
        if (hex) {
            const expanded = hex[1].length === 3 ? [...hex[1]].map(c => c + c).join('') : hex[1];
            return [0, 2, 4].map(i => parseInt(expanded.slice(i, i + 2), 16)).concat(1);
        }
        const rgb = value.match(/^rgba?\(([^)]+)\)$/);
        if (!rgb) return null;
        const parts = rgb[1].match(/[\d.]+/g)?.map(Number);
        return parts?.length >= 3 ? [...parts.slice(0, 3), parts[3] ?? 1] : null;
    }
    function color(value, kind, theme) {
        const key = kind + ':' + value;
        if (colors.has(key)) return colors.get(key);
        const rgb = parse(value);
        if (!rgb) return value; // Gradients and patterns remain untouched.
        const luminance = (rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114) / 255;
        const palette = {
            black: [0, 0, 0], default: [18, 19, 23], purple: [30, 21, 40],
            blue: [15, 25, 42], warm: [32, 25, 19], yellow: [35, 28, 13]
        }[theme] || [18, 19, 23];
        let channels;
        if (kind === 'background') {
            // White becomes the theme surface; darker fills remain distinct.
            const lift = (1 - luminance) * 30;
            channels = palette.map(v => Math.round(v + lift));
        } else {
            // Preserve colored labels but ensure dark text is readable.
            const top = Math.max(...rgb.slice(0, 3));
            channels = theme === 'black' ? [225, 225, 225] :
                rgb.slice(0, 3).map(v => Math.round(v + (255 - v) * Math.max(0, (190 - top) / 255)));
            if (kind === 'border') channels = channels.map(v => Math.round(v * .5));
        }
        const bounded = (value, min, max, fallback) => Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Number(value))) : fallback;
        const brightness = bounded(config.brightness, 60, 120, 100) / 100;
        const contrast = bounded(config.contrast, 80, 140, 100) / 100;
        const saturation = bounded(config.saturation, 0, 150, 100) / 100;
        const gray = channels[0] * .299 + channels[1] * .587 + channels[2] * .114;
        channels = channels.map(v => Math.round(Math.min(255, Math.max(0, ((gray + (v - gray) * saturation) * brightness - 128) * contrast + 128))));
        const result = 'rgba(' + channels.join(',') + ',' + rgb[3] + ')';
        if (colors.size > 1024) colors.clear();
        colors.set(key, result);
        return result;
    }
    for (const [method, property, kind] of [
        ['fillRect', 'fillStyle', 'background'], ['fill', 'fillStyle', 'background'],
        ['fillText', 'fillStyle', 'text'], ['strokeText', 'strokeStyle', 'text'],
        ['stroke', 'strokeStyle', 'border'], ['strokeRect', 'strokeStyle', 'border']
    ]) {
        const original = proto[method];
        if (!original) continue;
        proto[method] = function (...args) {
            const current = read();
            if (!current || !eligible(this)) return Reflect.apply(original, this, args);
            const previous = this[property];
            this[property] = color(previous, kind, current.theme);
            try { return Reflect.apply(original, this, args); }
            finally { this[property] = previous; }
        };
    }
})();

