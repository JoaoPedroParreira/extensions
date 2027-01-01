import test from 'node:test';
import assert from 'node:assert/strict';
import {PresenceTracker,StudioPresenceVerifier} from '../extension/studio-presence.js';

const channel='UC'+'a'.repeat(22),video='abcdefghijk';
const check=(id='a'.repeat(32),videoId=video)=>({id,history_id:id,video_id:videoId,channel_id:channel,privacy:'unlisted',duration_seconds:30});
const available=(id=video)=>({matched:true,row_matched:true,video_id:id,channel_id:channel,phase:'complete',percent:null,
  availability_confirmed:true,availability_label:'uploaded',duration_text:'0:30',privacy:'unlisted',cancel_available:false});

test('presence needs two current reads of the exact ID and never contains an upload or cleanup receipt',()=>{
  let now=0;const tracker=new PresenceTracker(check(),()=>now);
  assert.equal(tracker.observe(available()),null);assert.equal(tracker.observe(available()),null);
  now=1500;const result=tracker.observe(available());assert.equal(result.state,'available');
  assert.equal(result.span_ms,1500);assert.equal(result.observations,2);
  assert.equal('confirmed_bytes' in result,false);assert.equal('file_size' in result,false);
});

test('processing, 100% with Cancel, conflicting metadata and unknown selectors do not confirm',()=>{
  for(const [change,expected] of [
    [{phase:'uploading',percent:100,cancel_available:true},'pending'],
    [{phase:'processing_queued',availability_confirmed:false},'pending'],
    [{phase:'processing_delayed',availability_confirmed:false},'pending'],
    [{privacy:'public'},'review'],[{duration_text:'0:10'},'review'],[{video_id:'zyxwvutsrqp'},'review'],
    [{channel_id:'UC'+'b'.repeat(22)},'review'],[{ambiguous_video:true},'review'],
    [{phase:'unknown',availability_confirmed:false},'unknown']]){
    const tracker=new PresenceTracker(check());assert.equal(tracker.observe({...available(),...change}).state,expected);
  }
});

test('suspension, worker restart and changed duration require two new stable observations',()=>{
  let now=0;let tracker=new PresenceTracker(check(),()=>now);tracker.observe(available());
  now=3600000;assert.equal(tracker.observe(available()),null);
  now+=1500;assert.equal(tracker.observe(available()).state,'available');
  tracker=new PresenceTracker(check(),()=>now);assert.equal(tracker.observe(available()),null);
  now+=1500;assert.equal(tracker.observe({...available(),duration_text:'0:31'}),null);
  now+=1500;assert.equal(tracker.observe({...available(),duration_text:'0:31'}).state,'available');
});

/** Simula duas páginas da inspeção; não existe API para selecionar ficheiros, Guardar, apagar ou navegar no envio. */
function fixture(checks=[check()],pages=[[available()]],options={}){
  const state={now:0,busy:false,checks:[...checks],page:0,saved:[],actions:[],refreshes:0,ready:true};
  const native={async request(command,args={}){
    state.actions.push(command);
    if(command==='presence_checks')return {checks:state.checks};
    assert.equal(command,'presence_result');state.saved.push(args);state.checks=state.checks.filter(item=>item.id!==args.check_id);return {};
  }};
  const navigator={created:1,safeInspector:{id:2,token:'a'.repeat(32),armed:true},
    async observeVideo(job,uploadId,call,settings={}){
      assert.equal(uploadId,1);assert.equal(job.channel_id,channel);
      if(settings.refresh){state.refreshes++;state.page=0;return null;}
      return {tab_id:2};
    }};
  const call=async(id,action,data)=>{
    assert.equal(id,2);assert.equal(data.token,'a'.repeat(32));state.actions.push(action);
    if(action==='presence_snapshot')return {ready:state.ready,channel_id:channel,page_key:'page-'+state.page,
      videos:checks.map(item=>({...pages[state.page].find(value=>value.video_id===item.video_id),requested_video_id:item.video_id}))};
    assert.equal(action,'next_presence_page');assert.equal(data.page_key,'page-'+state.page);
    if(state.page+1<pages.length){if(!options.stuck)state.page++;return {advanced:true};}
    return {advanced:false};
  };
  const create=()=>new StudioPresenceVerifier(native,navigator,call,()=>state.busy,()=>state.now);
  return {state,navigator,create};
}

test('an active upload gets priority and the gallery never navigates or stops it',async()=>{
  const {state,create}=fixture();const runner=create();state.busy=true;await runner.run();
  assert.deepEqual(state.actions,[]);assert.equal(state.refreshes,0);
  state.busy=false;await runner.run();assert.equal(state.refreshes,1);
  await runner.run();state.now=1500;await runner.run();
  assert.equal(state.saved[0].result.state,'available');assert.equal(state.saved.length,1);
});

test('all visible requests are checked together, then other pages are read without refreshing the upload tab',async()=>{
  const second=check('b'.repeat(32),'zyxwvutsrqp');
  const {state,create}=fixture([check(),second],[[available()],[available(second.video_id)]]);const runner=create();
  await runner.run();await runner.run();state.now=1500;await runner.run();
  assert.equal(state.saved.length,1);assert.equal(state.page,1);
  state.now=3000;await runner.run();state.now=4500;await runner.run();
  assert.equal(state.saved.length,2);assert.ok(state.saved.every(item=>item.result.state==='available'));
  assert.equal(state.refreshes,1);assert.deepEqual(state.checks,[]);
});

test('an absent row means unconfirmed, without guessing from a title or resending',async()=>{
  const {state,create}=fixture([check()],[[available('zyxwvutsrqp')]]);const runner=create();
  await runner.run();await runner.run();assert.equal(state.saved[0].result.state,'unknown');
  assert.equal(state.saved.length,1);assert.match(state.saved[0].result.message,/não prova/);
});

test('a table still loading is not treated as an absent video',async()=>{
  const {state,create}=fixture();const runner=create();await runner.run();state.ready=false;
  await runner.run();assert.equal(state.saved.length,0);assert.equal(state.page,0);
});

test('a pagination timeout does not generate repeated clicks or an available proof',async()=>{
  const {state,create}=fixture([check()],[[],[available()]],{stuck:true});const runner=create();
  await runner.run();await runner.run();assert.equal(state.saved.length,0);
  state.now=16000;await assert.rejects(()=>runner.run(),/não ficou disponível/);
  assert.equal(state.actions.filter(action=>action==='next_presence_page').length,1);
  assert.equal(state.saved.length,0);
});

test('worker restart discards the first weak observation, but never loses a native ACK',async()=>{
  const {state,create}=fixture();let runner=create();await runner.run();await runner.run();
  state.now=1500;runner=create();await runner.run();await runner.run();assert.equal(state.saved.length,0);
  state.now=3000;await runner.run();assert.equal(state.saved.length,1);
  runner=create();await runner.run();assert.equal(state.saved.length,1);
});
