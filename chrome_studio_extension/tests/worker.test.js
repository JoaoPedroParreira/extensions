import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {VERSION,isStudio,validateStart,ReceiptTracker,safeMessage,durationSeconds} from '../extension/core.js';
import {StudioNavigator} from '../extension/studio-navigation.js';
import {completeUploadForm,VIDEO_INPUT_EXPRESSION,waitForStage} from '../extension/studio-flow.js';
import {selectVideoFile} from '../extension/studio-file.js';
import '../extension/studio-progress.js';
import {ObservationRecovery} from '../extension/studio-recovery.js';
import {StudioPresenceVerifier} from '../extension/studio-presence.js';
import {ErrorJournal,explainError,savedDetailsWarnings} from '../extension/core.js';

/** Executa o worker real com Chrome/ponte simulados: não há navegador, rede ou ficheiros de vídeo reais. */
async function worker(shared=null){
  const channel='UC'+'a'.repeat(22),video='abcdefghijk';
  const state=shared||{job:{id:'a'.repeat(32),channel_id:channel,title:'Teste',description:'Descrição',privacy:'unlisted',
    allow_publish:true,file_size:100,filename:'fixture.mp4',duration_seconds:60,filepath:'C:/fixture.mp4',state:'queued',attempt:0},
    storage:{},events:[],actions:[],selected:false,dialog:false,notice:false,step:0,privacy:'private',audience:false,phase:'uploading',percent:1,cancel:true,clock:0};
  const listeners=new Set();
  state.emit=(target,method,params)=>{for(const listener of listeners)listener(target,method,params);};
  const event=()=>({addListener(){}});
  const api={runtime:{id:'fixture',getURL:path=>'chrome-extension://fixture/'+path,async sendMessage(){},onStartup:event(),onInstalled:event(),onMessage:event(),
    getManifest:()=>({version:'0.11.0'}),reload(){state.reloaded=(state.reloaded||0)+1;}},
    storage:{local:{async get(keys){if(typeof keys==='string')return {[keys]:state.storage[keys]};return state.storage;},async set(values){Object.assign(state.storage,values);}}},
    tabGroups:{async query(){return [{id:7,windowId:1,title:'Video Studio · YouTube'}];},async update(){}},
    alarms:{create(){},onAlarm:event()},debugger:{onEvent:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)},onDetach:{addListener:fn=>state.detachObserver=fn},async attach(){if(state.attachFailsTimes>0){state.attachFailsTimes--;throw new Error('Cannot access a chrome-extension:// URL of different extension');}if(state.attachFailsOnce){const message=state.attachFailsOnce;state.attachFailsOnce=null;throw new Error(message);}if(state.attachFails)throw new Error(state.attachFails);state.actions.push('attach');},async detach(){state.actions.push('detach');},
      async sendCommand(target,command){
        if(command==='Runtime.evaluate')return {result:{objectId:'fixture-input',subtype:'node'}};
        if(command==='Input.dispatchMouseEvent'&&arguments[2]?.type==='mouseReleased')for(const listener of listeners)listener(target,'Page.fileChooserOpened',{backendNodeId:42});
        if(command==='DOM.resolveNode')return {object:{objectId:'fixture-input'}};
        if(command==='Runtime.callFunctionOn')return {result:{value:arguments[2]?.functionDeclaration.includes('type:this.type')?{type:'file',accept:'video/*'}:{files:[{name:'fixture.mp4',size:100}],connected:true}}};
        if(command==='DOM.setFileInputFiles'){state.actions.push('select-file');state.selected=true;}
        if(command==='Input.insertText'){const text=arguments[2]?.text||'';(state.cdpInserts??=[]).push(text);if(text===state.job.title)state.title=text;if(text===state.job.description){state.description=text;state.cdpDescriptionInserted=true;}return {};}
        return {};
      }},scripting:{async executeScript(request){const target=Number(request?.target?.tabId);state.injectAttempts=(state.injectAttempts||0)+1;if((state.executeScriptFails||[]).includes(target))throw new Error('Cannot access contents of the page. Extension manifest must request permission to access the respective host.');state.injected=(state.injected||0)+1;state.oldAdapter=null;return [];}},tabs:{async group(){return 7;},async get(id){if(state.closedTabs?.includes(id))throw new Error('No tab with id: '+id);const loading=state.tabLoading?.[id]>0&&state.tabLoading[id]--;return {id,groupId:7,windowId:1,url:state.tabUrls?.[id]||('https://studio.youtube.com/channel/'+channel+(id>=10?'/videos/upload':'')),status:state.tabStatus?.[id]||(loading?'loading':'complete'),discarded:(state.discardedTabs||[]).includes(id),title:state.tabTitles?.[id]};},async query(){return (state.onlyTabs||[9,10,...(state.extraTab?[11]:[])]).map(id=>({id,groupId:7,windowId:1,discarded:(state.discardedTabs||[]).includes(id),url:state.tabUrls?.[id]||('https://studio.youtube.com/channel/'+channel+(id>=10?'/videos/upload':''))}));},
      async update(id,values){(state.tabUpdates??=[]).push({id,...values});return {id,...values};},async reload(id){state.actions.push('reload:'+id);state.dialog=false;(state.tabLoading??={})[id]=2;},async create(){throw new Error('Unexpected new tab');},async sendMessage(id,message){
        if((state.hostAccessTabs||[]).includes(id))throw new Error('Cannot access contents of the page. Extension manifest must request permission to access the respective host.');
        (state.sentTo??={})[id]=(state.sentTo[id]||0)+1;
        if((state.noReceiver||[]).includes(id))throw new Error('Could not establish connection. Receiving end does not exist.');
        const action=message.action;let result;
        // Fix: separadores tratados como separador de envio (por omissão só o 9) para os testes de troca.
        const uploadTab=(state.uploadIds||[9]).includes(id);
        const snapshot=()=>({channel_id:channel,channel_name:'Teste',video_id:state.editPage?video:(state.pageVideo&&!message.video_id?state.pageVideo:state.selected?video:null),ambiguous_video:false,row_title:state.rowTitle??null,
          manual_options_changed:!!state.manualOptions,matched:state.selected,row_matched:state.selected&&!state.dialog&&!state.notice,upload_dialog:state.dialog,
          edit_form:!!state.editPage,edit_video_id:state.editPage?(state.editOtherId||video):null,edit_url_video_id:state.editPage?video:null,edit_has_details:!!state.editPage,edit_has_step_controls:!!state.editPage,edit_has_details_dom:!!state.editPage,title_field_present:!!state.editPage||state.step===0,description_field_present:!!state.editPage||state.step===0,single_page_edit:!!state.singlePage&&!!state.editPage,privacy_dropdown_present:!!state.singlePage,
          playlist_selection_text:state.playlistText||'',save_present:true,next_present:false,advance_present:false,
          has_selected_file:uploadTab&&state.selected&&state.dialog,active_upload:state.selected&&state.phase==='uploading',content_ready:!uploadTab,
          step_token:String(state.step),details_ready:state.dialog&&state.step===0,next_enabled:state.step<3,save_enabled:state.saveEnabled??state.step===3,audience_not_for_kids:state.audience,
          title:state.title??state.job.title,description:state.description??state.job.description,
          privacy:state.privacy,percent:state.phase==='uploading'?state.percent:null,phase:state.phase,eta_seconds:state.phase==='uploading'?120:null,
          cancel_available:state.cancel,processing_complete:!!state.processingComplete,candidates:[]});
        // Os metadados de disponibilidade pertencem à linha do ID, não ao título do vídeo.
        if(action==='snapshot'){result={...snapshot(),availability_confirmed:!!state.available,availability_label:state.available?'uploaded':null,duration_text:state.durationText||'',other_extensions:state.otherExtensions||[],translated:!!state.translated};if(state.missing)result.matched=false;if(!uploadTab){result.upload_dialog=false;result.has_selected_file=false;result.candidates=state.contentCandidates||(state.duplicate?[{video_id:'duplicated01',title:state.job.title}]:[]);}if(id===9&&state.delayEditForm>0){state.delayEditForm--;state.delayedEditSnapshots=(state.delayedEditSnapshots||0)+1;result={...result,edit_form:false,edit_video_id:null,edit_url_video_id:video,title_field_present:false,description_field_present:false,edit_has_details:false,edit_has_step_controls:false,edit_has_details_dom:false,single_page_edit:false,details_ready:false,upload_dialog:false,video_id:null,form_ready:false};if(state.delayEditForm===0)state.editPage=true;}if(id===9&&state.delayDialog>0){state.delayDialog--;state.delayedDialogSnapshots=(state.delayedDialogSnapshots||0)+1;result={...result,save_present:false};}}
        else if(action==='choose_file')result={x:100,y:100};
        else if(action==='selection_probe')result={files:state.selected?[{name:'fixture.mp4',size:100}]:[],details_ready:state.selected,filename_matches:state.selected};
        else if(action==='prepare_entry')result={ready:true};
        else if(action==='open_upload'){state.dialog=true;result={opened:true};}
        else if(action==='fill_details'){state.fillCalls=(state.fillCalls||0)+1;if(state.fillFailures>0){state.fillFailures--;throw new Error('falha simulada no formulário');}if(state.detachDuringForm)state.detachObserver({tabId:9},'target_closed');state.audience=true;if(state.fillMarkerFail&&!state.cdpDescriptionInserted)throw new Error('O Studio não confirmou os textos preenchidos. [campos-edicao] titulo=difere descricao=difere Campos: description-textarea editaveis=[div#textbox ce=1]');if(state.interfere)state.manualOptions=true;result={title_matches:true,description_matches:true};}
        else if(action==='prepare_edit_field'){(state.cdpPrepared??=[]).push(message.field);result={prepared:true,field:message.field};}
        else if(action==='has_visibility')result={visible:state.step===3};
        else if(action==='next_step'){state.step++;result={advanced:true};}
        else if(action==='previous_step'){state.step--;result={advanced:true};}
        else if(action==='set_privacy'){state.privacy=message.privacy;result={privacy:state.privacy};}
        else if(action==='save'){state.actions.push('save');state.dialog=false;state.notice=true;result={clicked:true};}
        else if(action==='confirm_saved'){if(state.confirmThrows>0){state.confirmThrows--;throw new Error('falha simulada na confirmação');}if(state.otherIdAfterSave)state.pageVideo=state.otherIdAfterSave;result={confirmed:true,video_id:video,privacy:state.privacy};}
        else if(action==='close_notice'){if(state.closeLost)throw new Error('target_closed');state.actions.push('close-notice');state.notice=false;result={closed:true};}
        else if(action==='search_content'){state.searchCalls=(state.searchCalls||0)+1;(state.searchTerms??=[]).push(message.term||message.marker||'');result={searched:true,term:message.term||message.marker||'',inputs:1,used:'input#content-search',debug:['input#content-search placeholder="Pesquise no canal"'],candidates:state.contentCandidates||[]};}
        else if(action==='open_draft'){state.openDraftCalls=(state.openDraftCalls||0)+1;state.editPage=true;result={opened:true};}
        else if(action==='choose_playlist'){state.playlistText=message.job?.playlist||'';state.saveEnabled=true;result={done:true,chosen:true,confirmed:true};}
        else if(action==='show_content')result={opened:false};
        else if(action==='close_empty_dialog'){state.actions.push('close-empty');result={closed:true};}
        else if(state.oldAdapter&&action===state.oldAdapter)return {ok:false,error:'Ação de interface não permitida.'};
        else if(action==='guard_foreign_frames'){state.actions.push(message.on?'guard:on':'guard:off');result={on:!!message.on,removed:message.on&&state.foreignFrames?['LastPass']:[]};}
        else throw new Error('Unexpected action '+action);
        return {ok:true,result};
      }}};
  class Native {
    constructor(){this.info='nativeInfo' in state?state.nativeInfo:{};this.hello=state.nativeHello||null;state.native=this;}
    async withdraw(id){(state.withdrawn??=[]).push(id);return true;}
    async connect(){state.connects=(state.connects||0)+1;if(state.connectFails)throw new Error(state.connectFails);if(!this.info)this.info=state.reconnectInfo||{};} async flush(){state.flushes=(state.flushes||0)+1;}
    async request(command,args={}){
      (state.requests??=[]).push({command,args});
      if(command==='extension_errors'){(state.deliveredErrors??=[]).push(...args.errors);return {accepted:args.errors.length};}
      if(command==='get_job'&&state.getJobFailures>0){state.getJobFailures--;throw new Error('A ponte local foi desligada. A tarefa foi conservada.');}
      if(command==='get_job'){if(state.jobMissing)throw new Error('A tarefa não existe nesta fila local.');return {job:{...state.job}};}
      if(command==='events')return {events:state.hostEvents||[]};
      if(command==='list_jobs')return {jobs:[{...state.job},...(state.otherJobs||[])]};
      if(command==='presence_checks')return {checks:[]};
      if(command==='workspace_request')return {request:state.workspaceRequest||null};
      if(command==='workspace_opened'){assert.equal(args.request_id,state.workspaceRequest.id);state.workspaceRequest=null;return {request:null};}
      if(command==='claim'){state.claims=(state.claims||0)+1;if(state.claimRefusal)throw new Error(state.claimRefusal);assert.ok(!state.job.attempt||state.job.selection_retry_authorized);state.job.state='claimed';if(state.onClaim)await state.onClaim(state);return {job:state.job};}
      if(command==='observer_claim'){state.job.observation_epoch=(state.job.observation_epoch??0)+1;return {job:{...state.job}};}
      if(command==='heartbeat'||command==='browser_observed')return {};
      throw new Error('Unexpected native request '+command);
    }
    async report(id,kind,payload){
      if(state.bridgeDown)throw new Error('A ponte foi desligada.');
      if(state.refuseKind===kind){state.refused=(state.refused||0)+1;throw Object.assign(new Error('Falta a passagem observada de carregamento para processamento do mesmo vídeo.'),{answered:true,retryable:false});}
      if(state.busyKind===kind)throw Object.assign(new Error(state.busyMessage||'A base de dados está ocupada.'),{answered:true,retryable:true});
      if(state.foreignRefusalKind===kind)throw Object.assign(new Error('Evento recusado.'),{answered:true,retryable:false,ownRefusal:false});
      if(state.verifyRefusal&&['processing_verified','processing_pending'].includes(kind)){state.verifyRefused=(state.verifyRefused||0)+1;throw Object.assign(new Error('A extensão não é dona da tarefa.'),{answered:true,retryable:false});}
      if(state.failKind===kind){state.failKind=null;throw Object.assign(new Error('A ponte não confirmou a gravação a tempo.'),{eventId:'e'.repeat(32)});}
      state.events.push({kind,payload});
      if(kind==='attempt_started'){assert.ok(!state.job.attempt||state.job.selection_retry_authorized);state.job.attempt++;state.job.selection_retry_authorized=false;state.job.state='preparing';}
      if(kind==='review_required'){state.job.state='review';state.job.review_message=payload.message;}
      if(kind==='settings_applied'){state.job.state='uploading';state.job.settings_validated=true;}
      if(kind==='file_selected')state.job.file_selected=true;
      if(kind==='selection_dispatched'){state.actions.push('selection-dispatched');state.job.selection_dispatched=true;}
      if(kind==='preparation_resumed')state.job.state='preparing';
      if(kind==='video_observed')state.job.video_id=payload.video_id;
      if(kind==='settings_saved')state.job.settings_saved=true;
      if(kind==='upload_progress'&&payload.video_id){state.job.ui_upload_seen=true;state.job.ui_percent=payload.percent;}
      if(kind==='ui_delivery_confirmed'){assert.equal(state.job.settings_saved,true);state.job.ui_receipt=payload.ui_receipt;state.job.state='received';}
      if(kind==='processing_pending')state.job.state='processing';
      if(kind==='processing_verified')state.job.state='verified';
      if(kind==='observation_resumed')state.job.state='uploading';
      if(kind==='observation_state'){state.job.observation_state=payload.observation_state;state.job.observed_phase=payload.phase;}
      return {};
    }
  }
  class ClockedTracker extends globalThis.VideoStudioProgress.UiDeliveryTracker{
    observe(value){return super.observe(value,state.clock);}
  }
  const source=(await readFile(new URL('../extension/background.js',import.meta.url),'utf8'))
    .replace(/^import .*;\r?\n/gm,'').replace('const {UiDeliveryTracker}=globalThis.VideoStudioProgress;','');
  const load=new Function('chrome','NativeClient','StudioNavigator','completeUploadForm','VIDEO_INPUT_EXPRESSION','UiDeliveryTracker','selectVideoFile',
    'ObservationRecovery','VERSION','isStudio','validateStart','ReceiptTracker','safeMessage','durationSeconds','waitForStage','setTimeout','clearTimeout','setInterval','StudioPresenceVerifier','ErrorJournal','explainError','savedDetailsWarnings',
    source+'\nreturn {startJob,watch,reportCurrent,bootstrap,resumeOrQueue,observationLost,confirmOpenVideos,maybeSelfUpdate,autoQueue,recoverObservation,deliverErrors,reconnectNative,page,observeChannel,status,journal,getActive:()=>active,setRecovering:value=>{recovering=value;},setStarting:value=>{starting=value;},getNavigator:()=>navigator};');
  const run=load(api,Native,StudioNavigator,completeUploadForm,VIDEO_INPUT_EXPRESSION,ClockedTracker,selectVideoFile,
    ObservationRecovery,VERSION,isStudio,validateStart,ReceiptTracker,safeMessage,durationSeconds,waitForStage,(callback,delay)=>{(state.timers??=[]).push(delay);if(delay===300||[700,2100,6300].includes(delay))queueMicrotask(callback);return 1;},()=>{},callback=>{(state.intervals??=[]).push(callback);return 1;},StudioPresenceVerifier,ErrorJournal,explainError,savedDetailsWarnings);
  return {run,state};
}

