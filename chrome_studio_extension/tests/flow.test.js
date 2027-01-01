import test from 'node:test';
import assert from 'node:assert/strict';
import {StudioNavigator,WORKSPACE_TITLE} from '../extension/studio-navigation.js';
import {completeUploadForm,isSinglePageEdit,playlistSelectionMatches,singlePageValuesMatch,snapshotSummary,audienceKidsSelected,validatedDetailsConflict} from '../extension/studio-flow.js';
const channel='UC'+'a'.repeat(22);

/** Simula apenas a navegação, sem abrir o Chrome do utilizador. */
function navigation(tabs=[],snapshots={}){
  const created=[],updated=[],grouped=[],groupUpdates=[],windowUpdates=[],groups=new Map();
  tabs=tabs.map(tab=>({windowId:1,groupId:-1,url:`https://studio.youtube.com/channel/${channel}`,...tab}));
  for(const tab of tabs)if(tab.groupId>=0)groups.set(tab.groupId,{id:tab.groupId,windowId:tab.windowId,title:WORKSPACE_TITLE,color:'blue',collapsed:true});
  const api={windows:{async update(id,info){windowUpdates.push([id,info]);}},
    tabGroups:{async query(){return [...groups.values()];},async update(id,info){groupUpdates.push([id,info]);Object.assign(groups.get(id),info);}},
    tabs:{async query(info){return tabs.filter(tab=>info.groupId==null||tab.groupId===info.groupId);},
      async group(info){grouped.push(info);const id=info.groupId??(groups.size+7);if(!groups.has(id))groups.set(id,{id,windowId:1});for(const tab of tabs)if(info.tabIds.includes(tab.id))tab.groupId=id;return id;},
      async create(info){created.push(info);const tab={id:99+created.length-1,windowId:1,groupId:-1,status:'loading',...info};tabs.push(tab);return tab;},
      async get(id){const tab=tabs.find(tab=>tab.id===id);if(!tab)throw new Error('closed');return tab;},
      async update(id,info){updated.push([id,info]);return Object.assign(tabs.find(tab=>tab.id===id),info);}}};
  return {navigator:new StudioNavigator(api,async id=>snapshots[id]),created,updated,grouped,groupUpdates,windowUpdates,tabs,api,groups,snapshots};
}
test('opens Studio automatically once while its page loads',async()=>{
  const state=navigation();assert.equal((await state.navigator.ensure(channel)).waiting,true);
  await state.navigator.ensure(channel);assert.equal(state.created.length,1);assert.equal(state.created[0].url,'https://studio.youtube.com/');
  assert.equal(state.created[0].active,false);
  assert.deepEqual(state.groupUpdates[0][1],{title:WORKSPACE_TITLE,color:'blue'});
});
test('recognises correct channel automatically without a confirmation click',async()=>{
  const state=navigation([{id:5,groupId:7}],{5:{channel_id:channel,channel_name:'Parreira'}});
  assert.equal((await state.navigator.ensure(channel)).tab_id,5);assert.equal(state.created.length,0);
});
test('waits for a manual upload instead of starting a parallel upload',async()=>{
  const state=navigation([{id:5}],{5:{channel_id:channel,active_upload:true,upload_dialog:true}});
  assert.equal((await state.navigator.ensure(channel)).waiting,true);assert.equal(state.created.length,0);
});
test('uma linha antiga «a carregar» no Conteúdo (sem diálogo nem ficheiro) não prende ensure()',async()=>{
  const state=navigation([{id:5,groupId:7}],{5:{channel_id:channel,active_upload:true,upload_dialog:false,content_ready:true}});
  const result=await state.navigator.ensure(channel);
  assert.notEqual(result.waiting,true);assert.equal(result.tab_id,5);
});
test('uses the signed-in channel instead of forcing another channel URL',async()=>{
  const other='UC'+'b'.repeat(22);
  const state=navigation([{id:5}],{5:{channel_id:other,channel_name:'Conta do PC'}});
  const result=await state.navigator.ensure(channel);
  assert.equal(result.waiting,true);assert.equal(result.other_channel,true);assert.equal(result.observed.channel_id,other);
  assert.equal(state.created.length,0);assert.equal(state.updated.length,0);
});

test('an inspector uses a separate Contents tab and never navigates the upload dialog',async()=>{
  const state=navigation([{id:5,url:`https://studio.youtube.com/channel/${channel}`}],{5:{channel_id:channel,upload_dialog:true}});
  assert.equal(await state.navigator.inspectChannel(channel),false);
  assert.equal(await state.navigator.inspectChannel(channel),false);
  assert.equal(state.created.length,1);assert.equal(state.created[0].active,false);
  assert.ok(state.created[0].url.startsWith(`https://studio.youtube.com/channel/${channel}/videos/upload`)); // Conteúdo, ordenado por data
  assert.equal(state.updated.length,0);
});

test('reuses an existing Contents view only after its table is ready',async()=>{
  const state=navigation([{id:5,groupId:7,url:`https://studio.youtube.com/channel/${channel}/videos/upload`}],{5:{channel_id:channel,content_ready:true,candidates:[{title:'batch'}]}});
  assert.equal((await state.navigator.inspectChannel(channel)).candidates[0].title,'batch');
  assert.equal(state.created.length,0);
});

test('personal Studio tabs stay ungrouped and a dedicated background tab is created',async()=>{
  const state=navigation([{id:5}],{5:{channel_id:channel}});
  await state.navigator.ensure(channel);
  assert.equal(state.tabs[0].groupId,-1);assert.deepEqual(state.grouped[0].tabIds,[99]);
  assert.equal(state.created[0].active,false);assert.equal(state.updated.length,0);
  assert.equal(state.windowUpdates.length,0);
});

test('upload and inspection share one group without expanding a group the user collapsed',async()=>{
  const state=navigation([{id:5,groupId:7}],{5:{channel_id:channel}});
  await state.navigator.ensure(channel);await state.navigator.inspectChannel(channel);
  assert.equal(state.groups.size,1);assert.equal(state.tabs.at(-1).groupId,7);
  assert.equal(state.groupUpdates.length,0);assert.equal(state.groups.get(7).collapsed,true);
});

test('only an explicit Open Studio action activates the tab and expands its group',async()=>{
  const state=navigation([{id:5,groupId:7}],{5:{channel_id:channel}});
  await state.navigator.ensure(channel,{foreground:true});
  assert.deepEqual(state.updated,[[5,{active:true}]]);
  assert.deepEqual(state.groupUpdates,[[7,{collapsed:false}]]);
  assert.deepEqual(state.windowUpdates,[[1,{focused:true}]]);
});

test('restarting the navigator reuses an existing app group instead of creating duplicates',async()=>{
  const state=navigation();await state.navigator.ensure(channel);
  state.snapshots[99]={channel_id:channel};
  const restarted=new StudioNavigator(state.api,async id=>state.snapshots[id]);
  assert.equal((await restarted.ensure(channel)).tab_id,99);assert.equal(state.created.length,1);
});

test('simultaneous startup requests create one background tab and one group',async()=>{
  const state=navigation();await Promise.all([state.navigator.ensure(channel),state.navigator.ensure(channel)]);
  assert.equal(state.created.length,1);assert.equal(state.grouped.length,1);assert.equal(state.groups.size,1);
});

test('a watched video inside the app group does not block the next upload',async()=>{
  const state=navigation([{id:5,groupId:7},{id:6,groupId:7,url:'https://www.youtube.com/watch?v=abcdefghijk'}],{5:{channel_id:channel}});
  assert.equal((await state.navigator.ensure(channel)).tab_id,5);
  assert.equal(state.created.length,0);assert.equal(state.grouped.length,0);assert.equal(state.tabs[0].groupId,7);
});

test('the tab brake never opens more than three Studio tabs in three minutes',async()=>{
  const state=navigation();
  for(let attempt=0;attempt<6;attempt++){
    state.navigator.created=null;state.navigator.opening=null;
    for(const tab of state.tabs)tab.url='https://example.test/';
    await state.navigator.ensure(channel).catch(()=>{});
  }
  assert.ok(state.created.length<=3,`abriu ${state.created.length}`);
  assert.equal(state.groups.size,1);
});

test('a login redirect with a redacted URL does not open a new tab on every poll',async()=>{
  const state=navigation();await state.navigator.ensure(channel);
  state.tabs[0].url=undefined;state.tabs[0].pendingUrl=undefined;
  for(let attempt=0;attempt<3;attempt++)assert.match((await state.navigator.ensure(channel)).reason,/início de sessão/);
  assert.equal(state.created.length,1);assert.equal(state.groups.size,1);
});

test('an inspection tab removed from the workspace is left alone and replaced in the group',async()=>{
  const state=navigation();await state.navigator.inspectChannel(channel);
  state.tabs[0].groupId=-1;
  await state.navigator.inspectChannel(channel);
  assert.equal(state.created.length,2);assert.equal(state.tabs[0].groupId,-1);
  assert.equal(state.groups.get(state.tabs[1].groupId).title,WORKSPACE_TITLE);
});

test('the group gets Upload and Contents tabs immediately after the channel is recognised',async()=>{
  const state=navigation([{id:5,groupId:7}],{5:{channel_id:channel}});
  await state.navigator.ensurePair();await state.navigator.ensurePair();
  assert.equal(state.created.length,1);assert.equal(state.tabs.length,2);
  assert.ok(state.created[0].url.startsWith(`https://studio.youtube.com/channel/${channel}/videos/upload`)); // Conteúdo, ordenado por data
  assert.equal(state.created[0].active,false);assert.equal(state.updated.length,0);
});

test('a Contents upload tab cannot also count as its own inspection tab',async()=>{
  const state=navigation([{id:5,groupId:7,url:`https://studio.youtube.com/channel/${channel}/videos/upload`}],{5:{channel_id:channel,content_ready:true,candidates:[]}});
  assert.equal(await state.navigator.inspectChannel(channel,{excludeTabId:5}),false);
  assert.equal(state.created.length,1);assert.equal(state.tabs[0].id,5);
});

