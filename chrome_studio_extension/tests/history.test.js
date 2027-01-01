import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyLedger,normalizeLedger,recordJobs,importHistory,listEntries,exportLegacy,exportFull,summary} from '../extension/history.js';

const job=(over={})=>({id:'a'.repeat(32),filepath:'C:\\Videos\\A.mp4',filename:'A.mp4',file_size:1024,duration_seconds:60,title:'A',channel_id:'UCmON9e1SyQYxYjF--OvYnBQ',privacy:'unlisted',state:'queued',video_id:null,created_at:'2026-11-16T10:00:00',updated_at:'2026-11-16T10:00:00',...over});

test('regista tarefas, mantém o ID do vídeo e a linha temporal', () => {
  const ledger=emptyLedger();
  assert.equal(recordJobs(ledger,[job()],'t1'),true);
  assert.equal(recordJobs(ledger,[job()],'t2'),false,'sem mudanças não grava');
  recordJobs(ledger,[job({state:'uploading',video_id:'OO9jHwVStMA',updated_at:'2026-11-16T11:00:00'})],'t3');
  recordJobs(ledger,[job({state:'verified',video_id:null,updated_at:'2026-11-16T12:00:00'})],'t4');
  const entry=ledger.entries['a'.repeat(32)];
  assert.equal(entry.video_id,'OO9jHwVStMA','um ID conhecido nunca é apagado');
  assert.equal(entry.verified,true);
  assert.deepEqual(entry.timeline.map(t=>t.state),['queued','uploading','verified']);
  assert.equal(entry.first_seen,'t1');
});

test('ignora tarefas inválidas e nunca apaga entradas antigas', () => {
  const ledger=emptyLedger();recordJobs(ledger,[job()]);
  recordJobs(ledger,[{id:'x'},null,job({id:'b'.repeat(32)})]);
  assert.equal(Object.keys(ledger.entries).length,2);
  recordJobs(ledger,[]);
  assert.equal(Object.keys(ledger.entries).length,2);
});

test('compatível com upload_history.json da app antiga (importar e exportar)', () => {
  const ledger=emptyLedger();
  const legacy=[{file:'C:\\Videos\\Old.mp4',video_id:'abcdefghijk',date:'2026-10-01 10:00:00'},{file:'C:\\x.mp4',video_id:'bad'}];
  assert.equal(importHistory(ledger,legacy),1);
  assert.equal(importHistory(ledger,legacy),0,'não duplica');
  recordJobs(ledger,[job({video_id:'OO9jHwVStMA',state:'verified'})]);
  const out=exportLegacy(ledger);
  assert.deepEqual(out.map(e=>e.video_id).sort(),['OO9jHwVStMA','abcdefghijk']);
  assert.ok(out.every(e=>e.file&&e.date));
  assert.equal(summary(ledger).legacy,1);
});

test('exportação completa reimporta noutra instalação', () => {
  const a=emptyLedger();recordJobs(a,[job({video_id:'OO9jHwVStMA'})]);
  const b=emptyLedger();assert.equal(importHistory(b,JSON.parse(JSON.stringify(exportFull(a)))),1);
  assert.equal(listEntries(b,'oo9j').length,1);
  assert.throws(()=>importHistory(b,{foo:1}));
  assert.deepEqual(normalizeLedger(null),emptyLedger());
});

import {recordMerges,listMerges,mergesWithClip} from '../extension/history.js';
const merge=(over={})=>({id:'c'.repeat(32),sources_key:'d'.repeat(64),title:'YouTube 31-10 a 07-11',output:'C:\\v\\out.mp4',output_exists:true,output_size:5e10,duration:41559,
  sources:[{file:'C:\\v\\10-31-2026-17-00.mp4',name:'10-31-2026-17-00.mp4',size:1,mtime_ns:2,duration:10}],state:'ready',complete:true,video_id:null,...over});

test('merges: completo nunca regride e o ID do vídeo fica guardado', () => {
  const ledger=emptyLedger();
  assert.equal(recordMerges(ledger,[merge({state:'merging',complete:false})],'t1'),true);
  recordMerges(ledger,[merge()],'t2');
  recordMerges(ledger,[merge({state:'uploading',video_id:'OO9jHwVStMA'})],'t3');
  recordMerges(ledger,[merge({state:'cleaned',complete:false,video_id:null,output_exists:false})],'t4');
  const m=ledger.merges['c'.repeat(32)];
  assert.equal(m.complete,true);assert.equal(m.video_id,'OO9jHwVStMA');assert.equal(m.output_exists,false);
  assert.deepEqual(m.timeline.map(t=>t.state),['merging','ready','uploading','cleaned']);
  assert.equal(listMerges(ledger,'10-31-2026').length,1);
  assert.equal(mergesWithClip(ledger,'10-31-2026-17-00.MP4').length,1);
  const s=summary(ledger);assert.equal(s.merges,1);assert.equal(s.merges_sent,1);
});

test('merges viajam na exportação completa', () => {
  const a=emptyLedger();recordMerges(a,[merge()]);
  const b=emptyLedger();assert.equal(importHistory(b,JSON.parse(JSON.stringify(exportFull(a)))),1);
  assert.equal(Object.keys(b.merges).length,1);
  assert.deepEqual(normalizeLedger({entries:{}}).merges,{});
});