/** 0.11.5: o acompanhamento só está ligado entre a Etapa 5 e o fim da Etapa 6; estes testes simulam uma queda nessa janela. */
function windowBeforeRelease(current){current.networkOptional=false;current.attached=true;}

test('real worker saves, closes notice, waits at 100%, then releases only after the stable same-ID transition',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  assert.deepEqual(state.actions.filter(item=>['select-file','save','close-notice'].includes(item)),['select-file','save','close-notice']);
  state.percent=100;state.clock=1000;await run.watch();
  assert.ok(run.getActive());assert.ok(!state.events.some(item=>item.kind==='ui_delivery_confirmed'));
  state.phase='processing_queued';state.cancel=false;state.clock=2000;await run.watch();
  assert.ok(run.getActive());
  state.clock=3600;await run.watch();
  assert.equal(run.getActive(),null);
  assert.equal(state.events.filter(item=>item.kind==='ui_delivery_confirmed').length,1);
  assert.equal(state.events.some(item=>item.kind==='processing_verified'),false);
  assert.equal(state.storage.bridge_active,null);
});

test('settings_applied ACK also marks the local worker copy as settings_validated (watch fallback can fire)',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  assert.ok(state.events.some(item=>item.kind==='settings_applied'));
  assert.equal(run.getActive().job.settings_validated,true);
});

test('stored 79% is released when the same saved ID is already available with matching duration and privacy',async()=>{
  const {run,state}=await worker();state.percent=79;await run.startJob(state.job.id,9);
  state.phase='complete';state.cancel=false;state.available=true;state.durationText='1:00';
  state.clock=1000;await run.watch();assert.ok(run.getActive());
  state.clock=2600;await run.watch();assert.equal(run.getActive(),null);
  const receipt=state.events.find(item=>item.kind==='ui_delivery_confirmed').payload.ui_receipt;
  assert.equal(receipt.source,'studio_ui_available');assert.equal(receipt.previous_percent,79);
  assert.equal(state.events.some(item=>item.kind==='processing_verified'),false);
  assert.equal(state.actions.filter(item=>item==='select-file').length,1);
});

test('restart after an instant upload can reconcile availability without any saved percentage',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  first.state.phase='complete';first.state.cancel=false;first.state.available=true;first.state.durationText='1:00';
  first.state.job.ui_upload_seen=false;delete first.state.job.ui_percent;first.state.job.state='review';
  const before=[...first.state.actions],resumed=await worker(first.state);await resumed.run.bootstrap();
  assert.ok(resumed.run.getActive());first.state.clock=1000;await resumed.run.watch();
  first.state.clock=2600;await resumed.run.watch();assert.equal(resumed.run.getActive(),null);
  assert.deepEqual(first.state.actions,before);
});

test('unknown row state is reported as uncertain, not as a fresh upload at the old 79%',async()=>{
  const {run,state}=await worker();state.percent=79;await run.startJob(state.job.id,9);
  state.phase='unknown';state.cancel=false;await run.watch();
  assert.equal(state.job.observation_state,'recovering');assert.equal(state.job.observed_phase,'unknown');
  assert.ok(run.getActive());assert.equal(state.events.some(item=>item.kind==='ui_delivery_confirmed'),false);
});

test('available row with another duration or privacy is kept for review rather than confirming the upload',async()=>{
  for(const changed of [{durationText:'1:10'},{privacy:'private'}]){
    const {run,state}=await worker();await run.startJob(state.job.id,9);
    Object.assign(state,{phase:'complete',cancel:false,available:true,durationText:'1:00'},changed);
    await run.watch();assert.equal(state.job.state,'review');assert.equal(run.getActive(),null);
    assert.equal(state.events.some(item=>item.kind==='ui_delivery_confirmed'),false);
  }
});

test('worker restart resumes observation without selecting or saving the video again',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  const before=[...first.state.actions];first.state.job.state='review';
  const resumed=await worker(first.state);await resumed.run.bootstrap();
  assert.ok(resumed.run.getActive());assert.deepEqual(first.state.actions,before);
  assert.equal(first.state.events.filter(item=>item.kind==='attempt_started').length,1);
  assert.equal(first.state.events.filter(item=>item.kind==='observation_resumed').length,1);
});

test('an explicit stop prevents the restarted worker from resuming observation',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);first.state.job.stop_requested=true;
  const resumed=await worker(first.state);await resumed.run.bootstrap();assert.equal(resumed.run.getActive(),null);
  assert.equal(first.state.events.filter(item=>item.kind==='observation_resumed').length,0);
});

test('a closed upload tab before Save explains the cause instead of only target_closed',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  const current=run.getActive();current.saving=false;current.videoId=null;windowBeforeRelease(current);state.closedTabs=[9];
  state.detachObserver({tabId:9},'target_closed');
  for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.ok(state.events.some(item=>/separador do Studio \(ou o Chrome\) foi fechado/.test(JSON.stringify(item))),JSON.stringify(state.events.slice(-3)));
});

test('a spurious detach while the file is still uploading reattaches instead of failing',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  const current=run.getActive();current.saving=false;current.videoId=null;windowBeforeRelease(current);state.selected=true;state.dialog=true;state.phase='uploading';
  const attaches=state.actions.filter(item=>item==='attach').length;
  state.detachObserver({tabId:9},'target_closed');
  for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.actions.filter(item=>item==='attach').length,attaches+1);
  assert.ok(run.getActive());assert.notEqual(state.job.state,'review');
  assert.ok(state.events.some(item=>item.kind==='ui_notice'&&/voltei a ligá-lo/.test(item.payload.message)));
});

test('a detach after the upload tab fell on an error page names the page and the last steps',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  const current=run.getActive();current.saving=false;current.videoId=null;windowBeforeRelease(current);
  state.selected=false;state.dialog=false;state.tabTitles={9:'Ups!'};
  state.detachObserver({tabId:9},'target_closed');
  for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
  const review=state.events.find(item=>item.kind==='review_required');
  assert.ok(review,JSON.stringify(state.events.slice(-3)));
  assert.match(review.payload.message,/página de erro do YouTube \(«Ups!»\)/);
  assert.match(review.payload.message,/últimos passos: .*«clicar Guardar» há \d+ s/);
  assert.equal(run.getActive(),null);
});

test('a crashed Studio page is named as the cause instead of a bare target_closed',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  const current=run.getActive();current.saving=false;current.videoId=null;windowBeforeRelease(current);state.selected=true;state.dialog=true;state.phase='uploading';
  state.emit({tabId:9},'Inspector.targetCrashed',{});
  state.detachObserver({tabId:9},'target_closed');
  for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
  const review=state.events.find(item=>item.kind==='review_required');
  assert.ok(review,JSON.stringify(state.events.slice(-3)));
  assert.match(review.payload.message,/foi abaixo .*falta de memória/);
  assert.equal(run.getActive(),null);
});

test('a password manager frame on the upload page is named as the cause and announced once',async()=>{
  const {run,state}=await worker();
  state.otherExtensions=['LastPass (janela embutida)','Proton Pass'];state.translated=true;
  await run.startJob(state.job.id,9);
  const notices=state.events.filter(item=>item.kind==='ui_notice'&&item.payload.stage==='page_guard');
  assert.equal(notices.length,1,JSON.stringify(notices));
  assert.match(notices[0].payload.message,/LastPass \(janela embutida\), Proton Pass.*"Ao clicar".*Nunca traduzir este site/);
  const current=run.getActive();current.saving=false;current.videoId=null;windowBeforeRelease(current);state.selected=false;state.dialog=false;
  state.detachObserver({tabId:9},'target_closed');
  for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));
  const review=state.events.find(item=>item.kind==='review_required');
  assert.ok(review,JSON.stringify(state.events.slice(-3)));
  assert.match(review.payload.message,/por causa de outra extensão com uma janela embutida na página \(LastPass \(janela embutida\)\)/);
  assert.match(review.payload.message,/Tradutor do Chrome/);
});

test('a password manager frame that blocks the first attach is removed by the page guard and attached again without reloading',async()=>{
  // 0.11.5: antes recarregava logo o separador; agora retira a janela embutida e volta a ligar, sem F5.
  const {run,state}=await worker();state.otherExtensions=['LastPass (janela embutida)'];state.foreignFrames=true;
  state.attachFailsOnce='Cannot access a chrome-extension:// URL of different extension';
  await run.startJob(state.job.id,9);
  assert.equal(state.actions.includes('reload:9'),false,JSON.stringify(state.actions));
  assert.equal(state.actions.filter(item=>item==='select-file').length,1);
  assert.equal(state.actions.filter(item=>item==='guard:on').length,2);
  assert.ok(state.actions.indexOf('guard:on')<state.actions.indexOf('attach'));
});

test('only after three guarded attempts the upload tab is reloaded once, waiting for it to load, before any file is chosen',async()=>{
  const {run,state}=await worker();state.otherExtensions=['LastPass (janela embutida)'];
  state.attachFailsTimes=3;
  await run.startJob(state.job.id,9);
  const reload=state.actions.indexOf('reload:9'),select=state.actions.indexOf('select-file');
  assert.ok(reload>=0&&select>reload,JSON.stringify(state.actions));
  assert.equal(state.actions.filter(item=>item==='reload:9').length,1);
  assert.equal(state.tabLoading[9],0,'esperou pelo fim do carregamento');
  assert.ok(state.events.some(item=>item.kind==='ui_notice'&&/recarrego o separador/.test(item.payload.message)));
});

test('if the other extension still blocks the attach after a reload, the error names it and nothing was selected',async()=>{
  const {run,state}=await worker();state.otherExtensions=['Proton Pass (janela embutida)'];
  state.attachFails='Cannot access a chrome-extension:// URL of different extension';
  await assert.rejects(()=>run.startJob(state.job.id,9),/Etapa 5\/8.*Proton Pass.*"Ao clicar". Nenhum ficheiro foi escolhido/);
  assert.equal(state.actions.filter(item=>item==='select-file').length,0);
});

test('when Chrome refuses to reattach, the upload continues without network tracking instead of failing',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  const current=run.getActive();current.saving=false;current.videoId=null;windowBeforeRelease(current);state.selected=true;state.dialog=true;state.phase='uploading';
  state.attachFails='Cannot access a chrome-extension:// URL of different extension';
  state.detachObserver({tabId:9},'target_closed');
  for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.ok(run.getActive());assert.notEqual(state.job.state,'review');
  assert.ok(state.events.some(item=>item.kind==='ui_notice'&&/Acompanhamento da rede desligado .*chrome-extension/.test(item.payload.message)));
  // Um minuto depois volta a tentar ligar, uma vez, sem repetir nada do envio.
  state.attachFails=null;current.lastAttachTry=0;current.saving=true;current.videoId='abcdefghijk';
  const attaches=state.actions.filter(item=>item==='attach').length;
  await run.watch();
  assert.equal(state.actions.filter(item=>item==='attach').length,attaches+1);
  assert.ok(state.events.some(item=>item.kind==='ui_notice'&&/ligado outra vez/.test(item.payload.message)));
  assert.equal(state.actions.filter(item=>item==='select-file').length,1);
});

