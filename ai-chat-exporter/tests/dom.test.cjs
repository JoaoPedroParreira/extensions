const test=require('node:test');const assert=require('node:assert/strict');const {chromium}=require('playwright');const path=require('node:path');let browser;
test.before(async()=>{browser=await chromium.launch({headless:true,channel:'chrome'});});test.after(async()=>{await browser?.close();});
async function fixture(html){const page=await browser.newPage();await page.route('https://chatgpt.com/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:html}));await page.goto('https://chatgpt.com/c/test');await page.addScriptTag({path:path.resolve('exporter_dom.js')});return page;}
test('Página inicial e barra lateral não são mensagens',async()=>{const p=await fixture('<aside><div class="text-base">Sem projetos</div><a href="/c/abc"><div class="text-base">Política Geral Dúvidas</div></a><div data-message-author-role="user">Falso</div></aside><main><div class="text-base">Por onde começamos?</div></main>');assert.equal(await p.evaluate(()=>AIExporterDOM.messageCandidates(document,location.hostname).length),0);await p.close();});
test('Só extrai mensagens dentro da conversa, em ordem, sem duplicados',async()=>{const p=await fixture('<nav><div data-message-author-role="user">Título lateral</div></nav><main><div data-message-author-role="user">Pergunta real</div><div data-message-author-role="assistant">Resposta real<div data-message-author-role="assistant">continuação</div></div></main>');const result=await p.evaluate(()=>AIExporterDOM.messageCandidates(document,location.hostname).map(m=>({role:m.role,text:m.el.textContent})));assert.deepEqual(result,[{role:'User',text:'Pergunta real'},{role:'AI',text:'Resposta realcontinuação'}]);await p.close();});
test('Pesquisa ultrapassa 55 conversas e acumula listas virtualizadas de altura fixa',async()=>{const p=await fixture('<div id="scroller" style="height:100px;overflow-y:auto"><nav style="height:200px"></nav></div><main><a href="/c/not-history">Ligação numa resposta</a></main>');const result=await p.evaluate(async()=>{
 const nav=document.querySelector('nav');let batch=0,ticks=0;const draw=()=>{nav.innerHTML=Array.from({length:10},(_,i)=>`<a href="/c/chat-${batch*10+i}">Conversa ${batch*10+i}</a>`).join('');};draw();
 const scroller=document.querySelector('#scroller');scroller.scrollTop=25;
 const result=await AIExporterDOM.scanHistory({doc:document,win:window,wait:async()=>{ticks++;if(ticks%3===0&&batch<11){batch++;draw();}},onProgress:()=>{},maxRounds:100,quietRounds:8});
 return {count:result.chats.length,limited:result.limited,restored:scroller.scrollTop,urls:result.chats.map(c=>c.url)};
});assert.equal(result.count,120);assert.equal(result.limited,false);assert.equal(result.restored,25);assert.ok(!result.urls.some(url=>url.includes('not-history')));await p.close();});
test('Limite de pesquisa é reportado e o scroll é restaurado',async()=>{const p=await fixture('<aside style="height:100px;overflow:auto"><div style="height:2000px"><a href="/c/abc">Conversa</a></div></aside><main></main>');const result=await p.evaluate(()=>AIExporterDOM.scanHistory({doc:document,win:window,wait:async()=>{},maxRounds:1}));assert.equal(result.limited,true);assert.equal(result.chats.length,1);await p.close();});

test('Content script recusa exportar títulos laterais pela ação copiar',async()=>{
 const p=await fixture('<aside><div class="text-base">Sem projetos</div><a href="/c/abc"><div class="text-base">Política Geral Dúvidas</div></a></aside><main></main>');
 await p.evaluate(()=>{window.chrome={runtime:{onMessage:{addListener:fn=>window.exportListener=fn}},storage:{local:{set:async()=>{}}}};});
 await p.addScriptTag({path:path.resolve('content.js')});
 const result=await p.evaluate(()=>new Promise(resolve=>window.exportListener({action:'copy'},{},resolve)));
 assert.match(result.error,/Não foram encontradas mensagens/);assert.equal(result.data,undefined);await p.close();
});
test('Content script exporta a conversa real e exclui os títulos laterais',async()=>{
 const p=await fixture('<aside><div class="text-base">Sem projetos</div><a href="/c/abc">Política Geral Dúvidas</a></aside><main><div data-message-author-role="user"><p>Pergunta real</p></div><div data-message-author-role="assistant"><p>Resposta real</p></div></main>');
 await p.evaluate(()=>{window.chrome={runtime:{onMessage:{addListener:fn=>window.exportListener=fn}},storage:{local:{set:async()=>{}}}};});await p.addScriptTag({path:path.resolve('content.js')});
 const result=await p.evaluate(()=>new Promise(resolve=>window.exportListener({action:'copy'},{},resolve)));
 assert.match(result.data,/Pergunta real/);assert.match(result.data,/Resposta real/);assert.doesNotMatch(result.data,/Sem projetos|Política Geral/);await p.close();
});

test('Exportação PDF contabiliza imagens válidas, indisponíveis e grandes sem repetir mensagens',async()=>{
 const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+oP2cAAAAASUVORK5CYII=';
 const p = await fixture(`<main><div data-message-author-role="user"><p>Pergunta única</p><img src="${png}" alt="Válida"><img src="/expired.jpg" alt="Expirada"><img src="/big.jpg" alt="Grande"></div></main>`);
 try {
  await p.evaluate(() => {
   window.chrome = {
    runtime: {
     onMessage: {addListener: fn => window.exportListener=fn},
     async sendMessage(request) {
      if (request.action === 'export_result') window.exported=request;
      if (request.action === 'fetch_image') return request.url.endsWith('/big.jpg') ? {tooLarge:true} : {error:'HTTP 404'};
     }
    },
    storage:{local:{set:async()=>{}}}
   };
  });
  await p.addScriptTag({path:path.resolve('content.js')});
  await p.evaluate(() => window.exportListener({action:'export_to_storage',jobId:'test',format:'pdf'}, {}, () => {}));
  await p.waitForFunction(() => window.exported);
  const {record} = await p.evaluate(() => window.exported);
  assert.deepEqual(record.imageCounts,{captured:1,unavailable:1,oversized:1});
  assert.equal(record.messages.length,1);
  assert.match(record.messages[0].html,/data:image\/png/);
  assert.match(record.messages[0].html,/Imagem indisponível: Expirada/);
  assert.match(record.messages[0].html,/Imagem omitida pelo tamanho: Grande/);
 } finally { await p.close(); }
});
