/* Shared, bounded settings used by the popup and content script. */
globalThis.DME = (() => {
    const defaults = { brightness: 100, contrast: 100, saturation: 100, preserveMedia: true, sheets: true, docs: true };
    const themes = ['default', 'black', 'purple', 'blue', 'warm', 'yellow'];
    const palettes = {
        black: ['#000000', '#101010', '#272727'],
        default: ['#121317', '#1c1e24', '#343742'],
        purple: ['#1e1528', '#2a2037', '#493959'],
        blue: ['#0f192a', '#19283d', '#33445d'],
        warm: ['#201913', '#30271f', '#504237'],
        yellow: ['#231c0d', '#342a17', '#534528']
    };
    const keys = ['dme_enabled', 'dme_theme', 'dme_sites', 'dme_custom'];
    function normalize(value = {}) {
        const result = { ...defaults };
        for (const [key, min, max] of [['brightness', 60, 120], ['contrast', 80, 140], ['saturation', 0, 150]]) {
            const number = Number(value?.[key]);
            if (value?.[key] !== undefined && Number.isFinite(number)) result[key] = Math.min(max, Math.max(min, number));
        }
        for (const key of ['preserveMedia', 'sheets', 'docs']) if (typeof value?.[key] === 'boolean') result[key] = value[key];
        return result;
    }
    function filter(theme, value) {
        const custom = normalize(value);
        const tint = { black: 'grayscale(1)', purple: 'sepia(.15) hue-rotate(225deg)', blue: 'sepia(.15) hue-rotate(165deg)', warm: 'sepia(.3)', yellow: 'sepia(.55)' }[theme] || '';
        return 'invert(1) hue-rotate(180deg) ' + tint + ' brightness(' + custom.brightness / 100 + ') contrast(' + custom.contrast / 100 + ') saturate(' + custom.saturation / 100 + ')';
    }
    const colorCache = new Map();
    let colorContext;
    function color(value) {
        if (colorCache.has(value)) return colorCache.get(value);
        let result = null;
        const simple = value.match(/^rgba?\(([^)]+)\)$/);
        if (simple && !simple[1].includes('%')) {
            const channels = simple[1].match(/[\d.]+/g)?.map(Number);
            if (channels?.length >= 3) result = [...channels.slice(0, 3), channels[3] ?? 1];
        } else if (globalThis.OffscreenCanvas) {
            colorContext ||= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
            if (colorContext) {
                colorContext.clearRect(0, 0, 1, 1);
                colorContext.fillStyle = value;
                colorContext.fillRect(0, 0, 1, 1);
                const pixel = colorContext.getImageData(0, 0, 1, 1).data;
                result = [pixel[0], pixel[1], pixel[2], pixel[3] / 255];
            }
        }
        if (colorCache.size > 512) colorCache.clear();
        colorCache.set(value, result);
        return result;
    }
    function adjust(hex, value) {
        const custom = normalize(value);
        const channels = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
        const gray = channels[0] * .299 + channels[1] * .587 + channels[2] * .114;
        const result = channels.map(v => Math.round(Math.max(0, Math.min(255,
            ((gray + (v - gray) * custom.saturation / 100) * custom.brightness / 100 - 128) * custom.contrast / 100 + 128))));
        return '#' + result.map(v => v.toString(16).padStart(2, '0')).join('');
    }
    function luminance(rgb) {
        const linear = rgb.slice(0, 3).map(v => {
            const c = v / 255;
            return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
        });
        return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
    }
    function contrast(a, b) {
        const x = luminance(a), y = luminance(b);
        return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
    }
    function readable(foreground, background) {
        if (contrast(foreground, background) >= 4.5) return foreground.slice(0, 3);
        // Blend toward white on dark backgrounds, retaining the original hue.
        const target = luminance(background) < .18 ? 255 : 0;
        for (let step = 1; step <= 20; step++) {
            const result = foreground.slice(0, 3).map(v => Math.round(v + (target - v) * step / 20));
            if (contrast(result, background) >= 4.5) return result;
        }
        return [target, target, target];
    }
    function palette(theme, custom) {
        return (Object.hasOwn(palettes, theme) ? palettes[theme] : palettes.default).map(hex => adjust(hex, custom));
    }
    return { defaults, themes, keys, normalize, filter, color, adjust, contrast, readable, palette };
})();




