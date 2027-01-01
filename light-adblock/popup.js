const api = globalThis.LightAdblock;
const enabled = document.getElementById('enabled');
const toggle = document.getElementById('toggleSite');
const status = document.getElementById('status');
let host;
let value;
function render() {
  enabled.checked = value.enabled;
  toggle.disabled = !host;
  toggle.textContent = host && api.allowed(host, value.allowlist) ? 'Gerir exceção deste site' : 'Pausar neste site';
}
async function update(patch) {
  enabled.disabled = toggle.disabled = true;
  try {
    await chrome.storage.sync.set(patch);
    const result = await chrome.runtime.sendMessage({ type: 'SYNC_RULES' });
    if (!result?.ok) throw new Error(result?.error || 'Falha ao aplicar as regras.');
    value = api.settings(await chrome.storage.sync.get(api.defaults));
    status.textContent = 'Guardado. Recarrega o site para aplicar todas as regras.';
    status.dataset.error = 'false';
  } catch (error) {
    status.textContent = error.message;
    status.dataset.error = 'true';
    value = api.settings(await chrome.storage.sync.get(api.defaults));
  } finally { enabled.disabled = false; render(); }
}
enabled.addEventListener('change', () => update({ enabled: enabled.checked }));
toggle.addEventListener('click', async () => {
  if (api.allowed(host, value.allowlist)) return chrome.runtime.openOptionsPage();
  const current = api.settings(await chrome.storage.sync.get(api.defaults));
  await update({ allowlist: api.domains([...current.allowlist, host]) });
});
document.getElementById('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
(async () => {
  enabled.disabled = true;
  try {
    value = api.settings(await chrome.storage.sync.get(api.defaults));
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && /^https?:\/\//.test(tab.url)) {
      try { host = api.normalizeDomain(new URL(tab.url).hostname); } catch { /* Unsupported local hostname. */ }
    }
    document.getElementById('site').textContent = host || 'A proteção aplica-se a páginas web.';
    const { ruleError } = await chrome.storage.local.get('ruleError');
    if (ruleError) { status.textContent = ruleError; status.dataset.error = 'true'; }
    enabled.disabled = false;
    render();
  } catch (error) { status.textContent = error.message; status.dataset.error = 'true'; }
})();