test('Cancel on the debugging bar is respected: no reattach, but a live upload keeps going',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  const current=run.getActive();current.saving=false;current.videoId=null;windowBeforeRelease(current);state.selected=true;state.dialog=true;state.phase='uploading';
  const attaches=state.actions.filter(item=>item==='attach').length;
  state.detachObserver({tabId:9},'canceled_by_user');
  for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.actions.filter(item=>item==='attach').length,attaches);
  assert.ok(run.getActive());assert.notEqual(state.job.state,'review');
  current.lastAttachTry=0;await run.watch();
  assert.equal(state.actions.filter(item=>item==='attach').length,attaches);
});

test('an outdated extension does not start a new upload with its old code',async()=>{
  const base=await worker();base.state.nativeInfo={extension_expected:'0.12.0'};
  base.state.storage.self_update_for='0.12.0';base.state.job.auto_start=true;
  const {run,state}=await worker(base.state);
  await run.resumeOrQueue();
  assert.equal(state.job.state,'queued');assert.equal(run.getActive(),null);
  assert.match(state.storage.bridge_status.message,/esta extensão é a 0\.11\.0 e a app traz a 0\.12\.0/);
});

test('a start refused by the app for low memory reserves nothing and waits before asking again',async()=>{
  const {run,state}=await worker();state.job.auto_start=true;
  state.claimRefusal='Pouca memória: 1.2 GB disponíveis de 31.2 GB (são precisos 2 GB).';
  await assert.rejects(()=>run.resumeOrQueue(),/Etapa 2\/8.*Pouca memória/);
  assert.equal(state.job.state,'queued');assert.equal(run.getActive(),null);
  assert.equal(state.events.some(item=>item.kind==='review_required'),false);
  assert.match(state.storage.bridge_status.message,/Pouca memória/);
  // Nos 30 s seguintes não volta a pedir (nem com a memória já livre): nada é reservado à pressa.
  state.claimRefusal=null;await run.resumeOrQueue();
  assert.equal(state.job.state,'queued');
});

test('the verification never opens Conteúdo of a channel other than the signed-in one, and repairs an «Ups» tab',async()=>{
  const updates=[];const own='UC'+'d'.repeat(22),other='UC'+'m'.repeat(22);
  const api={tabs:{query:async()=>[{id:5,groupId:3,windowId:1,url:`https://studio.youtube.com/channel/${other}/videos/upload`}],
      get:async id=>({id,groupId:3,windowId:1,url:`https://studio.youtube.com/channel/${other}/videos/upload`}),
      update:async(id,change)=>{updates.push([id,change]);return {id};},create:async()=>{throw new Error('não devia criar');},group:async()=>3},
    tabGroups:{query:async()=>[{id:3,title:'Video Studio · YouTube'}],update:async()=>{}},windows:{update:async()=>{}},
    storage:{local:{get:async()=>({}),set:async()=>{}}}};
  const navigator=new StudioNavigator(api,async()=>({no_permission:true,url_channel_id:other,channel_id:null}));
  navigator.accountChannel=own;
  await assert.rejects(()=>navigator.refreshVerification(other),/não é o que tem sessão iniciada/);
  assert.equal(updates.length,0);
  assert.equal(await navigator.repairForbidden(),1);
  // 0.11.5: volta à raiz do Studio (a conta da sessão escolhe o canal) e não repete o mesmo separador em 5 min.
  assert.equal(updates[0][0],5);assert.equal(updates[0][1].url,'https://studio.youtube.com/');
  assert.equal(await navigator.repairForbidden(),0);assert.equal(updates.length,1);
});

test('the navigator never picks the upload tab for verification while it is busy',async()=>{
  const nav=new StudioNavigator({tabs:{async query(){return [{id:9,groupId:7,windowId:1,url:'https://studio.youtube.com/'},{id:10,groupId:7,windowId:1,url:'https://studio.youtube.com/'}];},
    async get(id){return {id,groupId:7,windowId:1,url:'https://studio.youtube.com/',status:'complete'};},async group(){return 7;},async update(){throw new Error('navegou');}},
    tabGroups:{async query(){return [{id:7,windowId:1,title:'Video Studio · YouTube'}];}},storage:{session:{async get(){return {};},async set(){}}}},async()=>({}));
  nav.busy=()=>[9,10];nav.rolesLoaded=true;
  assert.equal(await nav.verificationTab({}),null);
  assert.equal(await nav.ensurePair(),undefined);
});

test('a detach after saved options is recoverable and never reselects the video',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.detachObserver({tabId:9},'target_closed');await new Promise(resolve=>setImmediate(resolve));
  assert.ok(run.getActive());assert.notEqual(state.job.state,'review');
  await run.watch();assert.equal(state.job.observation_state,'healthy');
  assert.equal(state.actions.filter(value=>value==='select-file').length,1);
});

test('missing rows remain uncertain while a fresh same-ID read clears the observation error',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);state.missing=true;
  await run.watch();assert.ok(run.getActive());assert.equal(state.job.observation_state,'recovering');
  assert.equal(state.events.some(value=>value.kind==='ui_delivery_confirmed'),false);
  state.missing=false;state.percent=22;await run.watch();
  assert.equal(state.job.observation_state,'healthy');assert.equal(state.job.ui_percent,22);
  assert.equal(state.actions.filter(value=>value==='select-file').length,1);
});

test('losing the notice after Save ACK keeps the saved checkpoint and recovers by the same ID',async()=>{
  const {run,state}=await worker();state.closeLost=true;
  const result=await run.startJob(state.job.id,9);assert.equal(result.recovering,true);
  assert.equal(state.job.settings_saved,true);assert.ok(run.getActive());
  state.closeLost=false;await run.watch();assert.equal(state.job.observation_state,'healthy');
  assert.equal(state.actions.filter(value=>value==='save').length,1);
});

test('a newer Stop revision wins over recovery and does not release another upload',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.job.stop_requested=true;state.job.control_revision=1;
  await run.watch();assert.equal(run.getActive(),null);assert.equal(state.storage.bridge_active.state,'paused');
  assert.equal(state.events.some(value=>value.kind==='ui_delivery_confirmed'),false);
  assert.equal(state.actions.filter(value=>value==='select-file').length,1);
});

test('manual edits during preparation pause actions without overwriting or saving again',async()=>{
  const {run,state}=await worker();state.interfere=true;
  await assert.rejects(()=>run.startJob(state.job.id,9),/alteradas manualmente/);
  assert.equal(state.job.state,'review');assert.equal(state.actions.filter(value=>value==='save').length,0);
  assert.equal(state.actions.filter(value=>value==='select-file').length,1);
});

test('a lost native bridge still schedules recovery and restores the same observer after reconnect',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.bridgeDown=true;
  await assert.rejects(()=>run.observationLost(run.getActive(),new Error('bridge disconnected')),/ponte foi desligada/);
  assert.equal(state.timers.at(-1),1000);assert.ok(run.getActive());
  state.bridgeDown=false;await run.watch();assert.equal(state.job.observation_state,'healthy');
  assert.equal(state.actions.filter(value=>value==='select-file').length,1);
});

test('an explicit Studio failure stops observation without a new upload or delivery confirmation',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);state.phase='failed';state.cancel=false;
  await run.watch();assert.equal(state.job.state,'review');assert.match(state.job.review_message,/Studio indicou falha/);
  assert.equal(state.actions.filter(value=>value==='select-file').length,1);
  assert.equal(state.events.filter(value=>value.kind==='ui_delivery_confirmed').length,0);
});

test('partial metadata is recovered on the same selected file after suspension, without a second file selection',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  first.state.job.settings_saved=false;first.state.job.state='review';first.state.dialog=true;first.state.step=2;
  first.state.storage.bridge_active.save_requested=false; // Interruption before Save, rather than after it.
  first.state.actions=[];
  const resumed=await worker(first.state);await resumed.run.resumeOrQueue();
  assert.ok(resumed.run.getActive());assert.equal(first.state.step,3);
  assert.equal(first.state.actions.filter(item=>item==='select-file').length,0);
  assert.equal(first.state.events.filter(item=>item.kind==='attempt_started').length,1);
  assert.equal(first.state.events.filter(item=>item.kind==='preparation_resumed').length,1);
  assert.equal(first.state.job.settings_saved,true);
});

test('an uncertain legacy attempt cannot be reselected by Resume',async()=>{
  const first=await worker();first.state.job.attempt=1;first.state.job.state='review';
  first.state.storage.bridge_active={job_id:first.state.job.id,tab_id:9};
  await first.run.resumeOrQueue();assert.equal(first.run.getActive(),null);
  assert.equal(first.state.actions.filter(item=>item==='select-file').length,0);
});

test('automatic queue starts its upload without activating a different browser tab',async()=>{
  const {run,state}=await worker();state.job.auto_start=true;
  await run.bootstrap();assert.ok(run.getActive());
  assert.equal((state.tabUpdates||[]).filter(item=>item.active===true).length,0);
  assert.equal(state.actions.filter(item=>item==='select-file').length,1);
});

test('a background app startup request opens only the workspace and does not authorise uploads',async()=>{
  const {run,state}=await worker();state.workspaceRequest={id:'c'.repeat(32),foreground:false};
  await run.bootstrap();assert.equal(state.workspaceRequest,null);
  assert.equal((state.tabUpdates||[]).filter(item=>item.active===true).length,0);
  assert.equal(state.actions.filter(item=>item==='select-file').length,0);
});

test('Open Studio during an upload focuses the same existing tab without another file selection',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.workspaceRequest={id:'c'.repeat(32),foreground:true};
  await run.resumeOrQueue();
  // A verificação (10) pode levar F5; o separador do envio (9) só é trazido para a frente, sem navegar.
  assert.deepEqual(state.tabUpdates.filter(item=>item.id===9&&!('autoDiscardable' in item)),[{id:9,active:true}]);
  // O separador do envio fica protegido contra a poupança de memória do Chrome.
  assert.ok(state.tabUpdates.some(item=>item.id===9&&item.autoDiscardable===false));
  assert.ok(state.tabUpdates.every(item=>item.id===9||item.id===10));
  assert.equal(state.actions.filter(item=>item==='select-file').length,1);
});

test('a user-authorised retry inspects the other tab and makes exactly one new selection',async()=>{
  const {run,state}=await worker();state.job.attempt=1;state.job.selection_retry_authorized=true;
  await run.startJob(state.job.id,9);
  assert.equal(state.job.attempt,2);assert.equal(state.job.selection_retry_authorized,false);
  assert.equal(state.actions.filter(item=>item==='select-file').length,1);
  assert.equal(state.job.settings_saved,true);
});

test('a matching candidate found before a retry leaves a durable review without selecting a file',async()=>{
  const {run,state}=await worker();state.job.attempt=1;state.job.selection_retry_authorized=true;state.duplicate=true;
  await assert.rejects(()=>run.startJob(state.job.id,9),/Foi encontrado um vídeo/);
  assert.equal(state.job.state,'review');assert.match(state.job.review_message,/evitar duplicados/);
  assert.equal(state.actions.filter(item=>item==='select-file').length,0);assert.equal(state.job.attempt,1);
});


test('restart after Save without ACK confirms persisted same-ID privacy without preparing or saving again',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  first.state.job.settings_saved=false;first.state.job.state='review';first.state.dialog=false;first.state.notice=false;
  first.state.actions=[];
  const resumed=await worker(first.state);await resumed.run.resumeOrQueue();
  assert.ok(resumed.run.getActive());assert.equal(first.state.job.settings_saved,true);
  assert.equal(first.state.actions.filter(item=>item==='select-file'||item==='save').length,0);
  assert.equal(first.state.events.filter(item=>item.kind==='preparation_resumed').length,0);
});

test('a durable Save request with the proven wizard dialog still open resumes preparation once instead of waiting forever',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  first.state.job.settings_saved=false;first.state.job.state='review';first.state.dialog=true;first.state.step=3;
  first.state.actions=[];first.state.events=[];
  const resumed=await worker(first.state);await resumed.run.resumeOrQueue();
  assert.ok(resumed.run.getActive());assert.equal(first.state.job.settings_saved,true);
  assert.equal(first.state.actions.filter(item=>item==='select-file').length,0,'nunca voltou a selecionar o ficheiro');
  assert.equal(first.state.actions.filter(item=>item==='save').length,1,'um clique Guardar depois das portas do fluxo');
  assert.equal(first.state.events.filter(item=>item.kind==='preparation_resumed').length,1,'retoma única nesta invocação');
});

test('0.14: a finished upload gets a periodic F5 on the existing verification tab only, never on the upload tab',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  state.percent=100;state.clock=1000;await run.watch();
  state.phase='processing_queued';state.cancel=false;state.clock=2000;await run.watch();
  state.clock=3600;await run.watch();
  assert.equal(run.getActive(),null);assert.ok(['received','processing'].includes(state.job.state));
  state.tabUpdates=[];
  await run.confirmOpenVideos();
  assert.equal(state.tabUpdates.length,1);assert.equal(state.tabUpdates[0].id,10);
  assert.match(state.tabUpdates[0].url,/\/videos\/upload/);
  await run.confirmOpenVideos();
  assert.equal(state.tabUpdates.length,1,'no máximo um F5 a cada 10 minutos');
});

test('0.14: the extension reloads itself once when the app ships a newer version, never during an upload',async()=>{
  const state={nativeInfo:{extension_expected:'0.12.0'}};
  const {run}=await worker(Object.assign(state,{job:{id:'a'.repeat(32),channel_id:'UC'+'a'.repeat(22),title:'Teste',description:'',privacy:'unlisted',
    allow_publish:true,file_size:100,filename:'fixture.mp4',duration_seconds:60,filepath:'C:/fixture.mp4',state:'queued',attempt:0},
    storage:{bridge_active:{state:'uploading'}},events:[],actions:[],step:0,privacy:'private',phase:'uploading',percent:1,cancel:true,clock:0}));
  assert.equal(await run.maybeSelfUpdate(),false,'envio guardado como em curso: não recarrega');
  state.storage.bridge_active={state:'review'};
  assert.equal(await run.maybeSelfUpdate(),true);assert.equal(state.reloaded,1);
  assert.equal(await run.maybeSelfUpdate(),false,'só uma vez por versão');
  state.nativeInfo.extension_expected='0.11.0';state.storage.self_update_for=null;
  assert.equal(await run.maybeSelfUpdate(),false,'mesma versão: nada a fazer');
});

