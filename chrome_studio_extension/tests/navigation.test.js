import test from 'node:test';
import assert from 'node:assert/strict';
import {StudioNavigator,WORKSPACE_TITLE} from '../extension/studio-navigation.js';
const channel='UC'+'a'.repeat(22);

/** Chrome simulado: só as páginas do grupo, com inspeções, reloads e fechos registados. */
function fixture(tabs=[]){
  const snapshots={},inspected=[],reloads=[],removals=[],updates=[],created=[];
  const groups=new Map([[7,{id:7,windowId:1,title:WORKSPACE_TITLE,color:'blue',collapsed:true}]]);
  tabs=tabs.map(tab=>({windowId:1,groupId:7,status:'complete',url:`https://studio.youtube.com/channel/${channel}`,...tab}));
  const api={windows:{async update(){}},
    tabGroups:{async query(){return [...groups.values()];},async update(){}},
    tabs:{
      async query(info={}){
        return tabs.filter(tab=>(info.groupId==null||tab.groupId===info.groupId)
          &&(!info.url||(tab.url||tab.pendingUrl||'').startsWith(info.url.replace('*',''))));
      },
      async group(info){const id=info.groupId??7;for(const tab of tabs)if(info.tabIds.includes(tab.id))tab.groupId=id;return id;},
      async create(info){const tab={id:99+created.length,windowId:1,groupId:-1,status:'loading',...info};created.push(info);tabs.push(tab);return tab;},
      async get(id){const tab=tabs.find(item=>item.id===id);if(!tab)throw new Error('closed');return tab;},
      async update(id,info){updates.push([id,info]);return Object.assign(tabs.find(item=>item.id===id),info);},
      async reload(id){reloads.push(id);return Object.assign(tabs.find(item=>item.id===id),{discarded:false,status:'loading'});},
      async remove(id){removals.push(id);tabs=tabs.filter(item=>item.id!==id);}
    }};
  const nav=new StudioNavigator(api,async id=>{inspected.push(id);return snapshots[id];});
  return {api,nav,tabs,snapshots,inspected,reloads,removals,updates,created};
}

test('a discarded inspector is never returned and a usable tab is adopted instead',async()=>{
  const f=fixture([{id:10,discarded:true,status:'unloaded'},{id:11}]);
  f.nav.inspector=10;f.nav.safeInspector={id:10,token:'t',channel_id:channel,armed:false};
  const tab=await f.nav.verificationTab();
  assert.equal(tab.id,11);assert.equal(f.nav.inspector,11);assert.equal(f.nav.safeInspector,null);
});

test('a tab rejected by the worker is never adopted by the inspector',async()=>{
  const f=fixture([{id:10},{id:11}]);
  f.nav.rejectedTab=tab=>tab.id===10;f.nav.inspector=10;
  const tab=await f.nav.verificationTab();
  assert.notEqual(tab.id,10);assert.equal(tab.id,11);assert.equal(f.nav.inspector,11);
  // Sem alternativa, o papel fica livre em vez de apontar para o separador rejeitado.
  const alone=fixture([{id:10}]);
  alone.nav.rejectedTab=tab=>tab.id===10;alone.nav.inspector=10;
  assert.equal(await alone.nav.verificationTab(),null);assert.equal(alone.nav.inspector,null);
});

test('ensure ignores a discarded Studio tab and returns the other usable one',async()=>{
  const f=fixture([{id:10,discarded:true,status:'unloaded'},{id:11}]);
  f.snapshots[10]={channel_id:channel};f.snapshots[11]={channel_id:channel};
  const result=await f.nav.ensure(channel);
  assert.equal(result.tab_id,11);assert.deepEqual(f.inspected,[11]);assert.equal(f.nav.created,11);
});

test('ensure reloads a discarded created tab once and waits without choosing it',async()=>{
  const f=fixture([{id:10,discarded:true,status:'unloaded'}]);
  f.nav.created=10;f.nav.targeted=false;f.snapshots[10]={channel_id:channel};
  const result=await f.nav.ensure(channel);
  assert.equal(result.waiting,true);assert.equal(result.tab_id,10);
  assert.deepEqual(f.reloads,[10]);assert.deepEqual(f.inspected,[]);
  assert.equal(f.nav.created,10);assert.equal(f.nav.targeted,false);
});

test('a failed reload clears the discarded upload role and opens a fresh tab',async()=>{
  const f=fixture([{id:10,discarded:true,status:'unloaded'}]);
  f.nav.created=10;f.api.tabs.reload=async()=>{throw new Error('sem acesso à página');};
  const result=await f.nav.ensure(channel);
  assert.equal(result.waiting,true);assert.equal(f.created.length,1);
  assert.equal(f.nav.created,99);assert.equal(f.nav.targeted,true);
});

test('ensurePair skips a discarded candidate and clears the discarded upload role',async()=>{
  const f=fixture([{id:10,discarded:true,status:'unloaded'},{id:11}]);
  f.nav.created=10;f.nav.targeted=true;
  f.snapshots[10]={channel_id:channel};f.snapshots[11]={channel_id:channel};
  await f.nav.ensurePair();
  assert.deepEqual(f.inspected,[11]);assert.equal(f.nav.created,11);
});

test('inspectChannel never inspects a discarded verification tab',async()=>{
  const f=fixture([{id:10,discarded:true,status:'unloaded'}]);
  f.nav.created=99;f.nav.inspector=10;f.nav.safeInspector={id:10,token:'t',channel_id:channel};
  assert.equal(await f.nav.inspectChannel(channel),false);
  assert.deepEqual(f.inspected,[]);assert.equal(f.created.length,1);
  assert.ok(f.created[0].url.startsWith(`https://studio.youtube.com/channel/${channel}/videos/upload`));
});

test('closeExtras skips discarded extras without inspecting or closing them',async()=>{
  const f=fixture([{id:10,discarded:true,status:'unloaded'},{id:11}]);
  f.nav.created=11;
  assert.equal(await f.nav.closeExtras(),0);
  assert.deepEqual(f.inspected,[]);assert.deepEqual(f.removals,[]);
});

test('ensure clears a rejected created tab without reloading it',async()=>{
  const f=fixture([{id:10}]);
  f.nav.created=10;f.nav.rejectedTab=tab=>tab.id===10;
  const result=await f.nav.ensure(channel);
  assert.equal(result.waiting,true);assert.deepEqual(f.reloads,[]);assert.deepEqual(f.inspected,[]);
  assert.equal(f.nav.created,99);assert.equal(f.created.length,1);
});

test('workspaceTabs still returns discarded group tabs, usableWorkspaceTabs filters them',async()=>{
  const f=fixture([{id:10,discarded:true,status:'unloaded'},{id:11}]);
  assert.deepEqual((await f.nav.workspaceTabs()).map(tab=>tab.id),[10,11]);
  assert.deepEqual((await f.nav.usableWorkspaceTabs()).map(tab=>tab.id),[11]);
});
