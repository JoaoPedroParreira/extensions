(() => {
  if (window.__mediaDownloaderInterceptor) return;
  window.__mediaDownloaderInterceptor = true;
  const seen = new Map(), LIMIT = 2 * 1024 * 1024;
  let pageUrl = location.href, generation = 0;
  function currentGeneration() {
    if (location.href !== pageUrl) {
      pageUrl = location.href;
      generation++;
      seen.clear();
    }
    return generation;
  }
  window.navigation?.addEventListener('currententrychange', currentGeneration);
  window.addEventListener('popstate', currentGeneration);
  function publish(value, metadata = {}) {
    if (typeof value !== 'string' || value.length > 8192) return;
    try {
      const url = new URL(value, location.href);
      const ext = url.pathname.match(/\.(mp4|webm|mov|m4v|m3u8|mpd)$/i)?.[1]?.toLowerCase();
      if (!/^https?:$/.test(url.protocol) || !ext) return;
      const previous = seen.get(url.href);
      const item = { ...previous, type: 'MEDIA_DOWNLOADER_FOUND', documentUrl: pageUrl,
        url: url.href, mediaType: ext === 'm3u8' ? 'hls' : ext === 'mpd' ? 'dash' : 'video', ...metadata };
      if (JSON.stringify(seen.get(url.href)) === JSON.stringify(item)) return;
      seen.delete(url.href);
      seen.set(url.href, item);
      if (seen.size > 400) seen.delete(seen.keys().next().value);
      window.postMessage(item, '*');
    } catch (_) {}
  }
  function scan(root) {
    const pending = [{ value: root, metadata: {} }]; let budget = 20000;
    while (pending.length && budget-- > 0) {
      const { value: item, metadata: inherited } = pending.pop();
      if (typeof item === 'string') publish(item, inherited);
      else if (item && typeof item === 'object') {
        const text = item.full_text || item.legacy?.full_text;
        const tweetId = item.rest_id || item.id_str;
        const metadata = text ? { ...inherited, title: String(text).slice(0, 180),
          ...(typeof tweetId === 'string' && /^\d+$/.test(tweetId) ? { pageUrl: 'https://x.com/i/status/' + tweetId } : {}) } : inherited;
        // X returns several bitrates plus HLS for each media object. Keep one MP4.
        const variants = item.video_info?.variants || item.variants;
        if (Array.isArray(variants)) {
          const best = variants.filter(v => v.content_type === 'video/mp4' && typeof v.url === 'string')
            .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
          const fallback = variants.find(v => typeof v.url === 'string');
          const chosen = best || fallback;
          if (chosen) publish(chosen.url, { ...metadata, poster: item.media_url_https || item.media_url || '',
            bitrate: Number(chosen.bitrate) || 0, title: item.ext_alt_text || metadata.title || '' });
        }
        // Do not recursively re-add every variant after selecting the best one.
        pending.push(...Object.entries(item).filter(([key]) => key !== 'variants' && key !== 'video_info').map(([, value]) => ({ value, metadata })).slice(0, 2000));
      }
    }
  }
  window.addEventListener('message', event => {
    if (event.source === window && event.data?.type === 'MEDIA_DOWNLOADER_REPLAY') {
      currentGeneration();
      seen.forEach(item => window.postMessage(item, '*'));
    }
  });
  function process(text) {
    if (typeof text !== 'string' || text.length > LIMIT) return;
    try { scan(JSON.parse(text)); } catch (_) {}
  }
  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const requestGeneration = currentGeneration();
    return originalFetch.apply(this, args).then(response => {
      // Inspection is detached: return the response immediately to the page.
      try {
        if (requestGeneration === currentGeneration() && /json/i.test(response.headers.get('content-type') || '') && Number(response.headers.get('content-length') || 0) <= LIMIT) {
          const clone = response.clone();
          (async () => {
            const reader = clone.body?.getReader(); if (!reader) return;
            const chunks = []; let size = 0;
            try {
              while (true) {
                const { done, value } = await reader.read(); if (done) break;
                size += value.byteLength;
                if (size > LIMIT) { await reader.cancel(); return; }
                chunks.push(value);
              }
              const data = new Uint8Array(size); let offset = 0;
              chunks.forEach(chunk => { data.set(chunk, offset); offset += chunk.length; });
              if (requestGeneration === currentGeneration()) process(new TextDecoder().decode(data));
            } finally { reader.releaseLock(); }
          })().catch(() => {});
        }
      } catch (_) {}
      return response;
    });
  };
  const originalSend = XMLHttpRequest.prototype.send, requests = new WeakMap();
  XMLHttpRequest.prototype.send = function (...args) {
    if (!requests.has(this)) {
      this.addEventListener('load', () => {
        try {
          if (requests.get(this) !== currentGeneration()) return;
          if (!/json/i.test(this.getResponseHeader('content-type') || '')) return;
          if (this.responseType === 'json') scan(this.response);
          else if (!this.responseType || this.responseType === 'text') process(this.responseText);
        } catch (_) {}
      });
    }
    requests.set(this, currentGeneration());
    return originalSend.apply(this, args);
  };
})();
