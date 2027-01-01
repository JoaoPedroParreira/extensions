import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForStage} from '../extension/studio-flow.js';
import {selectVideoFile} from '../extension/studio-file.js';

test('a long suspension between polls does not expire the active-time deadline',async()=>{
  let now=0,checks=0,resumed=0;
  const result=await waitForStage(()=>++checks===3,'Detalhes',{timeout:1000,clock:()=>now,
    pause:async()=>{now+=checks===1?600000:300;},onResume:async()=>resumed++});
  assert.equal(result,true);assert.equal(resumed,1);
});

test('an active-time timeout identifies the exact missing stage',async()=>{
  let now=0;
  await assert.rejects(()=>waitForStage(()=>false,'o título e descrição',{timeout:1000,clock:()=>now,pause:async()=>{now+=300;}}),/título e descrição/);
});

/** Simula o seletor criado pelo clique, sem ficheiros reais nem rede. */
function selection(size=123){
  let observer;const calls=[],reports=[];
  const api={debugger:{onEvent:{addListener:fn=>observer=fn,removeListener:()=>observer=null},async sendCommand(target,command,args){
    calls.push({command,args});
    if(command==='Input.dispatchMouseEvent'&&args.type==='mouseReleased')observer(target,'Page.fileChooserOpened',{backendNodeId:77});
    if(command==='DOM.resolveNode')return {object:{objectId:'input'}};
    if(command==='Runtime.callFunctionOn')return {result:{value:args.functionDeclaration.includes('type:this.type')?{type:'file',accept:'video/*'}:{files:[{name:'test.mp4',size}],connected:true}}};
    return {};
  }}};
  return {api,calls,reports,page:async action=>action==='choose_file'?{x:10,y:10}:{files:[{name:'test.mp4',size}],details_ready:true,filename_matches:true},report:async(kind,payload)=>reports.push({kind,payload})};
}

test('chooses the fresh backend input opened by the observed button and verifies its size',async()=>{
  const fixture=selection();await selectVideoFile(fixture.api,9,{filepath:'C:/test.mp4',filename:'test.mp4',file_size:123},fixture.page,fixture.report);
  const input=fixture.calls.find(call=>call.command==='DOM.setFileInputFiles');assert.equal(input.args.backendNodeId,77);
  assert.ok(fixture.reports.some(report=>report.kind==='file_selected'));
  assert.equal(fixture.calls.at(-2).args.enabled,false);
});

test('a zero-byte or wrong-size selection is rejected without selecting a second time',async()=>{
  const fixture=selection(0);
  await assert.rejects(()=>selectVideoFile(fixture.api,9,{filepath:'C:/test.mp4',filename:'test.mp4',file_size:123},fixture.page,fixture.report),/não conseguiu ler/);
  assert.equal(fixture.calls.filter(call=>call.command==='DOM.setFileInputFiles').length,1);
  assert.ok(!fixture.reports.some(report=>report.kind==='file_selected'));
});