test('parallel pair checks create one inspection tab and preserve an active upload',async()=>{
  const state=navigation([{id:5,groupId:7}],{5:{channel_id:channel,upload_dialog:true,active_upload:true}});
  await Promise.all([state.navigator.ensurePair(),state.navigator.ensurePair()]);
  assert.equal(state.created.length,1);assert.equal(state.updated.length,0);
});

test('a restarted worker keeps two tabs even if the user moved Contents ahead of Upload',async()=>{
  const state=navigation([{id:6,groupId:7,url:`https://studio.youtube.com/channel/${channel}/videos/upload`},{id:5,groupId:7}],
    {5:{channel_id:channel},6:{channel_id:channel,content_ready:true,candidates:[]}});
  await state.navigator.ensurePair();
  assert.equal((await state.navigator.ensure(channel)).tab_id,5);
  assert.equal(state.created.length,0);assert.equal(state.tabs.length,2);
});

test('missing group permission is actionable and does not open repeated loose tabs',async()=>{
  const state=navigation();delete state.api.tabGroups;
  await assert.rejects(()=>state.navigator.ensure(channel),/Recarrega a extensão/);
  assert.equal(state.created.length,0);
});

/** Modela as quatro etapas vistas nas capturas e mantém o upload em 1% durante todo o teste. */
function form(){
  let step=0,privacy='private',audience=false;const log=[];
  const call=async(action,args)=>{
    if(action==='fill_details'){audience=true;log.push('details');return true;}
    if(action==='has_visibility')return {visible:step===3};
    if(action==='snapshot')return {step_token:String(step),next_enabled:step<3,save_enabled:step===3,audience_not_for_kids:audience,audience_kids_selected:false,title_field_present:true,description_field_present:true,privacy,video_id:'abcdefghijk',percent:1};
    if(action==='next_step'){log.push('next');step++;return true;}
    if(action==='set_privacy'){privacy=args.privacy;log.push('privacy');return true;}
    if(action==='save'){log.push('save');return {clicked:true};}
    if(action==='confirm_saved')return {confirmed:true,video_id:'abcdefghijk',privacy};
    if(action==='close_notice'){log.push('close-notice');return {closed:true};}
    throw new Error('Unexpected action '+action);
  };
  return {call,log};
}
test('runs Details, Elements, Checks, Visibility and Save while upload is at 1%',async()=>{
  const state=form();
  const result=await completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true},{
    settings:async()=>state.log.push('settings-ack'),video:async()=>state.log.push('video-ack'),beforeSave:async()=>state.log.push('save-intent-ack')});
  assert.equal(result.saved,true);
  assert.deepEqual(state.log,['details','video-ack','next','next','next','privacy','settings-ack','save-intent-ack','save','close-notice']);
  assert.equal((await state.call('snapshot')).percent,1);
});
test('close_notice after Save confirmation carries allow_reread (reread proof survives reinjection)',async()=>{
  const state=form();let closeArgs=null;
  const call=async(action,data)=>{if(action==='close_notice')closeArgs=data;return state.call(action,data);};
  const result=await completeUploadForm(call,{privacy:'unlisted',allow_publish:true});
  assert.equal(result.saved,true);
  assert.equal(closeArgs.allow_reread,true,'o fecho depois de Guardar pede a prova de releitura ao adaptador como a confirmação');
  assert.equal(closeArgs.job.video_id,'abcdefghijk');
});
test('failure to persist save intent prevents publication',async()=>{
  const state=form();await assert.rejects(()=>completeUploadForm(state.call,{privacy:'private',allow_publish:true},{beforeSave:async()=>{throw new Error('disk unavailable');}}),/disk unavailable/);
  assert.ok(!state.log.includes('save'));
});
test('tasks without publication authorisation do not click Save',async()=>{
  const state=form();const result=await completeUploadForm(state.call,{privacy:'unlisted',allow_publish:false});
  assert.equal(result.saved,false);assert.ok(!state.log.includes('save'));
});

test('a rejected saved-settings acknowledgement keeps the notice open',async()=>{
  const state=form();
  await assert.rejects(()=>completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true},{saved:()=>{throw new Error('no durable ACK');}}),/no durable ACK/);
  assert.ok(state.log.includes('save'));assert.ok(!state.log.includes('close-notice'));
});

test('another ID or privacy in the Save response is rejected before closing the notice',async()=>{
  for(const change of [{video_id:'zyxwvutsrqp'},{privacy:'public'}]){
    const state=form();
    const call=async(action,data)=>action==='confirm_saved'?{confirmed:true,video_id:'abcdefghijk',privacy:'unlisted',...change}:state.call(action,data);
    await assert.rejects(()=>completeUploadForm(call,{privacy:'unlisted',allow_publish:true}),/outro vídeo|outras opções/);
    assert.ok(!state.log.includes('close-notice'));
  }
});


test('Save without a recognised notice navigates to Content once and confirms the same persisted row',async()=>{
  const state=form();let navigations=0;
  const call=async(action,data)=>{
    if(action==='confirm_saved')return {confirmed:navigations===1,video_id:'abcdefghijk',privacy:'unlisted'};
    if(action==='snapshot'){const snapshot=await state.call(action,data);return {...snapshot,upload_dialog:false};}
    if(action==='show_content'){navigations++;return {opened:true};}
    return state.call(action,data);
  };
  const result=await completeUploadForm(call,{privacy:'unlisted',allow_publish:true});
  assert.equal(result.saved,true);assert.equal(navigations,1);
  assert.equal(state.log.filter(action=>action==='save').length,1);
});

test('game playlist: an existing playlist is chosen and a failure never stops the upload',async()=>{
  for(const [steps,expected] of [
    [[{done:false,opening:true},{done:false,checking:true},{done:false,closing:true},{done:true,chosen:true,confirmed:true}],/escolhida/],
    [[{done:false,opening:true},{done:false,closing:true},{done:true,missing:true}],/não existe neste canal/],
    [['throw'],/não escolhida.*O envio continua/],
  ]){
    const state=form();const notices=[];let index=0,closed=0;
    const call=async(action,data)=>{
      if(action==='choose_playlist'){const step=steps[Math.min(index++,steps.length-1)];if(step==='throw')throw new Error('seletor mudou');return step;}
      if(action==='close_playlist'){closed++;return {closed:true};}
      return state.call(action,data);
    };
    const result=await completeUploadForm(call,{privacy:'unlisted',allow_publish:true,playlist:'League of Legends',id:'a'.repeat(32)},{notice:async m=>notices.push(m)});
    assert.equal(result.saved,true);
    assert.equal(notices.length,1);assert.match(notices[0],expected);
    if(steps[0]==='throw')assert.equal(closed,1);
  }
});

test('resume already on Details never clicks an unavailable Previous',async()=>{
  const state=form();let previousClicks=0;
  const call=async(action,data)=>{
    if(action==='previous_step'){previousClicks++;throw new Error('O controlo do Studio ainda não está disponível.');}
    if(action==='snapshot'){const snapshot=await state.call(action,data);return {...snapshot,details_ready:false,current_step_text:'Detalhes',previous_enabled:false};}
    return state.call(action,data);
  };
  const result=await completeUploadForm(call,{privacy:'unlisted',allow_publish:true,resume_preparation:true});
  assert.equal(result.saved,true);assert.equal(previousClicks,0);
});

test('resume past Details waits for Previous to become enabled before clicking',async()=>{
  const state=form();let polls=0,previousClicks=0;
  const call=async(action,data)=>{
    if(action==='previous_step'){previousClicks++;if(polls<3)throw new Error('clicked too early');return {back:true};}
    if(action==='snapshot'){
      const snapshot=await state.call(action,data);polls++;
      return {...snapshot,step_token:(previousClicks?('back'+previousClicks):'vis')+':'+snapshot.step_token,
        details_ready:previousClicks>0,current_step_text:previousClicks?'Detalhes':'Visibilidade',
        previous_enabled:previousClicks===0&&polls>=3};
    }
    return state.call(action,data);
  };
  const result=await completeUploadForm(call,{privacy:'unlisted',allow_publish:true,resume_preparation:true});
  assert.equal(result.saved,true);assert.equal(previousClicks,1);
});

/** D4 (14/12): já em Detalhes com details_ready falso — o passo ativo da navegação ou o
    campo de título presente com o step_token a dizer Detalhes bastam; zero Anterior. */
test('resume on Details via step_active_label or title+token never clicks Previous (D4)',async()=>{
  for(const variant of [
    {step_active_label:'detalhes',step_details_present:true,title_field_present:false,step_token_prefix:'tok'},
    {step_active_label:'',step_details_present:true,title_field_present:true,step_token_prefix:'detalhes'},
  ]){
    const state=form();let previousClicks=0;
    const call=async(action,data)=>{
      if(action==='previous_step'){previousClicks++;throw new Error('clicou Anterior indevidamente');}
      if(action==='snapshot'){const snapshot=await state.call(action,data);return {...snapshot,details_ready:false,current_step_text:'',previous_enabled:false,previous_present:false,previous_clickable:false,form_ready:true,upload_dialog:true,...variant,step_token:variant.step_token_prefix+':'+snapshot.step_token};}
      return state.call(action,data);
    };
    const result=await completeUploadForm(call,{privacy:'unlisted',allow_publish:true,resume_preparation:true});
    assert.equal(result.saved,true);assert.equal(previousClicks,0);
  }
});

/** D1/D5 ao nível do fluxo, com TODOS os campos «previous» presentes (variante worker):
    previous_enabled/previous_present falsos nunca disparam a reserva undefined — o gate
    espera por previous_clickable no wizard e só então clica uma vez (via navegação). */
