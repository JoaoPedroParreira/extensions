const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage();
        await page.setContent('<style>html,body{margin:0;height:100%;background:white}#app{height:100vh;background:#202124;color:#eee}#island{background:#fafafa;color:#111;width:200px;padding:20px}#control{background:#444;color:white}</style><main id="app"><div id="island">Original light panel</div><input id="control" value="Search"></main>');
        const original = await page.locator('#island').evaluate(e => ({bg:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color}));
        await page.evaluate(() => {
            let listener;
            window.chrome = {
                storage: { sync: { get: (keys, fn) => fn({ dme_enabled: true, dme_theme: 'purple' }) }, onChanged: { addListener: fn => listener = fn } },
                runtime: { onMessage: { addListener: fn => window.dmeStatus = () => {
                    let result;
                    fn({ action: 'getStatus' }, {}, value => result = value.status);
                    return result;
                } } }
            };
            window.changeSettings = value => listener(Object.fromEntries(Object.entries(value).map(([key,newValue]) => [key,{newValue}])), 'sync');
        });
        await page.addStyleTag({ content: fs.readFileSync('styles.css','utf8') });
        for (const file of ['settings.js','content.js','adaptive.js']) await page.addScriptTag({ content:fs.readFileSync(file,'utf8') });
        assert.equal(await page.locator('html').getAttribute('data-dme-scope'), null);
        assert.deepEqual(await page.locator('#island').evaluate(e => ({bg:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color})), original);
        await page.evaluate(() => window.changeSettings({ dme_theme:'blue' }));
        assert.equal(await page.locator('html').getAttribute('data-dme-scope'), null);
        await page.evaluate(() => window.changeSettings({ dme_sites:{'':'force'} }));
        await page.waitForFunction(() => document.getElementById('island').hasAttribute('data-dme-adaptive-bg'));
        assert.equal(await page.locator('#island').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(15, 25, 42)');
        await page.evaluate(() => window.changeSettings({ dme_sites:{} }));
        assert.equal(await page.locator('html').getAttribute('data-dme-scope'), null);
        assert.deepEqual(await page.locator('#island').evaluate(e => ({bg:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color})), original);
        await page.addStyleTag({ content: 'html,body{background:#121212} #app.light{background:white;color:black} dialog::backdrop{background:white}' });
        await page.locator('#app').evaluate(node => node.classList.add('light'));
        await page.waitForFunction(() => window.dmeStatus() === 'active');
        await page.locator('#app').evaluate(node => {
            const replacement = node.cloneNode(true);
            replacement.classList.remove('light');
            node.replaceWith(replacement);
        });
        await page.waitForFunction(() => window.dmeStatus() === 'native');
        await page.evaluate(() => {
            const dialog = document.createElement('dialog');
            dialog.style.cssText = 'width:90vw;height:90vh;background:white';
            document.body.append(dialog);
            dialog.showModal();
        });
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => window.dmeStatus()), 'native');
        await page.locator('dialog').evaluate(node => node.remove());
        await page.locator('#app').evaluate(node => node.classList.add('light'));
        await page.waitForFunction(() => window.dmeStatus() === 'active');
        console.log('Native dark theme passed: inner SPA detection, untouched light panels and controls, theme changes, explicit force, restoration to automatic.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error);process.exitCode=1; });
