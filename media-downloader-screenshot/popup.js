'use strict';
const $ = id => document.getElementById(id);
let tab, active = 'images', data = { images: [], videos: [] }, selected = new Set(), limit = 60;
let busy = false, signature = '', timer, failed = false, downloading = false;
let youtubeJob = null;
function message(text) { $('status').textContent = text; $('status').classList.remove('hidden'); clearTimeout(timer); timer = setTimeout(() => $('status').classList.add('hidden'), 5000); }
function name(item) {
  try { return item.title || item.alt || decodeURIComponent(new URL(item.src).pathname.split('/').pop()) || 'Sem nome'; } catch (_) { return 'Sem nome'; }
}
function direct(item) { return !['blob','hls','dash','youtube'].includes(item.mediaType) && !item.src.startsWith('blob:'); }
function visible() {
  const term = $('search').value.toLowerCase(), min = Number($('minSize').value);
  const items = data[active].filter(i => (active !== 'images' || !min || (!i.width && !i.height) || (i.width >= min && i.height >= min)) && (name(i) + ' ' + i.src).toLowerCase().includes(term));
  if ($('sort').value === 'size') items.sort((a,b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
  if ($('sort').value === 'name') items.sort((a,b) => name(a).localeCompare(name(b)));
  return items;
}
function updateSelection() {
  const items = visible().slice(0,limit).filter(direct);
  $('selectAll').checked = items.length > 0 && items.every(i => selected.has(i.src));
  $('selectAll').indeterminate = items.some(i => selected.has(i.src)) && !$('selectAll').checked;
  $('downloadSelected').textContent = 'Descarregar (' + selected.size + ')';
  $('downloadSelected').disabled = !selected.size || downloading;
}
function action(text, title, callback) {
  const b = document.createElement('button'); b.textContent = text; b.title = title; b.setAttribute('aria-label', title);
  b.addEventListener('click', callback); return b;
}
function render() {
  $('imgCount').textContent = data.images.length; $('vidCount').textContent = data.videos.length;
  $('minSize').disabled = active !== 'images';
  const list = $('mediaList'), items = visible(); list.replaceChildren(); list.setAttribute('aria-busy', 'false');
  if (!items.length) {
    const p = document.createElement('p'); p.className = 'empty';
    p.textContent = failed ? 'Não foi possível analisar esta página.\nExperimente uma página web normal e atualize.' : (active === 'videos' ? 'Nenhum vídeo encontrado.\nInicie a reprodução e clique em Atualizar.' : 'Nenhuma imagem com estes filtros.\nEscolha “Todos” ou explore mais abaixo na página.');
    list.append(p);
  }
  const fragment = document.createDocumentFragment();
  items.slice(0,limit).forEach(item => {
    const card = document.createElement('article'); card.className = 'card' + (selected.has(item.src) ? ' selected' : '');
    const preview = document.createElement('div'); preview.className = 'preview';
    const source = item.type === 'image' ? item.src : item.poster;
    if (source && !source.startsWith('blob:')) {
      const img = document.createElement('img'); img.src = source; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
      img.addEventListener('error', () => { img.remove(); preview.append(document.createTextNode(item.type === 'video' ? '▷' : '▧')); }, { once: true }); preview.append(img);
    } else preview.textContent = item.type === 'video' ? '▷' : '▧';
    if (direct(item)) {
      const check = document.createElement('input'); check.type = 'checkbox'; check.checked = selected.has(item.src); check.setAttribute('aria-label', 'Selecionar ' + name(item));
      check.addEventListener('change', () => { if (check.checked) selected.add(item.src); else selected.delete(item.src); card.classList.toggle('selected', check.checked); updateSelection(); }); preview.append(check);
    }
    const badge = document.createElement('span'); badge.className = 'badge';
    badge.textContent = item.mediaType === 'youtube' ? 'YOUTUBE' : item.playing ? 'A REPRODUZIR' : item.onScreen ? 'NA PÁGINA' : item.mediaType === 'blob' ? 'STREAM LOCAL' : item.mediaType === 'hls' ? 'HLS' : item.mediaType === 'dash' ? 'DASH' : item.type === 'video' ? 'VÍDEO' : /\.gif(?:\?|$)/i.test(item.src) ? 'GIF' : 'IMAGEM'; preview.append(badge);
    const details = document.createElement('div'); details.className = 'details';
    const title = document.createElement('div'); title.className = 'name'; title.textContent = name(item); title.title = name(item);
    const meta = document.createElement('div'); meta.className = 'meta';
    meta.textContent = item.mediaType === 'youtube' ? 'Vídeo + áudio · auxiliar local' : item.mediaType === 'blob' ? 'Sem ficheiro direto disponível' : ['hls','dash'].includes(item.mediaType) ? 'Playlist · requer ferramenta de streams' : item.width && item.height ? item.width + ' × ' + item.height : 'Dimensões desconhecidas';
    const actions = document.createElement('div'); actions.className = 'actions';
    if (item.mediaType === 'youtube') {
      if (youtubeJob?.url === item.src) {
        if (youtubeJob.state === 'started') meta.textContent = 'A descarregar · pode fechar o painel';
        if (youtubeJob.state === 'done') meta.textContent = 'Guardado em Downloads/MediaDownloader';
        if (youtubeJob.state === 'error') { meta.textContent = 'Download falhou · tente novamente'; meta.title = youtubeJob.error || ''; }
      }
      const youtubeButton = action('↓ Descarregar', 'Descarregar vídeo do YouTube com áudio', async event => {
      const button = event.currentTarget; button.disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({ action: 'download_youtube', url: item.src });
        if (result?.setupRequired) {
          await chrome.tabs.create({ url: chrome.runtime.getURL('youtube-setup.html') });
          message('Configure o auxiliar local para descarregar vídeos do YouTube.');
        } else if (result?.error) message(result.error);
        else message('Download iniciado. Pode fechar este painel.');
      } catch (error) { message(error.message); } finally { button.disabled = false; }
      });
      youtubeButton.disabled = youtubeJob?.url === item.src && youtubeJob.state === 'started';
      actions.append(youtubeButton, action('⚙', 'Configurar downloads do YouTube', () => chrome.tabs.create({ url: chrome.runtime.getURL('youtube-setup.html') }).catch(error => message(error.message))));
    }
    else if (direct(item)) actions.append(action('↓ Descarregar', 'Descarregar ' + name(item), async event => {
      const b = event.currentTarget; b.disabled = true;
      try { await download(item); message('Download iniciado.'); } catch (e) { message(e.message); } finally { b.disabled = false; }
    }));
    else actions.append(action('Copiar ligação', 'Copiar ligação do stream', () => copy(item.mediaType === 'blob' ? item.pageUrl || tab.url : item.src)));
    if (direct(item)) actions.append(action('↗', 'Abrir recurso', () => chrome.tabs.create({ url: item.src }).catch(e => message(e.message))));
    actions.append(action('⧉', 'Copiar endereço', () => copy(item.mediaType === 'blob' ? item.pageUrl || tab.url : item.src)));
    details.append(title, meta, actions); card.append(preview, details); fragment.append(card);
  });
  list.append(fragment); $('moreBtn').classList.toggle('hidden', items.length <= limit); updateSelection();
}
async function copy(url) { try { await navigator.clipboard.writeText(url); message('Ligação copiada.'); } catch (_) { message('Não foi possível copiar a ligação.'); } }
async function download(item) {
  const result = await chrome.runtime.sendMessage({ action: 'download_media', url: item.src });
  if (!result || result.error) throw new Error(result?.error || 'Não foi possível iniciar o download.');
}
async function load(force = false) {
  if (busy || !tab?.id) return; busy = true;
  try {
    let dom;
    try { dom = await chrome.tabs.sendMessage(tab.id, { action: 'get_media' }); }
    catch (_) {
      if (!force) throw new Error('Página indisponível');
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['media-utils.js', 'content.js'] });
      dom = await chrome.tabs.sendMessage(tab.id, { action: 'get_media' });
    }
    const network = await chrome.runtime.sendMessage({ action: 'get_sniffed_media', tabId: tab.id });
    const isYoutube = (dom.videos || []).some(item => item.mediaType === 'youtube');
    const next = { images: dom.images || [], videos: MediaUtils.merge([...(dom.videos || []), ...(isYoutube ? [] : network?.videos || [])]) };
    const youtubePage = MediaUtils.youtubePage(next.videos.find(item => item.mediaType === 'youtube')?.src);
    if (youtubePage) {
      const stored = await chrome.storage.session.get('youtube-job:' + youtubePage.id);
      youtubeJob = stored['youtube-job:' + youtubePage.id] || null;
    } else youtubeJob = null;
    const nextSignature = JSON.stringify([next, youtubeJob]);
    if (nextSignature !== signature || force || failed) {
      data = next; signature = nextSignature; failed = false;
      const available = new Set([...data.images,...data.videos].filter(direct).map(i => i.src));
      selected = new Set([...selected].filter(src => available.has(src))); render();
    }
  } catch (e) { if (force) { failed = true; render(); message('Esta página não permite acesso à extensão.'); } }
  finally { busy = false; }
}
document.addEventListener('DOMContentLoaded', async () => {
  const theme = localStorage.getItem('theme');
  document.body.classList.toggle('dark', theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);
  $('themeBtn').addEventListener('click', () => { document.body.classList.toggle('dark'); localStorage.setItem('theme', document.body.classList.contains('dark') ? 'dark' : 'light'); });
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => {
    active = b.dataset.tab; limit = 60;
    document.querySelectorAll('.tab').forEach(t => { t.classList.toggle('active', t === b); t.setAttribute('aria-pressed', String(t === b)); }); render();
  }));
  ['search','minSize','sort'].forEach(id => $(id).addEventListener(id === 'search' ? 'input' : 'change', () => { limit = 60; render(); }));
  $('moreBtn').addEventListener('click', () => { limit += 60; render(); });
  $('refreshBtn').addEventListener('click', () => load(true));
  $('scrollBtn').addEventListener('click', async () => {
    try { await chrome.tabs.sendMessage(tab.id, { action: 'scroll_page' }); setTimeout(() => load(true), 900); } catch (_) { message('Não foi possível explorar esta página.'); }
  });
  $('screenshotBtn').addEventListener('click', async () => {
    try {
      const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (current?.id !== tab?.id) throw new Error('A página ativa mudou. Reabra a extensão.');
      const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      await chrome.downloads.download({ url, filename: 'captura-' + new Date().toISOString().replace(/[:.]/g,'-') + '.png', conflictAction: 'uniquify' }); message('Captura da área visível guardada.');
    } catch (e) { message(e.message); }
  });
  $('selectAll').addEventListener('change', () => {
    visible().slice(0,limit).filter(direct).forEach(i => { if ($('selectAll').checked) selected.add(i.src); else selected.delete(i.src); }); render();
  });
  $('downloadSelected').addEventListener('click', async () => {
    const items = [...data.images,...data.videos].filter(i => selected.has(i.src) && direct(i));
    downloading = true; updateSelection(); let success = 0;
    for (const item of items) {
      try { await download(item); selected.delete(item.src); success++; } catch (_) {}
    }
    downloading = false; render(); message(success + ' downloads iniciados.' + (items.length > success ? ' ' + (items.length - success) + ' falharam; continuam selecionados.' : ''));
  });
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    $('pageHost').textContent = tab?.url ? new URL(tab.url).hostname || 'Página local' : 'Página atual';
    await load(true);
    const poll = setInterval(() => load(), 3000); window.addEventListener('pagehide', () => clearInterval(poll), { once: true });
  } catch (_) { failed = true; render(); }
});
chrome.runtime.onMessage.addListener(request => {
  if (request.action === 'youtube_job_updated') {
    if (data.videos.some(item => item.src === request.url)) { youtubeJob = request; render(); }
    if (request.state === 'done') message('Vídeo guardado em Downloads/MediaDownloader.');
    if (request.state === 'error') message(request.error || 'O download do YouTube falhou.');
  }
});