test('resume past Details in wizard waits for previous_clickable with every previous field present (worker variant)',async()=>{
  const state=form();let polls=0,previousClicks=0,previousResult=null;
  const call=async(action,data)=>{
    if(action==='previous_step'){previousClicks++;if(polls<4)throw new Error('clicked too early');previousResult={back:true,via:'step_details'};return previousResult;}
    if(action==='snapshot'){
      const snapshot=await state.call(action,data);polls++;
      const onDetailsNow=previousClicks>0;
      return {...snapshot,edit_form:false,form_ready:true,upload_dialog:true,
        step_token:(onDetailsNow?'detalhes':'elementos')+':'+snapshot.step_token+(previousClicks?':back':''),
        details_ready:onDetailsNow,current_step_text:onDetailsNow?'Detalhes':'Elementos do vídeo',
        step_active_label:onDetailsNow?'detalhes':'elementos do video',step_details_present:true,
        previous_enabled:false,previous_present:false,
        previous_clickable:!onDetailsNow&&polls>=4};
    }
    return state.call(action,data);
  };
  const result=await completeUploadForm(call,{privacy:'unlisted',allow_publish:true,resume_preparation:true});
  assert.equal(result.saved,true);assert.equal(previousClicks,1);assert.equal(previousResult.via,'step_details');
});

/** H2 (forense 14/12): sem formulário (diálogo fechado) a retoma falha já, com retrato —
    zero cliques, sem queimar os 20 s do gate, sem tentar preencher nem reabrir nada. */
test('resume with no form fails fast with snapshot dump and clicks nothing (H2)',async()=>{
  const state=form();let previousClicks=0;const started=Date.now();
  const call=async(action,data)=>{
    if(action==='previous_step'){previousClicks++;return {back:true};}
    if(action==='snapshot'){const snapshot=await state.call(action,data);return {...snapshot,edit_form:false,form_ready:false,upload_dialog:false,details_ready:false,current_step_text:'',step_active_label:'',step_details_present:false,previous_enabled:false,previous_present:false,previous_clickable:false};}
    return state.call(action,data);
  };
  await assert.rejects(()=>completeUploadForm(call,{privacy:'unlisted',allow_publish:true,resume_preparation:true}),/formulário deixou de estar presente[\s\S]*form_ready=false[\s\S]*upload_dialog=false[\s\S]*previous_enabled=false[\s\S]*previous_present=false/);
  assert.equal(previousClicks,0);
  assert.ok(Date.now()-started<5000,'falhou rápido, não queimou os 20 s do gate');
  assert.ok(!state.log.includes('details'),'nunca tentou preencher sem formulário');
});

/** D2: o retrato de um gate que nunca abriu diz exatamente os sinais do Anterior. */
test('snapshotSummary carries every Anterior gate field for a no-click dump (D2)',()=>{
  const summary=snapshotSummary({edit_form:false,form_ready:true,upload_dialog:true,current_step_text:'Elementos do vídeo',step_active_label:'elementos do video',step_details_present:false,previous_enabled:false,previous_present:true,previous_clickable:false,details_ready:false});
  assert.match(summary,/current_step_text="Elementos do vídeo" step_active_label="elementos do video" previous_clickable=false/);
  assert.match(summary,/form_ready=true upload_dialog=true/);
  assert.match(summary,/step_details_present=false previous_enabled=false previous_present=true/);
});

/** Página /video/ID/edit: ID só do URL, Seguinte presente mas leitura de habilitado falsa, Guardar idem. */
function editPageForm({pickerOpen=false,closeWorks=true,nextThrows=false,noNextButton=false,startStep=0}={}){
  let step=startStep,privacy='private',audience=false,pickerClosed=!pickerOpen;const log=[];
  const pages=['Detalhes','Elementos do vídeo','Verificações','Visibilidade'];
  const call=async(action,args)=>{
    if(action==='fill_details'){audience=true;log.push('details');return true;}
    if(action==='has_visibility')return {visible:step===3};
    if(action==='snapshot')return {
      edit_form:true,edit_video_id:'abcdefghijk',video_id:'abcdefghijk',form_ready:true,upload_dialog:false,
      playlist_picker_open:pickerOpen&&!pickerClosed,
      step_token:'edit:'+step,next_enabled:false,next_present:noNextButton?false:step<3,
      advance_present:step<3,visibility_step_present:true,step_details_present:true,step_nav_labels:['detalhes','elementos do video','verificacoes','visibilidade'],
      previous_enabled:false,previous_present:step>0,previous_clickable:step>0,step_active_label:pages[step].toLowerCase(),
      save_enabled:false,save_present:step===3,current_step_text:pages[step],details_ready:step===0,
      audience_not_for_kids:audience,privacy,percent:0,url:'https://studio.youtube.com/video/abcdefghijk/edit'};
    if(action==='next_step'){if(pickerOpen&&!pickerClosed)throw new Error('seletor aberto');if(nextThrows)throw new Error('O controlo do Studio ainda não está disponível.');log.push('next');step++;return true;}
    if(action==='previous_step'){log.push('previous');step=0;return {back:true,via:'step_details'};}
    if(action==='choose_playlist')return {done:true,missing:true};
    if(action==='close_playlist'){log.push('close-picker');if(!closeWorks)throw new Error('o seletor não fecha');pickerClosed=true;return {closed:true};}
    if(action==='set_privacy'){privacy=args.privacy;log.push('privacy');return true;}
    if(action==='save'){log.push('save');return {clicked:true};}
    if(action==='confirm_saved')return {confirmed:true,video_id:'abcdefghijk',privacy};
    if(action==='close_notice'){log.push('close-notice');return {closed:true};}
    throw new Error('Unexpected action '+action);
  };
  return {call,log};
}

test('edit page: present Next/save buttons advance even when enabled reading is false',async()=>{
  const state=editPageForm();
  const result=await completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true,resume_preparation:true});
  assert.equal(result.saved,true);assert.equal(result.video_id,'abcdefghijk');
  assert.deepEqual(state.log.filter(action=>['next','save','privacy'].includes(action)),['next','next','next','privacy','save']);
});

test('edit page: playlist picker that closes lets the form continue',async()=>{
  const state=editPageForm({pickerOpen:true});
  const result=await completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true,resume_preparation:true,playlist:'League of Legends',id:'a'.repeat(32)});
  assert.equal(result.saved,true);assert.ok(state.log.includes('close-picker'));
});

test('edit page: playlist picker stuck open blocks Next fast with a snapshot dump, never clicks',async()=>{
  const state=editPageForm({pickerOpen:true,closeWorks:false});
  await assert.rejects(()=>completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true,resume_preparation:true}),
    /seletor de playlists continua aberto[\s\S]*edit_form=true[\s\S]*playlist_picker_open=true/);
  assert.ok(!state.log.includes('next'));assert.ok(!state.log.includes('save'));
});

test('edit page: a failed Next click carries the last snapshot summary',async()=>{
  const state=editPageForm({nextThrows:true});
  await assert.rejects(()=>completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true,resume_preparation:true}),
    /não está disponível[\s\S]*Última leitura:[\s\S]*edit_form=true[\s\S]*next_present=true/);
});

test('edit page without a Next button advances through the step navigation (advance_present)',async()=>{
  const state=editPageForm({noNextButton:true});
  const result=await completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true,resume_preparation:true});
  assert.equal(result.saved,true);
  assert.equal(state.log.filter(action=>action==='next').length,3);
});

test('edit page resume past Details clicks Previous through the present Details step item',async()=>{
  const state=editPageForm({startStep:3});
  const result=await completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true,resume_preparation:true});
  assert.equal(result.saved,true);
  assert.equal(state.log.filter(action=>action==='previous').length,1);
  assert.ok(state.log.indexOf('previous')<state.log.indexOf('details'));
});

/** Wizard com transições NÃO instantâneas (auditoria 14/12): next_enabled pode demorar N
    sondagens por etapa, a confirmação pode vir só do step_active_label, e o formulário pode
    sumir na espera do Seguinte ou na confirmação — sempre com contagem de cliques físicos. */
function wizardMock({nextDelay=0,labelOnly=false,vanish=null}={}){
  let step=0,privacy='private',audience=false,pollsAtStep=0,clicks=0,snapshots=0,sawDisabled=false;const log=[];
  const pages=['Detalhes','Elementos do vídeo','Verificações','Visibilidade'];
  const labels=['detalhes','elementos do video','verificacoes','visibilidade'];
  const formless={edit_form:false,form_ready:false,upload_dialog:false,details_ready:false,current_step_text:'',step_active_label:'',step_details_present:false,visibility_step_present:false,previous_enabled:false,previous_present:false,previous_clickable:false,step_token:'',title:'',description:'',title_field_present:false,description_field_present:false,audience_not_for_kids:false,audience_kids_selected:false,privacy:null,video_id:null,playlist_picker_open:false,next_enabled:false,next_present:false,next_clickable:false,save_present:false,save_enabled:false};
  const call=async(action,args)=>{
    if(action==='fill_details'){audience=true;log.push('details');return {audience_selected:true};}
    if(action==='has_visibility')return {visible:step===3&&!(vanish==='confirm'&&clicks>0)};
    if(action==='snapshot'){
      snapshots++;
      if(vanish==='next'&&snapshots>3)return {...formless};
      if(vanish==='confirm'&&clicks>0)return {...formless};
      pollsAtStep++;
      const enabled=step<3&&pollsAtStep>nextDelay;
      if(step<3&&!enabled)sawDisabled=true;
      return {
        edit_form:false,form_ready:true,upload_dialog:true,playlist_picker_open:false,video_id:'abcdefghijk',
        step_token:labelOnly?'tok-fixo':'tok:'+step,
        current_step_text:labelOnly?'Passo':pages[step],
        step_active_label:labels[step],step_details_present:true,visibility_step_present:step===3,
        details_ready:step===0,title_field_present:true,description_field_present:true,
        audience_not_for_kids:audience,audience_kids_selected:false,privacy,
        next_enabled:enabled,next_clickable:enabled,next_present:step<3,
        save_present:labelOnly?false:step===3,save_enabled:step===3&&!labelOnly,
      };
    }
    if(action==='next_step'){clicks++;log.push('next');step++;pollsAtStep=0;return {advanced:true};}
    if(action==='set_privacy'){privacy=args.privacy;log.push('privacy');return {privacy};}
    if(action==='save'){log.push('save');return {clicked:true};}
    if(action==='confirm_saved')return {confirmed:true,video_id:'abcdefghijk',privacy};
    if(action==='close_notice'){log.push('close-notice');return {closed:true};}
    throw new Error('Unexpected action '+action);
  };
  return {call,log,state:()=>({clicks,step,sawDisabled})};
}

