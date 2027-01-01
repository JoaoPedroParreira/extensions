(async () => {
  const api = globalThis.LightAdblock;
  const sites = globalThis.LightAdblockSites;
  const site = sites.profile(location.hostname);
  let restored;
  let restoredArticle;
  let restoredUrl;
  let restoredInDocument = false;
  let value;
  let observer;
  let timer;
  const style = document.createElement('style');
  const generic = 'ins.adsbygoogle, .ad-slot, .ad-unit, .ad-placement, iframe[id^="google_ads"], iframe[src*="doubleclick.net"], iframe[src*="googlesyndication.com"]';
  const youtube = 'ytd-display-ad-renderer, ytd-promoted-video-renderer, ytd-companion-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-action-companion-ad-renderer, ytd-video-masthead-ad-v3-renderer';
  const overlays = '.tp-modal, .tp-backdrop, .adblock-modal, .adblock-overlay, #paywall-container, .article-locked-overlay';
  const detection = '.adblock-modal, .adblock-overlay';
  const isYoutube = location.hostname === 'youtube.com' || location.hostname.endsWith('.youtube.com');
  function protectedPage() { return value.enabled && !api.allowed(location.hostname, value.allowlist); }
  function clearRestoredArticle() {
    restored?.remove();
    restoredArticle?.removeAttribute('data-light-restored');
    restored = restoredArticle = restoredUrl = undefined;
  }
  function restoreEmbeddedArticle() {
    if (!site.article || restoredInDocument || !value.paywallBypass) return;
    const article = document.querySelector(site.article);
    if (!article) return;
    const preview = [...article.querySelectorAll('p')].map(p => p.textContent).join(' ');
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const rest = sites.remainder(sites.articleText(JSON.parse(script.textContent), location.href), preview);
        if (!rest) continue;
        const extra = document.createElement('div');
        extra.setAttribute('data-light-article', '');
        const paragraph = document.createElement('p');
        paragraph.textContent = rest; // Embedded data is text, never executable HTML.
        extra.appendChild(paragraph);
        const disclaimer = article.querySelector('#paywall-disclaimer');
        article.insertBefore(extra, disclaimer?.parentNode === article ? disclaimer : null);
        restored = extra;
        restoredInDocument = true;
        article.setAttribute('data-light-restored', '');
        restoredArticle = article;
        restoredUrl = location.href;
        break;
      } catch { /* Malformed site JSON must not break the page. */ }
    }
  }
  function clean() {
    timer = undefined;
    if (!protectedPage() || document.hidden) return;
    if (restoredArticle && (restoredArticle.isConnected === false || restoredUrl !== location.href)) clearRestoredArticle();
    restoreEmbeddedArticle();
    if (isYoutube && value.youtubeBlocking) {
      const player = document.querySelector('.html5-video-player.ad-showing');
      if (!player) return;
      const skip = player.querySelector('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button');
      if (skip) skip.click();
      else {
        const video = player.querySelector('video');
        if (video && Number.isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.1) {
          try { video.currentTime = video.duration; } catch { /* Non-seekable ad. */ }
        }
      }
    }
  }
  function schedule() { if (!timer && !document.hidden) timer = setTimeout(clean, 200); }
  function configure() {
    observer?.disconnect();
    clearTimeout(timer);
    timer = undefined;
    style.textContent = '';
    if (!protectedPage() || !value.paywallBypass) {
      clearRestoredArticle();
      restoredInDocument = false;
    }
    if (!protectedPage()) { style.remove(); return; }
    const selectors = [];
    if (value.cosmeticFiltering) selectors.push(isYoutube ? '' : generic, site.ads);
    if (isYoutube && value.youtubeBlocking) selectors.push(youtube);
    if (value.paywallBypass) selectors.push(overlays, site.overlays);
    else if (value.stealthMode) selectors.push(detection);
    style.textContent = selectors.filter(Boolean).map(selector => `${selector} { display: none !important; }`).join('\n');
    if (value.paywallBypass) style.textContent += '\nhtml.tp-modal-open, body.tp-modal-open { overflow: auto !important; }';
    if (value.paywallBypass) style.textContent += site.extra;
    document.documentElement.appendChild(style);
    if (value.paywallBypass || (isYoutube && value.youtubeBlocking)) {
      observer = new MutationObserver(schedule);
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      schedule();
    }
  }
  async function load() {
    try { value = api.settings(await chrome.storage.sync.get(api.defaults), () => {}); configure(); }
    catch (error) { console.warn('[Light Adblock]', error.message); }
  }
  if (!document.documentElement) await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'sync') load(); });
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('yt-navigate-finish', schedule);
  window.addEventListener('pagehide', () => { observer?.disconnect(); clearTimeout(timer); });
  window.addEventListener('popstate', schedule);
  window.addEventListener('pageshow', event => { if (event.persisted && value) configure(); });
  await load();
})();


