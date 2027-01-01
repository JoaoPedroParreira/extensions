'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
function youtubeUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'www.youtube.com' || url.pathname !== '/watch') return null;
    const id = url.searchParams.get('v');
    return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? 'https://www.youtube.com/watch?v=' + id : null;
  } catch (_) { return null; }
}
function downloadArgs(url, config) {
  const normalized = youtubeUrl(url);
  if (!normalized) throw new Error('Ligação do YouTube inválida.');
  return ['--ignore-config', '--no-playlist', '--no-progress', '--no-overwrites',
    '--js-runtimes', 'node:' + process.execPath, '--ffmpeg-location', config.ffmpeg,
    '-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b', '--merge-output-format', 'mp4',
    '--windows-filenames', '--trim-filenames', '180',
    '-P', config.outputDirectory || path.join(os.homedir(), 'Downloads', 'MediaDownloader'),
    '-o', '%(title)s [%(id)s].%(ext)s', '--print', 'after_move:filepath', '--', normalized];
}
function frame(data) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  const header = Buffer.alloc(4); header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}
function start() {
  let buffer = Buffer.alloc(0), child = null, handled = false;
  const send = data => process.stdout.write(frame(data));
  function handle(message) {
    if (handled) { send({ state: 'error', error: 'Só é permitido um pedido por ligação.' }); return; }
    handled = true;
    let config;
    try {
      config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
      if (!fs.existsSync(config.ytdlp) || !fs.existsSync(config.ffmpeg)) throw new Error('missing');
    } catch (_) { send({ state: 'error', setupRequired: true, error: 'Execute a configuração do auxiliar: faltam yt-dlp ou FFmpeg.' }); process.stdin.pause(); return; }
    if (message.action === 'ping') { send({ ready: true }); process.stdin.pause(); return; }
    if (message.action !== 'download') { send({ state: 'error', error: 'Pedido inválido.' }); process.stdin.pause(); return; }
    let args;
    try { args = downloadArgs(message.url, config); }
    catch (e) { send({ state: 'error', error: e.message }); process.stdin.pause(); return; }
    let errorText = '', output = '', settled = false;
    child = spawn(config.ytdlp, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.on('spawn', () => send({ state: 'started' }));
    child.stderr.on('data', bytes => { errorText = (errorText + bytes.toString()).slice(-6000); });
    child.stdout.on('data', bytes => { output = (output + bytes.toString()).slice(-6000); });
    const finish = data => { if (settled) return; settled = true; send(data); child = null; process.stdin.pause(); };
    child.on('error', () => finish({ state: 'error', error: 'Não foi possível executar yt-dlp. Execute novamente a configuração.' }));
    child.on('close', code => {
      if (code === 0) finish({ state: 'done', path: output.trim().split(/\r?\n/).pop() });
      else finish({ state: 'error', error: errorText.trim().slice(-1500) || 'yt-dlp terminou com erro ' + code });
    });
  }
  process.stdin.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (!length || length > 16384) { process.exitCode = 1; process.stdin.destroy(); return; }
      if (buffer.length < length + 4) return;
      const body = buffer.subarray(4, length + 4); buffer = buffer.subarray(length + 4);
      try { handle(JSON.parse(body.toString('utf8'))); }
      catch (_) { send({ state: 'error', error: 'Mensagem inválida.' }); }
    }
  });
  // Closing the popup does not close the background port. Closing Chrome does.
  process.stdin.on('end', () => { if (child) child.kill(); });
  process.stdout.on('error', () => { if (child) child.kill(); process.exit(1); });
}
module.exports = { youtubeUrl, downloadArgs, frame };
if (require.main === module) start();
