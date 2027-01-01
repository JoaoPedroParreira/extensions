const test=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');
function setup() {
 const data = {preferences: {theme: 'dark'}};
 const downloads = [], removed = [], handlers = {};
 const controls = {downloadState:'complete'};
 let id = 10;
 const event = key => ({addListener: fn => handlers[key] = fn});
 const chrome = {
  storage: {local: {
   get: async key => ({[key]:structuredClone(data[key])}),
   set: async items => {
    if (controls.rejectRecord && items.exportJob?.records?.length && items.exportJob.status === 'running') throw Error('Quota');
    Object.assign(data,structuredClone(items));
   },
   remove: async key => delete data[key]
  }},
  tabs: {
   create: async opts => ({id:id++,status:'loading',...opts}), get: async id => ({id,status:'complete'}),
   remove: async id => removed.push(id), sendMessage: async () => ({ok:true}),
   onUpdated:event('updated'), onRemoved:event('removed')
  },
  alarms: {create:async()=>{},clear:async()=>{},onAlarm:event('alarm')},
  scripting: {executeScript:async()=>{}},
  downloads: {
   download: async opts => {
    if (controls.downloadState === 'prompt_cancelled') throw Error('USER_CANCELED');
    return downloads.push(opts);
   },
   search: async () => [{state:controls.downloadState}],
   onChanged:event('download')
  },
  runtime:{getURL:x=>'chrome-extension://test/'+x,onMessage:event('message'),onStartup:event('startup')}
 };
 function restart() {
  vm.runInNewContext(fs.readFileSync('background.js','utf8'),{chrome,crypto:require('node:crypto').webcrypto,URL,console,setTimeout,fetch,AbortSignal,Uint8Array,btoa});
 }
 restart();
 async function send(request,sender={}) {
  const result = await new Promise(resolve=>handlers.message(request,sender,resolve));
  await new Promise(resolve=>setImmediate(resolve));
  return result;
 }
 return {data,downloads,removed,send,handlers,restart,controls};
}
test('Exportação única preserva o separador e preferências',async()=>{const x=setup();assert.equal((await x.send({action:'start_batch',urls:['https://chatgpt.com/c/a'],format:'markdown',sourceTab:7})).ok,true);const id=x.data.exportJob.id;await x.send({action:'export_result',jobId:id,record:{title:'Teste',url:'https://chatgpt.com/c/a',messages:[{role:'User',content:'Olá',text:'Olá'}]}},{tab:{id:7}});assert.equal(x.data.exportJob.status,'done');assert.equal(x.downloads.length,1);assert.equal(x.removed.length,0);assert.equal(x.data.preferences.theme,'dark');assert.match(decodeURIComponent(x.downloads[0].url),/Olá/);});
test('Resultados de outros separadores e duplicados são ignorados',async()=>{const x=setup();await x.send({action:'start_batch',urls:['https://chatgpt.com/c/a'],format:'json',sourceTab:7});const jobId=x.data.exportJob.id;const record={title:'Teste',messages:[]};await x.send({action:'export_result',jobId,record},{tab:{id:99}});assert.equal(x.data.exportJob.records.length,0);await x.send({action:'export_result',jobId,record},{tab:{id:7}});await x.send({action:'export_result',jobId,record},{tab:{id:7}});assert.equal(x.downloads.length,1);});
test('PDF mantém dados até o gerador terminar e não descarrega texto vazio',async()=>{const x=setup();await x.send({action:'start_batch',urls:['https://claude.ai/chat/a'],format:'pdf',sourceTab:7});await x.send({action:'export_result',jobId:x.data.exportJob.id,record:{title:'Imagem',messages:[{role:'AI',html:'<img src="data:image/png;base64,AA==">'}]}},{tab:{id:7}});assert.equal(x.data.exportJob.status,'rendering');assert.equal(x.data.pendingPdf.records.length,1);assert.equal(x.downloads.length,0);assert.match(x.data.pendingPdf.records[0].messages[0].html,/data:image/);});
test('Falha e timeout concluem sem apagar preferências',async()=>{const x=setup();await x.send({action:'start_batch',urls:['https://gemini.google.com/app/a'],format:'pdf'});await x.handlers.alarm({name:x.data.exportJob.alarm});assert.equal(x.data.exportJob.status,'error');assert.equal(x.removed.length,1);assert.equal(x.data.preferences.theme,'dark');});
test('Rejeita páginas não suportadas e trabalhos simultâneos',async()=>{const x=setup();assert.ok((await x.send({action:'start_batch',urls:['https://example.com'],format:'pdf'})).error);await x.send({action:'start_batch',urls:['https://chatgpt.com/c/a'],format:'pdf'});assert.ok((await x.send({action:'start_batch',urls:['https://chatgpt.com/c/b'],format:'pdf'})).error);});

