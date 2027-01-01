const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
        await page.setContent('<style>body{margin:0;background:oklch(.195 .008 260);color:white;font:14px Arial}main{width:700px;margin:80px auto}details{background:#22272e;padding:20px}p{margin:0;padding:14px}#fixed{position:fixed;top:10px;right:10px;width:80px;height:40px}#picture{width:80px;height:40px}</style><div id="fixed">Fixed menu</div><main><details open><summary>Reveal hidden contents</summary><div class="ipsSpoiler_contents"><p id="white" style="background-color:#f7fafc;color:#353c41;font-size:14px"><span style="color:#e74c3c"><strong>JOHTO HIDDEN ITEMS</strong></span></p><p id="neutral" style="background-color:#f7fafc;color:#353c41">Readable neutral text</p><p style="background-color:#f7fafc;color:#353c41"><a href="#"><span id="link" style="color:#2980b9">Item link</span></a><span id="green" style="color:#27ae60">NEW BARK TOWN</span></p><img id="picture" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2280%22 height=%2240%22%3E%3Crect width=%2280%22 height=%2240%22 fill=%22%23e02070%22/%3E%3C/svg%3E"></div></details><div id="popup" hidden style="position:absolute;top:600px;width:200px;background:#fff;color:#000">Dropdown panel</div></main>');
        const geometry = () => page.evaluate(() => Object.fromEntries(['fixed', 'white', 'picture'].map(id => { const r = document.getElementById(id).getBoundingClientRect(); return [id, [r.x, r.y, r.width, r.height]]; })));
        const before = await geometry();
        await page.evaluate(() => {
            let changed;
            window.chrome = {
                storage: { sync: { get: (keys, callback) => callback({ dme_enabled: true, dme_theme: 'black', dme_sites: { '': 'force' } }) }, onChanged: { addListener: callback => changed = callback } },
                runtime: { onMessage: { addListener() {} } }
            };
            window.changeSettings = values => changed(Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }])), 'sync');
        });
        await page.addStyleTag({ content: fs.readFileSync('styles.css', 'utf8') });
        for (const file of ['settings.js', 'content.js', 'adaptive.js']) await page.addScriptTag({ content: fs.readFileSync(file, 'utf8') });
        await page.waitForFunction(() => document.getElementById('white').hasAttribute('data-dme-adaptive-bg'));
        assert.equal(await page.locator('html').getAttribute('data-dme-scope'), 'adaptive');
        assert.equal(await page.locator('#white').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(0, 0, 0)');
        assert.ok(await page.locator('#neutral').evaluate(e => DME.contrast(DME.color(getComputedStyle(e).color), [0,0,0])) >= 4.5);
        assert.ok(await page.locator('#link').evaluate(e => DME.contrast(DME.color(getComputedStyle(e).color), [0,0,0])) >= 4.5);
        assert.equal(await page.locator('#green').evaluate(e => getComputedStyle(e).color), 'rgb(39, 174, 96)');
        assert.equal(await page.locator('#picture').evaluate(e => getComputedStyle(e).filter), 'none');
        assert.equal(await page.locator('html').evaluate(e => getComputedStyle(e).filter), 'none');
        assert.deepEqual(await geometry(), before);
        await page.locator('summary').click();
        await page.locator('summary').click();
        await page.evaluate(() => document.getElementById('popup').hidden = false);
        await page.waitForFunction(() => document.getElementById('popup').hasAttribute('data-dme-adaptive-bg'));
        await page.evaluate(() => {
            const node = document.createElement('p');
            node.id = 'new-content';
            node.style.cssText = 'background:oklch(.98 0 0);color:oklch(.2 0 0)';
            node.textContent = 'Newly loaded content';
            document.querySelector('main').appendChild(node);
        });
        await page.waitForFunction(() => document.getElementById('new-content').hasAttribute('data-dme-adaptive-bg'));
        await page.evaluate(() => window.changeSettings({ dme_theme: 'purple' }));
        await page.waitForFunction(() => getComputedStyle(document.getElementById('white')).backgroundColor === 'rgb(30, 21, 40)');
        assert.equal(await page.locator('#green').evaluate(e => getComputedStyle(e).webkitTextFillColor), 'rgb(39, 174, 96)');
        assert.ok(await page.locator('#link').evaluate(e => DME.contrast(DME.color(getComputedStyle(e).webkitTextFillColor), [30,21,40])) >= 4.5);
        await page.screenshot({ path: 'tests/adaptive-preview.png' });
        await page.locator('main').evaluate(main => {
            main.insertAdjacentHTML('beforeend', '<input id="form-field" placeholder="Search" style="border:1px solid #222;background:white;color:#111">');
        });
        const field = page.locator('#form-field');
        await field.focus();
        const originalBox = await field.boundingBox();
        for (const theme of ['default', 'black', 'purple', 'blue', 'warm', 'yellow']) {
            await page.evaluate(value => window.changeSettings({ dme_theme: value }), theme);
            await page.waitForFunction(() => document.getElementById('form-field').hasAttribute('data-dme-adaptive-ink'));
            const form = await field.evaluate(input => {
                const style = getComputedStyle(input);
                const placeholder = getComputedStyle(input, '::placeholder');
                return {
                    contrast: DME.contrast(DME.color(placeholder.color), DME.color(style.backgroundColor)),
                    outline: style.outlineStyle
                };
            });
            assert.ok(form.contrast >= 4.5, theme);
            assert.equal(form.outline, 'solid');
            assert.deepEqual(await field.boundingBox(), originalBox);
        }
        await page.evaluate(() => {
            const longTasks = [];
            const observer = new PerformanceObserver(entries => longTasks.push(...entries.getEntries()));
            observer.observe({ type: 'longtask' });
            window.finishStress = () => {
                observer.disconnect();
                return { elapsed: Math.round(performance.now() - start), longTasks: longTasks.length };
            };
            const start = performance.now();
            const list = document.createElement('section');
            list.id = 'stress-list';
            const rows = new Array(5000).fill('<p style="background:white;color:#352080">Row</p>');
            list.innerHTML = rows.join('');
            document.body.append(list);
            for (let update = 0; update < 20; update++) list.className = 'update-' + update;
            window.changeSettings({ dme_theme: 'blue' });
        });
        await page.waitForFunction(() => {
            const last = document.querySelector('#stress-list :last-child');
            return last?.hasAttribute('data-dme-adaptive-ink') &&
                getComputedStyle(last).backgroundColor === 'rgb(15, 25, 42)';
        });
        const rulesBefore = await page.locator('#dme-readable-ink').evaluate(style => style.sheet.cssRules.length);
        await page.locator('#stress-list').evaluate(list => {
            list.lastElementChild.removeAttribute('data-dme-adaptive-ink');
            for (let update = 0; update < 10; update++) list.className = 'repeat-' + update;
        });
        await page.waitForSelector('#stress-list :last-child[data-dme-adaptive-ink]');
        const rulesAfter = await page.locator('#dme-readable-ink').evaluate(style => style.sheet.cssRules.length);
        assert.equal(rulesAfter, rulesBefore);
        console.log('5,000-row repaint and rescan:', await page.evaluate(() => window.finishStress()));
        await page.locator('#stress-list').evaluate(list => list.remove());
        await page.evaluate(() => window.changeSettings({ dme_enabled: false }));
        assert.equal(await page.locator('#white').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(247, 250, 252)');
        assert.equal(await page.locator('#neutral').evaluate(e => getComputedStyle(e).color), 'rgb(53, 60, 65)');
        console.log('Adaptive regression passed: actual forum paragraph styles, expansion, dynamic dropdown, modern OKLCH, themes, neutral text/link contrast, image/layout/fixed-position preservation, disable restoration.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });



