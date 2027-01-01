import test from 'node:test';
import assert from 'node:assert/strict';
import {NativeClient,REQUEST_TIMEOUT_MS,MAX_EVENT_TRIES} from '../extension/native-client.js';
import {VERSION,ErrorJournal,explainError,ERRORS_KEY} from '../extension/core.js';

/** 0.11.7: ponte simulada com respostas configuráveis (malformadas, recusas, quedas). */
function fake({hello,answer}={}){
  const data={},sent=[];let port,lastError=null;
  const api={runtime:{get lastError(){return lastError;},connectNative(){
    const messages=[],disconnects=[];
    port={onMessage:{addListener:fn=>messages.push(fn)},onDisconnect:{addListener:fn=>disconnects.push(fn)},
      postMessage(message){sent.push(message);queueMicrotask(()=>{
        if(message.command==='hello'){const result=hello===undefined?{protocol:1,version:VERSION,write_compatible:true,capabilities:['observation_fencing','error_journal']}:hello;
          messages.forEach(fn=>fn({id:message.id,ok:true,result}));return;}
        const reply=answer?answer(message):{ok:true,result:{}};
        if(reply==='exit'){lastError={message:'Native host has exited.'};disconnects.forEach(fn=>fn());lastError=null;return;}
        if(reply)messages.forEach(fn=>fn({id:message.id,...reply}));
      });},
      disconnect(){disconnects.forEach(fn=>fn());}};
    return port;}},
    storage:{local:{async get(keys){const names=typeof keys==='string'?[keys]:keys;return structuredClone(Object.fromEntries(names.filter(key=>key in data).map(key=>[key,data[key]])));},async set(value){Object.assign(data,structuredClone(value));}}}};
  return {api,data,sent,port:()=>port};
}

test('0.11.7: a hello answered with null or garbage gives a clear error and no session',async()=>{
  for(const hello of [null,'texto',42]){
    const mock=fake({hello}),client=new NativeClient(mock.api);
    await assert.rejects(client.connect(),/dados inválidos|incompatível/);assert.equal(client.info,null);
  }
});

test('0.11.7: the request timeout is longer than the bridge waits for a busy database',()=>{
  assert.ok(REQUEST_TIMEOUT_MS>26000,String(REQUEST_TIMEOUT_MS));
});

test('0.11.7: a giant or unserialisable request is refused locally and never closes the bridge',async()=>{
  const mock=fake(),client=new NativeClient(mock.api);await client.connect();
  await assert.rejects(client.raw('report',{payload:{message:'x'.repeat(600*1024)}}),error=>error.retryable===false&&/demasiado grande/.test(error.message));
  const loop={};loop.self=loop;
  await assert.rejects(client.raw('report',loop),error=>error.retryable===false);
  await assert.rejects(client.raw('report',{n:10n}),error=>error.retryable===false);
  assert.equal(mock.sent.filter(item=>item.command==='report').length,0);assert.ok(client.port);
});

test('0.11.7: report trims long texts so no event can exceed the protocol',async()=>{
  const mock=fake(),client=new NativeClient(mock.api);await client.connect();
  await client.report('a'.repeat(32),'ui_notice',{message:'x'.repeat(900000)});
  assert.equal(mock.sent.at(-1).args.payload.message.length,1500);
  assert.deepEqual(Object.keys(mock.sent.at(-1).args).sort(),['event_id','job_id','kind','payload']);
});

test('0.11.7 (B4): an event refused with a "repeatable" error is set aside after 5 tries and does not block the next one',async()=>{
  let refuse=true;const rejected=[];
  const mock=fake({answer:message=>message.command==='report'&&refuse&&message.args.kind==='ui_notice'?{ok:false,retryable:true,error:'[Errno 2] No such file'}:{ok:true,result:{}}});
  const client=new NativeClient(mock.api,()=>{},{rejected:(event,error)=>rejected.push([event.kind,error.message])});await client.connect();
  await assert.rejects(client.report('j','ui_notice',{message:'a'}));
  for(let i=1;i<MAX_EVENT_TRIES;i++){mock.data.bridge_outbox[0].retry_at=0;await assert.rejects(client.flush());}
  assert.equal(mock.data.bridge_outbox.length,0);assert.equal(mock.data.bridge_rejected_events.length,1);
  assert.equal(rejected.length,1);assert.match(rejected[0][1],/5 vezes/);
  await client.report('j','review_required',{message:'b'});
  assert.equal(mock.sent.filter(item=>item.command==='report'&&item.args.kind==='ui_notice').length,MAX_EVENT_TRIES);
});