test('wizard: Next disabled for N polls then enabled clicks exactly once per step and saves (audit)',async()=>{
  const state=wizardMock({nextDelay:4});
  const result=await completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true});
  assert.equal(result.saved,true);
  assert.equal(state.state().sawDisabled,true,'o mock exerceu mesmo o período desabilitado');
  assert.equal(state.state().clicks,3,'um clique por etapa, nunca repetido');
  assert.deepEqual(state.log.filter(action=>['next','privacy','save'].includes(action)),['next','next','next','privacy','save']);
});

test('wizard: step_token/text/save unchanged but step_active_label changes confirms with no second click (audit)',async()=>{
  const state=wizardMock({labelOnly:true});
  // Sem publicar: o mock mantém Guardar/save sempre falsos para isolar a confirmação pelo rótulo.
  const result=await completeUploadForm(state.call,{privacy:'unlisted',allow_publish:false});
  assert.equal(result.saved,false);
  assert.ok(state.log.includes('privacy'),'chegou à privacidade pela confirmação do rótulo');
  assert.equal(state.state().clicks,3,'a confirmação pelo rótulo ativo nunca re-clica');
  // O retrato de erro carrega token E rótulo (mesmo snapshotSummary usado nos diagnósticos).
  const summary=snapshotSummary({step_token:'tok-fixo',step_active_label:'elementos do video',form_ready:true,upload_dialog:true});
  assert.match(summary,/step_active_label="elementos do video"/);
  assert.match(summary,/step_token="tok-fixo"/);
});

test('wizard: form disappears during the Next wait fails fast staged with dump and zero clicks (audit)',async()=>{
  const state=wizardMock({vanish:'next'});const started=Date.now();
  await assert.rejects(()=>completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true}),
    /formulário deixou de estar presente à espera do botão Seguinte em Detalhes[\s\S]*form_ready=false[\s\S]*upload_dialog=false/);
  assert.ok(Date.now()-started<5000,'falhou em <5 s, nunca queimou os 300 s do Seguinte');
  assert.equal(state.state().clicks,0,'zero cliques extra sem formulário');
  assert.ok(!state.log.includes('privacy')&&!state.log.includes('save'));
});

test('wizard: form disappears during the confirmation wait fails fast with exactly one click (audit)',async()=>{
  const state=wizardMock({vanish:'confirm'});const started=Date.now();
  await assert.rejects(()=>completeUploadForm(state.call,{privacy:'unlisted',allow_publish:true}),
    /formulário deixou de estar presente depois de Seguinte em Detalhes[\s\S]*form_ready=false/);
  assert.ok(Date.now()-started<5000,'falhou em <5 s na confirmação, sem esperar os 20 s');
  assert.equal(state.state().clicks,1,'o clique já feito não se repete');
  assert.ok(!state.log.includes('privacy')&&!state.log.includes('save'));
});

/** Página /video/ID/edit de página única (captura ao vivo 12/12): título certo, descrição vazia,
    playlist «Selecionar», visibilidade já «Não listado» em dropdown, Guardar desativado no topo. */
function singlePageForm({privacyStart='unlisted',playlistStart='',titleStart='',descriptionStart='',audienceStart=false,playlistShowsSelection=true,fillEnablesSave=false,privacyEnablesSave=true}={}){
  let title=titleStart,description=descriptionStart,audience=audienceStart,privacy=privacyStart,playlistText=playlistStart,saveEnabled=false;const log=[];
  const call=async(action,args)=>{
    if(action==='fill_details'){title=args.job.title;description=args.job.description;audience=true;if(fillEnablesSave)saveEnabled=true;log.push('details');return {title_matches:true,description_matches:true};}
    if(action==='snapshot')return {
      edit_form:true,edit_video_id:'abcdefghijk',video_id:'abcdefghijk',form_ready:true,upload_dialog:false,
      single_page_edit:true,details_and_visibility_coexist:true,privacy_dropdown_present:true,channel_id:channel,
      title,description,audience_not_for_kids:audience,audience_kids_selected:false,title_field_present:true,description_field_present:true,privacy,playlist_selection_text:playlistText,
      playlist_picker_open:false,next_present:false,next_enabled:false,advance_present:false,
      save_present:true,save_enabled:saveEnabled,details_ready:true,step_token:'single',current_step_text:'',
      url:'https://studio.youtube.com/video/abcdefghijk/edit'};
    if(action==='choose_playlist'){
      if(playlistText===args.job.playlist){log.push('playlist-already');return {done:true,chosen:true,already:true,confirmed:true};}
      if(playlistShowsSelection)playlistText=args.job.playlist;saveEnabled=true;log.push('playlist');return {done:true,chosen:true,confirmed:true};
    }
    if(action==='close_playlist'){log.push('close-picker');return {closed:true};}
    if(action==='set_privacy'){privacy=args.privacy;if(privacyEnablesSave)saveEnabled=true;log.push('privacy','privacy:'+args.privacy);return {privacy};}
    if(action==='save'){log.push('save');return {clicked:true};}
    if(action==='confirm_saved'){log.push(args.allow_reread?'confirm-reread':'confirm');return {confirmed:true,video_id:'abcdefghijk',privacy,evidence:args.allow_reread?'edit_page_reread':'studio_save_notice',already_saved:!!args.allow_reread};}
    if(action==='close_notice'){log.push('close-notice');return {closed:true};}
    if(action==='next_step'||action==='previous_step'){log.push(action);throw new Error('clicou no wizard');}
    if(action==='has_visibility'){log.push('has-visibility');return {visible:true};}
    throw new Error('Unexpected action '+action);
  };
  return {call,log};
}
const liveJob={title:'League of Legends 31-10-2026 a 07-11-2026 - f1ebc6b4',description:'Descrição do lote',
  privacy:'unlisted',playlist:'League of Legends',allow_publish:true,resume_preparation:true,id:'f1ebc6b4'+'x'.repeat(24)};

test('single-page edit: empty description and unselected playlist are filled, existing visibility kept, wizard never used',async()=>{
  const state=singlePageForm();
  const order=[];let settingsDetail=null;
  const result=await completeUploadForm(state.call,liveJob,{
    settings:async detail=>{settingsDetail=detail;order.push('settings');},
    beforeSave:async()=>order.push('beforeSave'),
    saved:async()=>order.push('saved'),
    notice:async message=>order.push('notice:'+message),
  });
  assert.equal(result.saved,true);assert.equal(result.already_saved,undefined);
  assert.ok(state.log.includes('details'));assert.ok(state.log.includes('playlist'));assert.ok(state.log.includes('save'));
  assert.ok(!state.log.includes('privacy'),'a visibilidade já era a do lote: não tocou no dropdown');
  assert.ok(!state.log.includes('next_step')&&!state.log.includes('previous_step')&&!state.log.includes('has-visibility'),'sem vaivém de wizard');
  assert.deepEqual(settingsDetail.title_matches,true);assert.deepEqual(settingsDetail.description_matches,true);
  assert.ok(order.indexOf('settings')<order.indexOf('beforeSave')&&order.indexOf('beforeSave')<order.indexOf('saved'));
});

test('single-page edit: pristine page, every value already matches and Save present+disabled = already-saved reread proof, no save click',async()=>{
  const state=singlePageForm({playlistStart:'League of Legends',titleStart:liveJob.title,descriptionStart:liveJob.description,audienceStart:true});
  const order=[];
  // Só com settings_saved===true do lote: num rascunho (sem settings_saved) o atalho está desligado.
  const result=await completeUploadForm(state.call,{...liveJob,settings_saved:true},{
    settings:async()=>order.push('settings'),
    beforeSave:async()=>order.push('beforeSave'),
    saved:async()=>order.push('saved'),
  });
  assert.equal(result.saved,true);assert.equal(result.already_saved,true);
  assert.ok(state.log.includes('confirm-reread'));assert.ok(!state.log.includes('save'),'nunca clicou Guardar desativado');
  assert.ok(!state.log.includes('playlist'),'com a playlist já no gatilho nem abriu o seletor');
  assert.deepEqual(order,['settings','saved'],'settings_applied primeiro, settings_saved depois, sem beforeSave');
});

test('retoma de rascunho sem settings_saved: valores relidos iguais não chegam — reescolhe a visibilidade e clica Guardar',async()=>{
  const state=singlePageForm({playlistStart:'League of Legends',titleStart:liveJob.title,descriptionStart:liveJob.description,audienceStart:true});
  const result=await completeUploadForm(state.call,liveJob,{});
  assert.equal(result.saved,true);assert.equal(result.already_saved,undefined,'nunca «já guardado» sem prova do servidor');
  assert.ok(!state.log.includes('confirm-reread')||state.log.indexOf('save')<state.log.indexOf('confirm-reread'),'nenhuma confirmação antes do clique');
  assert.ok(state.log.includes('privacy:private')&&state.log.includes('privacy:unlisted'),'troca e regresso da visibilidade');
  assert.ok(state.log.includes('save'),'Guardar clicado');
});

