/* Google Docs canvas adapter. Only document-page canvases are eligible.
   Existing dark pages and drawImage operations are never inverted. */
(() => {
    'use strict';
    if (!globalThis.CanvasRenderingContext2D) return;
    const prototype = CanvasRenderingContext2D.prototype;
    const states = new WeakMap();
    const root = document.documentElement;
    let signature = '', config = null;
    function read() {
        const next = root.getAttribute('data-dme-docs-paint') || '';
        if (next !== signature) {
            signature = next;
            try { config = next ? JSON.parse(next) : null; } catch { config = null; }
        }
        return config;
    }
    function rgb(value) {
        if (typeof value !== 'string') return null;
        if (/^#[a-f\d]{6}$/i.test(value)) return [1,3,5].map(i => parseInt(value.slice(i,i+2),16));
        if (/^#[a-f\d]{3}$/i.test(value)) return [...value.slice(1)].map(v => parseInt(v+v,16));
        const match = value.match(/^rgba?\(([^)]+)\)$/);
        return match ? match[1].match(/[\d.]+/g)?.slice(0,3).map(Number) : null;
    }
    function bright(c) { return c && c[0]*.299+c[1]*.587+c[2]*.114 > 180; }
    function state(context) {
        const canvas = context.canvas;
        if (!canvas?.isConnected || !canvas.closest('.kix-page, .kix-page-paginated, .kix-paginateddocumentplugin')) return null;
        let result = states.get(canvas);
        if (!result) {
            // The canvas may be transparent over an explicitly colored page.
            let light = !!canvas.closest('[data-dme-docs-light]');
            for (let node = light ? null : canvas; node; node = node.parentElement) {
                const background = getComputedStyle(node).backgroundColor;
                if (background === 'transparent' || /,\s*0\)$/.test(background)) continue;
                light = !!bright(rgb(background));
                break;
            }
            result = { light };
            states.set(canvas,result);
        }
        return result;
    }
    function transform(color, kind, current) {
        const c = rgb(color);
        if (!c) return color;
        const backgrounds = { black:[0,0,0], default:[18,19,23], purple:[30,21,40], blue:[15,25,42], warm:[32,25,19], yellow:[35,28,13] };
        const background = backgrounds[current.theme] || backgrounds.default;
        if (kind === 'background' && bright(c)) return 'rgb('+background.join(',')+')';
        if (kind === 'background') return color; // Preserve badges and illustrations.
        const luminance = x => x.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
        const contrast = x => { const a=luminance(x),b=luminance(background);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05); };
        if (contrast(c)>=4.5) return color;
        for (let step=1;step<=20;step++) {
            const adjusted=c.map(v=>Math.round(v+(255-v)*step/20));
            if (contrast(adjusted)>=4.5) return 'rgb('+adjusted.join(',')+')';
        }
        return '#ffffff';
    }
    for (const [method, property, kind] of [
        ['fillRect','fillStyle','background'],['fillText','fillStyle','text'],
        ['strokeText','strokeStyle','text'],['stroke','strokeStyle','text'],['strokeRect','strokeStyle','text']
    ]) {
        const original=prototype[method];
        prototype[method]=function(...args) {
            const current=read(), page=current && state(this);
            if (!page) return Reflect.apply(original,this,args);
            // A large, opaque page fill gives stronger evidence than UI colors.
            if (method==='fillRect' && Math.abs(args[2])>=this.canvas.width*.8 && Math.abs(args[3])>=this.canvas.height*.5 && this.globalAlpha===1) {
                const fill=rgb(this.fillStyle);
                if (fill) page.light=!!bright(fill);
            }
            if (!page.light) return Reflect.apply(original,this,args);
            const previous=this[property];
            this[property]=transform(previous,kind,current);
            try { return Reflect.apply(original,this,args); }
            finally { this[property]=previous; }
        };
    }
})();

