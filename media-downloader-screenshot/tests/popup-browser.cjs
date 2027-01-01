const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');

test('popup accounts for hidden selections and restores batch progress after reopening', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const root = path.resolve(__dirname, '..');
    let batch;
    const context = await browser.newContext();
    await context.route('https://popup.test/**', async route => {
      const file = path.basename(new URL(route.request().url()).pathname);
      if (!['popup.html','popup.css','popup.js','media-utils.js'].includes(file)) return route.abort();
      const contentType = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript' }[path.extname(file)];
      await route.fulfill({ contentType, body: await fs.readFile(path.join(root,file)) });
    });
    await context.route('https://media.test/**', route => route.abort());
    await context.exposeBinding('popupMessage', async (_, request) => {
      if (request.action === 'get_sniffed_media') return {videos:[]};
      if (request.action === 'start_batch') {
        batch = {items:request.urls.map((url,index) => ({url,state:index?'complete':'in_progress'}))};
      }
      return {ok:true};
    });
    await context.exposeBinding('readBatch', () => batch);
    await context.addInitScript(() => {
      const tab = {id:1,url:'https://media.test/'};
      window.chrome = {
        runtime: {sendMessage: window.popupMessage,onMessage:{addListener(){}}},
        storage: {session:{get:async()=>({'media-batch':await window.readBatch()})},onChanged:{addListener(){}}},
        tabs: {get:async()=>tab,query:async()=>[tab],sendMessage:async()=>({
          pageUrl:tab.url,
          images:Array.from({length:61},(_,index)=>({type:'image',src:`https://media.test/image-${index}.jpg`,width:500,height:500})),
          videos:[{type:'video',src:'https://media.test/video.mp4',mediaType:'video'}]
        })}
      };
    });
    const page = await context.newPage();
    await page.goto('https://popup.test/popup.html');
    await page.locator('#selectAll').check();
    assert.equal(await page.locator('#downloadSelected').textContent(),'Descarregar (60)');
    await page.locator('#moreBtn').click();
    await page.locator('[aria-label="Selecionar image-60.jpg"]').check();
    await page.locator('[data-tab="videos"]').click();
    await page.locator('#selectAll').check();
    assert.match(await page.locator('#selectionDetails').textContent(), /^61 selecionados/);
    await page.locator('#search').fill('other');
    assert.match(await page.locator('#selectionDetails').textContent(), /^62 selecionados/);
    await page.locator('#downloadSelected').click();
    await page.waitForFunction(() => document.getElementById('batchProgress').textContent.includes('62 ficheiros'));
    assert.equal(batch.items.length,62);
    assert.equal(new Set(batch.items.map(item => item.url)).size,62);
    await page.close();
    const reopened = await context.newPage();
    await reopened.goto('https://popup.test/popup.html');
    await reopened.waitForFunction(() => document.getElementById('batchProgress').textContent.includes('1 em curso, 61 guardados'));
  } finally { await browser.close(); }
});