test('depois do clique em Guardar a confirmação pede after_click (sem atalho por releitura)',async()=>{
  const state=singlePageForm({fillEnablesSave:true});
  const seen=[];
  const call=async(action,args)=>{if(action==='confirm_saved'||action==='close_notice')seen.push([action,args.after_click===true]);return state.call(action,args);};
  const result=await completeUploadForm(call,liveJob,{});
  assert.equal(result.saved,true);
  assert.ok(seen.length>=2&&seen.every(([,after])=>after),'confirm_saved/close_notice depois do clique levam after_click');
});

test('troca de visibilidade a meio: regresso falhado diz que a visibilidade ficou noutro valor',async()=>{
  const state=singlePageForm({playlistStart:'League of Legends',titleStart:liveJob.title,descriptionStart:liveJob.description,audienceStart:true,privacyEnablesSave:false});
  const call=async(action,args)=>{
    if(action==='set_privacy'&&args.privacy==='unlisted')throw new Error('[visibilidade-esgotada] opção não encontrada');
    return state.call(action,args);
  };
  await assert.rejects(()=>completeUploadForm(call,liveJob,{}),/\[guardar-inativo\][\s\S]*ficou temporariamente em «private» e tem de ser reposta para «unlisted» antes de guardar/);
  assert.ok(!state.log.includes('save'));
});

test('single-page detection and value matching helpers',()=>{
  assert.equal(isSinglePageEdit({edit_form:true,single_page_edit:true}),true);
  assert.equal(isSinglePageEdit({edit_form:true,upload_dialog:true,single_page_edit:true}),false);
  assert.equal(isSinglePageEdit({edit_form:true,next_present:true,details_ready:true,save_present:true}),false);
  assert.equal(isSinglePageEdit({edit_form:true,next_present:false,advance_present:false,details_ready:true,save_present:true}),true);
  assert.equal(isSinglePageEdit({edit_form:true,single_page_edit:false,next_present:false,details_ready:true,save_present:true}),false);
  assert.equal(isSinglePageEdit({edit_form:true,next_present:false,advance_present:true,details_ready:true,save_present:true}),true,'âncoras de passo não contam como wizard');
  assert.equal(playlistSelectionMatches('League of Legends','League of Legends'),true);
  assert.equal(playlistSelectionMatches('Selecionar','League of Legends'),false);
  const job={title:'Título  A',description:'D',privacy:'unlisted',playlist:'League of Legends'};
  const state={title:' Título A ',description:'D',audience_not_for_kids:true,privacy:'unlisted',playlist_selection_text:'League of Legends'};
  assert.equal(singlePageValuesMatch(state,job,{strictPlaylist:true}),true);
  assert.equal(singlePageValuesMatch({...state,playlist_selection_text:'Selecionar'},job,{strictPlaylist:true}),false);
  assert.equal(singlePageValuesMatch({...state,playlist_selection_text:'Selecionar'},job,{playlistAttemptDone:true}),true);
  assert.equal(singlePageValuesMatch({...state,privacy:'private'},job),false);
});

