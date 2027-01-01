importScripts('media-utils.js');
const queues = new Map();
const youtubePorts = new Map();
function startYoutube(url, respond) {
  const page = MediaUtils.youtubePage(url);
  if (!page) { respond({ error: 'Ligação do YouTube inválida.' }); return; }
  if (youtubePorts.has(page.id)) { respond({ error: 'Este vídeo já está a ser descarregado.' }); return; }
  let replied = false, completed = false;
  const reply = data => { if (!replied) { replied = true; respond(data); } };
  let port;
  try { port = chrome.runtime.connectNative('pt.media_downloader.youtube'); }
  catch (_) { reply({ setupRequired: true }); return; }
  youtubePorts.set(page.id, port);
  const update = data => {
    chrome.storage.session.set({ ['youtube-job:' + page.id]: { url: page.url, ...data } }).catch(() => {});
    chrome.runtime.sendMessage({ action: 'youtube_job_updated', url: page.url, ...data }).catch(() => {});
  };
  port.onMessage.addListener(data => {
    if (data.state === 'started') { reply({ started: true }); update(data); }
    if (data.state === 'done' || data.state === 'error') {
      completed = true; reply(data.state === 'error' ? { error: data.error, setupRequired: data.setupRequired } : { started: true });
      update(data); youtubePorts.delete(page.id); port.disconnect();
    }
  });
  port.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message;
    youtubePorts.delete(page.id);
    if (!completed) {
      if (!replied) reply({ setupRequired: true });
      else update({ state: 'error', error: error || 'A ligação ao auxiliar foi interrompida.' });
    }
  });
  try { port.postMessage({ action: 'download', url: page.url }); }
  catch (_) { youtubePorts.delete(page.id); completed = true; port.disconnect(); reply({ setupRequired: true }); }
}
function updateCache(tabId, mutate) {
  const key = 'media:' + tabId;
  const next = (queues.get(tabId) || Promise.resolve()).catch(() => {}).then(async () => {
    const stored = await chrome.storage.session.get(key);
    await chrome.storage.session.set({ [key]: mutate(stored[key] || []) });
  });
  queues.set(tabId, next);
  next.finally(() => { if (queues.get(tabId) === next) queues.delete(tabId); }).catch(() => {});
  return next;
}
chrome.webRequest.onBeforeRequest.addListener(d => {
  if (d.type === 'main_frame') updateCache(d.tabId, () => []);
}, { urls: ['<all_urls>'] });
chrome.webRequest.onHeadersReceived.addListener(d => {
  if (d.tabId < 0) return;
  const mime = (d.responseHeaders || []).find(h => h.name.toLowerCase() === 'content-type')?.value?.toLowerCase() || '';
  const path = new URL(d.url).pathname;
  if (/\.(ts|m4s)$/i.test(path) || mime.includes('mp2t')) return;
  const mediaType = /mpegurl/.test(mime) || /\.m3u8$/i.test(path) ? 'hls' : /dash\+xml/.test(mime) || /\.mpd$/i.test(path) ? 'dash' : mime.startsWith('video/') ? 'video' : null;
  if (!mediaType) return;
  updateCache(d.tabId, items => {
    if (!items.some(i => i.src === d.url)) items.push({ src: d.url, type: 'video', mediaType, origin: 'NETWORK' });
    return items.slice(-400);
  });
}, { urls: ['<all_urls>'] }, ['responseHeaders']);
chrome.tabs.onRemoved.addListener(id => {
  updateCache(id, () => []).then(() => chrome.storage.session.remove('media:' + id)).catch(() => {});
});
chrome.runtime.onMessage.addListener((r, sender, respond) => {
  if (sender.tab || sender.id !== chrome.runtime.id) return;
  if (r.action === 'download_youtube') { startYoutube(r.url, respond); return true; }
  if (r.action === 'youtube_helper_status') {
    chrome.runtime.sendNativeMessage('pt.media_downloader.youtube', { action: 'ping' })
      .then(result => respond(result)).catch(() => respond({ setupRequired: true, error: 'Auxiliar local não instalado.' }));
    return true;
  }
  if (r.action === 'get_sniffed_media' && Number.isInteger(r.tabId)) {
    (queues.get(r.tabId) || Promise.resolve()).then(() => chrome.storage.session.get('media:' + r.tabId))
      .then(data => respond({ videos: data['media:' + r.tabId] || [] })).catch(e => respond({ error: e.message }));
    return true;
  }
  if (r.action === 'download_media') {
    if (typeof r.url !== 'string' || (!/^https?:\/\//i.test(r.url) && !/^data:image\/(png|jpeg|webp|gif);/i.test(r.url))) {
      respond({ error: 'Este recurso não permite download direto.' }); return;
    }
    chrome.downloads.download({ url: r.url, conflictAction: 'uniquify', saveAs: r.saveAs === true })
      .then(downloadId => respond({ downloadId })).catch(e => respond({ error: e.message }));
    return true;
  }
});
