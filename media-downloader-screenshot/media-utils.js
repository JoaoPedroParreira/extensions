/* Shared grouping for X's multiple encodings and CDN requests. */
globalThis.MediaUtils = (() => {
  function youtubePage(value) {
    try {
      const url = new URL(value);
      if (!['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(url.hostname)) return null;
      const id = url.hostname === 'youtu.be' ? url.pathname.slice(1) : url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1];
      return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? { id, url: 'https://www.youtube.com/watch?v=' + id } : null;
    } catch (_) { return null; }
  }
  function xKey(value) {
    try {
      const url = new URL(value);
      if (!/(^|\.)(video\.twimg\.com|pbs\.twimg\.com)$/.test(url.hostname)) return null;
      const match = url.pathname.match(/\/(ext_tw_video|amplify_video|tweet_video)(?:_thumb)?\/([^/]+)/);
      return match ? match[1] + ':' + match[2] : null;
    } catch (_) { return null; }
  }
  function dimensions(value) {
    const match = value.match(/\/(\d{2,5})x(\d{2,5})\//);
    return match ? { width: Number(match[1]), height: Number(match[2]) } : {};
  }
  function segment(value) {
    try {
      const url = new URL(value);
      return /\.(ts|m4s)$/i.test(url.pathname) || (url.hostname === 'video.twimg.com' &&
        (/\/(aud|audio)\//i.test(url.pathname) || /\/(?:seg(?:ment)?[-_]?\d+|init(?:[-_.]|$))/i.test(url.pathname)));
    } catch (_) { return true; }
  }
  function direct(item) { return !['blob', 'hls', 'dash', 'youtube'].includes(item.mediaType) && !item.src.startsWith('blob:'); }
  function score(item) {
    const size = dimensions(item.src);
    return (direct(item) ? 1e12 : 0) + (Number(item.bitrate) || (item.width || size.width || 0) * (item.height || size.height || 0));
  }
  function merge(items) {
    const groups = new Map();
    for (const input of items) {
      if (!input?.src || segment(input.src)) continue;
      const item = { ...dimensions(input.src), ...input };
      const key = xKey(item.src) || item.mediaKey || item.src;
      const old = groups.get(key);
      if (!old) { groups.set(key, { ...item, mediaKey: key }); continue; }
      const best = score(item) > score(old) ? item : old;
      const other = best === item ? old : item;
      groups.set(key, { ...other, ...best, mediaKey: key,
        poster: best.poster || other.poster, title: best.title || other.title,
        pageUrl: best.pageUrl || other.pageUrl, onScreen: !!(old.onScreen || item.onScreen),
        playing: !!(old.playing || item.playing) });
    }
    const result = [...groups.values()];
    // A blob player associated by its poster is replaced by its downloadable encoding.
    return result.sort((a, b) => Number(!!b.playing) - Number(!!a.playing) || Number(!!b.onScreen) - Number(!!a.onScreen));
  }
  return { xKey, dimensions, segment, merge, youtubePage };
})();