// ─── 0.11.5: sem envios duplicados e acompanhamento só para escolher o ficheiro ───

test('0.11.5: a second row for the same file is never claimed while another row already has an attempt',async()=>{
  const {run,state}=await worker();state.job.auto_start=true;
  state.otherJobs=[{id:'b'.repeat(32),channel_id:state.job.channel_id,filename:'fixture.mp4',file_size:100,attempt:1,state:'review',video_id:null}];
  await run.bootstrap();
  assert.equal(run.getActive(),null);assert.equal(state.claims||0,0);
  assert.equal(state.actions.filter(item=>item==='select-file').length,0);
});

test('0.11.5: a claim refused because the file already has an upload reserves nothing and is not asked again for 30 s',async()=>{
  const {run,state}=await worker();state.job.auto_start=true;
  state.claimRefusal='Este ficheiro já tem um envio registado (lote bbbbbbbb): não começo outro para não duplicar. Usa Retomar lote/Rever envio no Studio.';
  await assert.rejects(()=>run.resumeOrQueue(),/Etapa 2\/8.*já tem um envio registado/);
  assert.equal(state.events.some(item=>item.kind==='review_required'),false);
  state.claimRefusal=null;await run.resumeOrQueue();
  assert.equal(state.claims,1);assert.equal(state.actions.filter(item=>item==='select-file').length,0);
});

test('0.11.5: a claim refused for an incompatible protocol also waits before asking again',async()=>{
  const {run,state}=await worker();state.job.auto_start=true;
  state.claimRefusal='Recarrega a extensão Video Studio atualizada depois de terminar o carregamento em curso. Nenhum envio foi repetido.';
  await assert.rejects(()=>run.resumeOrQueue(),/Recarrega a extensão/);
  state.claimRefusal=null;await run.resumeOrQueue();assert.equal(state.claims,1);
});

test('0.11.5: every new job checks Conteúdo first; a video of this batch already there stops before stage 4',async()=>{
  const {run,state}=await worker();state.duplicate=true;
  await assert.rejects(()=>run.startJob(state.job.id,9),/Etapa 3\/8.*Foi encontrado um vídeo deste lote.*duplicated01/);
  assert.equal(state.job.attempt,0);assert.equal(state.dialog,false,'o diálogo de carregamento nunca foi aberto');
  assert.equal(state.actions.filter(item=>['attach','select-file'].includes(item)).length,0);
});

test('0.11.5: resume of an already observed upload never claims or reaches stage 4',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  Object.assign(first.state.job,{state:'uploading',observation_state:'healthy',auto_start:false});
  first.state.storage.bridge_active=null;first.state.actions=[];const claims=first.state.claims;
  const resumed=await worker(first.state);await resumed.run.resumeOrQueue();
  assert.equal(first.state.claims,claims);
  assert.equal(first.state.actions.filter(item=>['attach','select-file','save'].includes(item)).length,0);
  assert.equal(first.state.events.filter(item=>item.kind==='attempt_started').length,1);
});

test('0.11.5: guard before attach, detach right after the file is selected, and a later target_closed in stage 7 changes nothing',async()=>{
  const {run,state}=await worker();state.detachDuringForm=true;
  await run.startJob(state.job.id,9);
  const at=name=>state.actions.indexOf(name);
  assert.ok(at('guard:on')>=0&&at('guard:on')<at('attach'),JSON.stringify(state.actions));
  assert.ok(at('attach')<at('select-file')&&at('select-file')<at('detach')&&at('detach')<at('guard:off'),JSON.stringify(state.actions));
  assert.ok(at('detach')<at('save'),'desligado antes do formulário (Etapa 7)');
  assert.equal(state.actions.filter(item=>item==='attach').length,1,'nunca volta a ligar');
  assert.equal(state.events.some(item=>item.kind==='review_required'),false);
  assert.equal(state.job.settings_saved,true);assert.ok(run.getActive());
  assert.equal(run.getActive().networkOptional,true);assert.equal(run.getActive().attached,false);
  // O watch() periódico também não volta a ligar, mesmo com um erro antigo de ligação registado.
  run.getActive().debuggerError='antigo';run.getActive().lastAttachTry=0;await run.watch();
  assert.equal(state.actions.filter(item=>item==='attach').length,1);
});

test('0.11.5: delivery is confirmed by the page alone, without any network event after the debugger was released',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  const released=state.actions.length;
  state.percent=100;state.clock=1000;await run.watch();
  state.phase='processing_queued';state.cancel=false;state.clock=2000;await run.watch();
  state.clock=3600;await run.watch();
  assert.equal(run.getActive(),null);
  assert.equal(state.events.filter(item=>item.kind==='ui_delivery_confirmed').length,1);
  assert.equal(state.events.some(item=>item.kind==='upload_received'),false);
  assert.equal(state.actions.slice(released).includes('attach'),false);
});

test('0.11.5: an attach that always fails ends in an environment review that is not retried, with no file selected',async()=>{
  const {run,state}=await worker();state.otherExtensions=['Proton Pass (janela embutida)'];
  state.attachFails='Cannot access a chrome-extension:// URL of different extension';
  await assert.rejects(()=>run.startJob(state.job.id,9),/Etapa 5\/8/);
  const review=state.events.find(item=>item.kind==='review_required');
  assert.equal(review.payload.reason,'environment_blocked');
  assert.equal(state.actions.filter(item=>item==='select-file').length,0);
  assert.equal(state.actions.filter(item=>item==='reload:9').length,1);
  assert.equal(state.actions.at(-1)==='guard:off'||state.actions.includes('guard:off'),true);
  assert.equal(state.job.selection_dispatched,undefined);
});

test('0.11.5: selection_dispatched is stored before the path is handed to the file chooser',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  assert.ok(state.actions.indexOf('selection-dispatched')>=0);
  assert.ok(state.actions.indexOf('selection-dispatched')<state.actions.indexOf('select-file'));
  const kinds=state.events.map(item=>item.kind);
  assert.ok(kinds.indexOf('attempt_started')<kinds.indexOf('selection_dispatched'));
  assert.ok(kinds.indexOf('selection_dispatched')<kinds.indexOf('file_selected'));
});

test('0.11.5: a detach between dispatch and confirmation advises finishing the draft, never deleting it',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  const current=run.getActive();current.saving=false;current.videoId=null;windowBeforeRelease(current);
  state.job.file_selected=false;current.job.file_selected=false;state.selected=false;state.dialog=false;
  state.detachObserver({tabId:9},'target_closed');
  for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));
  const review=state.events.find(item=>item.kind==='review_required');
  assert.ok(review,JSON.stringify(state.events.slice(-3)));
  assert.match(review.payload.message,/Editar rascunho → visibilidade → Guardar.*Retomar lote/);
  assert.doesNotMatch(review.payload.message,/apaga-o/);
});

test('0.11.5: the signed-in account check never fails the active upload while it recovers the observation',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  run.getNavigator().accountChannel='UC'+'z'.repeat(22);state.missing=true;
  await run.watch();
  assert.ok(run.getActive());assert.notEqual(state.job.state,'review');
  assert.equal(state.events.some(item=>item.kind==='review_required'),false);
});

// ─── 0.11.6: autorrecuperação sem envios duplicados (cenários do testador portados como regressões) ───
const tick=async(n=15)=>{for(let i=0;i<n;i++)await new Promise(resolve=>setImmediate(resolve));};
const count=(state,kind)=>state.events.filter(item=>item.kind===kind).length;
const selections=state=>state.actions.filter(item=>item==='select-file').length;
const hook=(list,fn)=>{const push=list.push.bind(list);list.push=(...items)=>{const result=push(...items);for(const item of items)fn(item);return result;};};

test('0.11.6: a Studio failure in review is never auto-resumed every 5 s (no observer_claim/observation_resumed loop)',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);state.phase='failed';state.cancel=false;
  await run.watch();assert.equal(state.job.state,'review');
  assert.equal(state.storage.bridge_active.state,'review');assert.equal(state.storage.bridge_active.review_kind,'failure');
  const reviews=count(state,'review_required');state.requests=[];
  for(let i=0;i<3;i++){const next=await worker(state);await next.run.resumeOrQueue();assert.equal(next.run.getActive(),null);}
  assert.equal(count(state,'observation_resumed'),0);assert.equal(count(state,'review_required'),reviews);
  assert.equal(state.requests.filter(item=>item.command==='observer_claim').length,0);
  assert.equal(selections(state),1);
});

test('0.11.6: a manual-edit review does not resume the preparation on its own',async()=>{
  const {run,state}=await worker();state.interfere=true;
  await assert.rejects(()=>run.startJob(state.job.id,9),/alteradas manualmente/);
  const reviews=count(state,'review_required');
  await run.resumeOrQueue();await run.resumeOrQueue();
  assert.equal(count(state,'preparation_resumed'),0);assert.equal(count(state,'review_required'),reviews);
  assert.equal(state.actions.filter(item=>item==='save').length,0);assert.equal(selections(state),1);
});

test('0.11.6: an explicit Retomar lote in the app (app_resumed after the review) resumes observation once',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.phase='failed';state.cancel=false;await run.watch();
  const second=await worker(state);await second.run.resumeOrQueue();assert.equal(second.run.getActive(),null);
  // A pessoa confirma no Studio e carrega em Retomar lote: a app grava app_resumed (o mais recente).
  state.phase='uploading';state.cancel=true;state.job.updated_at='2026-12-09T10:00:00';
  state.hostEvents=[{seq:9,kind:'app_resumed'},{seq:8,kind:'review_required'}];
  const third=await worker(state);await third.run.resumeOrQueue();
  assert.ok(third.run.getActive());assert.equal(count(state,'observation_resumed'),1);assert.equal(selections(state),1);
});

test('0.11.6: an observation-lost review is retried alone only after 30 min and only if a tab shows the same ID',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.storage.bridge_active={...state.storage.bridge_active,state:'review',review_kind:'observation_lost',review_at:Date.now()};
  state.job.state='review';
  const early=await worker(state);await early.run.resumeOrQueue();assert.equal(early.run.getActive(),null,'ainda não passaram 30 min');
  state.storage.bridge_active.review_at=Date.now()-31*60000;state.missing=true;
  const missing=await worker(state);await missing.run.resumeOrQueue();assert.equal(missing.run.getActive(),null,'nenhum separador mostra o ID');
  assert.ok(state.storage.bridge_active.auto_resumed_at,'a tentativa ficou registada (no máximo uma a cada 30 min)');
  state.missing=false;
  const again=await worker(state);await again.run.resumeOrQueue();assert.equal(again.run.getActive(),null,'não repete antes de 30 min');
  state.storage.bridge_active.auto_resumed_at=Date.now()-31*60000;
  const later=await worker(state);await later.run.resumeOrQueue();
  assert.ok(later.run.getActive());assert.equal(count(state,'observation_resumed'),1);assert.equal(selections(state),1);
});

test('0.11.6: the 120 s lease is renewed with heartbeat during stages 2–7, with the current observation epoch',async()=>{
  const {run,state}=await worker();
  hook(state.actions,item=>{if(item==='attach'||item==='save')run.getActive().lastHeartbeat=0;});
  await run.startJob(state.job.id,9);
  const beats=state.requests.filter(item=>item.command==='heartbeat');
  assert.ok(beats.length>=2,JSON.stringify(beats));
  assert.equal(beats.at(-1).args.observation_epoch,state.job.observation_epoch);
  assert.equal(beats.at(-1).args.job_id,state.job.id);
  // Uma falha do heartbeat nunca falha o envio.
  assert.equal(count(state,'review_required'),0);
});

test('0.11.6: a stale record of a job that never chose a file does not block the self-update forever',async()=>{
  const {state}=await worker();
  state.job.state='claimed';state.storage.bridge_active={job_id:state.job.id,tab_id:9,upload_tab_id:9,state:'uploading',save_requested:false};
  state.nativeInfo={extension_expected:'0.12.0'};
  const next=await worker(state);await next.run.bootstrap();
  assert.equal(state.reloaded,1);assert.equal(state.storage.bridge_active,null);
  assert.equal(selections(state),0);
});

test('0.11.6: a paused record of a cancelled job is cleared and lets the extension update itself',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.job.stop_requested=true;state.job.control_revision=1;await run.watch();assert.equal(state.storage.bridge_active.state,'paused');
  state.job.state='cancelled';state.nativeInfo={extension_expected:'0.12.0'};
  const next=await worker(state);await next.run.bootstrap();
  assert.equal(state.reloaded,1);
});

test('0.11.6: a record whose job no longer exists in the app is cleared',async()=>{
  const {run,state}=await worker();state.storage.bridge_active={job_id:'f'.repeat(32),tab_id:9,state:'uploading'};state.jobMissing=true;
  await run.resumeOrQueue().catch(()=>{});
  assert.equal(state.storage.bridge_active,null);assert.match(state.storage.bridge_status.message,/já não existe/);
});

test('0.11.6: a live upload record still blocks the self-update',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.nativeInfo={extension_expected:'0.12.0'};
  const next=await worker(state);
  assert.equal(await next.run.maybeSelfUpdate(),false);assert.equal(state.reloaded,undefined);
});

test('0.11.6: the native client keeps the hello answer when versions differ, and the worker reloads itself from it',async()=>{
  const {NativeClient}=await import('../extension/native-client.js');
  const storage={};const port={onMessage:{addListener(fn){port.message=fn;}},onDisconnect:{addListener(fn){port.closed=fn;}},disconnect(){},
    postMessage(message){queueMicrotask(()=>port.message({id:message.id,ok:true,result:{protocol:1,version:'0.0.1',write_compatible:true,capabilities:['observation_fencing'],extension_expected:'0.12.0'}}));}};
  const client=new NativeClient({runtime:{connectNative:()=>port},storage:{local:{async get(key){return {[key]:storage[key]};},async set(value){Object.assign(storage,value);}}}});
  await assert.rejects(()=>client.connect(),/mesma atualização/);
  assert.equal(client.info,null,'continua a recusar trabalhar');assert.equal(client.hello.extension_expected,'0.12.0');
  // O worker: a ligação falha (incompatível), mas a autoatualização usa o hello guardado, mesmo com um registo antigo.
  const {state}=await worker();state.nativeInfo=null;state.nativeHello={extension_expected:'0.12.0'};state.connectFails='A ponte e a extensão precisam da mesma atualização.';
  state.storage.bridge_active={job_id:state.job.id,tab_id:9,state:'uploading'};
  const next=await worker(state);await next.run.bootstrap();
  assert.equal(state.reloaded,1);
});

