const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage();
        await page.setContent('<style>.unknown-corner::before { content: ""; background: white; display: block; width: 12px; height: 12px; }</style><div id="margin" style="background: white; width:20px; height:200px"></div><div class="unknown-corner"></div><div id="art" style="background: white url(example.png)"></div><table><tr><td id="footer-cell" style="background:white">Espaço inferior</td></tr></table><div id="footer-gradient" style="height:40px; background:linear-gradient(white,#f8f9fa)"></div><div id="dialog" role="dialog" style="position:fixed; background:white; width:300px; height:200px">Aviso</div><div id="floating" style="position:absolute; top:100px; width:200px; height:120px; box-shadow:0 2px 10px #555">Painel</div><img id="photo"><canvas id="canvas"></canvas>');
        await page.addStyleTag({ content: fs.readFileSync('styles.css', 'utf8') });
        await page.addScriptTag({ content: fs.readFileSync('sheets-ui.js', 'utf8') });
        await page.evaluate(() => {
            const root = document.documentElement;
            root.style.setProperty('--dme-background', '#000');
            root.style.setProperty('--dme-border', '#272727');
            root.style.setProperty('--dme-raised', '#101010');
            root.setAttribute('data-dme-scope', 'sheets');
        });
        await page.waitForFunction(() => document.getElementById('margin').hasAttribute('data-dme-ui-light'));
        assert.equal(await page.locator('#margin').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(0, 0, 0)');
        await page.waitForFunction(() => document.querySelector('.unknown-corner').hasAttribute('data-dme-ui-before'));
        assert.equal(await page.locator('.unknown-corner').evaluate(e => getComputedStyle(e, '::before').backgroundColor), 'rgb(0, 0, 0)');
        assert.equal(await page.locator('#art').getAttribute('data-dme-ui-light'), null);
        assert.equal(await page.locator('#photo').evaluate(e => getComputedStyle(e).filter), 'none');
        assert.equal(await page.locator('#canvas').evaluate(e => getComputedStyle(e).filter), 'none');
        await page.waitForFunction(() => document.getElementById('footer-cell').hasAttribute('data-dme-ui-light'));
        assert.equal(await page.locator('#footer-cell').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(0, 0, 0)');
        await page.waitForFunction(() => document.getElementById('footer-gradient').hasAttribute('data-dme-ui-gradient'));
        await page.waitForFunction(() => document.getElementById('floating').hasAttribute('data-dme-ui-panel'));
        assert.equal(await page.locator('#footer-gradient').evaluate(e => getComputedStyle(e).backgroundImage), 'none');
        assert.equal(await page.locator('#footer-gradient').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(0, 0, 0)');
        assert.equal(await page.locator('#dialog').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(16, 16, 16)');
        assert.equal(await page.locator('#floating').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(16, 16, 16)');
        await page.evaluate(() => {
            const node = document.createElement('div');
            node.id = 'later';
            node.style.backgroundColor = '#fafafa';
            document.body.appendChild(node);
        });
        await page.waitForFunction(() => document.getElementById('later').hasAttribute('data-dme-ui-light'));
        assert.equal(await page.locator('#later').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(0, 0, 0)');
        await page.evaluate(() => {
            document.documentElement.style.setProperty('--dme-background', '#0f192a');
            document.documentElement.setAttribute('data-dme-theme', 'blue');
        });
        await page.waitForFunction(() => getComputedStyle(document.getElementById('later')).backgroundColor === 'rgb(15, 25, 42)');
        await page.evaluate(() => document.documentElement.removeAttribute('data-dme-scope'));
        assert.equal(await page.locator('#margin').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(255, 255, 255)');
        console.log('Adaptive Sheets UI passed: unknown margins, pseudo-elements, dynamic additions, blue theme, image exclusions, and restoration.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });


