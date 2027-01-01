const api = globalThis.LightAdblock;
const form = document.getElementById('settings');
const status = document.getElementById('status');
const flags = Object.keys(api.defaults).filter(key => typeof api.defaults[key] === 'boolean');
function show(message, error = false) { status.textContent = message; status.dataset.error = String(error); }
function fill(value) {
  flags.forEach(key => { document.getElementById(key).checked = value[key]; });
  document.getElementById('blocklist').value = value.customBlocklist.join('\n');
  document.getElementById('allowlist').value = value.allowlist.join('\n');
}
async function persist(value) {
  form.querySelectorAll('button').forEach(button => { button.disabled = true; });
  try {
    // Check per-item sync quota before writing; large lists must not silently fail.
    for (const key of ['customBlocklist', 'allowlist']) {
      if (new TextEncoder().encode(key + JSON.stringify(value[key])).length > 8000) throw new Error('Lista demasiado longa para sincronizar. Reduz o número de domínios.');
    }
    await chrome.storage.sync.set(value);
    const response = await chrome.runtime.sendMessage({ type: 'SYNC_RULES' });
    if (!response?.ok) throw new Error(response?.error || 'Não foi possível aplicar as regras.');
    fill(value);
    show('Alterações guardadas. Recarrega os separadores para aplicar as exceções de rede.');
  } catch (error) { show(error.message, true); }
  finally { form.querySelectorAll('button').forEach(button => { button.disabled = false; }); }
}
form.addEventListener('submit', event => {
  event.preventDefault();
  try {
    const value = Object.fromEntries(flags.map(key => [key, document.getElementById(key).checked]));
    value.customBlocklist = document.getElementById('blocklist').value.split('\n').map(line => line.trim()).filter(Boolean);
    value.allowlist = document.getElementById('allowlist').value.split('\n').map(line => line.trim()).filter(Boolean);
    persist(api.settings(value));
  } catch (error) { show(error.message, true); }
});
document.getElementById('reset').addEventListener('click', () => {
  if (window.confirm('Repor as opções e apagar as listas personalizadas?')) persist(api.settings());
});
form.addEventListener('input', () => show('Tens alterações por guardar.'));
(async () => {
  const stored = await chrome.storage.sync.get(api.defaults);
  const errors = [];
  fill(api.settings(stored, (key, entry) => errors.push(`«${String(entry).slice(0, 100)}»`)));
  if (errors.length) {
    for (const [id, key] of [['blocklist', 'customBlocklist'], ['allowlist', 'allowlist']]) {
      if (Array.isArray(stored[key])) document.getElementById(id).value = stored[key].join('\n');
    }
    show(`Corrige estas entradas: ${errors.join(', ')}.`, true);
    return;
  }
  const { ruleError } = await chrome.storage.local.get('ruleError');
  if (ruleError) show(ruleError, true);
})().catch(error => show(error.message, true));
