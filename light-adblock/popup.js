const api = globalThis.LightAdblock;
const enabled = document.getElementById('enabled');
const toggle = document.getElementById('toggleSite');
const status = document.getElementById('status');
const retry = document.getElementById('retry');
let host;
let value;
async function loadSettings() { return api.settings(await chrome.storage.sync.get(api.defaults), () => {}); }
function render() {
  enabled.checked = value.enabled;
  toggle.disabled = !host;
  toggle.textContent = host && api.allowed(host, value.allowlist) ? 'Gerir exceção deste site' : 'Pausar neste site';
}
async function update(patch) {
  enabled.disabled = toggle.disabled = retry.disabled = true;
  try {
    if (patch) await chrome.storage.sync.set(patch);
    const result = await chrome.runtime.sendMessage({ type: 'SYNC_RULES' });
    if (!result?.ok) throw new Error(result?.error || 'Falha ao aplicar as regras.');
    value = await loadSettings();
    status.textContent = 'Guardado. Recarrega o site para aplicar todas as regras.';
    status.dataset.error = 'false';
    retry.hidden = true;
  } catch (error) {
    status.textContent = error.message;
    status.dataset.error = 'true';
    retry.hidden = false;
    try { value = await loadSettings(); } catch { /* Retain the last visible preferences. */ }
  } finally { enabled.disabled = retry.disabled = false; render(); }
}
enabled.addEventListener('change', () => update({ enabled: enabled.checked }));
retry.addEventListener('click', () => update());
toggle.addEventListener('click', async () => {
  if (api.allowed(host, value.allowlist)) return chrome.runtime.openOptionsPage();
  const { allowlist } = await chrome.storage.sync.get({ allowlist: [] });
  await update({ allowlist: [...(Array.isArray(allowlist) ? allowlist : []), host] });
});
document.getElementById('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
(async () => {
  enabled.disabled = true;
  try {
    value = await loadSettings();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && /^https?:\/\//.test(tab.url)) {
      try { host = api.normalizeDomain(new URL(tab.url).hostname); } catch { /* Unsupported local hostname. */ }
    }
    document.getElementById('site').textContent = host || 'A proteção aplica-se a páginas web.';
    const { ruleError } = await chrome.storage.local.get('ruleError');
    if (ruleError) { status.textContent = ruleError; status.dataset.error = 'true'; retry.hidden = false; }
    enabled.disabled = false;
    render();
  } catch (error) { status.textContent = error.message; status.dataset.error = 'true'; }
})();