test('single-page R3: session changed the description and Save never enables = staged failure with dump, NOT already-saved',async()=>{
  const state=singlePageForm({playlistStart:'League of Legends',privacyEnablesSave:false});
  const order=[];
  await assert.rejects(()=>completeUploadForm(state.call,liveJob,{
    settings:async()=>order.push('settings'),
    saved:async()=>order.push('saved'),
  }),/\[guardar-inativo\][\s\S]*reescolher a visibilidade «unlisted» \(depois de esperar 10 s[\s\S]*single_page_edit=true/);
  assert.deepEqual(state.log.filter(entry=>entry.startsWith('privacy:')),['privacy:private','privacy:unlisted'],'reescolheu a visibilidade (outra e de volta) antes de desistir');
  assert.ok(!state.log.includes('confirm-reread'),'nunca declarou guardado por releitura');
  assert.ok(!state.log.includes('save'));
  assert.deepEqual(order,['settings'],'settings saiu (valores relidos iguais) mas settings_saved nunca');
});

test('single-page: playlist chosen but trigger does not show it after save = staged failure before saved',async()=>{
  const base=singlePageForm({playlistShowsSelection:false});
  // Prova SEM releitura completa (a evidência não incluiu a playlist): o gate pós-Guardar mantém-se.
  const state={log:base.log,call:async(action,args)=>{
    const result=await base.call(action,args);
    if(action==='confirm_saved')return {...result,evidence:'video_row'};
    return result;
  }};
  const order=[];
  await assert.rejects(()=>completeUploadForm(state.call,liveJob,{
    saved:async()=>order.push('saved'),
  }),/playlist «League of Legends» não ficou confirmada na página depois de Guardar/);
  assert.ok(state.log.includes('save'),'clicou Guardar, mas a prova final barrou o saved');
  assert.deepEqual(order,[]);
});

test('single-page: visibility different from the job is set through the dropdown path',async()=>{
  const state=singlePageForm({privacyStart:'private'});
  const result=await completeUploadForm(state.call,liveJob,{});
  assert.equal(result.saved,true);
  assert.ok(state.log.includes('privacy'),'chamou set_privacy porque o dropdown estava diferente');
});

/** Forense 14/12 (dd39916c, seq2787-2789/2802-2807): set_privacy só abria a lista e o fluxo
    descartava o resultado, repetindo a cada ~300 ms — com a lista aberta o clique no gatilho
    fecha-a (toggle), ~200× em 60 s, privacy=null e Guardar nunca habilitou. Agora a espera de
    privacidade espaça as chamadas depois de opening/open e só a releitura confirma. */
test('single-page privacy: dropdown_opening spaces set_privacy retries until reread matches',async()=>{
  const base=singlePageForm({privacyStart:'private'});
  let privacyCalls=0,snapshotCount=0;const snapshotsAtCall=[];
  const call=async(action,args)=>{
    if(action==='snapshot')snapshotCount++;
    if(action==='set_privacy'&&privacyCalls===0){privacyCalls++;snapshotsAtCall.push(snapshotCount);return {dropdown_opening:true,privacy:'private'};}
    if(action==='set_privacy'){privacyCalls++;snapshotsAtCall.push(snapshotCount);}
    return base.call(action,args);
  };
  const result=await completeUploadForm(call,liveJob,{});
  assert.equal(result.saved,true);
  assert.equal(privacyCalls,2,'só duas chamadas: abrir a lista e escolher a opção');
  assert.ok(snapshotsAtCall[1]-snapshotsAtCall[0]>=6,`segunda chamada espaçada (${snapshotsAtCall[1]-snapshotsAtCall[0]} sondagens entre chamadas), nunca a cada 300 ms`);
});

test('snapshotSummary carries privacy trigger text and last set_privacy result in the head',()=>{
  const summary=snapshotSummary({privacy_dropdown_present:true,privacy_trigger_text:'button:Público',privacy_last_result:'opening privacy=null',save_present:true,fields_debug:'F'.repeat(50)});
  assert.match(summary,/privacy_trigger="button:Público"/);
  assert.match(summary,/privacy_last="opening privacy=null"/);
  assert.ok(summary.indexOf('privacy_last=')<summary.indexOf('fields_debug='),'privacy_last fica na cabeça, antes do fields_debug');
  assert.ok(!snapshotSummary({edit_form:true}).includes('privacy_last='),'sem último resultado não inventa privacy_last');
});

test('snapshotSummary carries edit sub-signals and fields_debug when present',()=>{
  const summary=snapshotSummary({url:'https://studio.youtube.com/video/abcdefghijk/edit',edit_form:true,edit_video_id:'abcdefghijk',edit_url_video_id:'abcdefghijk',edit_has_details:true,edit_has_step_controls:true,edit_has_details_dom:true,title_field_present:true,description_field_present:false,fields_debug:'title-textarea host=div#title-textarea sombra=aberta editaveis=[div#textbox ce=1]'},'erro de leitura');
  assert.match(summary,/edit_url_video_id=abcdefghijk/);
  assert.match(summary,/title_field_present=true description_field_present=false/);
  assert.match(summary,/fields_debug=title-textarea host=div#title-textarea/);
  assert.ok(summary.indexOf('fields_debug=') < 900,'fields_debug fica dentro do limite de 1000 caracteres da ponte');
  assert.ok(summary.indexOf('erro_leitura=') < 900,'erro_leitura fica dentro do limite de 1000 caracteres da ponte');
  assert.match(snapshotSummary({edit_form:false,edit_url_video_id:'abcdefghijk',edit_has_details_dom:false,title_field_present:false}),/edit_form=false[\s\S]*edit_has_details_dom=false[\s\S]*title_field_present=false/);
});

test('snapshotSummary front-loads picker extract and step signals before fields_debug (bridge cuts at 1000)',()=>{
  const summary=snapshotSummary({url:'https://studio.youtube.com/video/abcdefghijk/edit',channel_id:'UC'+'a'.repeat(22),edit_form:true,edit_video_id:'abcdefghijk',video_id:'abcdefghijk',playlist_picker_open:true,details_ready:true,current_step_text:'Detalhes',step_token:'tok-detalhes',title:'T'.repeat(60),description:'D'.repeat(200),privacy:'unlisted',playlist_selection_text:'Jogo',fields_debug:'F'.repeat(600),next_button_debug:`byId=[b] pickerButtons=[${'B'.repeat(400)}] fim`,edit_url_video_id:'abcdefghijk',title_field_present:true,description_field_present:false},'E'.repeat(300));
  const at=needle=>summary.indexOf(needle);
  assert.ok(at('playlist_picker_open=true')>0&&at('playlist_picker_open=true')<at('title_len='),'playlist_picker_open cedo na base, antes dos comprimentos');
  assert.ok(at('details_ready=true')<at('erro_leitura='),'details_ready antes do erro de leitura');
  assert.ok(at('current_step_text=')<at('erro_leitura='),'current_step_text antes do erro de leitura');
  assert.ok(at('erro_leitura=')<at('pickerButtons=['),'extrato do seletor logo depois do erro de leitura');
  assert.ok(at('pickerButtons=[')<at('fields_debug='),'extrato do seletor antes do fields_debug');
  assert.match(summary.slice(0,1000),/pickerButtons=\[B{280}\]/,'extrato completo (280) dentro dos primeiros 1000 caracteres');
  assert.ok(!/B{281}/.test(summary.slice(0,1000)),'extrato limitado a 280');
  assert.ok(!snapshotSummary({edit_form:true}).includes('pickerButtons'),'sem next_button_debug não há extrato inventado');
});

test('single-page fill reread failure propagates the [campos-edicao] dump (diagnose fetches fields_debug) and never saves',async()=>{
  const base=singlePageForm();
  const call=async(action,args)=>{
    if(action==='fill_details')throw new Error('O Studio não confirmou os textos preenchidos. [campos-edicao] titulo=ok descricao=difere degraus=native/execCommand Campos: title-textarea host=div#title-textarea');
    const result=await base.call(action,args);
    if(action==='snapshot'&&args?.debug_next)return {...result,fields_debug:'description-textarea editaveis=[div#textbox ce=1 val=""]'};
    return result;
  };
  await assert.rejects(()=>completeUploadForm(call,liveJob,{}),/\[campos-edicao\][\s\S]*fields_debug=description-textarea/);
  assert.ok(!base.log.includes('save'));
});

test('single-page: without publish authorisation it reports settings but never saves',async()=>{
  const state=singlePageForm();
  const result=await completeUploadForm(state.call,{...liveJob,allow_publish:false},{});
  assert.equal(result.saved,false);
  assert.ok(!state.log.includes('save')&&!state.log.includes('confirm')&&!state.log.includes('confirm-reread'));
});

/** Audiência que só confirma depois de nova(s) tentativa(s): o preenchimento inicial devolve
    sucesso (adaptador antigo) mas o snapshot continua falso; a espera de audiência tem de voltar
    a chamar fill_details (espaçado ≈10 sondagens, só enquanto falsa) em vez de só sondar 60 s.
    O 1.º refill devolve audience_selected=false — também não é sucesso, só a releitura confirma. */
test('audience wait re-calls fill_details until snapshot confirms not-for-kids (throttled, ~10 polls)',async()=>{
  const base=form();
  let audience=false,fillCalls=0,snapshotsSinceFill=0;const refillGaps=[];
  const call=async(action,args)=>{
    if(action==='fill_details'){
      fillCalls++;
      if(fillCalls>1)refillGaps.push(snapshotsSinceFill);
      snapshotsSinceFill=0;
      if(fillCalls===3)audience=true;
      return fillCalls===1?true:{title_matches:true,description_matches:true,audience_selected:fillCalls>=3};
    }
    if(action==='snapshot'){
      snapshotsSinceFill++;
      const snapshot=await base.call(action,args);
      return {...snapshot,audience_not_for_kids:audience};
    }
    return base.call(action,args);
  };
  const result=await completeUploadForm(call,{privacy:'unlisted',allow_publish:true});
  assert.equal(result.saved,true);
  assert.equal(fillCalls,3,'preenchimento inicial + 2 refills da espera de audiência');
  assert.equal(refillGaps.length,2,'dois refills espaçados até confirmar');
  assert.ok(refillGaps.every(gap=>gap>=10),`refill só à ~10.ª sondagem falsa, nunca a cada sondagem (gaps=${refillGaps})`);
});

/** fillDetails pode devolver audience_selected=false SEM lançar (clique no rádio falhou em
    silêncio): o fluxo não pode tratar esse objeto como sucesso — volta a chamar fill_details
    já na sondagem seguinte da espera inicial, até a releitura confirmar. */
test('fill_details audience_selected=false without throwing is not success: flow re-fills until true',async()=>{
  for(const {base,job} of [
    {base:form(),job:{privacy:'unlisted',allow_publish:true,resume_preparation:false}},
    {base:singlePageForm(),job:{...liveJob}},
  ]){
    let audience=false,fillCalls=0,snapshotsSinceFill=0;const refillGaps=[];
    const call=async(action,args)=>{
      if(action==='fill_details'){
        fillCalls++;
        if(fillCalls>1)refillGaps.push(snapshotsSinceFill);
        snapshotsSinceFill=0;
        await base.call(action,args).catch(()=>{}); // título/descrição do mock base
        if(fillCalls>=2)audience=true;
        return {title_matches:true,description_matches:true,audience_selected:fillCalls>=2};
      }
      if(action==='snapshot'){
        snapshotsSinceFill++;
        const snapshot=await base.call(action,args);
        return {...snapshot,audience_not_for_kids:audience};
      }
      return base.call(action,args);
    };
    const result=await completeUploadForm(call,job,{});
    assert.equal(result.saved,true);
    assert.equal(fillCalls,2,'a 1.ª resposta audience_selected=false obrigou a novo fill_details');
    assert.deepEqual(refillGaps,[0],'sem snapshot entre o false e o refill: foi a espera inicial que repetiu, não sucesso falso');
    assert.equal((await call('snapshot')).audience_not_for_kids,true);
  }
});

/** Guarda de validados (forense 14/12): predicado puro — só contradição presente e positiva
    lança; vazio/ausente é estado por guardar e audience_not_for_kids=false sozinho não é
    audiência de crianças. O fallback de resumo serve adaptadores sem o sinal novo. */
test('validatedDetailsConflict/audienceKidsSelected: saved throws on present text/kids; !saved text is stale refill, kids always throws',()=>{
  const job={title:'Título do lote',description:'Descrição do lote'};
  const savedJob={...job,settings_saved:true};
  const base={title_field_present:true,description_field_present:true,title:job.title,description:job.description,audience_kids_selected:false,audience_not_for_kids:true};
  assert.equal(validatedDetailsConflict(base,job),false);
  assert.equal(validatedDetailsConflict(base,savedJob),false);
  assert.equal(validatedDetailsConflict({...base,title:''},savedJob),false,'título vazio = por guardar, não edição manual');
  assert.equal(validatedDetailsConflict({...base,description:''},savedJob),false,'descrição vazia no rascunho do servidor = por guardar');
  assert.equal(validatedDetailsConflict({...base,title_field_present:false,title:'Outro'},savedJob),false,'campo ausente nunca lança');
  assert.equal(validatedDetailsConflict({...base,title:'Outro título'},job),false,'validated !saved: título presente diferente = validação stale, refill não lança');
  assert.equal(validatedDetailsConflict({...base,title:'Outro título'},savedJob),true,'título manual diferente COM saved lança');
  assert.equal(validatedDetailsConflict({...base,description:'Outra descrição'},job),false,'validated !saved: descrição diferente = stale, refill não lança');
  assert.equal(validatedDetailsConflict({...base,description:'Outra descrição'},savedJob),true,'descrição manual diferente COM saved lança');
  assert.equal(validatedDetailsConflict({...base,audience_kids_selected:true,audience_not_for_kids:false},job),true,'crianças assinalado lança mesmo sem saved');
  assert.equal(validatedDetailsConflict({...base,audience_kids_selected:true,audience_not_for_kids:false},savedJob),true,'crianças assinalado lança com saved');
  assert.equal(validatedDetailsConflict({...base,audience_kids_selected:false,audience_not_for_kids:false},savedJob),false,'audience_not_for_kids=false (por assinalar) NÃO lança');
  const nbsp=String.fromCharCode(160);
  assert.equal(validatedDetailsConflict({...base,title:`Título${nbsp}do lote  `,description:'Descrição\r\ndo lote '},savedJob),false,'NBSP/CRLF/espaços finais normalizam nos dois campos');
  assert.equal(validatedDetailsConflict({...base,title:'Título\u200b do lote',description:'Descrição\r\ndo lote\u200b\r\n'},savedJob),false,'ZWSP junto a espaço, CRLF e sufixo invisível normalizam COM saved');
  assert.equal(validatedDetailsConflict({...base,title:'Título\u200bdo lote'},savedJob),false,'espaço substituído por ZWSP normaliza (forma espaço)');
  assert.equal(audienceKidsSelected({audience_summary_present:true,audience_summary_text:'Criado para crianças'}),true,'fallback: resumo positivo');
  assert.equal(audienceKidsSelected({audience_summary_present:true,audience_summary_text:'Não criado para crianças'}),false,'fallback: resumo negado não é crianças');
  assert.equal(audienceKidsSelected({audience_summary_present:true,audience_summary_text:'Este vídeo está definido como não criado para crianças. A resposta foi escolhida pelo canal na página de edição.'}),false,'fallback: frase longa negada não é crianças');
  assert.equal(audienceKidsSelected({audience_summary_present:true,audience_summary_text:'Este vídeo está definido como criado para crianças. A resposta foi escolhida pelo canal na página de edição.'}),true,'fallback: frase longa positiva é crianças');
  assert.equal(audienceKidsSelected({audience_summary_present:true,audience_summary_text:'Este vídeo é conteúdo criado para crianças?'}),false,'fallback: pergunta do wizard não conta');
  assert.equal(audienceKidsSelected({}),false);
  assert.equal(audienceKidsSelected(null),false);
});

/** Wizard validado sobre form(): já em Detalhes, com valores/flags/audiência por cenário;
    depois de fill_details os textos passam aos do lote (como no Studio). */
function validatedWizard({title='Título do lote',description='Descrição do lote',audienceNotKids=true,kidsSelected=false,absentPolls=0}={}){
  const base=form();let snapshots=0,filled=false;
  const call=async(action,args)=>{
    if(action==='snapshot'){
      snapshots++;
      const snapshot=await base.call(action,args);
      const locked={current_step_text:'Detalhes',details_ready:true,previous_enabled:false,previous_present:false,previous_clickable:false,form_ready:true,upload_dialog:true};
      if(snapshots<=absentPolls)return {...snapshot,...locked,title:'',description:'',title_field_present:false,description_field_present:false,audience_not_for_kids:false,audience_kids_selected:false};
      return {...snapshot,...locked,
        title:filled?'Título do lote':title,description:filled?'Descrição do lote':description,
        title_field_present:true,description_field_present:true,
        audience_not_for_kids:filled?snapshot.audience_not_for_kids:audienceNotKids,
        audience_kids_selected:filled?false:kidsSelected};
    }
    const result=await base.call(action,args);
    if(action==='fill_details')filled=true;
    return result;
  };
  return {call,log:base.log};
}
const wizardJob={title:'Título do lote',description:'Descrição do lote',privacy:'unlisted',allow_publish:true,resume_preparation:true,settings_validated:true};

/** Página única validada: as primeiras `absentPolls` leituras vêm pré-renderização (campos
    ausentes, valores vazios); o sinal de crianças do cenário só vale antes do preenchimento. */
function validatedSingle(base,{absentPolls=0,kidsSelected=false}={}){
  let snapshots=0,filled=false;
  const call=async(action,args)=>{
    if(action==='snapshot'){
      snapshots++;
      const snapshot=await base.call(action,args);
      if(snapshots<=absentPolls)return {...snapshot,title:'',description:'',title_field_present:false,description_field_present:false,audience_not_for_kids:false,audience_kids_selected:false};
      return {...snapshot,audience_kids_selected:filled?snapshot.audience_kids_selected:kidsSelected};
    }
    const result=await base.call(action,args);
    if(action==='fill_details')filled=true;
    return result;
  };
  return call;
}

test('validated guard (a): fields absent then rendered matching proceeds in both branches, no conserved throw',async()=>{
  const wiz=validatedWizard({absentPolls:3});
  const settingsW=[];
  let result=await completeUploadForm(wiz.call,wizardJob,{settings:async()=>settingsW.push(1)});
  assert.equal(result.saved,true);assert.ok(wiz.log.includes('details'));assert.equal(settingsW.length,1,'settings_applied reemitido depois de passar a guarda');
  const base=singlePageForm({titleStart:liveJob.title,descriptionStart:liveJob.description,audienceStart:true,playlistStart:'League of Legends'});
  const settingsS=[];
  result=await completeUploadForm(validatedSingle(base,{absentPolls:2}),{...liveJob,settings_validated:true,settings_saved:true},{settings:async()=>settingsS.push(1)});
  assert.equal(result.saved,true);assert.equal(result.already_saved,true,'página renderizada já igual: prova de releitura, sem clique');
  assert.ok(base.log.includes('details'));assert.equal(settingsS.length,1);
});

test('validated guard (b): empty description (unsaved server draft) + audience unset proceeds to fill in both branches',async()=>{
  const wiz=validatedWizard({description:'',audienceNotKids:false});
  const settingsW=[];
  let result=await completeUploadForm(wiz.call,wizardJob,{settings:async()=>settingsW.push(1)});
  assert.equal(result.saved,true);assert.ok(wiz.log.includes('details'),'preencheu em vez de lançar');assert.equal(settingsW.length,1);
  const base=singlePageForm({titleStart:liveJob.title,descriptionStart:'',audienceStart:false,playlistStart:'League of Legends',fillEnablesSave:true});
  const settingsS=[];
  result=await completeUploadForm(validatedSingle(base),{...liveJob,settings_validated:true},{settings:async()=>settingsS.push(1)});
  assert.equal(result.saved,true);assert.equal(result.already_saved,undefined,'guardou de verdade depois de preencher o que faltava');
  assert.ok(base.log.includes('details')&&base.log.includes('save'));assert.equal(settingsS.length,1,'settings_applied reemitido (ponte aceita em preparing com tentativa)');
});

test('validated guard (c)(d): manual title change and kids audience still throw conserved WITH snapshot summary, zero fill/save',async()=>{
  const conserved=/Os detalhes já confirmados foram alterados[\s\S]*previous_clickable=(?:true|false|\?)[\s\S]*title_len=\d+[\s\S]*description_len=\d+[\s\S]*audience_not_for_kids=(?:true|false) audience_kids_selected=(?:true|false) privacy=/;
  for(const scenario of [
    {name:'(c) título manual diferente',wizard:{title:'Outro título manual',audienceNotKids:true},single:{titleStart:'Outro título manual',descriptionStart:liveJob.description,audienceStart:true,playlistStart:'League of Legends'}},
    {name:'(d) audiência de crianças assinalada',wizard:{title:'Título do lote',description:'Descrição do lote',audienceNotKids:false,kidsSelected:true},single:{titleStart:liveJob.title,descriptionStart:liveJob.description,audienceStart:false,playlistStart:'League of Legends'},kids:true},
  ]){
    const wiz=validatedWizard(scenario.wizard);const settingsW=[];
    await assert.rejects(()=>completeUploadForm(wiz.call,{...wizardJob,settings_saved:true},{settings:async()=>settingsW.push(1)}),conserved,scenario.name+' wizard saved=true: mensagem com retrato');
    assert.ok(!wiz.log.includes('details')&&!wiz.log.includes('save')&&!wiz.log.includes('next'),scenario.name+' wizard: zero preenchimento/guardar');
    assert.equal(settingsW.length,0);
    const base=singlePageForm(scenario.single);const settingsS=[];
    await assert.rejects(()=>completeUploadForm(validatedSingle(base,{kidsSelected:!!scenario.kids}),{...liveJob,settings_validated:true,settings_saved:true},{settings:async()=>settingsS.push(1)}),conserved,scenario.name+' single saved=true: mensagem com retrato');
    assert.ok(!base.log.includes('details')&&!base.log.includes('save'),scenario.name+' single: zero preenchimento/guardar');
    assert.equal(settingsS.length,0);
  }
});

test('validated guard (e): NBSP/CRLF/ZWSP/trailing-only differences pass normalized COM saved=true in both branches',async()=>{
  const nbsp=String.fromCharCode(160),zwsp=String.fromCharCode(0x200b);
  const wiz=validatedWizard({title:`Título${zwsp}${nbsp}do  lote `,description:`Descrição\r\ndo lote${zwsp}\r\n`});
  let result=await completeUploadForm(wiz.call,{...wizardJob,settings_saved:true},{});
  assert.equal(result.saved,true,'wizard: comparação normalizada COM saved armado, não crua');
  const base=singlePageForm({titleStart:`League${nbsp}of Legends 31-10-2026 a 07-11-2026 - f1ebc6b4  `,descriptionStart:'Descrição do lote\r\n',audienceStart:true,playlistStart:'League of Legends'});
  result=await completeUploadForm(validatedSingle(base),{...liveJob,settings_validated:true,settings_saved:true},{});
  assert.equal(result.saved,true);
});

test('validated guard (f): not validated keeps previous behavior in both branches (manual/kids values are filled over)',async()=>{
  const wiz=validatedWizard({title:'Outro título manual',description:'Outra descrição',audienceNotKids:false,kidsSelected:true});
  let result=await completeUploadForm(wiz.call,{...wizardJob,settings_validated:false},{});
  assert.equal(result.saved,true);assert.ok(wiz.log.includes('details'));
  const base=singlePageForm({titleStart:'Outro título manual',descriptionStart:'Outra descrição',audienceStart:false,playlistStart:''});
  result=await completeUploadForm(validatedSingle(base,{kidsSelected:true}),liveJob,{});
  assert.equal(result.saved,true);assert.ok(base.log.includes('details')&&base.log.includes('save'));
});

/** Audit 5 (envenenado real 18:13): valores normalizados iguais + resumo de audiência NEGADO
    em frase longa derivado do TEXTO (sem audience_kids_selected injetado) não lança; segue. */
test('validated guard (g) audit5: single poisoned validated !saved, normalized-equal + negated long summary derived from text fills/saves',async()=>{
  const summaryText='Este vídeo está definido como não criado para crianças. A resposta foi escolhida pelo canal na página de edição e confirmada na leitura.';
  assert.equal(audienceKidsSelected({audience_summary_present:true,audience_summary_text:summaryText}),false,'derivação real do resumo corrido: negado');
  const base=singlePageForm({titleStart:liveJob.title,descriptionStart:liveJob.description,audienceStart:true,playlistStart:'League of Legends'});
  let filled=false;
  const call=async(action,args)=>{
    if(action==='snapshot'){
      const snapshot=await base.call(action,args);
      if(filled)return snapshot;
      const {audience_kids_selected:_omit,...rest}=snapshot; // sem sinal booleano: só o resumo em texto
      return {...rest,audience_summary_present:true,audience_summary_text:summaryText};
    }
    const result=await base.call(action,args);
    if(action==='fill_details')filled=true;
    return result;
  };
  const settingsS=[];
  const result=await completeUploadForm(call,{...liveJob,settings_validated:true,settings_saved:false},{settings:async()=>settingsS.push(1)});
  assert.equal(result.saved,true,'não lançou conserved: preencheu/guardou');
  assert.ok(base.log.includes('details'));assert.equal(settingsS.length,1);
});

/** Audit 6: texto presente diferente com validated !saved = stale (refill); o MESMO com
    saved=true lança conserved (marcadores da perna no erro) com zero fills. */
test('validated guard (h) audit6: !saved same-length 1-char title/desc diffs refill; saved=true throws conserved with leg markers',async()=>{
  const diffTitle=liveJob.title.replace('Legends','Legendx');
  assert.equal(diffTitle.length,liveJob.title.length,'mesmo comprimento, 1 char diferente');
  let base=singlePageForm({titleStart:diffTitle,descriptionStart:liveJob.description,audienceStart:true,playlistStart:'League of Legends',fillEnablesSave:true});
  let result=await completeUploadForm(validatedSingle(base),{...liveJob,settings_validated:true,settings_saved:false},{});
  assert.equal(result.saved,true);assert.ok(base.log.includes('details')&&base.log.includes('save'),'validated !saved: título stale re-preenchido e guardado');
  base=singlePageForm({titleStart:diffTitle,descriptionStart:liveJob.description,audienceStart:true,playlistStart:'League of Legends'});
  await assert.rejects(()=>completeUploadForm(validatedSingle(base),{...liveJob,settings_validated:true,settings_saved:true},{}),
    /Os detalhes já confirmados foram alterados\.[\s\S]*titulo=difere descricao=igual audiencia_criancas=nao_selecionada guarda_guardado=sim[\s\S]*title_len=52/);
  assert.ok(!base.log.includes('details')&&!base.log.includes('save'),'saved=true single: zero fills');
  const wiz=validatedWizard({title:'Título do lotx'});
  await assert.rejects(()=>completeUploadForm(wiz.call,{...wizardJob,settings_saved:true},{}),/titulo=difere descricao=igual[\s\S]*title_len=/);
  assert.ok(!wiz.log.includes('details')&&!wiz.log.includes('save'),'saved=true wizard: zero fills');
  base=singlePageForm({titleStart:liveJob.title,descriptionStart:'Rascunho antigo do servidor, ainda por preencher',audienceStart:true,playlistStart:'League of Legends',fillEnablesSave:true});
  result=await completeUploadForm(validatedSingle(base),{...liveJob,settings_validated:true,settings_saved:false},{});
  assert.equal(result.saved,true);assert.ok(base.log.includes('details')&&base.log.includes('save'),'validated !saved: descrição stale re-preenchida');
  base=singlePageForm({titleStart:liveJob.title,descriptionStart:'Rascunho antigo do servidor, ainda por preencher',audienceStart:true,playlistStart:'League of Legends'});
  await assert.rejects(()=>completeUploadForm(validatedSingle(base),{...liveJob,settings_validated:true,settings_saved:true},{}),
    /titulo=igual descricao=difere audiencia_criancas=nao_selecionada guarda_guardado=sim[\s\S]*description_len=/);
  assert.ok(!base.log.includes('details')&&!base.log.includes('save'),'saved=true descrição: zero fills');
});

/** Confirmação pós-Guardar: formulário some (sem linha/lista) em sondagens consecutivas ->
    falha rápido com retrato em vez dos 60 s cegos; saved nunca é chamado. */
test('save confirmation formless fast-fail: form vanishes after click with no row/content, staged with dump and never saved',async()=>{
  const wiz=wizardMock({});let saveClicked=false;const order=[];
  const formless={edit_form:false,form_ready:false,upload_dialog:false,details_ready:false,current_step_text:'',step_active_label:'',step_token:'',title:'',description:'',title_field_present:false,description_field_present:false,audience_not_for_kids:false,audience_kids_selected:false,privacy:null,video_id:'abcdefghijk',playlist_picker_open:false,next_enabled:false,next_present:false,next_clickable:false,save_present:false,save_enabled:false,row_matched:false,content_ready:false};
  const call=async(action,args)=>{
    if(saveClicked&&action==='snapshot')return {...formless};
    if(saveClicked&&action==='confirm_saved')return {confirmed:false};
    if(saveClicked&&action==='show_content')return {opened:true};
    const result=await wiz.call(action,args);
    if(action==='save')saveClicked=true;
    return result;
  };
  const started=Date.now();
  await assert.rejects(()=>completeUploadForm(call,{privacy:'unlisted',allow_publish:true},{saved:async()=>order.push('saved')}),
    /formulário deixou de estar presente durante a confirmação a Guardar\/Publicar[\s\S]*form_ready=false/);
  assert.ok(Date.now()-started<30000,'falhou rápido na confirmação, sem queimar os 60 s');
  assert.deepEqual(order,[],'nunca chamou saved');
});

/** Forma ao vivo dd39916c no fluxo: começar em «Pendente» (privacy null = desconhecido, não
    divergência); o 1.º set_privacy só abre (1 clique de gatilho simulado), o 2.º escolhe e a
    opção assinalada relê unlisted -> guardado sem timeout de 60 s. */
test('single-page Pendente flow: unknown privacy keeps polling, trigger opened once, checked reread saves',async()=>{
  const base=singlePageForm({privacyStart:null});
  let triggerClicks=0,privacyCalls=0,menuOpen=false,optionChosen=false;
  const call=async(action,args)=>{
    if(action==='set_privacy'){
      privacyCalls++;
      if(!menuOpen){menuOpen=true;triggerClicks++;return {dropdown_opening:true,privacy:null,rung:'synthetic_trigger'};}
      if(!optionChosen){optionChosen=true;return base.call(action,args);}
    }
    return base.call(action,args);
  };
  const result=await completeUploadForm(call,liveJob,{});
  assert.equal(result.saved,true,'Pendente inicial -> checked relido -> saved, sem timeout');
  assert.equal(triggerClicks,1,'gatilho clicado exatamente uma vez');
  assert.equal(privacyCalls,2,'set_privacy: abrir + escolher, nunca ~200×');
  assert.ok(base.log.includes('save'));
});

/** Degrau CDP no mock: sintético inerte (só abre) -> pedido cdp_click_request uma vez; o pouso
    (simulado pelo mock delegar) seleciona e habilita Guardar. O despacho real é do trabalhador
    (background cdpMouseClick); aqui prova-se o contrato do fluxo: 1 pedido, sem repetir cliques. */
test('single-page CDP rung mock: one cdp_click_request after inert synthetic, then selects and saves',async()=>{
  const base=singlePageForm({privacyStart:null});
  let privacyCalls=0,cdpRequests=0,triggerClicks=0;
  const call=async(action,args)=>{
    if(action==='set_privacy'){
      privacyCalls++;
      if(privacyCalls===1){triggerClicks++;return {dropdown_opening:true,privacy:null,rung:'synthetic_trigger'};}
      if(privacyCalls===2){
        cdpRequests++;
        assert.equal(args.privacy,'unlisted');
        const landed=await base.call(action,args); // pouso CDP + opção: ficou selecionado e Guardar habilitou
        return {privacy:null,dropdown_opening:true,rung:'cdp_trigger_request',cdp_click_request:{kind:'trigger',x:120,y:80,value:'unlisted'},cdp_dispatched:true,landed};
      }
    }
    return base.call(action,args);
  };
  const result=await completeUploadForm(call,liveJob,{});
  assert.equal(result.saved,true);
  assert.equal(triggerClicks,1,'sintético no gatilho: uma vez');
  assert.equal(cdpRequests,1,'pedido CDP: uma vez');
  assert.equal(privacyCalls,2,'sem 2.º pedido nem clique repetido');
});

/** Pós-Guardar a processar: save_enabled cai e a privacidade fica desconhecida (null) por
    algumas sondagens antes de reler o valor; a navegação para Conteúdo NÃO acontece enquanto
    a edição relê os outros campos — a prova final continua a exigir privacy===job. */
test('single-page processing confirm: save_enabled falls with privacy unknown keeps on edit page until reread proves',async()=>{
  const job={title:'Título do lote',description:'Descrição do lote',privacy:'unlisted',allow_publish:true,resume_preparation:true,id:'abcdef123456'.padEnd(32,'x')};
  let phase='pre',postSnapshots=0,showContentCalls=0;const log=[];
  const privacyNow=()=>phase==='pre'?'unlisted':(postSnapshots>=7?'unlisted':null);
  const call=async(action,args)=>{
    if(action==='fill_details'){log.push('details');return {title_matches:true,description_matches:true,audience_selected:true};}
    if(action==='snapshot'){
      if(phase==='post')postSnapshots++;
      return {
        edit_form:true,edit_video_id:'abcdefghijk',video_id:'abcdefghijk',form_ready:true,upload_dialog:false,
        single_page_edit:true,details_and_visibility_coexist:true,privacy_dropdown_present:true,channel_id:channel,
        title:job.title,description:job.description,audience_not_for_kids:true,audience_kids_selected:false,title_field_present:true,description_field_present:true,
        privacy:privacyNow(),playlist_selection_text:'',playlist_picker_open:false,next_present:false,next_enabled:false,advance_present:false,
        save_present:true,save_enabled:phase==='pre',details_ready:true,step_token:'single',current_step_text:'',
        url:'https://studio.youtube.com/video/abcdefghijk/edit'};
    }
    if(action==='set_privacy'){log.push('privacy');return {privacy:'unlisted',already:true};}
    if(action==='save'){log.push('save');phase='post';return {clicked:true};}
    if(action==='confirm_saved'){
      log.push('confirm');
      return privacyNow()==='unlisted'
        ?{confirmed:true,video_id:'abcdefghijk',privacy:'unlisted',evidence:'edit_page_reread'}
        :{confirmed:false,video_id:'abcdefghijk',privacy:null};
    }
    if(action==='show_content'){showContentCalls++;log.push('show_content');return {opened:true};}
    if(action==='close_notice'){log.push('close-notice');return {closed:true};}
    if(action==='has_visibility')return {visible:true};
    throw new Error('Unexpected action '+action);
  };
  const result=await completeUploadForm(call,job,{});
  assert.equal(result.saved,true,'transição desconhecido->conhecido confirma por releitura');
  assert.equal(showContentCalls,0,'nunca navegou para Conteúdo com a edição a reler igual');
  assert.ok(log.indexOf('save')<log.indexOf('confirm'));
});

/** Gate da playlist pós-Guardar com prova já completa: evidência edit_page_reread incluiu a
    playlist na releitura, logo o gatilho ilegível depois de Guardar não volta a lançar. */
test('single-page playlist gate: edit_page_reread evidence already proved playlist, unreadable trigger after save does not rethrow',async()=>{
  const state=singlePageForm({playlistShowsSelection:false});
  const result=await completeUploadForm(state.call,liveJob,{});
  assert.equal(result.saved,true,'releitura provou a playlist: sem relançar pelo gatilho pós-Guardar');
  assert.ok(state.log.includes('save'));
});
