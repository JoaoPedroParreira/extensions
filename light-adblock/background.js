import './shared.js';
const { defaults, settings, rules } = globalThis.LightAdblock;
let queue = Promise.resolve();
const ruleset = 'static_rules';
function ruleKey(rule) {
  const { urlFilter, resourceTypes, initiatorDomains } = rule.condition;
  return JSON.stringify([rule.priority, rule.action.type, urlFilter, resourceTypes?.slice().sort(), initiatorDomains?.slice().sort()]);
}
function synchronize() {
  const task = queue.then(async () => {
    try {
      const invalid = [];
      const stored = await chrome.storage.sync.get(defaults);
      const value = settings(stored, (key, entry) => {
        const list = key === 'allowlist' ? 'sites permitidos' : 'domínios bloqueados';
        invalid.push(`«${String(entry).slice(0, 100)}» (${list})`);
      });
      const dnr = chrome.declarativeNetRequest;
      const existing = await dnr.getDynamicRules();
      const desired = rules(value);
      const current = new Map(existing.map(rule => [rule.id, ruleKey(rule)]));
      if (existing.length !== desired.length || desired.some(rule => current.get(rule.id) !== ruleKey(rule))) {
        await dnr.updateDynamicRules({ removeRuleIds: existing.map(rule => rule.id), addRules: desired });
      }
      const enabled = (await dnr.getEnabledRulesets()).includes(ruleset);
      if (enabled !== value.enabled) {
        try {
          await dnr.updateEnabledRulesets({ enableRulesetIds: value.enabled ? [ruleset] : [], disableRulesetIds: value.enabled ? [] : [ruleset] });
        } catch (error) {
          throw new Error(`As regras dinâmicas correspondem às preferências, mas a lista de base diverge. Tenta aplicar novamente. ${error.message}`);
        }
      }
      await chrome.action.setBadgeText({ text: value.enabled ? '' : 'OFF' });
      await chrome.action.setBadgeBackgroundColor({ color: '#64748b' });
      if (invalid.length) throw new Error(`Corrige estas entradas nas Definições: ${invalid.join(', ')}. As entradas válidas foram aplicadas.`);
      await chrome.storage.local.remove('ruleError');
    } catch (error) {
      await chrome.storage.local.set({ ruleError: error.message });
      throw error;
    }
  });
  queue = task.catch(() => {});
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
