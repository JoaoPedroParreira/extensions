(() => {
  if (globalThis.__mediaDownloaderContent) return;
  globalThis.__mediaDownloaderContent = true;
  const detected = new Map();
  let pageUrl = globalThis.location?.href || document.baseURI;
  function currentPage() {
    const url = globalThis.location?.href || document.baseURI;
    if (url !== pageUrl) {
      detected.clear();
      pageUrl = url;
    }
    return pageUrl;
  }
  window.navigation?.addEventListener('currententrychange', currentPage);
  window.addEventListener('popstate', currentPage);
  function normalize(value) {
    if (!value || typeof value !== 'string') return null;
    try {
      const url = new URL(value, document.baseURI);
      return /^(https?:|blob:)$/.test(url.protocol) || /^data:image\//i.test(value) ? url.href : null;
    } catch (_) { return null; }
  }
  window.addEventListener('message', event => {
    if (event.source !== window || event.data?.type !== 'MEDIA_DOWNLOADER_FOUND') return;
    if (event.data.documentUrl && event.data.documentUrl !== currentPage()) return;
    const src = normalize(event.data.url);
    if (src && /^https?:/.test(src)) {
      detected.delete(src);
      detected.set(src, { type: 'video', src,
      poster: normalize(event.data.poster), bitrate: Number(event.data.bitrate) || 0,
      title: typeof event.data.title === 'string' ? event.data.title.slice(0, 300) : '',
      pageUrl: normalize(event.data.pageUrl),
        mediaType: ['hls', 'dash'].includes(event.data.mediaType) ? event.data.mediaType : 'video', origin: 'API' });
      if (detected.size > 400) detected.delete(detected.keys().next().value);
    }
  });
  window.postMessage({ type: 'MEDIA_DOWNLOADER_REPLAY' }, '*');
  function scanMedia() {
    currentPage();
    const images = new Map(), videos = new Map(detected);
    const poster = normalize(document.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.content);
    document.querySelectorAll('img').forEach(img => {
      const candidates = [img.currentSrc, img.getAttribute('data-src'), img.getAttribute('data-original'), img.getAttribute('data-lazy-src'), img.getAttribute('src')];
      candidates.forEach(value => {
        const src = normalize(value); if (!src || images.has(src)) return;
        images.set(src, { type: 'image', src, alt: img.alt || '', width: img.naturalWidth || img.width, height: img.naturalHeight || img.height });
      });
    });
    const youtube = MediaUtils.youtubePage(globalThis.location?.href || document.baseURI);
    if (youtube) {
      videos.clear();
      const player = document.querySelector('#movie_player video, video');
      videos.set(youtube.url, { type: 'video', mediaType: 'youtube', src: youtube.url,
        mediaKey: 'youtube:' + youtube.id, pageUrl: youtube.url,
        title: document.querySelector('ytd-watch-metadata h1, h1.ytd-watch-metadata')?.textContent?.trim() || document.title.replace(/\s*-\s*YouTube$/, ''),
        poster: 'https://i.ytimg.com/vi/' + youtube.id + '/hqdefault.jpg',
        width: player?.videoWidth || 0, height: player?.videoHeight || 0,
        onScreen: true, playing: !!player && !player.paused, origin: 'YOUTUBE' });
    }
    document.querySelectorAll('video').forEach(video => {
      if (youtube) return; // Ads and blob player instances are not separate downloads.
      const article = video.closest('article');
      const thumbnail = normalize(video.poster) || normalize(article?.querySelector('img[src*="video_thumb"], img[src*="tweet_video_thumb"]')?.src);
      const rect = video.getBoundingClientRect();
      const onScreen = rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0 && rect.left < innerWidth && rect.right > 0;
      const pageUrl = normalize(article?.querySelector('a[href*="/status/"]')?.getAttribute('href'));
      const title = article?.querySelector('[data-testid="tweetText"]')?.textContent?.trim().slice(0, 180) || '';
      const sources = [video.currentSrc, video.getAttribute('src'), ...Array.from(video.querySelectorAll('source'), n => n.getAttribute('src'))];
      sources.forEach(value => {
        const src = normalize(value); if (!src) return;
        videos.set(src, { type: 'video', src, poster: thumbnail || poster, mediaKey: MediaUtils.xKey(thumbnail),
          title, pageUrl, onScreen, playing: onScreen && !video.paused,
          width: video.videoWidth, height: video.videoHeight, origin: 'DOM', mediaType: src.startsWith('blob:') ? 'blob' : /\.m3u8(?:\?|$)/i.test(src) ? 'hls' : /\.mpd(?:\?|$)/i.test(src) ? 'dash' : 'video' });
      });
    });
    document.querySelectorAll('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]').forEach(meta => {
      if (youtube) return;
      const src = normalize(meta.content);
      if (!src || videos.has(src) || !/\.(mp4|webm|mov|m4v|m3u8|mpd)(?:\?|$)/i.test(src)) return;
      videos.set(src, { type: 'video', src, poster, origin: 'META', mediaType: /\.m3u8(?:\?|$)/i.test(src) ? 'hls' : /\.mpd(?:\?|$)/i.test(src) ? 'dash' : 'video' });
    });
    return { images: [...images.values()], videos: MediaUtils.merge([...videos.values()]), pageBestImage: poster, pageUrl };
  }
  // No continuous whole-page scans: the popup requests fresh data while open.
  chrome.runtime.onMessage.addListener((request, sender, respond) => {
    if (request.action === 'get_media') respond(scanMedia());
    if (request.action === 'scroll_page') {
      window.scrollBy({ top: innerHeight * 0.85, behavior: 'smooth' }); respond({ status: 'scrolled' });
    }
  });
})();
