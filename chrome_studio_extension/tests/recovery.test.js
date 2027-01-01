import test from 'node:test';
import assert from 'node:assert/strict';
import {ObservationRecovery} from '../extension/studio-recovery.js';
import {StudioNavigator,WORKSPACE_TITLE} from '../extension/studio-navigation.js';

test('recovery backs off after 90 active seconds and discounts suspension',()=>{
  let now=0;const clock=new ObservationRecovery(()=>now);clock.lost();
  now=1000;clock.lost();assert.equal(clock.delay(),1000);
  now=8000;clock.lost();assert.equal(clock.delay(),2000);
  now+=3600000;clock.lost();assert.ok(clock.elapsed<15000);
  for(let i=0;i<20;i++){now+=5000;clock.lost();}
  assert.equal(clock.status(),'stale');assert.equal(clock.delay(),30000);
  clock.observe({phase:'uploading',percent:50});assert.equal(clock.elapsed,0);assert.equal(clock.delay(),1500);
});

test('refreshes are bounded, and unchanged progress does not pretend to be new progress',()=>{
  let now=0;const clock=new ObservationRecovery(()=>now);clock.observe({phase:'uploading',percent:12});
  now=15000;assert.equal(clock.refreshAllowed(),true);clock.refreshed();
  now=16000;assert.equal(clock.refreshAllowed(),false);
  now=30000;clock.observe({phase:'uploading',percent:12});assert.equal(clock.staleProgress(),true);
  clock.refreshed();now=60000;assert.equal(clock.refreshAllowed(),false);
  now=75000;assert.equal(clock.refreshAllowed(),true);
});

/** O navegador simulado tem só duas páginas próprias e nenhum acesso ao perfil pessoal. */
function fixture(){
  const channel='UC'+'a'.repeat(22),video='abcdefghijk',storage={},session={},tabs=[{id:1,groupId:7,windowId:1,url:'https://studio.youtube.com/channel/'+channel,status:'complete'}];
  const updates=[],tokens=new Map(),unsafe=new Set();let missing=true;
  const local={async get(key){return {[key]:storage[key]};},async set(value){Object.assign(storage,value);}};
  const api={storage:{local,session:{async get(key){return {[key]:session[key]};},async set(value){Object.assign(session,value);}}},
    tabGroups:{async query(){return [{id:7,windowId:1,title:WORKSPACE_TITLE}];}},
    tabs:{async query(){return tabs;},async group(){return 7;},async create(info){const tab={id:tabs.length+1,groupId:7,windowId:1,status:'complete',...info};tabs.push(tab);return tab;},
      async get(id){return tabs.find(tab=>tab.id===id);},async update(id,info){updates.push([id,info]);tokens.delete(id);return Object.assign(tabs.find(tab=>tab.id===id),info);}}};
  const snapshot=()=>({channel_id:channel,video_id:missing?null:video,matched:!missing,phase:'uploading',percent:14});
  const call=async(id,action,data)=>{
    if(action==='arm_inspection'){if(unsafe.has(id))throw new Error('Esta aba não é segura');tokens.set(id,data.token);return {safe:true,token:data.token};}
    if(action==='inspection_status')return {safe:!unsafe.has(id)&&tokens.has(id),token:tokens.get(id)};
    return snapshot();
  };
  const nav=()=>new StudioNavigator(api,async()=>snapshot());
  return {nav,api,storage,session,tabs,updates,tokens,unsafe,call,job:{channel_id:channel,video_id:video},show:()=>{missing=false;}};
}

test('only the app verification tab is refreshed (F5); the upload page is never touched',async()=>{
  const f=fixture(),nav=f.nav();
  await nav.observeVideo(f.job,1,f.call);
  assert.equal(f.tabs.length,2);
  await nav.observeVideo(f.job,1,f.call,{refresh:true});
  assert.ok(f.updates.length>=1);assert.ok(f.updates.every(([id])=>id===2));
  f.show();for(let i=0;i<3&&!(await nav.observeVideo(f.job,1,f.call))?.video_id;i++);
  f.unsafe.add(2);await nav.observeVideo(f.job,1,f.call,{refresh:true});
  // A verificação é da app: leva F5 em vez de abrir mais separadores. O separador de envio fica intacto.
  assert.equal(f.tabs.length,2);assert.ok(f.updates.every(([id])=>id===2));
  assert.equal(f.tabs[0].url,'https://studio.youtube.com/channel/'+f.job.channel_id);
});

test('a worker restart reuses protected roles, but a browser restart cannot trust recycled tab IDs',async()=>{
  const f=fixture();await f.nav().observeVideo(f.job,1,f.call);
  await f.nav().observeVideo(f.job,1,f.call);assert.equal(f.tabs.length,2);
  await f.nav().observeVideo(f.job,1,f.call);assert.equal(f.tabs.length,2);
  delete f.session.studio_session;
  // Depois de reiniciar o Chrome, o ID guardado não é de confiança: a verificação é refeita (F5), sem abrir mais separadores.
  await f.nav().observeVideo(f.job,1,f.call);assert.equal(f.tabs.length,2);
  assert.ok(f.updates.every(([id])=>id!==1));
});

test('F5 loses the token and preserves that page while preparing one replacement inspector',async()=>{
  const f=fixture(),nav=f.nav();await nav.observeVideo(f.job,1,f.call);await nav.observeVideo(f.job,1,f.call);
  f.tokens.delete(2);await nav.observeVideo(f.job,1,f.call);await nav.observeVideo(f.job,1,f.call);
  // Sem token, a mesma verificação leva F5 (nunca a de envio) em vez de abrir uma terceira página.
  assert.equal(f.tabs.length,2);assert.ok(f.updates.every(([id])=>id===2));
});

test('a Contents page showing another tab uploading still serves as the verification tab',async()=>{
  const {ownsUpload}=await import('../extension/studio-navigation.js');
  // Linha "a carregar" na lista de Conteúdo (o envio está noutro separador): não é dona do envio.
  assert.equal(ownsUpload({active_upload:true,upload_dialog:false,has_selected_file:false}),false);
  // Diálogo com ficheiro, ou com o ID e a carregar: é o separador do envio e nunca leva F5.
  assert.equal(ownsUpload({has_selected_file:true}),true);
  assert.equal(ownsUpload({upload_dialog:true,active_upload:true}),true);
  assert.equal(ownsUpload({upload_dialog:true,video_id:'abcdefghijk'}),true);
  assert.equal(ownsUpload(null),false);
});