test('0.11.6: a worker killed after selection_dispatched and before file_selected gets the draft advice, never a new selection',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  Object.assign(state.job,{file_selected:false,settings_saved:false,settings_validated:false,video_id:null,state:'preparing'});
  state.dialog=true;state.step=0;state.storage.bridge_active.save_requested=false;state.actions=[];state.events=[];
  const next=await worker(state);await next.run.resumeOrQueue();
  assert.equal(next.run.getActive(),null);assert.equal(selections(state),0);
  const review=state.events.find(item=>item.kind==='review_required');
  assert.ok(review,JSON.stringify(state.events));
  assert.match(review.payload.message,/Editar rascunho → visibilidade → Guardar.*Retomar lote/);
  assert.equal(state.storage.bridge_active.state,'review');assert.equal(state.storage.bridge_active.review_kind,'draft');
  // Nos ciclos seguintes não repete a revisão nem toca no ficheiro.
  const again=await worker(state);await again.run.resumeOrQueue();
  assert.equal(count(state,'review_required'),1);assert.equal(selections(state),0);
});

test('0.11.6: a worker killed before the file was handed to the chooser just clears its record',async()=>{
  const {state}=await worker();Object.assign(state.job,{attempt:1,state:'preparing'});
  state.storage.bridge_active={job_id:state.job.id,tab_id:9,state:'uploading'};
  const next=await worker(state);await next.run.resumeOrQueue();
  assert.equal(state.storage.bridge_active,null);assert.equal(selections(state),0);assert.match(state.storage.bridge_status.message,/antes de escolher o ficheiro/);
});

test('0.11.6: a resumed preparation that loses the notice after Save recovers the observation instead of a review',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);const state=first.state;
  Object.assign(state.job,{settings_saved:false,state:'review'});state.dialog=true;state.step=2;
  state.storage.bridge_active.save_requested=false;state.closeLost=true;
  const next=await worker(state);await next.run.resumeOrQueue();
  assert.ok(next.run.getActive());assert.notEqual(state.job.state,'review');
  assert.equal(count(state,'review_required'),0);assert.equal(selections(state),1);
});

test('0.11.6: a crash+detach at the moment the file is set reports the cause once, without "resposta antiga ignorada"',async()=>{
  const {run,state}=await worker();
  hook(state.actions,item=>{if(item==='select-file'){state.emit({tabId:9},'Inspector.targetCrashed',{});state.detachObserver({tabId:9},'target_closed');}});
  let error;try{await run.startJob(state.job.id,9);}catch(caught){error=caught;}await tick(30);
  assert.ok(error);assert.doesNotMatch(error.message,/properties of null|resposta antiga/);
  assert.doesNotMatch(state.storage.bridge_status.message,/resposta antiga|properties of null/);
  assert.equal(count(state,'review_required'),1);assert.equal(state.actions.filter(item=>item==='save').length,0);
  assert.equal(selections(state),1);
});

test('0.11.6: two hours without any valid observation after Save end in a review and free the queue',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.closedTabs=[9];state.missing=true;
  await run.watch();assert.ok(run.getActive());
  run.getActive().lostSince=Date.now()-2*3600000-1000;
  await run.watch();
  assert.equal(run.getActive(),null);
  const review=state.events.find(item=>item.kind==='review_required');
  assert.match(review.payload.message,/Perdi o separador do envio.*Retomar lote/);
  assert.equal(review.payload.reason,'observation_lost');
  assert.equal(state.storage.bridge_active.review_kind,'observation_lost');assert.equal(selections(state),1);
});

test('0.11.6: the same failure before the claim is not retried every 5 s (60 s back-off) and closes no dialog',async()=>{
  const {run,state}=await worker();state.job.auto_start=true;state.job.duration_seconds=0;
  let failures=0;
  for(let i=0;i<3;i++)await run.resumeOrQueue().catch(()=>{failures++;});
  assert.equal(failures,1);assert.equal(state.actions.includes('close-empty'),false);
  assert.equal(state.claims||0,0);
});

test('0.11.6: a tab closed during stage 7 is explained instead of "No tab with id"',async()=>{
  const {run,state}=await worker();
  hook(state.actions,item=>{if(item==='detach')state.closedTabs=[9];});
  await assert.rejects(()=>run.startJob(state.job.id,9),/separador do envio desapareceu/);
  const review=state.events.find(item=>item.kind==='review_required');
  assert.match(review.payload.message,/foi fechado a meio do envio.*Editar rascunho/);
  assert.doesNotMatch(review.payload.message,/No tab with id/);
  assert.equal(selections(state),1);
});

test('0.11.6: an old adapter that does not know an action is reinjected and the action repeated once',async()=>{
  const {run,state}=await worker();state.oldAdapter='guard_foreign_frames';
  await run.startJob(state.job.id,9);
  assert.equal(state.injected,1);assert.ok(state.actions.includes('guard:on'));
  assert.match(state.storage.bridge_status.message,/./);assert.equal(selections(state),1);
});

test('0.11.6: a disconnected bridge is reconnected by the 5 s timer and the queued reports are flushed',async()=>{
  const {state}=await worker();
  state.native.info=null;state.reconnectInfo={};const flushes=state.flushes||0;
  state.storage.bridge_outbox=[{kind:'ui_notice'}];
  state.intervals[0]();await tick(10);
  assert.ok(state.native.info);assert.ok(state.flushes>flushes);
  assert.match(state.storage.bridge_status.message,/Ligação à app restabelecida; 1 relatório/);
  // Logo a seguir não insiste (no máximo uma tentativa a cada 20 s).
  state.native.info=null;const connects=state.connects;state.intervals[0]();await tick(5);assert.equal(state.connects,connects);
});

test('0.11.6: a review the app never recorded (job still "uploading") is not reopened on its own; a later change to "uploading" is',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.storage.bridge_active={...state.storage.bridge_active,state:'review',review_kind:'failure',review_at:Date.now()};
  state.job.state='uploading';
  const first=await worker(state);await first.run.resumeOrQueue();assert.equal(first.run.getActive(),null);
  state.job.state='review';const second=await worker(state);await second.run.resumeOrQueue();assert.equal(second.run.getActive(),null);
  state.job.state='uploading';const third=await worker(state);await third.run.resumeOrQueue();
  assert.ok(third.run.getActive());assert.equal(count(state,'observation_resumed'),1);assert.equal(selections(state),1);
});

// ─── 0.11.7: cenários forçados (ponte a cair, respostas inesperadas, corridas) e registo de erros para a app ───
const errorsOf=async run=>{for(let i=0;i<5;i++){await new Promise(resolve=>setImmediate(resolve));await run.journal.chain.catch(()=>{});}return run.journal.list();};

test('0.11.7: a snapshot answered with garbage is a clear error, never a TypeError, and is journaled',async()=>{
  const {run,state}=await worker();
  const original=state.native;void original;
  const api=run.getNavigator().api;const send=api.tabs.sendMessage.bind(api.tabs);
  api.tabs.sendMessage=async(id,message)=>message.action==='snapshot'?{ok:true,result:null}:send(id,message);
  await assert.rejects(run.page(9,'snapshot'),/leitura inesperada/);
  api.tabs.sendMessage=async(id,message)=>{const reply=await send(id,message);if(message.action==='snapshot')delete reply.result.candidates;return reply;};
  const snapshot=await run.page(9,'snapshot');assert.deepEqual(snapshot.candidates,[]);
  assert.ok((await errorsOf(run)).some(item=>item.flow==='página'&&/inesperada/.test(item.message)));
});

test('0.11.7: a start while a recovery is running is refused before any claim (no second active upload)',async()=>{
  const {run,state}=await worker();run.setRecovering(true);
  await assert.rejects(run.startJob(state.job.id,9),/recuperação/);
  assert.equal(state.claims||0,0);run.setRecovering(false);
});

test('0.11.7: two simultaneous starts claim the job only once',async()=>{
  const {run,state}=await worker();
  const results=await Promise.allSettled([run.startJob(state.job.id,9),run.startJob(state.job.id,9)]);
  assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
  assert.match(String(results.find(item=>item.status==='rejected').reason?.message),/Já existe/);
  assert.equal(state.claims,1);assert.equal(selections(state),1);
});

test('0.11.7 (B5): selection_dispatched that never reached the app is withdrawn and the file is never handed over',async()=>{
  const {run,state}=await worker();state.failKind='selection_dispatched';
  await assert.rejects(run.startJob(state.job.id,9),/não chegou a ser entregue/);
  assert.deepEqual(state.withdrawn,['e'.repeat(32)]);
  assert.equal(state.actions.includes('select-file'),false);assert.equal(state.job.selection_dispatched,undefined);
  assert.equal(state.job.state,'review');
  assert.ok((await errorsOf(run)).some(item=>item.job_id===state.job.id&&/Etapa 6\/8/.test(item.step||'')));
});

test('0.11.7: the bridge dropping during the form is re-read (3 tries) instead of failing the upload',async()=>{
  const {run,state}=await worker();
  hook(state.actions,item=>{if(item==='select-file')state.getJobFailures=2;});
  await run.startJob(state.job.id,9);
  assert.equal(state.events.some(item=>item.kind==='review_required'),false);
  assert.ok(state.events.some(item=>item.kind==='settings_saved'));
  assert.ok((await errorsOf(run)).some(item=>item.level==='recovered'&&item.flow==='ponte'));
});

test('0.11.7: a bridge that stays down while watching fails cleanly after the retries (no endless loop)',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.getJobFailures=10;await assert.rejects(run.watch(),/ponte/);
  assert.equal(state.getJobFailures,6,'1 leitura + 3 repetições, nunca mais');
});

test('0.11.7 (B16): the same name and size with another mtime is not a twin; a real twin is skipped with a warning',async()=>{
  const {run,state}=await worker();state.job.auto_start=true;state.job.mtime_ns=1;
  state.otherJobs=[{id:'b'.repeat(32),filename:'fixture.mp4',file_size:100,mtime_ns:2,attempt:1,state:'review',channel_id:state.job.channel_id}];
  await run.autoQueue();assert.equal(state.claims,1,'ficheiro diferente: começa');
  const second=await worker();second.state.job.auto_start=true;second.state.job.mtime_ns=1;
  second.state.otherJobs=[{id:'b'.repeat(32),filename:'fixture.mp4',file_size:100,mtime_ns:1,attempt:1,state:'review',channel_id:second.state.job.channel_id}];
  await second.run.autoQueue();assert.equal(second.state.claims||0,0);
  assert.ok((await errorsOf(second.run)).some(item=>item.job_id===second.state.job.id&&/já tem um envio registado/.test(item.message)));
});

test('0.11.7 (B3): a job for another channel waits, never changes channel, and the reason reaches the error journal',async()=>{
  const {run,state}=await worker();state.job.auto_start=true;state.job.channel_id='UC'+'z'.repeat(22);
  await run.autoQueue();assert.equal(state.claims||0,0);
  assert.equal(state.job.channel_id,'UC'+'z'.repeat(22));
  assert.ok((await errorsOf(run)).some(item=>item.job_id===state.job.id&&/Canal diferente/.test(item.message)));
});

test('0.11.7 (B18): the 2 h observation limit survives a worker restart',async()=>{
  const {run,state}=await worker();await run.startJob(state.job.id,9);
  state.missing=true;await run.observationLost(run.getActive(),new Error('perdido'));
  const since=state.storage.bridge_active.lost_since;assert.ok(Number.isFinite(since));
  state.storage.bridge_active.lost_since=Date.now()-3*3600000;
  const next=await worker(state);await next.run.resumeOrQueue();
  assert.equal(next.run.getActive().lostSince,state.storage.bridge_active.lost_since);
  await next.run.observationLost(next.run.getActive(),new Error('ainda perdido'));
  assert.equal(next.run.getActive(),null);assert.match(state.job.review_message,/2 h/);
});

test('0.11.7: errors go to the app only when the bridge declares error_journal, once, then marked delivered',async()=>{
  const {run,state}=await worker();
  await run.journal.record({flow:'ponte',message:'Teste de erro'});
  assert.equal(await run.deliverErrors(true),false);assert.equal(state.deliveredErrors,undefined);
  state.native.info={capabilities:['observation_fencing','error_journal']};
  assert.equal(await run.deliverErrors(true),true);
  assert.equal(state.deliveredErrors.length,1);
  const sent=state.deliveredErrors[0];
  assert.match(sent.id,/^[a-f0-9]{32}$/);assert.equal(sent.message,'Teste de erro');assert.equal(sent.flow,'ponte');
  assert.equal('delivered' in sent||'key' in sent,false);
  assert.equal(await run.deliverErrors(true),false,'não reenvia o que já foi entregue');
});

test('0.11.7: a bridge that cannot start is journaled with a Portuguese reason and retried with growing delays',async()=>{
  const {run,state}=await worker();state.nativeInfo=null;state.native.info=null;state.connectFails='Native host has exited.';
  await assert.rejects(run.reconnectNative());await assert.rejects(run.reconnectNative());
  const errors=await errorsOf(run);
  assert.equal(errors.filter(item=>item.flow==='ponte').length,1,'a mesma falha soma, não inunda');
  assert.equal(errors[0].count,2);assert.match(errors[0].message,/fechou-se/);
});

test('0.11.7: a record whose job vanished after the video existed warns not to upload it again',async()=>{
  const {run,state}=await worker();
  state.storage.bridge_active={job_id:'f'.repeat(32),tab_id:9,state:'uploading',video_id:'abcdefghijk',save_requested:true};state.jobMissing=true;
  await run.resumeOrQueue().catch(()=>{});
  assert.equal(state.storage.bridge_active,null);
  assert.ok((await errorsOf(run)).some(item=>/abcdefghijk/.test(item.message)&&/antes de o enviar outra vez/.test(item.message)));
});

