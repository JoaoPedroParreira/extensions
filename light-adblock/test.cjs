const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
require('./shared.js');
require('./sites.js');
const api = globalThis.LightAdblock;
assert.equal(api.normalizeDomain('https://www.Example.com/article'), 'example.com');
assert.equal(api.normalizeDomain('EXAMPLE.com/'), 'example.com');
assert.equal(api.normalizeDomain('https://ação.pt'), 'xn--ao-siap.pt');
for (const input of ['x', '-bad.com', 'bad..com', 'https://user@example.com', 'https://example.com:8080', '*.example.com', 'javascript:alert(1)', 'a b.com']) assert.throws(() => api.normalizeDomain(input), input);
assert.deepEqual(api.domains(['www.example.com', 'example.com']), ['example.com']);
assert.equal(api.allowed('news.example.com', ['example.com']), true);
assert.equal(api.allowed('fakeexample.com', ['example.com']), false);
assert.equal(api.allowed('example.com.evil.net', ['example.com']), false);
assert.equal(api.settings({ stealthMode: false }).stealthMode, false);
assert.deepEqual(api.rules(api.settings({ enabled: false, customBlocklist: ['example.com'] })), []);
const rules = api.rules(api.settings({ customBlocklist: ['ads.example.com'], allowlist: ['example.com'] }));
assert.equal(new Set(rules.map(r => r.id)).size, rules.length);
assert.equal(rules[1].action.type, 'allowAllRequests');
assert.ok(rules[1].priority > rules[0].priority);
assert.deepEqual(rules[2].condition.initiatorDomains, ['example.com']);
const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8').replace(/^\uFEFF/, ''));
for (const file of [manifest.background.service_worker, manifest.options_page, manifest.action.default_popup, ...manifest.content_scripts.flatMap(s => s.js), ...manifest.declarative_net_request.rule_resources.map(r => r.path)]) assert.ok(fs.existsSync(file), file);
const staticRules = JSON.parse(fs.readFileSync('rules.json', 'utf8').replace(/^\uFEFF/, ''));
assert.equal(new Set(staticRules.map(r => r.id)).size, staticRules.length);
(async () => {
  let stored = api.settings();
  let dynamic = [];
  let enabledRules;
  let staticEnabled = false;
  let staticFailure = false;
  let writes = 0;
  let storedError;
  let listener;
  let changed;
  let active = 0;
  let maxActive = 0;
  let fail = false;
  const context = {
    LightAdblock: api, console,
    chrome: {
      storage: {
        sync: { get: async () => stored },
        local: { remove: async () => { storedError = undefined; }, set: async value => { storedError = value.ruleError; } },
        onChanged: { addListener(fn) { changed = fn; } }
      },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
      declarativeNetRequest: {
        getDynamicRules: async () => dynamic,
        updateDynamicRules: async ({ addRules }) => {
          writes++;
          active++; maxActive = Math.max(maxActive, active);
          await new Promise(resolve => setTimeout(resolve, 5)); active--;
          if (fail) throw new Error('quota failure');
          dynamic = addRules;
        },
        getEnabledRulesets: async () => staticEnabled ? ['static_rules'] : [],
        updateEnabledRulesets: async value => {
          if (staticFailure) throw new Error('ruleset failure');
          enabledRules = value;
          staticEnabled = value.enableRulesetIds.length > 0;
        }
      },
      runtime: { id: 'test', onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onMessage: { addListener(fn) { listener = fn; } } }
    }
  };
  vm.runInNewContext(fs.readFileSync('background.js', 'utf8').replace("import './shared.js';", ''), context);
  const sync = () => new Promise(resolve => listener({ type: 'SYNC_RULES' }, { id: 'test' }, resolve));
  stored = api.settings({ customBlocklist: ['first.example.com'] });
  changed({ customBlocklist: {} }, 'sync');
  await Promise.all([sync(), sync(), sync()]);
  assert.equal(maxActive, 1, 'Rule writes must be serialized');
  assert.equal(writes, 1, 'The storage event and explicit request reconcile the same rules only once');
  stored = api.settings({ enabled: false });
  assert.equal((await sync()).ok, true);
  assert.equal(dynamic.length, 0);
  assert.equal(enabledRules.disableRulesetIds[0], 'static_rules');
  stored = api.settings({ customBlocklist: ['next.example.com'] });
  fail = true;
  const failure = await sync();
  assert.equal(failure.ok, false);
  assert.equal(failure.error, 'quota failure');
  fail = false;
  staticFailure = true;
  const partial = await sync();
  assert.equal(partial.ok, false);
  assert.match(storedError, /lista de base diverge/);
  assert.equal(dynamic[0].condition.urlFilter, '||next.example.com^');
  const beforeRetry = writes;
  staticFailure = false;
  assert.equal((await sync()).ok, true, 'Queue recovers after failed update');
  assert.equal(writes, beforeRetry, 'Retry only reconciles the static rules');
  assert.equal(storedError, undefined);
  stored = { ...api.defaults, allowlist: ['valid.example.com', '*.invalid.com'] };
  assert.equal((await sync()).ok, false);
  assert.match(storedError, /\*\.invalid\.com/);
  assert.ok(dynamic.some(rule => rule.condition.urlFilter === '||valid.example.com^'));
  console.log('PASS: domain validation, exceptions, manifest, rules, serialized updates, disable and error recovery.');
})().catch(error => { console.error(error); process.exitCode = 1; });


// Exercise the content controller with a minimal browser environment.
async function testContent() {
  let setting = api.settings();
  let observed = 0;
  let disconnected = 0;
  let change;
  let attached = false;
  const style = { textContent: '', remove() { attached = false; } };
  const element = { appendChild() { attached = true; }, classList: { remove() {} } };
  const context = {
    LightAdblock: api, LightAdblockSites: globalThis.LightAdblockSites, console, setTimeout, clearTimeout,
    location: { hostname: 'youtube.com' },
    MutationObserver: class { observe() { observed++; } disconnect() { disconnected++; } },
    document: { hidden: false, documentElement: element, body: element, createElement: () => style, querySelector: () => null, addEventListener() {} },
    window: { addEventListener() {} },
    chrome: { storage: { sync: { get: async () => setting }, onChanged: { addListener(fn) { change = fn; } } } }
  };
  await vm.runInNewContext(fs.readFileSync('content.js', 'utf8'), context);
  assert.ok(attached);
  assert.ok(style.textContent.includes('ytd-display-ad-renderer'));
  assert.ok(!style.textContent.includes('ytp-ad-skip-button-container'), 'Skip button must remain visible');
  setting = api.settings({ allowlist: ['youtube.com'] });
  change({}, 'sync');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(attached, false, 'Exception removes cosmetic styles');
  assert.equal(style.textContent, '');
  assert.ok(disconnected > 0);
  const before = observed;
  setting = api.settings({ enabled: false });
  change({}, 'sync');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(observed, before, 'Disabled protection starts no observer');
  console.log('PASS: content styling, visible skip controls, live exceptions and disabled observer.');
}
testContent().catch(error => { console.error(error); process.exitCode = 1; });


const sites = globalThis.LightAdblockSites;
assert.ok(sites.profile('observador.pt').ads.includes('#toaster-50000'));
assert.ok(sites.profile('www.publico.pt').overlays.includes('#piano--paywall-bottom'));
assert.equal(sites.profile('fakepublico.pt').article, '');
assert.equal(sites.profile('publico.pt.evil.net').article, '');
assert.equal(sites.articleText({ '@type': 'NewsArticle', articleBody: 'embedded', url: 'https://example.com/story' }, 'https://example.com/story'), 'embedded');
assert.equal(sites.articleText({ '@type': 'NewsArticle', articleBody: 'other', url: 'https://example.com/other' }, 'https://example.com/story'), '');
assert.equal(sites.articleText({ '@graph': [{ '@type': 'NewsArticle', articleBody: 'embedded' }] }), 'embedded');
assert.equal(sites.articleText({ '@type': 'NewsArticle' }), '');
const preview = 'A newspaper preview. '.repeat(10).trim();
const rest = 'A continuation that was sent in page data. '.repeat(10).trim();
assert.equal(sites.remainder(`${preview}\n${rest}`, preview), rest);
assert.equal(sites.remainder(rest, preview), '');
assert.equal(sites.remainder(preview, preview), '');
console.log('PASS: site boundaries, Observador campaign, Público overlay and conservative embedded article recovery.');

async function testReadingController() {
  const preview = 'This is the locally generated preview used for a test. '.repeat(4).trim();
  const continuation = '<script>must remain plain text</script> '.repeat(10).trim();
  const article = {
    attributes: {}, children: [],
    querySelectorAll: () => [{ textContent: preview }],
    querySelector: () => null,
    insertBefore(node) { this.children.push(node); },
    setAttribute(key, value) { this.attributes[key] = value; },
    removeAttribute(key) { delete this.attributes[key]; }
  };
  let settings = api.settings();
  let pending;
  let storageChanged;
  const listeners = {};
  const location = { hostname: 'www.publico.pt', href: 'https://www.publico.pt/test' };
  const created = [];
  function create(tag) {
    const node = { tag, children: [], textContent: '', attributes: {}, removed: false,
      setAttribute(key,value) { this.attributes[key] = value; },
      appendChild(child) { this.children.push(child); },
      remove() { this.removed = true; }
    };
    created.push(node);
    return node;
  }
  const page = {
    hidden: false,
    documentElement: { appendChild() {}, classList: { remove() { assert.fail('Page-owned classes must survive'); } } },
    body: { classList: { remove() { assert.fail('Page-owned classes must survive'); } } },
    createElement: create,
    querySelector: selector => selector === '#story-body' ? article : selector.includes('.tp-modal') ? {} : null,
    querySelectorAll: () => [{ textContent: JSON.stringify({ '@type':'NewsArticle', articleBody: `${preview}\n${continuation}` }) }],
    addEventListener() {}
  };
  const context = {
    LightAdblock: api, LightAdblockSites: sites, console,
    location,
    setTimeout(fn) { pending = fn; return 1; }, clearTimeout() { pending = undefined; },
    MutationObserver: class { observe() {} disconnect() {} },
    document: page, window: { addEventListener(type, listener) { listeners[type] = listener; } },
    chrome: { storage: { sync: { get: async () => settings }, onChanged: { addListener(fn) { storageChanged = fn; } } } }
  };
  await vm.runInNewContext(fs.readFileSync('content.js','utf8'),context);
  pending();
  assert.equal(article.children.length, 1);
  assert.equal(article.children[0].children[0].textContent, continuation, 'Treat HTML-like article data as text');
  assert.ok(Object.hasOwn(article.attributes, 'data-light-restored'));
  location.href = 'https://www.publico.pt/next';
  listeners.popstate();
  pending();
  assert.equal(article.children[0].removed, true, 'Navigation removes previous enhancements');
  location.href = 'https://www.publico.pt/test';
  listeners.popstate();
  pending();
  assert.equal(article.children.length, 1, 'Back navigation does not duplicate inserted text');
  settings = api.settings({ paywallBypass: false });
  storageChanged({}, 'sync');
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!Object.hasOwn(article.attributes, 'data-light-restored'));
  assert.equal(created[0].textContent.includes('max-height: none'), false, 'Disabling Paperblock removes reading styles');
  // Publico-like page that only sends a preview: do not invent a continuation.
  page.querySelectorAll = () => [{ textContent: '{"@type":"NewsArticle"}' }];
  settings = api.settings();
  storageChanged({}, 'sync');
  await new Promise(resolve => setImmediate(resolve));
  pending();
  assert.equal(article.children.length, 1);
  console.log('PASS: embedded text insertion, no HTML execution, reversible reading mode and missing article body.');
}
testReadingController().catch(error => { console.error(error); process.exitCode = 1; });
