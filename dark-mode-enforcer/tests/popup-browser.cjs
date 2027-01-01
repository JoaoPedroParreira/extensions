const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 380, height: 680 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.setContent(fs.readFileSync('popup.html', 'utf8').replace(/<link[^>]+>|<script[^>]+><\/script>/g, ''));
        await page.addStyleTag({ content: fs.readFileSync('popup.css', 'utf8') });
        await page.evaluate(() => {
            let listener;
            const saved = { dme_enabled: true, dme_theme: 'black', dme_custom: { preserveMedia: false } };
            window.chrome = {
                storage: {
                    sync: {
                        get: async () => saved,
                        set: async values => {
                            Object.assign(saved, values);
                            listener?.(Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }])), 'sync');
                        }
                    },
                    onChanged: { addListener: fn => listener = fn }
                },
                tabs: { query: async () => [{ id: 1, url: 'https://docs.google.com/spreadsheets/d/test/edit' }], sendMessage: async () => ({ status: 'sheets' }) }
            };
            window.testSaved = saved;
        });
        await page.addScriptTag({ content: fs.readFileSync('settings.js', 'utf8') });
        await page.addScriptTag({ content: fs.readFileSync('popup.js', 'utf8') });
        await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
        await page.locator('summary').click();
        await page.locator('#brightness').fill('80');
        await page.locator('#brightness').dispatchEvent('change');
        await page.waitForFunction(() => window.testSaved.dme_custom?.brightness === 80);
        assert.equal(await page.locator('#brightnessValue').textContent(), '80%');
        assert.equal(await page.evaluate(() => window.testSaved.dme_custom.preserveMedia), false);
        assert.equal(await page.locator('#preview').evaluate(node => getComputedStyle(node).backgroundColor),
            await page.evaluate(() => 'rgb(' + DME.color(DME.palette('black', window.testSaved.dme_custom)[0]).slice(0, 3).join(', ') + ')'));
        await page.locator('#resetCustom').click();
        await page.waitForFunction(() => window.testSaved.dme_custom.brightness === 100);
        await page.locator('#themeSelect').selectOption('yellow');
        await page.waitForFunction(() => window.testSaved.dme_theme === 'yellow');
        await page.locator('#themeSelect').selectOption('black');
        await page.screenshot({ path: 'tests/popup-preview.png', fullPage: true });
        assert.deepEqual(errors, []);
        console.log('Popup browser checks passed: slider, reset, theme selection, no JavaScript errors.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