test('0.11.7: without a network receipt, two spaced «processing complete» readings verify the upload once',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  state.percent=100;state.clock=1000;await run.watch();
  state.phase='processing_queued';state.cancel=false;state.clock=2000;await run.watch();state.clock=3600;await run.watch();
  assert.equal(run.getActive(),null);assert.ok(state.job.ui_receipt);
  state.phase='complete';state.processingComplete=true;state.durationText='1:00';
  const realNow=Date.now;let now=realNow();Date.now=()=>now;
  try{
    for(let i=0;i<3;i++){await run.confirmOpenVideos();now+=5000;}
    assert.equal(state.events.some(item=>item.kind==='processing_verified'),false,'readings too close together do not count');
    now+=30000;await run.confirmOpenVideos();
    const verified=state.events.filter(item=>item.kind==='processing_verified');
    assert.equal(verified.length,1);
    assert.equal(verified[0].payload.proof,'studio_ui');assert.ok(verified[0].payload.confirmations>=2);
    assert.equal(verified[0].payload.duration_seconds,60);assert.equal(verified[0].payload.privacy,'unlisted');
  }finally{Date.now=realNow;}
});

test('0.11.7: a reading that is not complete resets the Studio-page count',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  state.percent=100;state.clock=1000;await run.watch();
  state.phase='processing_queued';state.cancel=false;state.clock=2000;await run.watch();state.clock=3600;await run.watch();
  state.durationText='1:00';
  const realNow=Date.now;let now=realNow();Date.now=()=>now;
  try{
    state.processingComplete=true;await run.confirmOpenVideos();await run.confirmOpenVideos();now+=40000;
    state.processingComplete=false;await run.confirmOpenVideos();now+=40000;
    state.processingComplete=true;await run.confirmOpenVideos();
    assert.equal(state.events.some(item=>item.kind==='processing_verified'),false);
    now+=40000;await run.confirmOpenVideos();
    assert.equal(state.events.filter(item=>item.kind==='processing_verified').length,1);
  }finally{Date.now=realNow;}
});

test('0.11.8: another ID on the page after saving is reported as a warning and never replaces the registered ID',async()=>{
  const {run,state}=await worker();state.otherIdAfterSave='zyxwvutsrqp';
  await run.startJob(state.job.id,9);
  const notice=state.events.find(item=>item.kind==='ui_notice'&&item.payload.reason==='video_id_mismatch');
  assert.ok(notice);assert.match(notice.payload.message,/zyxwvutsrqp.*abcdefghijk/);
  assert.equal(run.getActive().videoId,'abcdefghijk');assert.equal(state.job.video_id,'abcdefghijk');
  const errors=await run.journal.list();
  assert.ok(errors.some(item=>item.level==='warning'&&/zyxwvutsrqp/.test(item.message)));
});

test('0.11.8: a default title on the saved row warns that the details were not saved (once)',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  state.rowTitle='fixture';state.clock=1000;await run.watch();state.clock=1500;await run.watch();
  const notices=state.events.filter(item=>item.kind==='ui_notice'&&item.payload.reason==='details_not_saved');
  assert.equal(notices.length,1);assert.match(notices[0].payload.message,/título por defeito/);
  assert.ok(run.getActive());
});

// ─── Search-first: retomar o rascunho provando primeiro em Conteúdo, depois acabando na página única ───
async function draftResumeState(overrides={}){
  const seeded=await worker();
  Object.assign(seeded.state.job,{state:'review',draft_resume_authorized:true,file_selected:true,draft_resumes:1,
    title:'Teste aaaaaaaa',description:'Descrição',privacy:'unlisted',playlist:'League of Legends'});
  Object.assign(seeded.state,{singlePage:true,privacy:'unlisted',playlistText:'',audience:false,contentCandidates:[{video_id:'abcdefghijk',title:'Teste aaaaaaaa'}]},overrides);
  return seeded;
}
function eventIndex(state,kind){return state.events.findIndex(item=>item.kind===kind);}

test('search-first: marcador encontrado em Conteúdo acaba o rascunho na página única sem selecionar ficheiro',async()=>{
  const {run,state}=await draftResumeState();
  await run.bootstrap();
  assert.ok((state.searchCalls||0)>=1,'pesquisou o marcador em Conteúdo');
  assert.equal(state.actions.includes('select-file'),false,'nunca selecionou o ficheiro outra vez');
  assert.equal(state.events.filter(item=>item.kind==='preparation_resumed').length,1);
  // B1: a ponte só aceita campos da whitelist — prova/marcador ficam no registo local, nunca no payload.
  const prep=state.events.find(item=>item.kind==='preparation_resumed');
  assert.ok(Object.keys(prep.payload).every(key=>['video_id','channel_id','control_revision','observation_epoch'].includes(key)),JSON.stringify(prep.payload));
  assert.equal('proof' in prep.payload,false);
  // Regressão do ciclo de repetição: sucesso sai já (nada se repete).
  assert.equal(state.fillCalls,1,'fill correu uma só vez');
  assert.equal(state.actions.filter(action=>action==='save').length,1,'save correu uma só vez');
  assert.equal(state.events.filter(item=>item.kind==='settings_applied').length,1);
  assert.equal(state.events.filter(item=>item.kind==='settings_saved').length,1);
  assert.ok(eventIndex(state,'preparation_resumed')<eventIndex(state,'settings_applied'),'preparation_resumed depois da prova');
  assert.ok(eventIndex(state,'settings_applied')<eventIndex(state,'settings_saved'),'settings_applied antes de settings_saved');
  assert.equal(state.job.settings_saved,true);
  assert.equal(state.job.settings_validated,true);
  assert.ok(state.actions.includes('save'));
});

test('search-first: 0 resultados (depois de F5 e nova pesquisa) é revisão própria, sem upload nem Guardar',async()=>{
  const {run,state}=await draftResumeState({contentCandidates:[]});
  await run.bootstrap();
  assert.ok((state.searchCalls||0)>=2,'pesquisou, atualizou e pesquisou outra vez');
  assert.equal(state.actions.includes('select-file'),false);
  assert.equal(state.events.some(item=>item.kind==='preparation_resumed'),false);
  assert.equal(state.events.some(item=>item.kind==='settings_saved'),false);
  const review=state.events.find(item=>item.kind==='review_required');
  assert.ok(review);assert.match(review.payload.message,/Não encontrei em Conteúdo.*marcador aaaaaaaa/);
});

test('search-first: marcador com dois IDs distintos e título igual é ambíguo e para, nunca adivinha',async()=>{
  const {run,state}=await draftResumeState({contentCandidates:[
    {video_id:'abcdefghijk',title:'Teste aaaaaaaa'},{video_id:'zyxwvutsrqp',title:'Teste aaaaaaaa'}]});
  await run.bootstrap();
  assert.ok((state.searchCalls||0)>=1);
  assert.equal(state.actions.includes('select-file'),false);
  assert.equal(state.events.some(item=>item.kind==='preparation_resumed'),false);
  const review=state.events.find(item=>item.kind==='review_required');
  assert.ok(review);assert.match(review.payload.message,/nenhuma prova única do ID deste lote/);
});

test('search-first: erro no formulário volta a pesquisar, confirma o mesmo ID e tenta acabar uma só vez',async()=>{
  const {run,state}=await draftResumeState({extraTab:true,fillFailures:1});
  await run.bootstrap();
  assert.ok((state.searchCalls||0)>=2,`pesquisou na prova e na verificação (searchCalls=${state.searchCalls})`);
  assert.equal(state.fillCalls,2,'preencheu uma vez por tentativa, sem repetir em ciclo');
  assert.equal(state.events.filter(item=>item.kind==='preparation_resumed').length,1,'preparation_resumed não se repete');
  assert.equal(state.actions.includes('select-file'),false);
  assert.equal(state.job.settings_saved,true);
  assert.equal((state.openDraftCalls||0),1,'na segunda tentativa já estava na página de edição: não voltou a abrir/navegar');
});

test('search-first: ID já conhecido prova pela linha do ID e o termo é o título quando o marcador não está nele (B2)',async()=>{
  const {run,state}=await draftResumeState();
  state.job.video_id='abcdefghijk';state.job.title='Sem marcador no título';
  state.contentCandidates=[{video_id:'abcdefghijk',title:'Sem marcador no título'}];
  await run.bootstrap();
  assert.equal(state.searchTerms[0],'Sem marcador no título','sem marcador no título, pesquisou pelo título inteiro');
  assert.equal(state.actions.includes('select-file'),false);
  assert.equal(state.job.settings_saved,true);
});

test('search-first: linha só com o marcador (sem título exato nem ID) é ambígua e para',async()=>{
  const {run,state}=await draftResumeState({contentCandidates:[{video_id:'zyxwvutsrqp',title:'Outro vídeo aaaaaaaa'}]});
  await run.bootstrap();
  assert.equal(state.events.some(item=>item.kind==='preparation_resumed'),false);
  const review=state.events.find(item=>item.kind==='review_required');
  assert.ok(review);assert.match(review.payload.message,/nenhuma prova única do ID deste lote/);
});

test('search-first: opções alteradas manualmente excluem a repetição (vai a revisão, sem nova pesquisa)',async()=>{
  const {run,state}=await draftResumeState({interfere:true});
  await run.bootstrap();
  assert.equal(state.fillCalls,1,'a edição manual foi detetada antes da playlist e parou o formulário');
  assert.equal(state.searchCalls,1,'só a prova inicial: sem re-pesquisa nem segunda tentativa');
  const review=state.events.find(item=>item.kind==='review_required');
  // A deteção manual acontece dentro do fluxo (a playlist falha e o formulário para no Guardar);
  // o essencial: revisão staged com retrato, sem re-pesquisa nem settings_saved.
  assert.ok(review);assert.match(review.payload.message,/Guardar habilitar/);assert.match(review.payload.message,/single_page_edit=true/);
  assert.equal(state.events.some(item=>item.kind==='settings_saved'),false);
});

test('search-first: abrir outro vídeo exclui a repetição (sem re-pesquisa)',async()=>{
  const {run,state}=await draftResumeState({editOtherId:'zyxwvutsrqp'});
  await run.bootstrap();
  assert.equal(state.searchCalls,1);
  assert.equal(state.actions.includes('save'),false);
  const review=state.events.find(item=>item.kind==='review_required');
  assert.ok(review);assert.match(review.payload.message,/outro vídeo/);
});

test('fill campos-edicao: releitura diferente escala UMA vez para CDP nos campos em falta e só então continua',async()=>{
  const {run,state}=await draftResumeState({fillMarkerFail:true,title:'',description:'',audience:false});
  await run.bootstrap();
  assert.deepEqual(state.cdpPrepared,['title','description'],'preparou foco+seleção nos dois campos em falta');
  assert.deepEqual(state.cdpInserts,[state.job.title,state.job.description],'Input.insertText com os textos do lote');
  assert.equal(state.actions.filter(action=>action==='attach').length,2,'attach contido por campo');
  assert.equal(state.actions.filter(action=>action==='detach').length,2,'detach depois de cada inserção');
  assert.equal(state.fillCalls,1,'fill_details uma só vez (o CDP não repete o formulário)');
  assert.equal(state.actions.filter(action=>action==='save').length,1);
  assert.equal(state.job.settings_saved,true);
});

test('recoverObservation: URL /video/ID/edit provada espera pelos campos em vez de desistir com 0 formulários',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  const state=first.state;
  Object.assign(state,{singlePage:true,privacy:'unlisted',audience:false,playlistText:'',selected:false,dialog:false,notice:false,editPage:false,delayEditForm:4,tabUrls:{9:'https://studio.youtube.com/video/abcdefghijk/edit'}});
  state.job.settings_saved=false;state.job.settings_validated=false;state.job.state='review';state.job.video_id='abcdefghijk';state.job.draft_resume_authorized=false;state.job.playlist='';
  state.storage.bridge_active.save_requested=false;state.actions=[];
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.ok(state.delayedEditSnapshots>=4,`esperou sondando os campos (${state.delayedEditSnapshots} leituras adiadas)`);
  assert.equal(state.editPage,true,'o formulário acabou por renderizar');
  assert.equal(state.events.filter(item=>item.kind==='preparation_resumed').length,1,'preparação retomada na página provada');
  assert.equal(state.actions.filter(action=>action==='select-file').length,0,'nunca voltou a selecionar o ficheiro');
  assert.equal(state.job.settings_saved,true,JSON.stringify(state.events.slice(-6)));
});

/** 0-forms: preparação retomável com ficheiro já escolhido, mas nenhuma página aberta mostra o formulário. */
async function recoverZeroFormsState(overrides={}){
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  const state=first.state;
  Object.assign(state,{singlePage:true,privacy:'unlisted',audience:false,selected:false,dialog:false,notice:false,editPage:false,
    contentCandidates:[{video_id:'abcdefghijk',title:state.job.title}]},overrides);
  Object.assign(state.job,{settings_saved:false,settings_validated:false,state:'review',video_id:'abcdefghijk',draft_resume_authorized:false,playlist:''});
  if(state.storage.bridge_active)state.storage.bridge_active.save_requested=false;
  state.actions=[];state.searchCalls=0;state.openDraftCalls=0;state.tabUpdates=[];
  return state;
}

test('recoverObservation: 0 formulários → uma re-pesquisa limitada prova em Conteúdo, abre no inspector e acaba sem selecionar',async()=>{
  const state=await recoverZeroFormsState();
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.equal(state.searchCalls,1,'uma só re-pesquisa limitada por ciclo');
  assert.equal(state.openDraftCalls,1,'abriu o rascunho provado no separador de inspeção');
  assert.equal(state.events.filter(item=>item.kind==='preparation_resumed').length,1,'preparação retomada depois da prova');
  assert.equal(state.actions.filter(action=>action==='select-file').length,0,'nunca voltou a selecionar o ficheiro');
  assert.equal(state.job.settings_saved,true,JSON.stringify(state.events.slice(-6)));
  assert.equal(state.tabUpdates.filter(update=>update.id===9&&update.url).length,0,
    'o separador anterior/de edição nunca foi navegado: '+JSON.stringify(state.tabUpdates));
});

