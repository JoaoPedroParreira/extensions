document.addEventListener('DOMContentLoaded', async () => {
    const toggle = document.getElementById('toggleSwitch'), theme = document.getElementById('themeSelect');
    const site = document.getElementById('siteSelect'), status = document.getElementById('statusText');
    const siteName = document.getElementById('siteName'), preview = document.getElementById('preview');
    let host, tabId, settings = {}, supported = false;
    const ranges = ['brightness', 'contrast', 'saturation'];
    const checks = ['sheets', 'docs'];
    const controls = Object.fromEntries([...ranges, ...checks].map(key => [key, document.getElementById(key)]));
    function renderCustom() {
        const custom = DME.normalize(settings.dme_custom);
        for (const key of ranges) {
            controls[key].value = custom[key];
            controls[key].disabled = !toggle.checked;
            document.getElementById(key + 'Value').value = custom[key] + '%';
        }
        for (const key of checks) {
            controls[key].checked = custom[key];
            controls[key].disabled = !toggle.checked;
        }
        updatePreview(custom);
    }
    function readCustom() {
        return DME.normalize(Object.fromEntries([
            ...Object.entries(settings.dme_custom || {}),
            ...ranges.map(key => [key, Number(controls[key].value)]),
            ...checks.map(key => [key, controls[key].checked])
        ]));
    }
    function updatePreview(custom) {
        const [surface, field, border] = DME.palette(theme.value, custom);
        const readable = (color, background) => 'rgb(' + DME.readable(DME.color(color), DME.color(background)).join(',') + ')';
        for (const [key, value] of Object.entries({
            surface, field, border, ink: readable('#e8e8ee', surface), link: readable('#8ab4f8', surface),
            'field-ink': readable('#e8e8ee', field)
        })) preview.style.setProperty('--' + key, value);
    }
    for (const key of ranges) {
        controls[key].addEventListener('input', () => {
            document.getElementById(key + 'Value').value = controls[key].value + '%';
            updatePreview(readCustom());
        });
        // Persist at the end of a drag, avoiding sync writes for every pixel.
        controls[key].addEventListener('change', () => save({ dme_custom: readCustom() }));
    }
    for (const key of checks) controls[key].addEventListener('change', () => save({ dme_custom: readCustom() }));
    document.getElementById('resetCustom').addEventListener('click', () => save({ dme_custom: { ...DME.defaults } }));
    const labels = { document: 'Google Docs: tratamento separado das páginas.', sheets: 'Modo escuro aplicado à folha do Sheets.', active: 'Modo escuro aplicado.', native: 'Tema escuro do site detetado. Aspeto original mantido.', excluded: 'Este site mantém o aspeto original.', disabled: 'Modo escuro desativado.', loading: 'A preparar a página…' };
    labels['editor-original'] = 'Tratamento deste editor desativado.';
    let refreshId = 0, pendingSaves = 0, writes = Promise.resolve();
    async function refresh() {
        const id = ++refreshId;
        toggle.checked = settings.dme_enabled !== false;
        theme.value = settings.dme_theme || 'default';
        preview.dataset.theme = theme.value;
        renderCustom();
        site.value = (settings.dme_sites || {})[host] || 'auto';
        theme.disabled = !toggle.checked;
        site.disabled = !supported;
        if (!supported) { status.textContent = 'Esta página não permite extensões.'; return; }
        try {
            const response = await chrome.tabs.sendMessage(tabId, { action: 'getStatus' });
            if (id === refreshId) status.textContent = labels[response.status] || labels.loading;
        } catch { if (id === refreshId) status.textContent = 'Recarrega o separador para aplicar a extensão.'; }
    }
    async function save(values) {
        pendingSaves++;
        const write = writes.then(() => chrome.storage.sync.set(values));
        writes = write.catch(() => {});
        try {
            await write;
            Object.assign(settings, values);
            if (pendingSaves === 1) await refresh();
        } catch {
            if (pendingSaves === 1) {
                await refresh();
                status.textContent = 'Não foi possível guardar. Tenta novamente.';
            }
        } finally { pendingSaves--; }
    }
    try {
        settings = await chrome.storage.sync.get(DME.keys);
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        tabId = tab?.id;
        if (tab?.url) {
            const url = new URL(tab.url);
            supported = ['http:', 'https:'].includes(url.protocol);
            host = url.hostname;
        }
        siteName.textContent = supported ? host : 'Página do navegador ou protegida';
        toggle.disabled = false;
        await refresh();
    } catch { status.textContent = 'Não foi possível carregar as preferências.'; }
    toggle.addEventListener('change', () => save({ dme_enabled: toggle.checked }));
    theme.addEventListener('change', () => save({ dme_theme: theme.value }));
    site.addEventListener('change', async () => {
        try {
            const latest = await chrome.storage.sync.get('dme_sites');
            const sites = { ...latest.dme_sites };
            if (site.value === 'auto') delete sites[host];
            else sites[host] = site.value;
            await save({ dme_sites: sites });
        } catch { status.textContent = 'Não foi possível guardar a preferência do site.'; }
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'sync' || !DME.keys.some(key => changes[key])) return;
        for (const key of DME.keys) if (changes[key]) settings[key] = changes[key].newValue;
        if (!pendingSaves) refresh();
    });
    chrome.runtime?.onMessage?.addListener((message, sender) => {
        if (message.action === 'dme-status-changed' && sender.tab?.id === tabId) refresh();
    });
});






