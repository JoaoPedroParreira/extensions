(function (root) {
  function profile(host) {
    const match = domain => host === domain || host.endsWith(`.${domain}`);
    if (match('observador.pt')) return {
      ads: '#toaster-50000, toaster-50000, #obs-header, [id^="div-gpt-ad"]',
      overlays: 'div[class^="paywall-"], .premium-overlay, .article-locked-overlay',
      article: '.article-body, .entry-content',
      reading: '.article-body, .entry-content',
      extra: '.article-body, .entry-content { filter: none !important; opacity: 1 !important; }'
    };
    if (match('publico.pt')) return {
      ads: '[id^="div-gpt-ad"], .ad-container',
      overlays: '#piano--paywall-bottom, .paywall-overlay',
      article: '#story-body',
      reading: '#story-body',
      extra: '#story-body { filter: none !important; opacity: 1 !important; max-height: none !important; overflow: visible !important; } #story-body::after { display: none !important; } #story-body[data-light-restored] #paywall-disclaimer { display: none !important; }'
    };
    return { ads: '', overlays: '', article: '', reading: '', extra: '' };
  }
  function articleText(json, pageUrl) {
    const bodies = [];
    function visit(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(visit); return; }
      const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
      const url = typeof node.url === 'string' ? node.url : node.mainEntityOfPage?.['@id'];
      const samePage = !url || !pageUrl || url.split('#')[0] === pageUrl.split('#')[0];
      if (samePage && types.some(type => ['Article', 'NewsArticle', 'ReportageNewsArticle'].includes(type)) && typeof node.articleBody === 'string') bodies.push(node.articleBody);
      if (node['@graph']) visit(node['@graph']);
      if (node.mainEntity) visit(node.mainEntity);
    }
    visit(json);
    return bodies.sort((a,b) => b.length - a.length)[0] || '';
  }
  function remainder(full, preview) {
    const normalize = text => text.replace(/\s+/g, ' ').trim();
    const body = normalize(full);
    const start = normalize(preview);
    // Never replace an article with unrelated text or repeat its preview.
    if (start.length < 100 || !body.startsWith(start) || body.length < start.length + 200) return '';
    return body.slice(start.length).trim();
  }
  root.LightAdblockSites = { profile, articleText, remainder };
})(globalThis);

