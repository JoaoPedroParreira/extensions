const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage();
        await page.setContent('<div id="docs-chrome">Title and menus<div id="docs-titlebar-buttons" style="background-color: white"><div class="new-header-surface" style="background-color: white"><button id="share">Partilhar</button><img id="avatar" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2210%22 height=%2210%22%3E%3Crect width=%2210%22 height=%2210%22 fill=%22red%22/%3E%3C/svg%3E"></div></div></div><div id="waffle-formula-bar" style="background-color: white"><div style="background-color: white"><input id="formula-input" value="A1"></div></div><div id="docs-bottombar" style="background-color: white"><div class="docs-sheet-tab-bar-container" style="background-color: white">Tabs</div></div><div class="waffle-scrollbar-corner" style="background-color: white"></div><div id="docs-toolbar" class="goog-toolbar">Toolbar</div><div data-dme-surface><canvas id="grid" width="100" height="50"></canvas></div><div id="docs-sheet-tab-bar">Sheet tabs</div><canvas id="other" width="10" height="10"></canvas>');
        await page.addStyleTag({ content: fs.readFileSync('styles.css', 'utf8') });
        await page.addScriptTag({ content: fs.readFileSync('sheets-paint.js', 'utf8') });
        await page.addScriptTag({ content: fs.readFileSync('sheets-ui.js', 'utf8') });
        const result = await page.evaluate(async () => {
            const root = document.documentElement;
            root.setAttribute('data-dme-scope', 'sheets');
            root.setAttribute('data-dme-theme', 'black');
            root.style.setProperty('--dme-background', '#000');
            root.style.setProperty('--dme-raised', '#101010');
            root.style.setProperty('--dme-border', '#272727');
            root.setAttribute('data-dme-sheet-paint', JSON.stringify({ theme: 'black' }));
            const canvas = document.getElementById('grid'), ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, 100, 50);
            const solid = [...ctx.getImageData(1, 1, 1, 1).data];
            const styleAfter = ctx.fillStyle;
            // Seed an image while paint conversion is disabled.
            root.removeAttribute('data-dme-sheet-paint');
            const image = document.createElement('canvas');
            image.width = image.height = 10;
            const imageCtx = image.getContext('2d');
            imageCtx.fillStyle = '#e02070';
            imageCtx.fillRect(0, 0, 10, 10);
            root.setAttribute('data-dme-sheet-paint', JSON.stringify({ theme: 'black' }));
            ctx.drawImage(image, 0, 0);
            const photograph = [...ctx.getImageData(1, 1, 1, 1).data];
            const other = document.getElementById('other').getContext('2d');
            other.fillStyle = '#ffffff';
            other.fillRect(0, 0, 10, 10);
            const outside = [...other.getImageData(1, 1, 1, 1).data];
            root.setAttribute('data-dme-sheet-paint', JSON.stringify({ theme: 'blue' }));
            ctx.fillRect(20, 0, 10, 10);
            const blue = [...ctx.getImageData(21, 1, 1, 1).data];
            root.removeAttribute('data-dme-sheet-paint');
            ctx.fillRect(30, 0, 10, 10);
            const restored = [...ctx.getImageData(31, 1, 1, 1).data];
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return {
                solid, photograph, outside, blue, restored, styleAfter,
                header: getComputedStyle(document.getElementById('docs-chrome')).backgroundColor,
                tabs: getComputedStyle(document.getElementById('docs-sheet-tab-bar')).backgroundColor,
                surfaceFilter: getComputedStyle(canvas.parentElement).filter,
                extra: ['docs-titlebar-buttons', 'waffle-formula-bar', 'docs-bottombar'].map(id => getComputedStyle(document.getElementById(id)).backgroundColor),
                nested: getComputedStyle(document.querySelector('.new-header-surface')).backgroundColor,
                corner: getComputedStyle(document.querySelector('.waffle-scrollbar-corner')).backgroundColor,
                input: getComputedStyle(document.getElementById('formula-input')).backgroundColor,
                avatarFilter: getComputedStyle(document.getElementById('avatar')).filter
            };
        });
        assert.deepEqual(result.solid, [0, 0, 0, 255]);
        assert.deepEqual(result.photograph, [224, 32, 112, 255]);
        assert.deepEqual(result.outside, [255, 255, 255, 255]);
        assert.deepEqual(result.blue, [15, 25, 42, 255]);
        assert.deepEqual(result.restored, [255, 255, 255, 255]);
        assert.equal(result.styleAfter, '#ffffff');
        assert.equal(result.header, 'rgb(0, 0, 0)');
        assert.equal(result.tabs, 'rgb(0, 0, 0)');
        assert.equal(result.surfaceFilter, 'none');
        assert.deepEqual(result.extra, ['rgb(0, 0, 0)', 'rgb(0, 0, 0)', 'rgb(0, 0, 0)']);
        assert.equal(result.nested, 'rgb(0, 0, 0)');
        assert.equal(result.corner, 'rgb(0, 0, 0)');
        assert.equal(result.input, 'rgb(16, 16, 16)');
        assert.equal(result.avatarFilter, 'none');

        const mounting = await browser.newPage();
        await mounting.route('https://docs.google.com/spreadsheets/**', route => route.fulfill({
            contentType: 'text/html',
            body: '<body style="background:white"><main id="docs-editor"></main></body>'
        }));
        await mounting.goto('https://docs.google.com/spreadsheets/d/local-test/edit');
        await mounting.evaluate(() => {
            let listener;
            window.chrome = {
                storage: {
                    sync: { get: (_, callback) => callback({ dme_sites: { 'docs.google.com': 'force' } }) },
                    onChanged: { addListener: callback => listener = callback }
                },
                runtime: { onMessage: { addListener() {} } }
            };
            window.setSheets = sheets => listener({ dme_custom: { newValue: { sheets } } }, 'sync');
        });
        await mounting.addStyleTag({ content: fs.readFileSync('styles.css','utf8') });
        for (const file of ['settings.js', 'content.js']) {
            await mounting.addScriptTag({ content: fs.readFileSync(file, 'utf8') });
        }
        assert.equal(await mounting.locator('html').getAttribute('data-dme-scope'), null);
        await mounting.locator('main').evaluate(editor => editor.innerHTML = '<div id="waffle-grid-container"></div>');
        await mounting.waitForSelector('#waffle-grid-container[data-dme-surface]', { state: 'attached' });
        await mounting.locator('main').evaluate(editor => editor.innerHTML = '<div class="grid-container"></div>');
        await mounting.waitForSelector('.grid-container[data-dme-surface]', { state: 'attached' });
        assert.equal(await mounting.locator('[data-dme-surface]').count(), 1);
        await mounting.evaluate(() => window.setSheets(false));
        assert.equal(await mounting.locator('html').getAttribute('data-dme-scope'), null);
        assert.equal(await mounting.locator('[data-dme-surface]').count(), 0);
        console.log('Sheets browser regression passed: header/tabs black, cells themed, image pixels unchanged, other canvases untouched, disabling restores paint.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });


