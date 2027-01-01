import './shared.js';
const { defaults, settings, rules } = globalThis.LightAdblock;
let queue = Promise.resolve();
function synchronize() {
  const task = queue.catch(() => {}).then(async () => {
    const value = settings(await chrome.storage.sync.get(defaults));
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map(rule => rule.id), addRules: rules(value) });
    await chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: value.enabled ? ['static_rules'] : [], disableRulesetIds: value.enabled ? [] : ['static_rules'] });
    await chrome.action.setBadgeText({ text: value.enabled ? '' : 'OFF' });
    await chrome.action.setBadgeBackgroundColor({ color: '#64748b' });
    await chrome.storage.local.remove('ruleError');
  });
  queue = task;
  task.catch(error => chrome.storage.local.set({ ruleError: error.message }));
  return task;
}
chrome.runtime.onInstalled.addListener(() => synchronize().catch(console.error));
chrome.runtime.onStartup.addListener(() => synchronize().catch(console.error));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && ['enabled', 'customBlocklist', 'allowlist'].some(key => changes[key])) synchronize().catch(console.error);
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message?.type !== 'SYNC_RULES') return false;
  synchronize().then(() => respond({ ok: true }), error => respond({ ok: false, error: error.message }));
  return true;
});