test('0.11.7: during the backoff the event is not resent at once (no tight loop)',async()=>{
  const mock=fake({answer:message=>message.command==='report'?{ok:false,retryable:true,error:'falha'}:{ok:true,result:{}}});
  const client=new NativeClient(mock.api);await client.connect();
  await assert.rejects(client.report('j','ui_notice',{}));
  await assert.rejects(client.flush(),/nova tentativa dentro de/);
  assert.equal(mock.sent.filter(item=>item.command==='report').length,1);
});

test('0.11.7: a locked database never counts as a try (the event waits for as long as needed)',async()=>{
  const mock=fake({answer:message=>message.command==='report'?{ok:false,retryable:true,error:'A fila local está ocupada por outro processo'}:{ok:true,result:{}}});
  const client=new NativeClient(mock.api);await client.connect();
  for(let i=0;i<8;i++)await assert.rejects(i?client.flush():client.report('j','upload_received',{}));
  assert.equal(mock.data.bridge_outbox.length,1);assert.equal(mock.data.bridge_outbox[0].tries,undefined);
});

test('0.11.7: rejected events are capped at 100 and a queued event can be withdrawn',async()=>{
  const mock=fake({answer:message=>message.command==='report'?{ok:false,retryable:false,error:'recusado'}:{ok:true,result:{}}});
  const client=new NativeClient(mock.api);await client.connect();
  mock.data.bridge_rejected_events=Array.from({length:150},(_,i)=>({event_id:String(i)}));
  await assert.rejects(client.report('j','ui_notice',{}));
  assert.equal(mock.data.bridge_rejected_events.length,100);assert.equal(mock.data.bridge_rejected_events.at(-1).kind,'ui_notice');
  mock.data.bridge_outbox=[{event_id:'x'.repeat(32),kind:'selection_dispatched'}];
  assert.equal(await client.withdraw('x'.repeat(32)),true);assert.equal(await client.withdraw('x'.repeat(32)),false);
  assert.equal(mock.data.bridge_outbox.length,0);
});

test('0.11.7: a bridge that exits explains itself in Portuguese and the failed report keeps its event id',async()=>{
  const mock=fake({answer:message=>message.command==='report'?'exit':{ok:true,result:{}}});
  const client=new NativeClient(mock.api);await client.connect();
  const error=await client.report('j','attempt_started',{}).catch(value=>value);
  assert.match(client.lastError,/fechou-se/);assert.match(client.lastError,/Native host has exited/);
  assert.equal(error.eventId,mock.data.bridge_outbox[0].event_id);
});

test('0.11.7: the error journal dedupes, limits floods, never throws and hands entries over without local fields',async()=>{
  let now=Date.parse('2026-12-09T10:00:00Z');const store={};
  const storage={async get(key){return {[key]:store[key]};},async set(value){Object.assign(store,structuredClone(value));}};
  const journal=new ErrorJournal(storage,{clock:()=>now,version:'0.11.7'});
  await journal.record({flow:'envio',step:'Etapa 6/8',message:'Falhou',job_id:'a'.repeat(32)});
  await journal.record({flow:'envio',step:'Etapa 6/8',message:'Falhou',error:new Error('detalhe')});
  let list=await journal.list();assert.equal(list.length,1);assert.equal(list[0].count,2);assert.equal(list[0].detail,'detalhe');
  for(let i=0;i<40;i++)await journal.record({flow:'worker',message:'Erro '+i});
  list=await journal.list();assert.equal(list.length,20,'no máximo 20 novas por minuto');
  now+=61000;await journal.record({flow:'worker',message:'Depois'});
  assert.match((await journal.list())[0].detail,/omitidas por excesso/);
  const pending=await journal.pending(50);assert.ok(pending.every(item=>!('key' in item)&&!('delivered' in item)));
  await journal.markDelivered(pending.map(item=>item.id));assert.equal((await journal.pending()).length,0);
  const broken=new ErrorJournal({async get(){throw new Error('storage');},async set(){throw new Error('storage');}});
  assert.equal(await broken.record({message:'x'}),null);
  for(let i=0;i<200;i++){now+=61000;await journal.record({flow:'worker',message:'N'+i});}
  assert.ok(store[ERRORS_KEY].length<=80);
});

test('0.11.7: technical Chrome messages are explained in Portuguese',()=>{
  assert.match(explainError(new Error('Specified native messaging host not found.')),/Preparar extensão existente/);
  assert.match(explainError('No tab with id: 9'),/separador/);
  assert.match(explainError(new TypeError("Cannot read properties of undefined (reading 'filter')")),/Erro interno/);
  assert.equal(explainError('Mensagem já clara.'),'Mensagem já clara.');
});