test('recoverObservation: re-pesquisa continua a 0 → aviso throttled uma vez, sem selecionar/abrir/guardar',async()=>{
  const state=await recoverZeroFormsState({contentCandidates:[]});
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.equal(state.searchCalls,2,'uma re-pesquisa limitada por ciclo (o aviso é que é throttled)');
  assert.equal(state.openDraftCalls||0,0);
  assert.equal(state.actions.filter(action=>['select-file','save'].includes(action)).length,0);
  assert.equal(state.events.some(item=>item.kind==='preparation_resumed'),false);
  assert.equal(resumed.run.getActive(),null);
  const notes=(await resumed.run.journal.list()).filter(item=>/formulário\(s\)/.test(item.message||''));
  assert.equal(notes.length,1,JSON.stringify(notes));
  assert.match(notes[0].message,/Re-pesquisa limitada.*sem prova em Conteúdo/);
  assert.match(notes[0].message,/aba 9/,'retrato por aba mantido');
});

test('recoverObservation: só o separador de edição — nunca navegado para Conteúdo nem pesquisado nele',async()=>{
  const state=await recoverZeroFormsState({onlyTabs:[9],delayEditForm:3,
    tabUrls:{9:'https://studio.youtube.com/video/abcdefghijk/edit'}});
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.equal(state.searchCalls,0,'sem search_content na única aba de edição');
  assert.equal(state.tabUpdates.filter(update=>update.id===9&&update.url).length,0,
    'a aba de edição nunca foi navegada: '+JSON.stringify(state.tabUpdates));
  assert.ok(state.delayedEditSnapshots>=3,`autoridade por URL esperou pelos campos (${state.delayedEditSnapshots} leituras adiadas)`);
  assert.equal(state.actions.filter(action=>action==='select-file').length,0,'nunca selecionou o ficheiro outra vez');
  assert.equal(state.job.settings_saved,true,JSON.stringify(state.events.slice(-6)));
});

test('recoverObservation: aba a navegar para /edit durante a enumeração é reenumerada após espera e dispensa re-pesquisa',async()=>{
  const state=await recoverZeroFormsState({delayEditForm:1,onlyTabs:[9]});
  const resumed=await worker(state);
  // A URL da 1.ª query congela o destino pré-navegação; a 1.ª leitura vira a página para
  // editPage (delayEditForm), e a query fresca da reenumeração já mostra /video/ID/edit.
  Object.defineProperty(state,'tabUrls',{configurable:true,get:()=>state.editPage?{9:'https://studio.youtube.com/video/abcdefghijk/edit'}:{9:'https://studio.youtube.com/channel/UCdestino'}});
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.equal(state.searchCalls||0,0,'a 2.ª enumeração provou a aba: sem re-pesquisa em Conteúdo');
  assert.equal(state.openDraftCalls||0,0,'não foi preciso abrir o rascunho outra vez');
  assert.equal(state.events.filter(item=>item.kind==='preparation_resumed').length,1,'preparação retomada na página provada após a espera');
  assert.equal(state.actions.filter(action=>action==='select-file').length,0,'nunca selecionou o ficheiro outra vez');
  assert.equal(state.job.settings_saved,true,JSON.stringify(state.events.slice(-6)));
  assert.equal((await resumed.run.journal.list()).some(item=>/formulário\(s\)/.test(item.message||'')),false,'sem aviso de 0 formulários');
});

test('recoverObservation: retoma em curso durante a enumeração suprime re-pesquisa e o aviso de 0 formulários',async()=>{
  const state=await recoverZeroFormsState();
  const resumed=await worker(state);
  let flipped=false;
  // A 1.ª query da enumeração marca o início de uma retoma (starting) que já não pode ser
  // procurada em Conteúdo nem avisada por cima por esta observação.
  Object.defineProperty(state,'tabUrls',{configurable:true,get:()=>{if(!flipped){flipped=true;resumed.run.setStarting(true);}return {9:'https://studio.youtube.com/channel/UCdestino'};}});
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.equal(state.searchCalls||0,0,'com a retoma em curso, nunca pesquisou em Conteúdo');
  assert.equal(state.openDraftCalls||0,0);
  assert.equal(state.events.some(item=>item.kind==='preparation_resumed'),false);
  assert.equal(resumed.run.getActive(),null);
  assert.equal((await resumed.run.journal.list()).some(item=>/formulário\(s\)/.test(item.message||'')),false,'sem aviso de 0 formulários por cima da retoma em curso');
  resumed.run.setStarting(false);
});

test('recoverObservation: aviso de 0 formulários gerado antes da retoma no mesmo bootstrap é suprimido quando resumeDrafts a tenta',async()=>{
  const state=await recoverZeroFormsState({contentCandidates:[]});
  Object.assign(state.job,{draft_resume_authorized:true,draft_resumes:1});
  const resumed=await worker(state);
  await resumed.run.bootstrap();
  assert.ok(state.events.some(item=>item.kind==='review_required'),'a retoma do rascunho no mesmo ciclo foi tentada e falhou sem prova');
  assert.equal((await resumed.run.journal.list()).some(item=>/formulário\(s\)/.test(item.message||'')),false,'o aviso pré-retoma não é entregue depois da retoma');
  assert.equal(state.actions.filter(action=>action==='select-file').length,0,'nunca selecionou o ficheiro outra vez');
});

test('recoverObservation: validado sem linha mas com o diálogo do wizard aberto na Visibilidade reentra uma vez e guarda, sem selecionar outra vez',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  const state=first.state;
  // Vivo (2 candidatos ao clicar Guardar): settings_applied já saiu, o clique falhou sem
  // despachar, o diálogo ficou na Visibilidade e a linha ainda tem a privacidade por defeito.
  Object.assign(state.job,{settings_saved:false,settings_validated:true,state:'review',video_id:'abcdefghijk',playlist:''});
  Object.assign(state,{dialog:true,step:3,selected:true,notice:false,editPage:false,privacy:'private',singlePage:false});
  state.storage.bridge_active.save_requested=true;state.actions=[];state.events=[];
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.equal(state.events.filter(item=>item.kind==='preparation_resumed').length,1,JSON.stringify(state.events.slice(-8)));
  assert.equal(state.actions.filter(action=>action==='save').length,1,'Guardar clicado uma só vez na retoma');
  assert.equal(state.actions.filter(action=>action==='select-file').length,0,'nunca voltou a selecionar o ficheiro');
  assert.equal(state.events.filter(item=>item.kind==='settings_saved').length,1);
  assert.equal(state.job.settings_saved,true);
});

test('recoverObservation: validado+save_requested sem formulário → re-pesquisa limitada prova, abre a edição e acaba uma vez, sem selecionar',async()=>{
  const state=await recoverZeroFormsState();
  state.job.settings_validated=true;
  state.storage.bridge_active.save_requested=true;
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.equal(state.searchCalls,1,'uma re-pesquisa limitada nesta invocação');
  assert.equal(state.openDraftCalls,1,'abriu o rascunho provado no separador de inspeção');
  assert.equal(state.events.filter(item=>item.kind==='preparation_resumed').length,1);
  assert.equal(state.actions.filter(action=>action==='save').length,1,'Guardar uma só vez');
  assert.equal(state.actions.filter(action=>action==='select-file').length,0,'nunca voltou a selecionar o ficheiro');
  assert.equal(state.job.settings_saved,true,JSON.stringify(state.events.slice(-6)));
});

test('recoverObservation: validado+save_requested sem formulário nem prova → espera throttled, sem guardar nem selecionar',async()=>{
  const state=await recoverZeroFormsState({contentCandidates:[]});
  state.job.settings_validated=true;
  state.storage.bridge_active.save_requested=true;
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.equal(state.searchCalls,2,'re-pesquisa limitada por ciclo; o aviso é que é throttled');
  assert.equal(state.actions.filter(action=>['select-file','save'].includes(action)).length,0);
  assert.equal(resumed.run.getActive(),null);
  assert.match(state.storage.bridge_status.message,/Guardar já foi pedido para este ID/);
  const notes=(await resumed.run.journal.list()).filter(item=>/formulário\(s\)/.test(item.message||''));
  assert.equal(notes.length,1,JSON.stringify(notes));
  assert.match(notes[0].message,/Re-pesquisa limitada.*sem prova em Conteúdo/);
});

test('recoverObservation: validado com linha provada da privacidade do lote confirma settings_saved sem reentrar no formulário',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  const state=first.state;
  Object.assign(state.job,{settings_saved:false,settings_validated:true,state:'review',video_id:'abcdefghijk'});
  Object.assign(state,{dialog:false,notice:false,editPage:false,selected:true,privacy:'unlisted',singlePage:false});
  state.storage.bridge_active.save_requested=true;state.actions=[];state.events=[];
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  const saved=state.events.filter(item=>item.kind==='settings_saved');
  assert.equal(saved.length,1,JSON.stringify(state.events.slice(-8)));
  assert.equal(saved[0].payload.save_confirmed,true);
  assert.match(saved[0].payload.message,/linha do mesmo ID e privacidade/);
  assert.equal(state.events.some(item=>item.kind==='preparation_resumed'),false,'o atalho não reentra no formulário');
  assert.equal(state.actions.filter(action=>['save','select-file'].includes(action)).length,0);
  assert.equal(state.job.settings_saved,true);
  assert.ok(resumed.run.getActive(),'segue para a observação do mesmo ID');
});

test('recoverObservation: validado+saveRequested+diálogo wizard em Visibilidade reentra uma vez e confirma sem selecionar',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  const state=first.state;
  Object.assign(state,{singlePage:false,dialog:true,step:3,selected:true,notice:false,editPage:false,privacy:'private',audience:true});
  Object.assign(state.job,{settings_saved:false,settings_validated:true,file_selected:true,state:'review',video_id:'abcdefghijk',draft_resume_authorized:false,playlist:''});
  state.storage.bridge_active.save_requested=true;state.actions=[];state.events=[];
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.equal(state.events.filter(item=>item.kind==='preparation_resumed').length,1,'reentrada única em finishForm');
  assert.equal(state.actions.filter(item=>item==='select-file').length,0,'nunca voltou a selecionar o ficheiro');
  assert.equal(state.actions.filter(item=>item==='save').length,1,'um clique Guardar nesta retoma, depois das portas do fluxo');
  assert.equal(state.job.settings_saved,true,JSON.stringify(state.events.slice(-6)));
});

test('recoverObservation: diálogo escolhido ainda sem campos espera (limitado) antes do claim',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  const state=first.state;
  Object.assign(state,{singlePage:false,dialog:true,step:3,selected:true,notice:false,editPage:false,privacy:'private',audience:true,delayDialog:2});
  Object.assign(state.job,{settings_saved:false,settings_validated:true,file_selected:true,state:'review',video_id:'abcdefghijk',draft_resume_authorized:false,playlist:''});
  state.storage.bridge_active.save_requested=true;state.actions=[];state.events=[];
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.ok((state.delayedDialogSnapshots||0)>=2,`esperou sondando a prontidão do diálogo (${state.delayedDialogSnapshots} leituras adiadas)`);
  assert.equal(state.events.filter(item=>item.kind==='preparation_resumed').length,1,'claim só depois de reconhecido');
  assert.equal(state.actions.filter(item=>item==='select-file').length,0,'nunca voltou a selecionar o ficheiro');
  assert.equal(state.job.settings_saved,true,JSON.stringify(state.events.slice(-6)));
});

test('recoverObservation: provenEdit>1 sem separador anterior não reclama nem clica',async()=>{
  const first=await worker();await first.run.startJob(first.state.job.id,9);
  const state=first.state;
  Object.assign(state,{singlePage:true,privacy:'unlisted',audience:false,selected:true,dialog:false,notice:false,editPage:false,onlyTabs:[9,11],
    tabUrls:{9:'https://studio.youtube.com/video/abcdefghijk/edit',11:'https://studio.youtube.com/video/abcdefghijk/edit'}});
  Object.assign(state.job,{settings_saved:false,settings_validated:false,file_selected:true,state:'review',video_id:'abcdefghijk',draft_resume_authorized:false,playlist:''});
  state.storage.bridge_active={...state.storage.bridge_active,tab_id:99,upload_tab_id:99,save_requested:false};
  state.actions=[];state.events=[];state.requests=[];
  const resumed=await worker(state);
  await resumed.run.recoverObservation(state.storage.bridge_active);
  assert.equal(state.requests.filter(item=>item.command==='observer_claim').length,0,'provenEdit ambíguo: nunca reclamou a observação');
  assert.equal(state.events.filter(item=>item.kind==='preparation_resumed').length,0,'provenEdit ambíguo: nunca retomou preparação');
  assert.equal(state.actions.filter(item=>item==='select-file'||item==='save').length,0,'provenEdit ambíguo: nenhum clique');
  assert.equal(resumed.run.getActive(),null);
});

test('search-first: erro depois de pedir Guardar (saving) é perda de observação, nunca segunda tentativa',async()=>{
  const {run,state}=await draftResumeState({confirmThrows:5});
  await run.bootstrap();
  assert.equal(state.searchCalls,1,'sem re-pesquisa depois de Guardar');
  assert.equal(state.events.some(item=>item.kind==='settings_saved'),false);
  assert.ok(state.events.some(item=>item.kind==='observation_state'),'ficou em observação do mesmo ID');
  assert.equal(state.events.some(item=>item.kind==='review_required'),false);
});

// ─── Fix: separador do Studio sem acesso (permissão do site ou Poupança de memória) ───
test('Fix: separador sem permissão de anfitrião fica em quarentena, avisa uma vez e não volta a ser contactado',async()=>{
  const {run,state}=await worker();
  state.noReceiver=[9];
  state.executeScriptFails=[9];
  const unusable=/não deixa esta extensão aceder ao separador 9/;
  await assert.rejects(()=>run.page(9,'snapshot'),unusable);
  assert.equal(state.injectAttempts,1,'reinjetou o adaptador uma só vez');
  await assert.rejects(()=>run.page(9,'snapshot'),unusable);
  await assert.rejects(()=>run.page(9,'snapshot'),unusable);
  assert.equal(state.injectAttempts,1,'não voltou a reinjetar no separador em quarentena');
  assert.equal(state.sentTo[9],1,'só a primeira leitura contactou o separador');
  const warnings=(await errorsOf(run)).filter(item=>item.level==='warning'&&/não deixa esta extensão aceder/.test(item.message));
  assert.equal(warnings.length,1,JSON.stringify(warnings.map(item=>item.message)));
  assert.match(warnings[0].message,/Abre um separador do Studio|Repetir seleção/);
  // observeChannel salta a quarentena sem voltar a pedir leituras.
  await run.observeChannel();
  assert.equal(state.sentTo[9],1,'observeChannel não voltou a contactar o separador em quarentena');
  assert.ok(state.sentTo[10]>=1,'leu o outro separador do Studio');
});

