(function (root) {
  const defaults = { enabled: true, cosmeticFiltering: true, youtubeBlocking: true, paywallBypass: true, stealthMode: true, customBlocklist: [], allowlist: [] };
  function normalizeDomain(value) {
    const text = String(value).trim();
    if (!text || /[\s*?#@]/.test(text)) throw new Error(`Domínio inválido: ${text}`);
    const url = new URL(text.includes('://') ? text : `https://${text}`);
    if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password) throw new Error(`Domínio inválido: ${text}`);
    const domain = url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
    if (domain.length > 253 || !domain.includes('.') || !domain.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) throw new Error(`Domínio inválido: ${text}`);
    return domain;
  }
  function domains(values) { return [...new Set(values.map(normalizeDomain))]; }
  function settings(value = {}, reportInvalid) {
    const result = { ...defaults };
    for (const key of Object.keys(defaults)) {
      if (Array.isArray(defaults[key])) {
        const entries = Array.isArray(value[key]) ? value[key] : [];
        if (!reportInvalid) result[key] = domains(entries);
        else {
          const valid = new Set();
          for (const entry of entries) {
            try { valid.add(normalizeDomain(entry)); }
            catch { reportInvalid(key, entry); }
          }
          result[key] = [...valid];
        }
      }
      else result[key] = typeof value[key] === 'boolean' ? value[key] : defaults[key];
    }
    return result;
  }
  function allowed(host, list) { return list.some(domain => host === domain || host.endsWith(`.${domain}`)); }
  function rules(value) {
    if (!value.enabled) return [];
    let id = 1000;
    return [
      ...value.customBlocklist.map(domain => ({ id: id++, priority: 1, action: { type: 'block' }, condition: { urlFilter: `||${domain}^` } })),
      ...value.allowlist.flatMap(domain => [
        { id: id++, priority: 100, action: { type: 'allowAllRequests' }, condition: { urlFilter: `||${domain}^`, resourceTypes: ['main_frame', 'sub_frame'] } },
        { id: id++, priority: 100, action: { type: 'allow' }, condition: { initiatorDomains: [domain] } }
      ])
    ];
  }
  root.LightAdblock = { defaults, normalizeDomain, domains, settings, allowed, rules };
})(globalThis);
