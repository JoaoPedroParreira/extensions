const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const code = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
test('content injection is idempotent and scans lazy images without waiting for load', () => {
  const listeners = [], events = {};
  const img = { currentSrc: 'https://example.com/photo.jpg', naturalWidth: 640, naturalHeight: 480, alt: 'Photo', getAttribute: k => k === 'data-src' ? '/photo.jpg' : null };
  const context = vm.createContext({ URL, Map, window: { addEventListener: (type, fn) => events[type] = fn, postMessage() {} }, document: {
    baseURI: 'https://example.com/', querySelector: () => null, querySelectorAll: q => q === 'img' ? [img] : []
  }, chrome: { runtime: { onMessage: { addListener: fn => listeners.push(fn) } } } });
  vm.runInContext(code('media-utils.js'), context); vm.runInContext(code('content.js'), context); vm.runInContext(code('content.js'), context);
  assert.equal(listeners.length, 1);
  let result; listeners[0]({ action: 'get_media' }, {}, r => result = r);
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].width, 640);
});
test('fetch inspection does not delay site response; XHR JSON avoids responseText', async () => {
  const posts = []; let load;
  class XHR { send() { return 42; } addEventListener(_, fn) { load = fn; } getResponseHeader() { return 'application/json'; } }
  let release;
  const reader = { read: () => new Promise(r => release = r), releaseLock() {} };
  const response = { headers: { get: name => name === 'content-type' ? 'application/json' : null }, clone: () => ({ body: { getReader: () => reader } }) };
  const win = { fetch: async () => response, postMessage: item => posts.push(item), addEventListener() {} };
  const context = vm.createContext({ window: win, XMLHttpRequest: XHR, history: {}, location: { href: 'https://example.com/' }, URL, Set, WeakSet, Uint8Array, TextDecoder });
  vm.runInContext(code('interceptor.js'), context);
  assert.equal(await win.fetch('/api'), response);
  release({ done: true });
  const xhr = new XHR(); xhr.responseType = 'json'; xhr.response = { video: 'https://example.com/movie.mp4?token=abc' };
  Object.defineProperty(xhr, 'responseText', { get() { throw Error('InvalidStateError'); } });
  assert.equal(xhr.send(), 42); load();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].mediaType, 'video');
  xhr.response = { stream: 'https://example.com/movie.mpd', segment: 'https://example.com/movie.ts' }; load();
  assert.equal(posts.length, 2); assert.equal(posts[1].mediaType, 'dash');
});
function worker() {
  const store = {}, events = {}, downloads = [];
  const status = new Map();
  const event = name => ({addListener: listener => events[name] = listener});
  const chrome = {
    runtime: { id: 'test-extension', onMessage: event('message') },
    webRequest: { onBeforeRequest: event('before'), onHeadersReceived: event('headers'), onCompleted: event('completed'), onErrorOccurred: event('error') },
    webNavigation: { onHistoryStateUpdated: event('history'), onReferenceFragmentUpdated: event('fragment') },
    tabs: { onRemoved: event('removed') },
    storage: { session: { get: async k => ({ [k]: store[k] }), set: async v => Object.assign(store,v), remove: async k => delete store[k] } },
    downloads: {
      download: async options => {
        const id = downloads.push(options);
        status.set(id, 'in_progress');
        return id;
      },
      search: async ({id}) => status.has(id) ? [{state:status.get(id)}] : [],
      onChanged:event('download')
    }
  };
  const start = () => {
    const ctx = vm.createContext({ chrome, URL, Map, Promise, console });
    ctx.importScripts = file => vm.runInContext(code(file), ctx);
    vm.runInContext(code('background.js'), ctx);
  };
  const send = request => new Promise(resolve => events.message(request, { id: chrome.runtime.id }, resolve));
  return {store,events,downloads,status,chrome,start,send};
}
test('network cache persists between worker instances, clears on navigation and rejects page downloads', async () => {
  const {events,downloads,chrome,start,send} = worker();
  const query = () => send({action:'get_sniffed_media', tabId:1});
  start();
  events.before({ tabId: 1, requestId: 'initial', timeStamp: 10 });
  events.headers({ tabId: 1, requestId: 'initial', url: 'https://example.com/initial.mp4?range=0', responseHeaders: [{ name: 'Content-Type', value: 'video/mp4' }] });
  events.headers({ tabId: 1, url: 'https://example.com/seg.ts', responseHeaders: [{ name: 'Content-Type', value: 'video/mp2t' }] });
  assert.equal((await query()).videos.length, 1);
  start(); assert.equal((await query()).videos.length, 1);
  events.before({ tabId: 1, requestId: 'from-old-page', timeStamp: 11 });
  events.history({ frameId: 0, tabId: 1, timeStamp: 12, url: 'https://example.com/next' });
  events.headers({ tabId: 1, requestId: 'from-old-page', url: 'https://example.com/old.mp4', responseHeaders: [{ name: 'Content-Type', value: 'video/mp4' }] });
  assert.equal((await query()).videos.length, 0);
  events.message({ action: 'download_media', url: 'https://example.com/a.mp4' }, { id: chrome.runtime.id, tab: { id: 1 } }, () => assert.fail());
  assert.equal(downloads.length, 0);
  const denied = await new Promise(resolve => events.message({ action: 'download_media', url: 'javascript:alert(1)' }, { id: chrome.runtime.id }, resolve));
  assert.ok(denied.error);
});

test('batch continues without its sender and retries only failed files', async () => {
  const {store,downloads,status,start,send} = worker();
  start();
  const urls = Array.from({length:10}, (_, index) => `https://example.com/${index}.jpg`);
  assert.equal((await send({action:'start_batch', urls:[...urls,urls[0]]})).ok,true);
  await send({action:'refresh_batch'});
  assert.equal(downloads.length,10);
  for (let id=1; id<=10; id++) status.set(id,id===4?'interrupted':'complete');
  start();
  await send({action:'refresh_batch'});
  assert.equal(store['media-batch'].items.filter(item=>item.state==='complete').length,9);
  assert.equal(store['media-batch'].items.filter(item=>item.state==='failed').length,1);
  assert.equal((await send({action:'retry_batch'})).ok,true);
  await send({action:'refresh_batch'});
  assert.equal(downloads.length,11);
  assert.equal(downloads[10].url,urls[3]);
});

test('X API selects highest bitrate with its own thumbnail, rather than every variant', () => {
  const posts = []; let load;
  class XHR { send() {} addEventListener(_, fn) { load = fn; } getResponseHeader() { return 'application/json'; } }
  const window = { fetch() {}, postMessage: item => posts.push(item), addEventListener() {} };
  const ctx = vm.createContext({ window, XMLHttpRequest: XHR, history: {}, location: { href: 'https://x.com/home' }, URL, Map, Set, WeakSet });
  vm.runInContext(code('interceptor.js'), ctx);
  const xhr = new XHR(); xhr.responseType = 'json';
  xhr.response = { media: [{
    media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/thumb.jpg',
    video_info: { variants: [
      { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/ext_tw_video/123/pu/pl/list.m3u8' },
      { content_type: 'video/mp4', bitrate: 256000, url: 'https://video.twimg.com/ext_tw_video/123/pu/vid/320x180/low.mp4' },
      { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/ext_tw_video/123/pu/vid/1280x720/high.mp4?tag=12' }
    ] }
  }] };
  xhr.send(); load();
  assert.equal(posts.length, 1);
  assert.match(posts[0].url, /high.mp4/);
  assert.match(posts[0].poster, /thumb.jpg/);
  assert.equal(posts[0].bitrate, 2176000);
});
test('SPA media results retain the latest 400 entries and ignore previous-page XHR', () => {
  const events = {}, posts = [], listeners = [];
  const location = {href:'https://example.com/feed'};
  class XHR { send() {} addEventListener(_, fn) { this.load = fn; } getResponseHeader() { return 'application/json'; } }
  const window = {
    fetch() {},
    postMessage(item) { posts.push(item); for (const listener of listeners) listener({source:window,data:item}); },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); else events[type] = fn; }
  };
  let list;
  const ctx = vm.createContext({ window, XMLHttpRequest:XHR, history:{pushState(_, __, url) { location.href = url; }},
    location, URL, document:{baseURI:location.href,querySelector:()=>null,querySelectorAll:()=>[]},
    chrome:{runtime:{onMessage:{addListener:fn=>list=fn}}}
  });
  vm.runInContext(code('media-utils.js'), ctx);
  vm.runInContext(code('interceptor.js'), ctx);
  vm.runInContext(code('content.js'), ctx);
  const xhr = new XHR();
  xhr.responseType = 'json';
  for (let index=0; index<=400; index++) {
    xhr.response = {video:`https://example.com/media-${index}.mp4`};
    xhr.send(); xhr.load();
  }
  let result;
  list({action:'get_media'}, {}, value => result=value);
  assert.equal(result.videos.length,400);
  assert.ok(result.videos.some(item=>item.src.endsWith('media-400.mp4')));
  const stale = new XHR();
  stale.responseType = 'json'; stale.response = {video:'https://example.com/stale.mp4'}; stale.send();
  ctx.history.pushState(null,'','https://example.com/next');
  stale.load();
  xhr.response = {video:'https://example.com/current.mp4'};
  xhr.send(); xhr.load();
  list({action:'get_media'}, {}, value => result=value);
  assert.equal(result.videos.length,1);
  assert.match(result.videos[0].src,/current.mp4/);
});
test('X merge groups qualities, binds visible blob to MP4 and excludes audio/segments', () => {
  const ctx = vm.createContext({ URL });
  vm.runInContext(code('media-utils.js'), ctx);
  const utils = ctx.MediaUtils;
  const root = 'https://video.twimg.com/ext_tw_video/123/pu/';
  const items = [
    { src: root + 'vid/320x180/low.mp4', type: 'video', mediaType: 'video' },
    { src: root + 'vid/1280x720/high.mp4?tag=12', type: 'video', mediaType: 'video' },
    { src: root + 'pl/list.m3u8', type: 'video', mediaType: 'hls' },
    { src: root + 'aud/128000/audio.mp4', type: 'video', mediaType: 'video' },
    { src: root + 'vid/1280x720/seg-1.mp4', type: 'video', mediaType: 'video' },
    { src: 'blob:https://x.com/abc', mediaKey: utils.xKey('https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/thumb.jpg'),
      type: 'video', mediaType: 'blob', poster: 'https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/thumb.jpg',
      title: 'Publicação atual', pageUrl: 'https://x.com/user/status/456', onScreen: true, playing: true }
  ];
  const result = utils.merge(items);
  assert.equal(result.length, 1);
  assert.match(result[0].src, /high.mp4/);
  assert.equal(result[0].width, 1280);
  assert.equal(result[0].title, 'Publicação atual');
  assert.equal(result[0].playing, true);
  assert.match(result[0].poster, /thumb.jpg/);
});
test('YouTube scan returns one titled card instead of duplicate blob players, including SPA navigation', () => {
  let listener;
  const doc = { baseURI: 'https://www.youtube.com/', title: 'Fallback - YouTube',
    querySelector: q => q.includes('#movie_player') ? { videoWidth: 1920, videoHeight: 1080, paused: false } : q.includes('ytd-watch-metadata') ? { textContent: 'Spain’s Housing Crisis Explained' } : null,
    querySelectorAll: q => q === 'video' ? [{}, {}] : [] };
  const ctx = vm.createContext({ URL, document: doc, location: { href: 'https://www.youtube.com/watch?v=HZs6eG1IB4I' },
    window: { addEventListener() {}, postMessage() {} },
    chrome: { runtime: { onMessage: { addListener: fn => listener = fn } } } });
  vm.runInContext(code('media-utils.js'), ctx); vm.runInContext(code('content.js'), ctx);
  let result; listener({ action: 'get_media' }, {}, value => result = value);
  assert.equal(result.videos.length, 1);
  assert.equal(result.videos[0].mediaType, 'youtube');
  assert.equal(result.videos[0].title, 'Spain’s Housing Crisis Explained');
  assert.match(result.videos[0].poster, /HZs6eG1IB4I/);
  ctx.location.href = 'https://www.youtube.com/shorts/abcdefghijk';
  listener({ action: 'get_media' }, {}, value => result = value);
  assert.match(result.videos[0].src, /abcdefghijk/);
});
test('YouTube URL recognition accepts watch/shorts/share links but rejects lookalike domains', () => {
  const ctx = vm.createContext({ URL }); vm.runInContext(code('media-utils.js'), ctx);
  for (const url of ['https://www.youtube.com/watch?v=abcdefghijk', 'https://youtu.be/abcdefghijk?t=4', 'https://youtube.com/shorts/abcdefghijk']) {
    assert.equal(ctx.MediaUtils.youtubePage(url).id, 'abcdefghijk');
  }
  assert.equal(ctx.MediaUtils.youtubePage('https://youtube.com.evil.example/watch?v=abcdefghijk'), null);
  assert.equal(ctx.MediaUtils.youtubePage('https://youtube.com/watch?v=invalid'), null);
});
test('native downloader validates URLs and requests video+audio without playlists or shell commands', () => {
  const host = require('../native/host.cjs');
  assert.equal(host.youtubeUrl('https://www.youtube.com/watch?v=abcdefghijk&list=abc'), 'https://www.youtube.com/watch?v=abcdefghijk');
  for (const url of ['https://evil.example/watch?v=abcdefghijk', 'file:///tmp/a', 'https://www.youtube.com/watch?v=--exec']) {
    assert.equal(host.youtubeUrl(url), null);
    assert.throws(() => host.downloadArgs(url, { ffmpeg: 'ffmpeg.exe' }));
  }
  const args = host.downloadArgs('https://www.youtube.com/watch?v=abcdefghijk', { ffmpeg: 'C:/tools/ffmpeg.exe' });
  assert.ok(args.includes('--no-playlist'));
  assert.ok(args.includes('--ignore-config'));
  assert.ok(args.includes('--ffmpeg-location'));
  assert.ok(args[args.indexOf('-f') + 1].includes('ba[ext=m4a]'));
  assert.equal(args.at(-2), '--');
  const frame = host.frame({ title: 'Vídeo português' });
  assert.equal(frame.readUInt32LE(0), frame.length - 4);
  assert.equal(JSON.parse(frame.subarray(4).toString()).title, 'Vídeo português');
});
test('background returns setup-required when helper is unavailable and rejects invalid YouTube URLs', async () => {
  let listener, connected = 0;
  const ctx = vm.createContext({ URL, Map, Promise, console, chrome: {
    runtime: { id: 'extension', connectNative() { connected++; throw Error('not installed'); }, onMessage: { addListener: fn => listener = fn } },
    webRequest: { onBeforeRequest: { addListener() {} }, onHeadersReceived: { addListener() {} },
      onCompleted: { addListener() {} }, onErrorOccurred: { addListener() {} } },
    webNavigation: { onHistoryStateUpdated: { addListener() {} }, onReferenceFragmentUpdated: { addListener() {} } },
    downloads: { onChanged: { addListener() {} } },
    storage: { session: { get: async () => ({}) } },
    tabs: { onRemoved: { addListener() {} } }
  } });
  ctx.importScripts = file => vm.runInContext(code(file), ctx);
  vm.runInContext(code('background.js'), ctx);
  let reply;
  listener({ action: 'download_youtube', url: 'https://youtube.com.evil.test/watch?v=abcdefghijk' }, { id: 'extension' }, r => reply = r);
  assert.ok(reply.error); assert.equal(connected, 0);
  listener({ action: 'download_youtube', url: 'https://www.youtube.com/watch?v=abcdefghijk' }, { id: 'extension' }, r => reply = r);
  assert.equal(reply.setupRequired, true); assert.equal(connected, 1);
});
