const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function page(saved = {}, bodyColor = 'rgb(255, 255, 255)', htmlColor = 'rgba(0, 0, 0, 0)', sheets = false) {
    let changes, message;
    const attrs = {};
    const root = { color: htmlColor, removeAttribute: key => delete attrs[key], setAttribute: (key, value) => attrs[key] = value };
    const body = { color: bodyColor };
    const gridAttrs = {};
    const grid = { removeAttribute: key => delete gridAttrs[key], setAttribute: (key, value) => gridAttrs[key] = value };
    let style;
    root.appendChild = element => style = element;
    const context = {
        document: { documentElement: root, body, readyState: 'complete', createElement: () => ({}), querySelector: () => sheets ? grid : null },
        location: { hostname: sheets ? 'docs.google.com' : 'example.com', pathname: sheets ? '/spreadsheets/d/test/edit' : '/' },
        getComputedStyle: element => ({ backgroundColor: element.color }),
        chrome: {
            storage: { sync: { get: (keys, callback) => callback(saved) }, onChanged: { addListener: fn => changes = fn } },
            runtime: { onMessage: { addListener: fn => message = fn } }
        },
        MutationObserver: class { observe() {} disconnect() {} },
        window: { addEventListener() {}, matchMedia: () => ({ addEventListener() {} }) },
        setTimeout: (fn, delay) => delay === 15000 ? 0 : setTimeout(fn, delay), clearTimeout
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync('settings.js', 'utf8'), context);
    vm.runInContext(fs.readFileSync('content.js', 'utf8'), context);
    return {
        attrs, body, gridAttrs, style,
        change(values, area = 'sync') { changes(Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { newValue: value }])), area); },
        status() { let result; message({ action: 'getStatus' }, {}, value => result = value); return result.status; }
    };
}
test('bright page activates and theme changes remain active', () => {
    const p = page();
    assert.equal(p.attrs['data-dme-theme'], 'default');
    for (const theme of ['purple', 'blue', 'warm', 'yellow', 'default']) {
        p.change({ dme_theme: theme });
        assert.equal(p.attrs['data-dme-theme'], theme);
    }
});
test('disabled setting survives theme changes and can be enabled again', () => {
    const p = page();
    p.change({ dme_enabled: false });
    p.change({ dme_theme: 'yellow' });
    assert.equal(p.attrs['data-dme-theme'], undefined);
    assert.equal(p.status(), 'disabled');
    p.change({ dme_enabled: true });
    assert.equal(p.attrs['data-dme-theme'], 'yellow');
});
test('native dark pages are preserved; transparent backgrounds are composited', () => {
    assert.equal(page({}, 'rgb(20, 20, 20)').status(), 'native');
    assert.equal(page({}, 'rgba(0, 0, 0, 0)', 'rgb(25, 25, 25)').status(), 'native');
    assert.equal(page({}, 'rgba(0, 0, 0, 0)').status(), 'active');
    assert.equal(page({}, 'rgba(0, 0, 0, 0.1)').status(), 'active');
});
test('site exceptions, forced mode, and global off have correct priority', () => {
    const p = page({}, 'rgb(20, 20, 20)');
    p.change({ dme_sites: { 'example.com': 'force' } });
    assert.equal(p.status(), 'active');
    p.change({ dme_sites: { 'example.com': 'off' } });
    assert.equal(p.status(), 'excluded');
    assert.equal(p.attrs['data-dme-theme'], undefined);
    p.change({ dme_sites: { 'example.com': 'force' }, dme_enabled: false });
    assert.equal(p.status(), 'disabled');
});
test('unrelated storage and invalid theme cannot activate invalid styles', () => {
    const p = page();
    p.change({ dme_enabled: false }, 'local');
    assert.equal(p.status(), 'active');
    p.change({ dme_theme: 'invalid' });
    assert.equal(p.attrs['data-dme-theme'], 'default');
});
test('installation preserves saved preferences and supplies only missing defaults', () => {
    let installed, written;
    vm.runInNewContext(fs.readFileSync('background.js', 'utf8'), {
        chrome: {
            runtime: { onInstalled: { addListener: fn => installed = fn } },
            storage: { sync: { get: (keys, fn) => fn({ dme_enabled: false, dme_theme: 'blue' }), set: value => written = value } }
        }
    });
    installed();
    assert.deepEqual(JSON.parse(JSON.stringify(written)), { dme_sites: {} });
});
test('manifest references valid assets with reduced permissions', () => {
    const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8').replace(/^\uFEFF/, ''));
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.permissions, ['activeTab', 'storage']);
    for (const file of [manifest.action.default_popup, manifest.background.service_worker, ...manifest.content_scripts[0].js, ...manifest.content_scripts[0].css]) assert.ok(fs.existsSync(file));
});

test('explicit force converts Sheets even when page chrome is dark', () => {
    const p = page({ dme_theme: 'black', dme_sites: { 'docs.google.com': 'force' } }, 'rgb(10, 10, 10)', 'rgb(10, 10, 10)', true);
    assert.equal(p.status(), 'sheets');
    assert.equal(p.attrs['data-dme-scope'], 'sheets');
    assert.equal(p.gridAttrs['data-dme-surface'], '');
    assert.match(p.style.textContent, /grayscale\(1\)/);
    p.change({ dme_enabled: false });
    assert.equal(p.gridAttrs['data-dme-surface'], undefined);
    assert.equal(p.attrs['data-dme-scope'], undefined);
});
test('Sheets conversion can be disabled independently and exceptions win', () => {
    const p = page({ dme_custom: { sheets: false } }, 'rgb(10, 10, 10)', 'rgb(10, 10, 10)', true);
    assert.equal(p.status(), 'editor-original');
    p.change({ dme_custom: { sheets: true }, dme_sites: { 'docs.google.com': 'off' } });
    assert.equal(p.status(), 'excluded');
    assert.equal(p.gridAttrs['data-dme-surface'], undefined);
});
test('custom settings clamp numeric values and media switch changes scope', () => {
    const p = page({ dme_custom: { brightness: 500, contrast: -100, saturation: 'invalid', preserveMedia: false } });
    assert.match(p.style.textContent, /brightness\(1.2\) contrast\(0.8\) saturate\(1\)/);
    assert.equal(p.attrs['data-dme-media'], undefined);
    p.change({ dme_custom: { preserveMedia: true } });
    assert.equal(p.attrs['data-dme-media'], 'preserve');
});

test('native theme is actually untouched, including after changing extension settings', () => {
    const p = page({}, 'rgb(20, 20, 20)');
    assert.equal(p.attrs['data-dme-theme'], undefined);
    assert.equal(p.attrs['data-dme-scope'], undefined);
    p.change({ dme_theme: 'purple', dme_custom: { contrast: 140 } });
    assert.equal(p.attrs['data-dme-theme'], undefined);
    assert.equal(p.attrs['data-dme-scope'], undefined);
    assert.equal(p.status(), 'native');
    p.body.color = 'rgb(250, 250, 250)';
    p.change({ dme_theme: 'black' });
    assert.equal(p.status(), 'active');
    p.body.color = 'rgb(20, 20, 20)';
    p.change({ dme_theme: 'blue' });
    assert.equal(p.attrs['data-dme-scope'], undefined);
});
