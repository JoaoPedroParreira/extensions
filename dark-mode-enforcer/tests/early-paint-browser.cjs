const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');

async function check(browser, early, options = {}) {
    const page = await browser.newPage();
    let release;
    const delayedScript = new Promise(resolve => { release = resolve; });
    const sources = ['settings.js', 'content.js', 'adaptive.js'].map(file => fs.readFileSync(file, 'utf8'));
    await page.route('https://fixture.test/**', async route => {
        if (route.request().url().endsWith('delayed.js')) {
            await delayedScript;
            await route.fulfill({ contentType: 'text/javascript', body: '' });
            return;
        }
        await route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><style>${fs.readFileSync('styles.css', 'utf8')}
                body { background: ${options.dark ? '#171717' : '#fff'}; margin: 0; min-height: 100vh; }</style>
                <script>
                    window.chrome = {
                        runtime: { lastError: ${JSON.stringify(options.failure ? { message: 'Unavailable' } : null)}, onMessage: { addListener() {} } },
                        storage: {
                            sync: { get: (_, callback) => callback(${JSON.stringify(options.settings || {})}) },
                            onChanged: { addListener() {} }
                        }
                    };
                </script>
                ${early ? sources.map(source => '<script>' + source + '</script>').join('') : ''}
                <script src="/delayed.js" defer></script><body><p>Initial content</p></body>`
        });
    });
    try {
        await page.goto('https://fixture.test/', { waitUntil: 'commit' });
        await page.waitForSelector('p');
        if (options.convert) await page.waitForSelector('body[data-dme-adaptive-bg]');
        return await page.evaluate(async () => {
            const light = [];
            for (let frame = 0; frame < 5; frame++) {
                await new Promise(resolve => requestAnimationFrame(resolve));
                light.push(getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)');
            }
            return {
                lightFrames: light.filter(Boolean).length,
                scope: document.documentElement.getAttribute('data-dme-scope')
            };
        });
    } finally {
        release();
        await page.close();
    }
}

(async () => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
        const late = await check(browser, false);
        const early = await check(browser, true, { convert: true });
        assert.ok(early.lightFrames < late.lightFrames);
        assert.equal(early.scope, 'adaptive');
        assert.deepEqual(await check(browser, true, { dark: true }), { lightFrames: 0, scope: null });
        for (const options of [{ settings: { dme_sites: { 'fixture.test': 'off' } } },
            { settings: { dme_enabled: false } }, { failure: true }]) {
            assert.deepEqual(await check(browser, true, options), { lightFrames: 5, scope: null });
        }
        console.log('Early paint passed with a delayed document: early conversion, native dark, exclusion, disabled, and storage failure.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
