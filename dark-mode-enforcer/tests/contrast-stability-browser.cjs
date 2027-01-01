const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
    const browser = await chromium.launch({ headless:true,channel:'chrome' });
    try {
        const page = await browser.newPage();
        await page.setContent('<style>html,body{margin:0;min-height:100vh}body{background:rgb(244,241,232);color:#101010;transition:background-color .5s,color .5s}h1,blockquote{color:rgb(45,71,120)}#navy{color:#001b48}#badge{background:#001b48;color:#fff}#panel{background:#fff;transition:background-color .5s}#photo{width:50px;height:30px}</style><h1>Colored heading</h1><blockquote>Colored body text</blockquote><div id="navy">Dark blue label</div><div id="badge">Readable badge</div><div id="panel">Panel</div><img id="photo">');
        await page.evaluate(() => {
            let listener;
            window.chrome = { storage:{sync:{get:(keys,fn)=>fn({dme_enabled:true,dme_theme:'default'})},onChanged:{addListener:fn=>listener=fn}},runtime:{onMessage:{addListener(){}}}};
            window.changeSettings = values => listener(Object.fromEntries(Object.entries(values).map(([key,newValue])=>[key,{newValue}])), 'sync');
        });
        await page.addStyleTag({content:fs.readFileSync('styles.css','utf8')});
        for (const file of ['settings.js','content.js','adaptive.js']) await page.addScriptTag({content:fs.readFileSync(file,'utf8')});
        await page.waitForFunction(()=>document.querySelector('#navy').hasAttribute('data-dme-adaptive-ink'));
        const result = await page.evaluate(async () => {
            const contrast = id => DME.contrast(DME.color(getComputedStyle(document.querySelector(id)).color), [18,19,23]);
            const ratios = ['h1','blockquote','#navy'].map(contrast);
            const badge = getComputedStyle(document.getElementById('badge')).color;
            let flashes = 0, nativeFrames = 0, frames = 0;
            const start = performance.now();
            let toggles = 0;
            const timer = setInterval(()=>{ document.body.className = 'update-'+(++toggles); },160);
            await new Promise(resolve => {
                function frame() {
                    frames++;
                    if (document.documentElement.getAttribute('data-dme-scope') !== 'adaptive') nativeFrames++;
                    const background = DME.color(getComputedStyle(document.body).backgroundColor);
                    if (background[0] > 180) flashes++;
                    if (performance.now()-start < 2000) requestAnimationFrame(frame);
                    else resolve();
                }
                requestAnimationFrame(frame);
            });
            clearInterval(timer);
            return {ratios,badge,flashes,nativeFrames,frames};
        });
        assert.ok(result.ratios.every(v=>v>=4.5), JSON.stringify(result));
        assert.equal(result.badge,'rgb(255, 255, 255)');
        assert.equal(result.flashes,0,JSON.stringify(result));
        assert.equal(result.nativeFrames,0,JSON.stringify(result));
        assert.equal(await page.locator('#photo').evaluate(e=>getComputedStyle(e).filter),'none');
        console.log('Contrast/stability passed: original page colors, saturated navy text >=4.5:1, badge preserved, zero white/native frames during repeated mutations and CSS transitions.');

        const transparent = await browser.newPage();
        await transparent.setContent(`
            <style>
                html, body { margin: 0; min-height: 100vh; color: black; }
                a { color: #0000ee; }
                #muted { color: rgb(0 0 0 / 35%); }
                #dim-white { color: rgb(255 255 255 / 20%); }
                #image-background { background-image: linear-gradient(white, black); }
                #box { background: white; }
            </style>
            <p id="plain">Black text</p>
            <a href="#box">Blue link</a>
            <p id="muted">Translucent black text</p>
            <p id="dim-white">Translucent white text</p>
            <section id="image-background"><p id="box">Opaque box over artwork</p></section>
        `);
        await transparent.evaluate(() => {
            window.chrome = {
                storage: {
                    sync: { get: (_, callback) => callback({ dme_enabled: true }) },
                    onChanged: { addListener: callback => {
                        window.disableDarkMode = () => callback({ dme_enabled: { newValue: false } }, 'sync');
                    } }
                },
                runtime: { onMessage: { addListener() {} } }
            };
        });
        const readPaint = () => transparent.evaluate(() => ({
            root: getComputedStyle(document.documentElement).backgroundColor,
            colors: ['#plain', 'a', '#muted', '#dim-white', '#box'].map(selector =>
                getComputedStyle(document.querySelector(selector)).color)
        }));
        const original = await readPaint();
        await transparent.addStyleTag({ content: fs.readFileSync('styles.css', 'utf8') });
        for (const file of ['settings.js', 'content.js', 'adaptive.js']) {
            await transparent.addScriptTag({ content: fs.readFileSync(file, 'utf8') });
        }
        await transparent.waitForFunction(() => document.querySelector('#box').hasAttribute('data-dme-adaptive-bg'));
        const painted = await transparent.evaluate(() => {
            const root = DME.color(getComputedStyle(document.documentElement).backgroundColor);
            return ['#plain', 'a', '#muted', '#dim-white', '#box'].map(selector => {
                const style = getComputedStyle(document.querySelector(selector));
                const background = selector === '#box' ? DME.color(style.backgroundColor) : root;
                const ink = DME.color(style.color);
                const visible = background.map((channel, i) => i < 3 ? ink[i] * ink[3] + channel * (1 - ink[3]) : 1);
                return DME.contrast(visible, background);
            });
        });
        assert.ok(painted.every(ratio => ratio >= 4.5), JSON.stringify(painted));
        const colors = (await readPaint()).colors;
        assert.notEqual(colors[0], colors[1], 'The link should retain a distinct color');
        await transparent.evaluate(() => window.disableDarkMode());
        assert.deepEqual(await readPaint(), original);
        console.log('Transparent surfaces passed: readable text and links, alpha-aware contrast, and original colors restored.');
    } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
