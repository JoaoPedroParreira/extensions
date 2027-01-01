import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/studio-progress.js';
const {parseStatus,UiDeliveryTracker,availableRow}=globalThis.VideoStudioProgress;
const job={video_id:'abcdefghijk',channel_id:'UC'+'a'.repeat(22),file_size:123};
const state=(text,cancel=false,changes={})=>({...parseStatus(text,cancel),video_id:job.video_id,channel_id:job.channel_id,matched:true,row_matched:true,...changes});

test('100% with Cancel is still uploading and not a completed transfer',()=>{
  const result=parseStatus('A carregar 100%',true);
  assert.equal(result.phase,'uploading');assert.equal(result.upload_complete,false);
});

test('screenshots distinguish queued processing, slow processing and the upload ETA',()=>{
  assert.equal(parseStatus('A carregar 12% ... Falta(m) 1 hora e 20 minutos',true).eta_seconds,4800);
  assert.equal(parseStatus('O processamento começará em breve.').phase,'processing_queued');
  assert.equal(parseStatus('O processamento do vídeo está a demorar mais do que o esperado. Aguarde.').phase,'processing_delayed');
  assert.equal(parseStatus('Processing HD 27%').percent,null);
  assert.equal(parseStatus('Processing HD 27%').phase,'processing');
  assert.equal(parseStatus('O processamento começará em breve.').eta_seconds,null);
  assert.equal(parseStatus('Processamento abandonado.').phase,'failed');
});

test('same-ID transition needs two stable processing observations after an observed upload',()=>{
  const tracker=new UiDeliveryTracker(job);
  assert.equal(tracker.observe(state('A carregar 97%',true),0),null);
  assert.equal(tracker.observe(state('A carregar 100%',true),100),null);
  assert.equal(tracker.observe(state('O processamento começará em breve.'),200),null);
  const receipt=tracker.observe(state('O processamento começará em breve.'),1800);
  assert.equal(receipt.previous_percent,100);assert.equal(receipt.video_id,job.video_id);
  assert.equal(receipt.cancel_available,false);assert.ok(!('confirmed_bytes' in receipt));
});

test('a pre-existing pending row, another ID or a missing row cannot confirm delivery',()=>{
  const tracker=new UiDeliveryTracker(job),pending=state('O processamento começará em breve.');
  for(const at of [0,2000])assert.equal(tracker.observe(pending,at),null);
  tracker.observe(state('A carregar 1%',true),3000);
  assert.equal(tracker.observe({...pending,video_id:'differentID'},4000),null);
  assert.equal(tracker.observe({...pending,row_matched:false},6000),null);
  assert.equal(tracker.observe({...pending,matched:false},8000),null);
});

test('a disappearing Cancel button without a processing state cannot finish a job',()=>{
  const tracker=new UiDeliveryTracker(job);tracker.observe(state('A carregar 97%',true),0);
  for(const at of [1000,3000])assert.equal(tracker.observe(state(''),at),null);
});

const readyJob={...job,file_selected:true,settings_saved:true,settings_validated:true,privacy:'unlisted',duration_seconds:18451.97,
  ui_upload_seen:true,ui_percent:79};
const available=(changes={})=>state('',false,{phase:'complete',availability_confirmed:true,availability_label:'uploaded',
  privacy:'unlisted',duration_text:'5:07:32',...changes});

test('an already available same-ID row reconciles the stored 79% without having seen processing live',()=>{
  const tracker=new UiDeliveryTracker(readyJob);
  assert.equal(tracker.observe(available(),0),null);
  const proof=tracker.observe(available(),1600);
  assert.equal(proof.source,'studio_ui_available');assert.equal(proof.previous_percent,79);
  assert.equal(proof.duration_seconds,18452);assert.equal(proof.span_ms,1600);
  assert.ok(!('confirmed_bytes' in proof));
});

test('a tiny file can already be available after Save without a percentage ever having been read',()=>{
  const tracker=new UiDeliveryTracker({...readyJob,ui_upload_seen:false,ui_percent:undefined});
  assert.equal(tracker.observe(available(),0),null);
  assert.equal(tracker.observe(available(),1500).previous_percent,null);
});

test('availability requires date-column evidence and complete contextual metadata',()=>{
  assert.equal(parseStatus('Carregado').phase,'unknown');
  const progress=parseStatus('');
  assert.equal(availableRow(progress,'uploaded','5:07:32','unlisted'),true);
  for(const args of [[parseStatus('A carregar 100%',true),'uploaded','5:07:32','unlisted'],
    [parseStatus('O processamento começará em breve.'),'uploaded','5:07:32','unlisted'],
    [progress,null,'5:07:32','unlisted'],[progress,'uploaded','','unlisted'],[progress,'uploaded','5:07:32',null]])
    assert.equal(availableRow(...args),false);
});

test('wrong ID, privacy, duration, pending state, Cancel or missing durable selection cannot reconcile availability',()=>{
  for(const changes of [{video_id:'differentID'},{privacy:'private'},{duration_text:'4:00:00'},{row_matched:false},
    {phase:'uploading',cancel_available:true},{availability_label:null},{duration_text:''}]){
    const tracker=new UiDeliveryTracker(readyJob);
    assert.equal(tracker.observe(available(changes),0),null);assert.equal(tracker.observe(available(changes),2000),null);
  }
  for(const changes of [{file_selected:false},{settings_saved:false},{settings_validated:false}]){
    const tracker=new UiDeliveryTracker({...readyJob,...changes});
    assert.equal(tracker.observe(available(),0),null);assert.equal(tracker.observe(available(),2000),null);
  }
});

test('a suspension needs two new availability reads instead of reusing an old partial pair',()=>{
  const tracker=new UiDeliveryTracker(readyJob);tracker.observe(available(),0);
  assert.equal(tracker.observe(available(),3600000),null);
  assert.equal(tracker.observe(available(),3601500).observations,2);
});

test('textos de progresso com reticências, «Enviando» e «Processing up to HD» são reconhecidos sem falsos positivos',()=>{
  for(const text of ['Uploading... 45%','A carregar... 45%','Enviando 45%','A carregar… 45%']){
    const status=parseStatus(text);
    assert.equal(status.phase,'uploading',text);
    assert.equal(status.percent,45,text);
  }
  for(const text of ['Processing up to HD','Processamento até HD','Processamento até 4K']){
    assert.equal(parseStatus(text).phase,'processing',text);
  }
  // Percentagem de envio ou Cancelar disponível nunca passam a «a processar».
  assert.equal(parseStatus('Uploading... 45% Processing up to HD').phase,'uploading');
  assert.equal(parseStatus('Processamento até HD',true).phase,'uploading');
  assert.equal(parseStatus('Chegámos até ao fim').phase,'unknown');
});