test('Fix: navigator.rejectedTab recusa o separador em quarentena no mesmo endereço',async()=>{
  const {run,state}=await worker();
  state.hostAccessTabs=[9];
  await assert.rejects(()=>run.page(9,'snapshot'),/não deixa esta extensão aceder ao separador 9/);
  const navigator=run.getNavigator();
  const url=`https://studio.youtube.com/channel/${state.job.channel_id}`;
  assert.equal(navigator.rejectedTab({id:9,url}),true);
  assert.equal(navigator.rejectedTab({id:9,pendingUrl:url}),true);
  assert.equal(navigator.rejectedTab({id:9,url:url+'/videos/upload'}),false,'um endereço novo liberta a quarentena');
  assert.equal(navigator.rejectedTab({id:10,url}),false);
  // A verificação também não adota o separador em quarentena.
  state.onlyTabs=[9,10];
  const verification=await navigator.verificationTab({excludeTabId:null});
  assert.equal(verification?.id,10,'a verificação ignora o separador em quarentena');
});

test('Fix: prepareDialog adota outro separador do mesmo canal quando o do envio fica inacessível e continua o envio',async()=>{
  const {run,state}=await worker();
  state.onlyTabs=[9,10,11];
  state.uploadIds=[9,11];
  // Só depois da reserva é que o separador do envio deixa de deixar a extensão ler a página.
  state.onClaim=()=>{state.noReceiver=[9];state.executeScriptFails=[9];};
  await run.startJob(state.job.id,9);
  const current=run.getActive();
  assert.ok(current,'a tentativa continua ativa');
  assert.equal(current.tabId,11,'a tentativa continua no separador adotado');
  assert.equal(current.uploadTabId,11);
  assert.equal(state.storage.bridge_active.tab_id,11);
  assert.equal(state.storage.bridge_active.upload_tab_id,11);
  assert.equal(run.getNavigator().created,11);
  assert.equal(state.storage.studio_roles.upload_tab_id,11);
  assert.equal(state.storage.studio_roles.inspector_tab_id,10);
  assert.notEqual(state.storage.studio_roles.inspector_tab_id,state.storage.bridge_active.upload_tab_id,'a verificação nunca é o separador do envio');
  assert.equal(state.claims,1,'reservou uma só vez');
  assert.ok(state.events.some(item=>item.kind==='attempt_started'));
  assert.ok(state.actions.includes('select-file'),'o ficheiro foi escolhido no novo separador');
  assert.equal(state.sentTo[9],2,'a leitura que falhou e a tentativa de preparar o diálogo; mais nada');
  assert.equal(current.tabFailover,true,'a troca ficou registada na tentativa');
  assert.ok(state.tabUpdates.some(item=>item.id===11&&item.autoDiscardable===false),'o novo separador não pode ser descartado');
  const notes=await run.journal.list();
  assert.equal(notes.filter(item=>item.level==='warning'&&/não deixa esta extensão aceder/.test(item.message)).length,1);
});

test('Fix: antes da reserva, um separador sem acesso é trocado por outro do mesmo canal e o antigo não é contactado outra vez',async()=>{
  const {run,state}=await worker();
  state.onlyTabs=[9,11,10];
  state.uploadIds=[11];
  state.noReceiver=[9];
  state.executeScriptFails=[9];
  const navigator=run.getNavigator();
  const refreshes=[],inspections=[];
  const refresh=navigator.refreshVerification.bind(navigator);
  navigator.refreshVerification=(channelId,options={})=>{refreshes.push(options.excludeTabId);return refresh(channelId,options);};
  const inspect=navigator.inspectChannel.bind(navigator);
  navigator.inspectChannel=(channelId,options={})=>{inspections.push(options.excludeTabId);return inspect(channelId,options);};
  await run.startJob(state.job.id,9);
  assert.equal(state.claims,1,'só reservou depois de ler o novo separador');
  const current=run.getActive();
  assert.equal(current.tabId,11);
  assert.equal(current.uploadTabId,11);
  assert.equal(state.storage.bridge_active.tab_id,11);
  assert.equal(state.storage.bridge_active.upload_tab_id,11);
  assert.equal(navigator.created,11);
  assert.equal(state.sentTo[9],1,'o separador antigo só foi lido uma vez');
  assert.equal(state.injectAttempts,1,'uma única reinjeção no separador antigo');
  assert.deepEqual(refreshes,[11],'a verificação exclui o separador adotado');
  assert.deepEqual(inspections,[11],'a inspeção de duplicados exclui o separador adotado');
  assert.equal(navigator.inspector,10,'o separador de verificação é outro');
  const notes=await run.journal.list();
  assert.ok(notes.some(item=>item.level==='recovered'&&/continua no separador 11/.test(item.message)),JSON.stringify(notes));
  assert.equal(notes.filter(item=>item.level==='warning'&&/não deixa esta extensão aceder/.test(item.message)).length,1);
});

test('a report refused by the app is not resent every cycle: progressive pause, reset when accepted or state changes',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  state.percent=100;state.clock=1000;await run.watch();
  state.phase='processing_queued';state.cancel=false;state.clock=2000;await run.watch();
  state.refuseKind='ui_delivery_confirmed';state.clock=3600;
  await assert.rejects(run.watch(),/Falta a passagem/);
  assert.equal(state.refused,1);
  const current=run.getActive(),pause=()=>current.refusals.get('ui_delivery_confirmed').until-Date.now();
  assert.ok(pause()>25000&&pause()<=30000,'1.ª recusa: 30 s');
  const observations=state.events.filter(item=>item.kind==='observation_state').length;
  for(let i=0;i<5;i++){state.clock+=1600;await run.watch();}
  assert.equal(state.refused,1,'sem reenvio durante a pausa');
  assert.equal(state.events.filter(item=>item.kind==='observation_state').length,observations,'sem observation_state repetido');
  assert.equal(state.job.observation_state,'healthy');assert.ok(run.getActive());
  current.refusals.get('ui_delivery_confirmed').until=0;state.clock+=1600;
  await assert.rejects(run.watch(),/Falta a passagem/);
  assert.equal(state.refused,2);assert.ok(pause()>55000&&pause()<=60000,'2.ª recusa: 1 min');
  // O estado da tarefa na app mudou: a pausa é reposta e a confirmação segue logo.
  state.refuseKind=null;state.job.state='review';state.clock+=1600;await run.watch();
  assert.equal(state.events.filter(item=>item.kind==='ui_delivery_confirmed').length,1);
  assert.equal(run.getActive(),null);
});

test('refusal pause grows to a 10 min ceiling and an accepted report clears it',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  const current=run.getActive(),waits=[];state.refuseKind='ui_notice';
  for(let i=0;i<7;i++){
    await assert.rejects(run.reportCurrent(current,'ui_notice',{message:'x'}),/Falta a passagem/);
    waits.push(Math.round((current.refusals.get('ui_notice').until-Date.now())/1000));
    await assert.rejects(run.reportCurrent(current,'ui_notice',{message:'x'}),/nova tentativa dentro de/);
    current.refusals.get('ui_notice').until=0;
  }
  assert.deepEqual(waits,[30,60,120,300,600,600,600]);assert.equal(state.refused,7);
  // A ligação em baixo não é recusa: não cria pausa.
  state.refuseKind=null;state.bridgeDown=true;
  await assert.rejects(run.reportCurrent(current,'transfer_stage',{stage:'x'}));
  assert.equal(current.refusals.has('transfer_stage'),false);
  state.bridgeDown=false;await run.reportCurrent(current,'ui_notice',{message:'x'});
  assert.equal(current.refusals.has('ui_notice'),false);
});

test('identical observation_state is sent only as a 30 s heartbeat',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  const current=run.getActive(),count=()=>state.events.filter(item=>item.kind==='observation_state').length,before=count();
  const payload={observation_state:'recovering',phase:'unknown',message:'m',tab_id:9};
  await run.reportCurrent(current,'observation_state',payload);
  await run.reportCurrent(current,'observation_state',payload);
  assert.equal(count(),before+1);
  await run.reportCurrent(current,'observation_state',{...payload,message:'outra'});
  assert.equal(count(),before+2);
  current.observationSentAt-=31000;await run.reportCurrent(current,'observation_state',{...payload,message:'outra'});
  assert.equal(count(),before+3);
});

test('a permanent refusal goes to review with the bridge reason after the whole pause ladder, freeing the queue',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  state.percent=100;state.clock=1000;await run.watch();
  state.phase='processing_queued';state.cancel=false;state.clock=2000;await run.watch();
  state.refuseKind='ui_delivery_confirmed';
  const current=run.getActive();
  for(let i=1;i<=5;i++){
    state.clock+=1600;await assert.rejects(run.watch(),/Falta a passagem/);
    assert.equal(current.refusals.get('ui_delivery_confirmed').tries,i);
    // Durante a pausa, a mensagem diz o motivo real dado pela app.
    await assert.rejects(run.reportCurrent(current,'ui_delivery_confirmed',{}),/recusou antes o relatório «ui_delivery_confirmed» \(Falta a passagem.*nova tentativa/);
    assert.ok(run.getActive(),'ainda dentro da escada de pausas');
    current.refusals.get('ui_delivery_confirmed').until=0;
  }
  state.clock+=1600;await run.watch();
  assert.equal(state.refused,6);assert.equal(run.getActive(),null,'a tarefa deixa de ocupar a fila');
  const review=state.events.find(item=>item.kind==='review_required');
  assert.ok(review);assert.equal(review.payload.reason,'observation_lost');
  assert.match(review.payload.message,/«ui_delivery_confirmed» 6 vezes.*Falta a passagem observada/);
  assert.equal(state.storage.bridge_active.state,'review');
});

test('a passing bridge error (busy database, local write failure, retryable) or another event\'s refusal never counts as a refusal',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  const current=run.getActive();
  for(const message of ['A base de dados está ocupada.','Falha na gravação local.']){
    state.busyKind='ui_notice';state.busyMessage=message;
    await assert.rejects(run.reportCurrent(current,'ui_notice',{message:'x'}),new RegExp(message.slice(0,10)));
    assert.equal(current.refusals?.has('ui_notice')||false,false,message);
  }
  state.busyKind=null;state.foreignRefusalKind='ui_notice';
  await assert.rejects(run.reportCurrent(current,'ui_notice',{message:'x'}),/Evento recusado/);
  assert.equal(current.refusals?.has('ui_notice')||false,false,'a recusa era de outro evento da fila');
  state.foreignRefusalKind=null;state.refuseKind='ui_notice';
  await assert.rejects(run.reportCurrent(current,'ui_notice',{message:'x'}),/Falta a passagem/);
  assert.equal(current.refusals.get('ui_notice').tries,1,'só retryable:false do próprio evento conta');
});

test('an old batch refused by the app is set aside 1 h, 6 h, then 24 h (persisted) with a single warning; other errors set nothing aside',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  state.percent=100;state.clock=1000;await run.watch();
  state.phase='processing_queued';state.cancel=false;state.clock=2000;await run.watch();state.clock=3600;await run.watch();
  assert.equal(run.getActive(),null);
  state.phase='processing';state.job.phase='processing_queued';
  const realNow=Date.now;let now=realNow();Date.now=()=>now;
  try{
    // Ponte em baixo: não é recusa, nada fica de lado.
    state.bridgeDown=true;await run.confirmOpenVideos();
    assert.equal(state.storage.bridge_refused_verify,undefined);
    state.bridgeDown=false;state.verifyRefusal=true;
    const waits=[];
    for(let i=0;i<4;i++){
      await run.confirmOpenVideos();await run.confirmOpenVideos(); // o 1.º ciclo depois de 10 min pode ser só o F5
      const entry=state.storage.bridge_refused_verify[state.job.id];
      waits.push(Math.round((entry.until-now)/3600000));
      await run.confirmOpenVideos();
      now=entry.until+1;
    }
    assert.deepEqual(waits,[1,6,24,24]);
    assert.equal(state.verifyRefused,4,'sem nova tentativa durante a pausa');
    const notes=(await errorsOf(run)).filter(item=>/confirmação de um envio antigo/.test(item.message));
    assert.equal(notes.length,1,'um só aviso por lote');
    assert.match(notes[0].message,/não é dona da tarefa/);
  }finally{Date.now=realNow;}
});

test('processing_verified is sent once per cycle even when two tabs show the same video',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  state.percent=100;state.clock=1000;await run.watch();
  state.phase='processing_queued';state.cancel=false;state.clock=2000;await run.watch();state.clock=3600;await run.watch();
  state.job.has_receipt=true;state.phase='complete';state.processingComplete=true;state.durationText='1:00';
  state.onlyTabs=[10,11];state.uploadIds=[];
  await run.confirmOpenVideos();await run.confirmOpenVideos(); // o 1.º ciclo pode ser só o F5 da verificação
  assert.equal(state.events.filter(item=>item.kind==='processing_verified').length,1);
});

test('0.11.34: processing survives worker restart only for the same observation',async()=>{
  const {run,state}=await worker();
  await run.startJob(state.job.id,9);
  state.percent=100;state.clock=1000;await run.watch();
  state.phase='processing_queued';state.cancel=false;state.clock=2000;await run.watch();state.clock=3600;await run.watch();
  state.phase='complete';state.processingComplete=true;state.durationText='1:00';
  const real=Date.now;let time=real();Date.now=()=>time;
  try{
    await run.confirmOpenVideos();await run.confirmOpenVideos();
    assert.equal(state.storage.bridge_ui_checks.rows.length,1);
    time+=31000;state.job.observation_epoch=8;
    await (await worker(state)).run.confirmOpenVideos();
    assert.equal(state.job.state,'processing');
    time+=31000;
    await (await worker(state)).run.confirmOpenVideos();
    assert.equal(state.job.state,'verified');
    assert.equal(state.storage.bridge_ui_checks.rows.length,0);
    assert.equal(state.claims,1);
    if(process.env.VS_WORKER_TRACE)await (await import('node:fs/promises')).writeFile(process.env.VS_WORKER_TRACE,JSON.stringify(state.events),{flag:'wx'});
  }finally{Date.now=real;}
});
