import test from 'node:test';
import assert from 'node:assert/strict';
import {NativeClient} from '../extension/native-client.js';
import {VERSION} from '../extension/core.js';
const tick=()=>new Promise(resolve=>setTimeout(resolve,10));

/** Simula Chrome Storage e Native Messaging sem ler o perfil real do utilizador. */
function fake(){
  const data={},sent=[],acks=[],events=new Set();let hold=false,port,reject=false,legacy=false;
  const api={runtime:{connectNative(){
    const messageListeners=[],disconnectListeners=[];
    port={onMessage:{addListener:fn=>messageListeners.push(fn)},onDisconnect:{addListener:fn=>disconnectListeners.push(fn)},
      postMessage(message){sent.push(message);const reply=()=>messageListeners.forEach(fn=>fn({id:message.id,ok:true,result:message.command==='hello'?(legacy?{protocol:1,version:'0.6.0'}:{protocol:1,version:VERSION,write_compatible:true,capabilities:['observation_fencing']}):{job:{state:'uploading'}}}));
        if(message.command==='report'){if(reject){queueMicrotask(()=>messageListeners.forEach(fn=>fn({id:message.id,ok:false,retryable:false,error:'Evento recusado'})));return;}events.add(message.args.event_id);if(hold){acks.push(reply);return;}}queueMicrotask(reply);},
      disconnect(){disconnectListeners.forEach(fn=>fn());}};return port;
  }},storage:{local:{async get(keys){const names=typeof keys==='string'?[keys]:keys;return structuredClone(Object.fromEntries(names.filter(key=>key in data).map(key=>[key,data[key]])));},async set(value){Object.assign(data,structuredClone(value));}}}};
  return {api,data,sent,events,acks,legacy:value=>{legacy=value;},hold:value=>{hold=value;},reject:value=>{reject=value;},port:()=>port};
}
test('critical report waits for durable acknowledgement before resolving',async()=>{
  const mock=fake(),client=new NativeClient(mock.api);await client.connect();mock.hold(true);let resolved=false;
  const report=client.report('job','attempt_started',{}).then(()=>{resolved=true;});await tick();
  assert.equal(resolved,false);assert.equal(mock.data.bridge_outbox.length,1);
  mock.acks.shift()();await report;assert.equal(mock.data.bridge_outbox.length,0);mock.port().disconnect();
});

test('an older host cannot authorise actions requiring observation fencing',async()=>{
  const mock=fake();mock.legacy(true);const client=new NativeClient(mock.api);
  await assert.rejects(()=>client.connect(),/mesma atualização/);
  assert.equal(client.info,null);assert.equal(mock.sent.some(message=>message.command==='claim'),false);
});
test('a lost acknowledgement replays the same event ID after reconnect',async()=>{
  const mock=fake(),client=new NativeClient(mock.api);await client.connect();mock.hold(true);
  const report=client.report('job','upload_received',{receipt:{}});const rejection=assert.rejects(report);await tick();
  const stable=mock.data.bridge_outbox[0].event_id;mock.port().disconnect();await rejection;
  mock.hold(false);await client.flush();assert.equal(mock.events.size,1);assert.equal(mock.data.bridge_outbox.length,0);
  assert.equal(mock.sent.filter(item=>item.command==='report').at(-1).args.event_id,stable);mock.port().disconnect();
});
test('simultaneous critical reports do not resolve while either is unacknowledged',async()=>{
  const mock=fake(),client=new NativeClient(mock.api);await client.connect();
  await Promise.all([client.report('job','attempt_started',{}),client.report('job','settings_applied',{})]);
  assert.equal(mock.events.size,2);assert.equal(mock.data.bridge_outbox.length,0);mock.port().disconnect();
});
test('permanent rejection is preserved without blocking future valid reports',async()=>{
  const mock=fake(),client=new NativeClient(mock.api);await client.connect();mock.reject(true);
  await assert.rejects(client.report('job','attempt_started',{}),/recusado/);
  assert.equal(mock.data.bridge_rejected_events.length,1);assert.equal(mock.data.bridge_outbox.length,0);
  mock.reject(false);await client.report('job','review_required',{});assert.equal(mock.events.size,1);mock.port().disconnect();
});

test('a definitive refusal from the shared outbox is attributed only to its own event; the other caller sees it as passing',async()=>{
  const mock=fake(),client=new NativeClient(mock.api);await client.connect();mock.reject(true);
  const [first,second]=await Promise.allSettled([client.report('job','ui_delivery_confirmed',{}),client.report('job','ui_notice',{})]);
  assert.equal(first.status,'rejected');assert.equal(second.status,'rejected');
  assert.equal(first.reason.ownRefusal,true);assert.equal(first.reason.retryable,false);
  assert.equal(first.reason.eventId,first.reason.refusedEventId);
  assert.notEqual(second.reason.eventId,first.reason.eventId,'cada chamador recebe o próprio eventId');
  assert.notEqual(first.reason,second.reason,'o erro partilhado não é alterado por outro chamador');
  assert.equal(second.reason.ownRefusal,false,"a recusa foi do 1.º evento (cabeça da fila)");
  assert.match(second.reason.message,/Evento recusado/);
  mock.port().disconnect();
});
