import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

/** Reproduz a linha das capturas num Chrome descartável, sem pedidos à conta YouTube. */
test('an uploaded row is recognised from its own date column, thumbnail duration and visibility',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  const channel='UC'+'a'.repeat(22),video='abcdefghijk';
  try{
    const context=await browser.newContext();
    const row=(id,title)=>`<ytcp-video-row><a id="video-title" href="/video/${id}/edit">${title}</a>
      <ytcp-video-thumbnail><div class="thumbnail"><span class="timestamp">5:07:32</span></div></ytcp-video-thumbnail>
      <div class="tablecell-visibility">Não listado</div><div class="tablecell-date"><span>29/10/2026</span><div class="status">Carregado</div></div></ytcp-video-row>`;
    const html=`<meta charset="utf-8"><style>ytcp-video-row,ytcp-video-thumbnail{display:block}</style><a href="/channel/${channel}">Canal</a>${row(video,'Mesmo título')}${row('zyxwvutsrqp','Mesmo título')}`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel+'/videos/upload');
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const snapshot=()=>page.evaluate(id=>VideoStudioContent.snapshot({video_id:id}),video);
    let state=await snapshot();assert.equal(state.video_id,video);assert.equal(state.availability_confirmed,true,JSON.stringify(state));
    assert.equal(state.phase,'complete');assert.equal(state.duration_text,'5:07:32');assert.equal(state.privacy,'unlisted');
    assert.equal(state.percent,null);assert.equal(state.cancel_available,false);

    await page.evaluate(()=>{const row=document.querySelector('ytcp-video-row');row.querySelector('.status').textContent='Pendente';row.insertAdjacentHTML('beforeend','<p>Carregado · Não listado · 5:07:32</p>');});
    assert.equal((await snapshot()).availability_confirmed,false);
    await page.locator('ytcp-video-row').first().locator('.status').evaluate(node=>node.textContent='Carregado');
    await page.locator('ytcp-video-row').first().evaluate(row=>row.insertAdjacentHTML('beforeend','<div id="progress-label">O processamento começará em breve.</div>'));
    state=await snapshot();assert.equal(state.phase,'processing_queued');assert.equal(state.availability_confirmed,false);
    await page.locator('#progress-label').evaluate(node=>node.remove());
    await page.locator('ytcp-video-row').first().evaluate(row=>row.insertAdjacentHTML('beforeend','<button>Cancelar carregamento</button>'));
    assert.equal((await snapshot()).availability_confirmed,false);
    await page.locator('button').evaluate(node=>node.remove());
    await page.locator('ytcp-video-row').first().evaluate(row=>row.insertAdjacentHTML('beforeend','<span class="video-duration">1:00</span>'));
    assert.equal((await snapshot()).duration_text,'');
    await page.locator('.video-duration').evaluate(node=>node.remove());
    await page.locator('ytcp-video-row').first().locator('.tablecell-visibility').evaluate(node=>node.textContent='Pendente');
    assert.equal((await snapshot()).availability_confirmed,false);
    await page.locator('ytcp-video-row').first().evaluate(row=>row.after(row.cloneNode(true)));
    state=await snapshot();assert.equal(state.ambiguous_video,true);assert.equal(state.matched,false);
  }finally{await browser.close();}
});

test('gallery presence paginates only a token-protected table and refuses a changed page or upload dialog',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const channel='UC'+'a'.repeat(22),video='abcdefghijk';
    const context=await browser.newContext();
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:`<meta charset="utf-8">
      <style>ytcp-video-row,ytcp-table-footer,ytcp-uploads-dialog{display:block}</style>
      <ytcp-video-row><a href="/video/${video}/edit">Título</a><span class="video-duration">0:30</span>
      <div class="tablecell-visibility">Não listado</div><div class="tablecell-date">Carregado</div></ytcp-video-row>
      <button id="next-page" onclick="window.wrongClick=true">Seguinte do formulário</button>
      <ytcp-table-footer><button id="navigate-after" aria-label="Próxima página" onclick="document.querySelector('ytcp-video-row a').href='/video/zyxwvutsrqp/edit'">Próxima</button></ytcp-table-footer>`}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel+'/videos/upload');
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const token='a'.repeat(32);
    await page.evaluate(token=>VideoStudioContent.armInspection(token),token);
    const state=await page.evaluate(({token,video})=>VideoStudioContent.presenceSnapshot(token,[video]),{token,video});
    assert.equal(state.ready,true);assert.equal(state.videos[0].availability_confirmed,true);
    await assert.rejects(()=>page.evaluate(()=>VideoStudioContent.presenceSnapshot('b'.repeat(32),['abcdefghijk'])),/autorizada/);
    assert.equal((await page.evaluate(({token,key})=>VideoStudioContent.nextPresencePage(token,key),{token,key:state.page_key})).advanced,true);
    assert.equal(await page.evaluate(()=>window.wrongClick),undefined);
    await assert.rejects(()=>page.evaluate(({token,key})=>VideoStudioContent.nextPresencePage(token,key),{token,key:state.page_key}),/contexto/);
    await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<ytcp-uploads-dialog>Upload em curso</ytcp-uploads-dialog>'));
    await assert.rejects(()=>page.evaluate(token=>VideoStudioContent.presenceSnapshot(token,['abcdefghijk']),token),/autorizada/);
  }finally{await browser.close();}
});