test('Lote de várias conversas guarda cada resultado e respeita a ordem',async()=>{
 const x=setup();await x.send({action:'start_batch',urls:['https://chatgpt.com/c/a','https://chatgpt.com/c/b'],format:'markdown'});
 const jobId=x.data.exportJob.id;const first=x.data.exportJob.activeTab;
 await x.send({action:'export_result',jobId,record:{title:'Primeira',url:'https://chatgpt.com/c/a',messages:[{role:'User',content:'Pergunta A',text:'Pergunta A'}]}},{tab:{id:first}});
 assert.equal(x.data.exportJob.status,'running');assert.notEqual(x.data.exportJob.activeTab,first);assert.equal(x.downloads.length,0);
 await x.send({action:'export_result',jobId,record:{title:'Segunda',url:'https://chatgpt.com/c/b',messages:[{role:'AI',content:'Resposta B',text:'Resposta B'}]}},{tab:{id:x.data.exportJob.activeTab}});
 assert.equal(x.data.exportJob.status,'done');assert.equal(x.downloads.length,1);assert.equal(x.removed.length,2);const output=decodeURIComponent(x.downloads[0].url);assert.match(output,/Pergunta A/);assert.match(output,/Resposta B/);assert.ok(output.indexOf('Primeira')<output.indexOf('Segunda'));
});

test('Gravação interrompida ou cancelada é recuperável mesmo após reinício do worker', async () => {
 const x = setup();
 const url = 'https://chatgpt.com/c/a';
 x.controls.downloadState = 'prompt_cancelled';
 await x.send({action:'start_batch',urls:[url],format:'json',sourceTab:7});
 await x.send({action:'export_result',jobId:x.data.exportJob.id,record:{title:'Teste',messages:[]}},{tab:{id:7}});
 assert.equal(x.data.exportJob.status,'save_error');
 assert.equal(x.data.exportJob.records.length,1);
 x.controls.downloadState = 'in_progress';
 await x.send({action:'retry_save'});
 assert.equal(x.data.exportJob.status,'saving');
 assert.equal(x.data.exportJob.downloadId,1);
 x.restart();
 x.controls.downloadState = 'interrupted';
 await x.handlers.download({id:1});
 assert.equal(x.data.exportJob.status,'save_error');
 assert.equal(x.data.exportJob.records.length,1);
 x.controls.downloadState = 'complete';
 await x.send({action:'retry_save'});
 assert.equal(x.data.exportJob.status,'done');
 assert.equal(x.data.exportJob.records.length,0);
});

test('Inícios e resultados concorrentes avançam o lote uma única vez', async () => {
 const x = setup();
 const urls = ['https://chatgpt.com/c/a','https://chatgpt.com/c/b'];
 const starts = await Promise.all([x.send({action:'start_batch',urls,format:'json'}),x.send({action:'start_batch',urls,format:'text'})]);
 assert.equal(starts.filter(result => result.ok).length,1);
 const {id:jobId,activeTab,alarm} = x.data.exportJob;
 await Promise.all([
  x.send({action:'export_result',jobId,record:{title:'Primeira',messages:[]}},{tab:{id:activeTab}}),
  x.handlers.alarm({name:alarm}),
  x.handlers.removed(activeTab)
 ]);
 assert.equal(x.data.exportJob.records.length,1);
 assert.equal(x.data.exportJob.errors.length,0);
 assert.equal(x.data.exportJob.activeTab,activeTab+1);
 await x.send({action:'cancel_export'});
 await x.send({action:'export_result',jobId,record:{title:'Segunda',messages:[]}},{tab:{id:activeTab+1}});
 assert.equal(x.data.exportJob.status,'cancelled');
 assert.equal(x.data.exportJob.records.length,0);
 assert.equal(x.downloads.length,0);
});

test('Falha de armazenamento de uma conversa não bloqueia o lote', async () => {
 const x = setup();
 x.controls.rejectRecord = true;
 await x.send({action:'start_batch',urls:['https://chatgpt.com/c/a'],format:'pdf',sourceTab:7});
 await x.send({action:'export_result',jobId:x.data.exportJob.id,record:{title:'Teste',messages:[]}},{tab:{id:7}});
 assert.equal(x.data.exportJob.status,'error');
 assert.match(x.data.exportJob.error,/Quota/);
 assert.equal(x.removed.length,0);
});
