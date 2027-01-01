importScripts('media-utils.js');
const queues = new Map();
const youtubePorts = new Map();
const requests = new Map();
const navigationTimes = new Map();
const navigationUrls = new Map();
const requestFilter = { urls: ['<all_urls>'] };
function clearNavigation(details) {
  navigationUrls.set(details.tabId, details.url);
  navigationTimes.set(details.tabId, details.timeStamp);
  updateCache(details.tabId, () => []);
}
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
  if (d.tabId < 0) return;
  if (d.type === 'main_frame') clearNavigation(d);
  if (d.type === 'main_frame' || !requests.has(d.requestId)) requests.set(d.requestId, d.timeStamp);
  if (requests.size > 4096) requests.delete(requests.keys().next().value);
}, requestFilter);
chrome.webNavigation.onHistoryStateUpdated.addListener(d => {
  if (d.frameId === 0 && navigationUrls.get(d.tabId) !== d.url) clearNavigation(d);
});
chrome.webNavigation.onReferenceFragmentUpdated.addListener(d => {
  if (d.frameId === 0) clearNavigation(d);
});
for (const event of [chrome.webRequest.onCompleted, chrome.webRequest.onErrorOccurred]) {
  event.addListener(d => requests.delete(d.requestId), requestFilter);
}
chrome.webRequest.onHeadersReceived.addListener(d => {
  if (d.tabId < 0) return;
  const started = requests.get(d.requestId);
  if (started === undefined || started < navigationTimes.get(d.tabId)) return;
  const mime = (d.responseHeaders || []).find(h => h.name.toLowerCase() === 'content-type')?.value?.toLowerCase() || '';
  const path = new URL(d.url).pathname;
  if (/\.(ts|m4s)$/i.test(path) || mime.includes('mp2t')) return;
  const mediaType = /mpegurl/.test(mime) || /\.m3u8$/i.test(path) ? 'hls' : /dash\+xml/.test(mime) || /\.mpd$/i.test(path) ? 'dash' : mime.startsWith('video/') ? 'video' : null;
  if (!mediaType) return;
  updateCache(d.tabId, items => {
    if (!items.some(i => i.src === d.url)) items.push({ src: d.url, type: 'video', mediaType, origin: 'NETWORK' });
    return items.slice(-400);
  });
}, requestFilter, ['responseHeaders']);
chrome.tabs.onRemoved.addListener(id => {
  navigationTimes.delete(id);
  navigationUrls.delete(id);
  updateCache(id, () => []).then(() => chrome.storage.session.remove('media:' + id)).catch(() => {});
});

const BATCH = 'media-batch';
let batchQueue = Promise.resolve();
const validDownload = url => typeof url === 'string' && (/^https?:\/\//i.test(url) || /^data:image\/(png|jpeg|webp|gif);/i.test(url));
function serializeBatch(action) {
  const result = batchQueue.then(action);
  batchQueue = result.catch(console.error);
  return result;
}
async function writeBatch(batch) {
  await chrome.storage.session.set({ [BATCH]: batch });
}
async function updateBatch(batch, downloadId) {
  for (const item of batch.items) {
    if (downloadId !== undefined && item.id !== downloadId) continue;
    if (item.state === 'starting') {
      // The worker exited before recording whether Chrome accepted this request.
      item.state = 'unknown';
      item.error = 'Confirma o ficheiro nos downloads do Chrome.';
      await writeBatch(batch);
    }
    if (item.state === 'queued') {
      item.state = 'starting';
      await writeBatch(batch);
      try {
        item.id = await chrome.downloads.download({ url: item.url, conflictAction: 'uniquify' });
        item.state = 'in_progress';
      } catch (error) {
        item.state = 'failed';
        item.error = error.message;
      }
      await writeBatch(batch);
    }
    if (item.state !== 'in_progress') continue;
    const [download] = await chrome.downloads.search({ id: item.id });
    if (download?.state === 'in_progress') continue;
    item.state = download?.state === 'complete' ? 'complete' : 'failed';
    item.error = download?.error || (download ? undefined : 'O download deixou de estar disponível.');
    await writeBatch(batch);
  }
}
async function getBatch() {
  return (await chrome.storage.session.get(BATCH))[BATCH];
}
async function refreshBatch(downloadId) {
  const batch = await getBatch();
  if (batch) await updateBatch(batch, downloadId);
}
async function queueBatch(request) {
  let batch = await getBatch();
  if (batch?.items.some(item => ['queued', 'starting', 'in_progress'].includes(item.state))) {
    throw new Error('Já existe um lote de downloads em curso.');
  }
  if (request.action === 'retry_batch') {
    if (!batch?.items.some(item => item.state === 'failed')) throw new Error('Não há downloads falhados.');
    batch.items = batch.items.map(item => item.state === 'failed' ? { url: item.url, state: 'queued' } : item);
  } else {
    const urls = Array.isArray(request.urls) ? [...new Set(request.urls)] : [];
    if (!urls.length || !urls.every(validDownload)) throw new Error('A seleção inclui recursos sem download direto.');
    batch = { items: urls.map(url => ({ url, state: 'queued' })) };
  }
  await writeBatch(batch);
  serializeBatch(refreshBatch);
}
chrome.downloads.onChanged.addListener(delta => {
  if (delta.state) serializeBatch(() => refreshBatch(delta.id));
});
serializeBatch(refreshBatch);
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
  if (r.action === 'start_batch' || r.action === 'retry_batch') {
    serializeBatch(() => queueBatch(r)).then(() => respond({ ok: true }), error => respond({ error: error.message }));
    return true;
  }
  if (r.action === 'refresh_batch') {
    serializeBatch(refreshBatch).then(() => respond({ ok: true }), error => respond({ error: error.message }));
    return true;
  }
  if (r.action === 'download_media') {
    if (!validDownload(r.url)) {
      respond({ error: 'Este recurso não permite download direto.' }); return;
    }
    chrome.downloads.download({ url: r.url, conflictAction: 'uniquify', saveAs: r.saveAs === true })
      .then(downloadId => respond({ downloadId })).catch(e => respond({ error: e.message }));
    return true;
  }
});
