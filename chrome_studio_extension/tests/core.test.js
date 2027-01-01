import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {isStudio,normalise,durationSeconds,videoIdFromUrl,validateStart,ReceiptTracker,safeMessage,fileMarker,titleHasMarker,savedDetailsWarnings} from '../extension/core.js';
const channel='UC'+'a'.repeat(22), video='abcdefghijk';
const job={channel_id:channel,file_size:100,duration_seconds:3600,privacy:'unlisted',state:'queued',attempt:0};
const digest=value=>Promise.resolve(createHash('sha256').update(value).digest('hex'));

test('only exact Studio origin is accepted',()=>{
  assert.ok(isStudio('https://studio.youtube.com/channel/'+channel));
  for(const url of ['http://studio.youtube.com','https://studio.youtube.com.evil.test','https://user@studio.youtube.com'])assert.equal(isStudio(url),false);
});
test('Portuguese labels and durations stay unambiguous',()=>{
  assert.equal(normalise(' Não   Listado '),'nao listado');assert.equal(durationSeconds('11:59:59'),43199);
  for(const value of ['', '12h', '12:60:00','garbage'])assert.equal(durationSeconds(value),null);
  assert.equal(videoIdFromUrl('https://studio.youtube.com/video/'+video+'/edit'),video);
  assert.equal(videoIdFromUrl('https://evil.test/watch?v='+video),null);
});
test('wrong channel, oversize, existing attempt or active upload blocks a new upload',()=>{
  assert.equal(validateStart(job,{channel_id:channel}),true);
  for(const change of [{duration_seconds:43201},{file_size:0},{max_gb:1e-10},{attempt:1},{state:'review'},{stop_requested:true}])assert.throws(()=>validateStart({...job,...change},{channel_id:channel}));
  assert.throws(()=>validateStart(job,{channel_id:channel,active_upload:true}));assert.throws(()=>validateStart(job,{channel_id:'other'}));
});

/** Cria uma sessão sintética; não é feito qualquer pedido de rede durante os testes. */
async function session(){
  const tracker=new ReceiptTracker(job,digest), url='https://upload.youtube.com/upload?session=private';
  tracker.request({requestId:'init',request:{url:'https://upload.youtube.com/upload',headers:{'X-Goog-Upload-Protocol':'resumable','X-Goog-Upload-Header-Content-Length':'100'}}});
  await tracker.response({requestId:'init',response:{status:200,headers:{'X-Goog-Upload-URL':url}}});
  tracker.request({requestId:'data.1',request:{url,headers:{}}});return tracker;
}
test('final response is tied to the bound session and unique video ID',async()=>{
  const tracker=await session();assert.equal(tracker.receipt(video,channel),null);
  await tracker.response({requestId:'data.1',response:{status:200,headers:{'X-Goog-Upload-Status':'final'}}});
  assert.equal(tracker.receipt(null,channel),null);assert.equal(tracker.receipt(video,'wrong'),null);
  const proof=tracker.receipt(video,channel);assert.equal(proof.confirmed_bytes,100);assert.equal(proof.session_hash.length,64);
  assert.ok(!JSON.stringify(proof).includes('private'));
});
test('ExtraInfo headers arriving after the basic event are not lost',async()=>{
  const tracker=await session();await tracker.response({requestId:'data.1',response:{status:200,headers:{}}});
  assert.equal(tracker.receipt(video,channel),null);
  await tracker.response({requestId:'data.1',statusCode:200,headers:{'x-goog-upload-status':'final'}});
  assert.equal(tracker.receipt(video,channel).confirmed_bytes,100);
});
test('a final response from another request cannot confirm this file',async()=>{
  const tracker=await session();await tracker.response({requestId:'foreign',response:{status:200,headers:{'x-goog-upload-status':'final'}}});
  assert.equal(tracker.receipt(video,channel),null);
});
test('second concurrent upload is rejected',async()=>{
  const tracker=await session();assert.throws(()=>tracker.request({requestId:'other',request:{url:'https://upload.youtube.com/upload',headers:{'x-goog-upload-protocol':'resumable','x-goog-upload-header-content-length':'100'}}}));
});
test('private upload URL and bearer tokens never appear in diagnostics',()=>{
  const text=safeMessage('failed https://upload.test/?secret=token Bearer secret123');assert.ok(!text.includes('secret123'));assert.ok(!text.includes('upload.test'));
});

test('0.11.8: marker, titles without hyphens and saved-details warnings',()=>{
  const saved={title:'Valorant 15-09-2026',description:'Lote',filename:'YouTube 15-09-2026 a 20-09-2026 - caf6f0c2.mp4'};
  assert.equal(fileMarker(saved.filename),'caf6f0c2');assert.equal(fileMarker('sem.mp4'),null);
  assert.ok(titleHasMarker('YouTube 15 09 2026 a 20 09 2026 caf6f0c2','caf6f0c2'));
  assert.deepEqual(savedDetailsWarnings(saved,video,{page_video_id:video,row_title:saved.title}),[]);
  const moved=savedDetailsWarnings(saved,video,{candidates:[{video_id:'zyxwvutsrqp',title:'YouTube 15 09 2026 a 20 09 2026 caf6f0c2'},{video_id:'otherother1',title:'Outro'}]});
  assert.equal(moved.length,1);assert.equal(moved[0].reason,'video_id_mismatch');assert.match(moved[0].message,/zyxwvutsrqp/);assert.doesNotMatch(moved[0].message,/otherother1/);
  const fallback=savedDetailsWarnings(saved,video,{row_title:'YouTube 15 09 2026 a 20 09 2026 caf6f0c2'});
  assert.equal(fallback[0].reason,'details_not_saved');assert.match(fallback[0].message,/título por defeito/);
  assert.match(savedDetailsWarnings(saved,video,{row_title:'Outro título'})[0].message,/diferente do pedido/);
  assert.equal(savedDetailsWarnings(saved,video,{description:''})[0].reason,'details_not_saved');
});
