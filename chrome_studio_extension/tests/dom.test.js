import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,mkdir} from 'node:fs/promises';
import {writeFile,mkdtemp,rm} from 'node:fs/promises';
import {resolve} from 'node:path';
import {completeUploadForm,snapshotSummary,VIDEO_INPUT_EXPRESSION} from '../extension/studio-flow.js';
import {selectVideoFile} from '../extension/studio-file.js';

/** Confirma num Chrome descartável que interação real/F5 retiram a autorização de recarga da inspeção. */
test('inspection guard refuses a page used manually and loses its token after navigation',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext();
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<button id="manual">Criar</button>'}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/');
    const load=async()=>{for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});};
    await load();assert.equal((await page.evaluate(()=>VideoStudioContent.armInspection('a'.repeat(32)))).safe,true);
    await page.locator('#manual').click();assert.equal((await page.evaluate(()=>VideoStudioContent.inspectionStatus())).safe,false);
    await page.reload();await load();assert.equal((await page.evaluate(()=>VideoStudioContent.inspectionStatus())).token,null);
    await page.evaluate(()=>{const dialog=document.createElement('ytcp-uploads-dialog');dialog.textContent='Carregar';document.body.append(dialog);});
    await assert.rejects(()=>page.evaluate(()=>VideoStudioContent.armInspection('b'.repeat(32))),/não é segura/);
    await page.evaluate(()=>{const field=document.createElement('textarea');field.id='manual-text';document.querySelector('ytcp-uploads-dialog').append(field);});
    await page.locator('#manual-text').fill('Escolha manual');
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).manual_options_changed,true);
  }finally{await browser.close();}
});

/** Exercita o CDP real e um input criado só depois do clique, sem qualquer upload externo. */
test('real Chrome selects and verifies the local file while another tab keeps focus',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const folder=await mkdtemp(resolve('chrome_studio_extension/tests/chooser-'));
  const filepath=resolve(folder,'test.mp4');await writeFile(filepath,'video');
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext();
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<style>ytcp-uploads-dialog{display:block}</style><ytcp-uploads-dialog><input type="file" id="old-input" hidden><button id="select">Selecionar ficheiros</button></ytcp-uploads-dialog>'}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/');
    await page.evaluate(()=>{document.querySelector('#select').onclick=()=>{const input=document.createElement('input');input.type='file';input.accept='video/*';input.id='fresh-input';input.hidden=true;document.querySelector('ytcp-uploads-dialog').append(input);input.click();};});
    for(const filename of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+filename,import.meta.url),'utf8')});
    // Mantém outra página à frente durante o clique CDP: a seleção não deve roubar o foco.
    const personal=await context.newPage();await personal.goto('https://fixture.local/personal');await personal.bringToFront();
    assert.equal(await personal.evaluate(()=>document.hasFocus()),true);
    const session=await context.newCDPSession(page),listeners=new Set();
    session.on('Page.fileChooserOpened',params=>{for(const fn of listeners)fn({tabId:9},'Page.fileChooserOpened',params);});
    const api={debugger:{onEvent:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)},sendCommand:(_,command,params)=>session.send(command,params)}};
    const reports=[];
    await selectVideoFile(api,9,{filepath,filename:'test.mp4',file_size:5},async(action,data)=>page.evaluate(({action,data})=>action==='choose_file'?VideoStudioContent.chooseFile():VideoStudioContent.selectionProbe(data.job),{action,data}),(kind,payload)=>reports.push({kind,payload}));
    assert.equal(await page.locator('#fresh-input').evaluate(input=>input.files[0].size),5);
    assert.equal(await page.locator('#old-input').evaluate(input=>input.files.length),0);
    assert.ok(reports.some(item=>item.kind==='file_selected'));
    assert.equal(await personal.evaluate(()=>document.hasFocus()),true);
  }finally{await browser.close();await rm(folder,{recursive:true,force:true});}
});

/** Exercita o adaptador num Chrome descartável: todos os endereços recebem HTML local, sem conta nem rede Studio. */
test('Studio adapter handles visible shadow DOM, privacy, ambiguity and publication guards',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH || resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const temporary=resolve('chrome_studio_extension/tests/.browser-profile-temp');await mkdir(temporary,{recursive:true});
  process.env.TEMP=temporary;process.env.TMP=temporary;
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--disable-background-networking']});
  try{
    const context=await browser.newContext();
    const channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog{display:block;padding:20px}button,input,textarea{margin:5px}#title-textarea,#description-textarea{display:block}</style><div data-vs-channel-name>Canal de teste</div><div data-vs-channel-navigation><a href="/channel/${channel}">Canal</a></div><ytcp-uploads-dialog data-vs-upload-dialog><ytcp-button id="ytcp-uploads-dialog-close-button"><button aria-label="Guardar e fechar">X</button></ytcp-button><div id="title-textarea"></div><div id="description-textarea"></div><input type="file"><button role="radio" name="NOT_MFK" onclick="this.setAttribute('aria-checked','true')">Não é para crianças</button><input type="radio" name="UNLISTED"><input type="radio" name="PRIVATE"><input type="radio" name="PUBLIC"><button id="next-button">Seguinte</button><button id="done-button" onclick="window.saved=(window.saved||0)+1">Guardar</button><a href="https://youtu.be/abcdefghijk">Vídeo</a><div data-vs-status>A carregar 0%</div></ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel);
    await page.evaluate(()=>{for(const id of ['title-textarea','description-textarea']){document.getElementById(id).attachShadow({mode:'open'}).innerHTML='<textarea></textarea>';}});
    await page.addScriptTag({content:(await readFile(new URL('../extension/studio-progress.js',import.meta.url),'utf8'))+'\n'+(await readFile(new URL('../extension/studio-content.js',import.meta.url),'utf8'))});
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).channel_id,channel);
    await page.evaluate(()=>VideoStudioContent.fillDetails({title:'Teste & texto',description:'Descrição normal'}));
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).title,'Teste & texto');
    await page.evaluate(()=>VideoStudioContent.setPrivacy('private'));
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).privacy,'private');
    await assert.rejects(()=>page.evaluate(()=>VideoStudioContent.save({allow_publish:false,privacy:'private'})),/autorizado/);
    await page.evaluate(()=>VideoStudioContent.save({allow_publish:true,privacy:'private',title:'Teste & texto'}));assert.equal(await page.evaluate(()=>window.saved),1);
    await page.evaluate(()=>{document.querySelector('[data-vs-status]').textContent='Carregamento concluído 100%';});
    const done=await page.evaluate(()=>VideoStudioContent.snapshot());assert.equal(done.upload_complete,true);assert.equal(done.processing_complete,false);
    // O seletor usado em produção atravessa o shadow root do próprio diálogo e recusa ambiguidades.
    await page.evaluate(()=>{const wrapper=document.createElement('section');document.body.append(wrapper);wrapper.attachShadow({mode:'open'}).append(document.querySelector('ytcp-uploads-dialog'));});
    const input=await page.evaluateHandle(VIDEO_INPUT_EXPRESSION);
    assert.equal(await input.evaluate(element=>element?.type),'file');await input.dispose();
    await page.evaluate(()=>{const dialog=VideoStudioContent.query('ytcp-uploads-dialog')[0];const input=document.createElement('input');input.type='file';dialog.append(input);});
    assert.equal(await page.evaluate(VIDEO_INPUT_EXPRESSION),null);
    await page.evaluate(()=>{const dialog=VideoStudioContent.query('ytcp-uploads-dialog')[0];document.body.append(dialog);dialog.querySelector('input[type=file]:last-child').remove();});
    await page.evaluate(()=>{const link=document.createElement('a');link.href='/channel/UC'+'b'.repeat(22);link.textContent='Outro';document.querySelector('[data-vs-channel-navigation]').append(link);});
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).ambiguous_channel,true);
    await page.evaluate(()=>{document.querySelector('input[type=file]').setAttribute('data-selected','yes');const second=document.createElement('ytcp-uploads-dialog');second.textContent='Outro upload';document.body.append(second);});
    await assert.rejects(()=>page.evaluate(()=>VideoStudioContent.openUpload()),/candidatos/);
    await page.screenshot({path:resolve('chrome_studio_extension/tests/fixture.png')});
  }finally{await browser.close();}
});

/** 0.11.3: um passo automático nunca segue uma ligação (a página do envio mudaria a meio e o Chrome largava-a). */
test('automatic steps refuse to click a link that would leave the upload page',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH || resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext();
    const channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog,ytcp-video-metadata-playlists{display:block}</style><div data-vs-channel-navigation><a href="/channel/${channel}">Canal</a></div><ytcp-uploads-dialog data-vs-upload-dialog><textarea id="title-textarea"></textarea><textarea id="description-textarea"></textarea><ytcp-video-metadata-playlists><a role="button" href="https://www.youtube.com/view_all_playlists">Saber mais</a><ytcp-text-dropdown-trigger onclick="window.trigger=(window.trigger||0)+1">Selecionar</ytcp-text-dropdown-trigger></ytcp-video-metadata-playlists><a href="https://www.youtube.com/" id="wrapper"><button id="next-button">Seguinte</button></a><button id="back-button" onclick="window.back=(window.back||0)+1">Anterior</button></ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel);
    await page.addScriptTag({content:(await readFile(new URL('../extension/studio-progress.js',import.meta.url),'utf8'))+'\n'+(await readFile(new URL('../extension/studio-content.js',import.meta.url),'utf8'))});
    await assert.rejects(()=>page.evaluate(()=>VideoStudioContent.nextStep()),/Recusei clicar: o alvo é uma ligação/);
    assert.equal(new URL(page.url()).hostname,'studio.youtube.com');
    // A ligação "Saber mais" das playlists nunca é escolhida como seletor; o menu verdadeiro é.
    assert.equal((await page.evaluate(()=>VideoStudioContent.choosePlaylist({id:'j',playlist:'Jogo'}))).opening,true);
    assert.equal(await page.evaluate(()=>window.trigger),1);
    await page.evaluate(()=>VideoStudioContent.previousStep());assert.equal(await page.evaluate(()=>window.back),1);
    assert.equal(new URL(page.url()).hostname,'studio.youtube.com');
  }finally{await browser.close();}
});

/** 0.11.4: a leitura da página diz que outras extensões lá estão, se o Tradutor a traduziu, e reconhece a página "Ups" de outro canal. */
test('snapshot names other extensions, the translator and a no-permission page of another channel',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH || resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext();
    const own='UC'+'d'.repeat(22),other='UC'+'m'.repeat(22);
    const pages={
      [`/channel/${own}/videos/upload`]:`<!doctype html><html class="translated-ltr"><meta charset="utf-8"><title>Conteúdo do canal - YouTube Studio</title><ytcp-navigation-drawer style="display:block"><a href="/channel/${own}">Canal</a></ytcp-navigation-drawer><div id="host"></div><iframe src="chrome-extension://hdokiejnpimakedhajhdlcegeplioahd/overlay.html"></iframe><script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<protonpass-root></protonpass-root>';</script>`,
      [`/channel/${other}/videos/upload`]:`<!doctype html><meta charset="utf-8"><title>Ups!</title><h1>Ups, não tem autorização para ver esta página.</h1>`};
    await context.route('**/*',route=>{const path=new URL(route.request().url()).pathname;return route.fulfill({status:200,contentType:'text/html',body:pages[path]||'<!doctype html><title>x</title>'});});
    const script=(await readFile(new URL('../extension/studio-progress.js',import.meta.url),'utf8'))+'\n'+(await readFile(new URL('../extension/studio-content.js',import.meta.url),'utf8'));
    const page=await context.newPage();
    await page.goto(`https://studio.youtube.com/channel/${own}/videos/upload`);await page.addScriptTag({content:script});
    const mine=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.deepEqual(mine.other_extensions,['LastPass (janela embutida)','Proton Pass']);
    assert.equal(mine.translated,true);assert.equal(mine.no_permission,false);
    assert.equal(mine.channel_id,own);assert.equal(mine.account_channel_id,own);
    await page.goto(`https://studio.youtube.com/channel/${other}/videos/upload`);await page.addScriptTag({content:script});
    const forbidden=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(forbidden.no_permission,true);assert.equal(forbidden.channel_id,null);
    assert.equal(forbidden.account_channel_id,null);assert.equal(forbidden.url_channel_id,other);
  }finally{await browser.close();}
});

/** Verifica o painel real com respostas locais da ponte, incluindo textos potencialmente confundidos com HTML. */
test('extension dashboard renders queue and review states without HTML injection',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH || resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1000,height:900}});
    const folder=resolve('chrome_studio_extension/extension');
    await context.route('**/*',async route=>{
      const name=new URL(route.request().url()).pathname.slice(1);
      if(!/^(dashboard\.html|panel\.(css|js)|core\.js|icons\/48\.png)$/.test(name)){await route.abort();return;}
      const body=await readFile(resolve(folder,name));
      await route.fulfill({status:200,body,contentType:name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.png')?'image/png':'text/html'});
    });
    await context.addInitScript(()=>{
      const channel='UC'+'a'.repeat(22);
      globalThis.chrome={runtime:{async sendMessage(message){return {ok:true,result:{connected:true,version:'0.1.0',info:{data_dir:'Dados locais · Video Studio'},tabs:[{id:1,title:'YouTube Studio · Canal de teste'}],events:[{at:'2026-10-28T21:00:00Z',kind:'upload_received',data:{message:'Resposta final guardada; processamento pendente.'}}],jobs:[
        {id:'a'.repeat(32),title:'Lote de gravações · 12–15 setembro',file_size:45*1024**3,duration_seconds:42000,privacy:'unlisted',channel_id:channel,state:'received',video_id:'abcdefghijk',has_receipt:true,auto_start:true},
        {id:'b'.repeat(32),title:'Lote seguinte · à espera de espaço',file_size:38*1024**3,duration_seconds:31000,privacy:'private',channel_id:channel,state:'queued',attempt:0,auto_start:true},
        {id:'c'.repeat(32),title:'<img src=x onerror="window.injection=true">',file_size:3*1024**3,duration_seconds:3600,privacy:'unlisted',channel_id:channel,state:'review',attempt:1}
      ]}};},openOptionsPage(){}}};
    });
    const page=await context.newPage();await page.goto('https://fixture.local/dashboard.html');
    await page.getByText('Entrega confirmada',{exact:true}).waitFor();
    assert.equal(await page.locator('.job').count(),3);
    assert.equal(await page.evaluate(()=>!!window.injection),false);
    assert.equal(await page.locator('.job img').count(),0);
    await page.screenshot({path:resolve('chrome_studio_extension/tests/panel.png'),fullPage:true});
  }finally{await browser.close();}
});

/** Reproduz Criar → Carregar → escolher ficheiro → três Seguintes → Não listado → Guardar, sem rede real. */
test('Create ignores stale hidden upload items and recognises a visible ARIA item inside a display-contents menu',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext();
    const html='<style>ytcp-uploads-dialog{display:block}</style><button id="create-icon" aria-label="Criar">Criar</button><ytcp-text-menu hidden><button id="stale">Carregar vídeos</button></ytcp-text-menu><div id="portal"></div>';
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/');
    await page.evaluate(()=>{
      window.wrong=0;window.opened=0;
      document.querySelector('#stale').onclick=()=>window.wrong++;
      document.querySelector('#create-icon').onclick=()=>{
        document.querySelector('#portal').innerHTML='<ytcp-text-menu style="display:contents"><div role="listbox"><a role="menuitem" id="real-upload" href="#">Carregar vídeos</a></div></ytcp-text-menu>';
        document.querySelector('#real-upload').onclick=event=>{event.preventDefault();window.opened++;document.querySelector('#portal').innerHTML='<ytcp-uploads-dialog><button>Selecionar ficheiros</button></ytcp-uploads-dialog>';};
      };
    });
    for(const name of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+name,import.meta.url),'utf8')});
    await page.evaluate(()=>VideoStudioContent.prepareEntry());
    await page.evaluate(()=>VideoStudioContent.openUpload());
    await page.evaluate(()=>VideoStudioContent.openUpload());
    assert.equal(await page.evaluate(()=>window.wrong),0);
    assert.equal(await page.evaluate(()=>window.opened),1);
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).upload_dialog,true);
  }finally{await browser.close();}
});

/** Reproduz Criar → Carregar → escolher ficheiro → três Seguintes → Não listado → Guardar, sem rede real. */
test('complete screenshot workflow uses the menu and saves automatically during the upload',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH || resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1100,height:900}}),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog{display:block;padding:20px}button{margin:5px}textarea{display:block;width:400px;height:50px}</style><div data-vs-channel-name>Parreira de teste</div><button id="create-icon" aria-label="Criar">Criar</button><button id="dashboard-upload">Carregar vídeos</button><ytcp-text-menu hidden><button id="menu-upload">Carregar vídeos</button></ytcp-text-menu><main id="upload-root"></main>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel);
    await page.evaluate(()=>{
      window.actions=[];window.step=0;
      document.getElementById('create-icon').onclick=()=>{window.actions.push('create');document.querySelector('ytcp-text-menu').hidden=false;};
      document.getElementById('dashboard-upload').onclick=()=>window.actions.push('wrong-dashboard');
      document.getElementById('menu-upload').onclick=()=>{
        window.actions.push('menu-upload');document.querySelector('ytcp-text-menu').hidden=true;
        document.getElementById('upload-root').innerHTML='<ytcp-uploads-dialog><input type="file" accept="video/*"><div id="wizard"></div></ytcp-uploads-dialog>';
        document.querySelector('input[type=file]').onchange=()=>{
          window.actions.push('file-selected');
          document.getElementById('wizard').innerHTML='<h2 id="heading">Detalhes</h2><section id="details"><textarea id="title-textarea"></textarea><textarea id="description-textarea"></textarea><button role="radio" name="NOT_MFK" aria-checked="false">Não, não é criado para crianças</button></section><section id="visibility" hidden><button role="radio" name="PRIVATE" aria-checked="true">Privado</button><button role="radio" name="UNLISTED" aria-checked="false">Não listado</button><button role="radio" name="PUBLIC" aria-checked="false">Público</button></section><a href="https://youtu.be/abcdefghijk">Link do vídeo</a><div data-vs-status>A carregar 1%… Faltam 27 minutos</div><button id="next-button">Seguinte</button><button id="done-button" hidden>Guardar</button>';
          document.querySelector('[name=NOT_MFK]').onclick=event=>event.currentTarget.setAttribute('aria-checked','true');
          for(const button of document.querySelectorAll('#visibility [role=radio]'))button.onclick=()=>{for(const item of document.querySelectorAll('#visibility [role=radio]'))item.setAttribute('aria-checked',String(item===button));};
          document.getElementById('next-button').onclick=()=>{
            window.step++;window.actions.push('next-'+window.step);document.getElementById('heading').textContent=['Detalhes','Elementos do vídeo','Verificações','Visibilidade'][window.step];
            document.getElementById('details').hidden=window.step!==0;
            document.getElementById('visibility').hidden=window.step!==3;
            document.getElementById('next-button').hidden=window.step===3;
            document.getElementById('done-button').hidden=window.step!==3;
          };
          document.getElementById('done-button').onclick=()=>{
            window.actions.push('save');document.querySelector('ytcp-uploads-dialog').remove();
            document.getElementById('upload-root').innerHTML='<div role="dialog" data-vs-saved-notice><h2>Vídeo a carregar</h2><p>O seu vídeo estará não listado quando o carregamento e o processamento terminarem.</p><p>YouTube 15-09-2026 a 20-09-2026</p><div data-vs-status>A carregar 1% ... Falta(m) 27 minutos</div><button id="close-notice">Fechar</button></div><div data-vs-video-row><a id="video-title" href="/video/abcdefghijk/edit">YouTube 15-09-2026 a 20-09-2026</a><span data-vs-status>A carregar 1%</span><button id="cancel-upload">Cancelar carregamento</button><span data-vs-privacy>Pendente</span></div>';
            document.getElementById('close-notice').onclick=()=>{window.actions.push('close-notice');document.querySelector('[data-vs-saved-notice]').remove();};
          };
        };
      };
    });
    await page.addScriptTag({content:(await readFile(new URL('../extension/studio-progress.js',import.meta.url),'utf8'))+'\n'+(await readFile(new URL('../extension/studio-content.js',import.meta.url),'utf8'))});
    const invoke=(method,args)=>page.evaluate(({method,args})=>VideoStudioContent[method](...(args||[])),{method,args});
    await invoke('prepareEntry');await invoke('openUpload');await invoke('openUpload');
    await page.locator('input[type=file]').setInputFiles({name:'merge.mp4',mimeType:'video/mp4',buffer:Buffer.from('local fixture, no upload')});
    const methods={snapshot:'snapshot',fill_details:'fillDetails',has_visibility:'hasVisibility',next_step:'nextStep',set_privacy:'setPrivacy',save:'save',confirm_saved:'confirmSaved',close_notice:'closeNotice'};
    const call=async(action,data)=>{
      if(action==='has_visibility')return {visible:await invoke('hasVisibility')};
      return invoke(methods[action],data?.job?[data.job]:data?.privacy?[data.privacy]:[]);
    };
    const job={title:'YouTube 15-09-2026 a 20-09-2026',description:'Definições da app',privacy:'unlisted',allow_publish:true,channel_id:channel};
    const result=await completeUploadForm(call,job);
    assert.equal(result.saved,true);
    assert.deepEqual(await page.evaluate(()=>window.actions),['create','menu-upload','file-selected','next-1','next-2','next-3','save','close-notice']);
    const snapshot=await invoke('snapshot',[{video_id:'abcdefghijk'}]);assert.equal(snapshot.percent,1);assert.equal(snapshot.processing_complete,false);
    assert.equal(snapshot.row_matched,true);assert.equal(await page.locator('[data-vs-saved-notice]').count(),0);
    // Outro vídeo na tabela não fornece percentagem, ID ou prova ao lote acompanhado.
    await page.evaluate(()=>{const other=document.createElement('div');other.setAttribute('data-vs-video-row','');other.innerHTML='<a id="video-title" href="/video/zyxwvutsrqp/edit">Outro</a><span data-vs-status>A carregar 55%</span><button>Cancelar carregamento</button>';document.body.prepend(other);});
    assert.equal((await invoke('snapshot',[{video_id:'abcdefghijk'}])).percent,1);
    await page.evaluate(()=>document.querySelector('[href="/video/abcdefghijk/edit"]').closest('[data-vs-video-row]').querySelector('[data-vs-status]').textContent='A carregar 100%');
    const hundred=await invoke('snapshot',[{video_id:'abcdefghijk'}]);assert.equal(hundred.cancel_available,true);assert.equal(hundred.upload_complete,false);
    await page.evaluate(()=>{const row=document.querySelector('[href="/video/abcdefghijk/edit"]').closest('[data-vs-video-row]');row.querySelector('[data-vs-status]').textContent='O processamento começará em breve.';row.querySelector('button').remove();});
    const pending=await invoke('snapshot',[{video_id:'abcdefghijk'}]);assert.equal(pending.phase,'processing_queued');assert.equal(pending.percent,null);assert.equal(pending.upload_complete,true);
    const missing=await invoke('snapshot',[{video_id:'notfoundID1'}]);assert.equal(missing.matched,false);assert.equal(missing.percent,null);
  }finally{await browser.close();}
});

/** 0.11.5: a guarda retira janelas embutidas de outras extensões (também em shadow roots e as que aparecem depois). */
test('foreign extension frames are removed while the guard is on, including shadow roots and late insertions',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext();
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<div id="host"></div><iframe id="lp" src="chrome-extension://hdokiejnpimakedhajhdlcegeplioahd/frame.html"></iframe><iframe id="own" src="https://studio.youtube.com/x"></iframe>'}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/');
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    await page.evaluate(()=>{const root=document.querySelector('#host').attachShadow({mode:'open'});
      root.innerHTML='<iframe src="chrome-extension://ghmbeldphafepmbegfdlkpapadhbakde/menu.html"></iframe>';});
    const on=await page.evaluate(()=>VideoStudioContent.guardForeignFrames(true));
    assert.deepEqual(on.removed.sort(),['LastPass','Proton Pass']);
    assert.equal(await page.evaluate(()=>!!document.querySelector('#lp')||!!document.querySelector('#host').shadowRoot.querySelector('iframe')),false);
    assert.equal(await page.evaluate(()=>!!document.querySelector('#own')),true);
    // Inserida depois (e uma que muda o src): retiradas pelo MutationObserver sem nova chamada.
    await page.evaluate(()=>{const late=document.createElement('iframe');late.id='late';late.src='chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/x.html';document.body.append(late);
      document.querySelector('#own').src='chrome-extension://nngceckbapebfimnlniiiahkandclblb/y.html';});
    await page.waitForFunction(()=>!document.querySelector('#late')&&!document.querySelector('#own'));
    const off=await page.evaluate(()=>VideoStudioContent.guardForeignFrames(false));
    assert.deepEqual(off.removed.sort(),['1Password','Bitwarden','LastPass','Proton Pass']);
    await page.evaluate(()=>{const after=document.createElement('iframe');after.id='after';after.src='chrome-extension://hdokiejnpimakedhajhdlcegeplioahd/z.html';document.body.append(after);});
    await new Promise(done=>setTimeout(done,700));
    assert.equal(await page.evaluate(()=>!!document.querySelector('#after')),true,'com a guarda desligada nada é retirado');
  }finally{await browser.close();}
});

/** 0.11.6: se a extensão parar a meio (worker morto), a guarda desliga-se sozinha ao fim de 3 min; um adaptador mais novo substitui o antigo. */
test('the foreign-frame guard switches itself off after 3 minutes and a newer adapter replaces an older one',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext();
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<div id="x"></div>'}));
    const page=await context.newPage();await page.clock.install();await page.goto('https://studio.youtube.com/');
    // Um adaptador "antigo" (sem contentVersion) já presente na página não impede a versão nova de entrar.
    await page.evaluate(()=>{globalThis.VideoStudioContent={old:true};});
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    assert.equal(await page.evaluate(()=>VideoStudioContent.contentVersion>=2&&!VideoStudioContent.old),true);
    await page.evaluate(()=>VideoStudioContent.guardForeignFrames(true));
    const insert=id=>page.evaluate(id=>{const frame=document.createElement('iframe');frame.id=id;frame.src='chrome-extension://hdokiejnpimakedhajhdlcegeplioahd/a.html';document.body.append(frame);},id);
    await insert('during');await page.clock.runFor(1000);
    assert.equal(await page.evaluate(()=>!!document.querySelector('#during')),false,'com a guarda ligada é retirada');
    await page.clock.runFor(180000);
    await insert('later');await page.clock.runFor(1000);
    assert.equal(await page.evaluate(()=>!!document.querySelector('#later')),true,'passados 3 min a guarda já se desligou');
  }finally{await browser.close();}
});

/** Página /video/ID/edit de página única como na captura ao vivo: gaveta recolhida (link invisível),
    audiência só em texto-resumo, descrição com placeholder, playlist fora do host habitual com caixa
    nativa, visibilidade em dropdown de botão, Guardar desativado. */
test('DOM single-page edit: detection, summary audience, placeholder, dropdown visibility, playlist picker, reread proof',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const title='League of Legends 31-10-2026 a 07-11-2026 - f1ebc6b4';
    const html=`<!doctype html><meta charset="utf-8"><style>
      ytcp-playlist-dialog{display:none} ytcp-playlist-dialog.open{display:block}
      textarea{display:block;width:400px} button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <div id="aud-summary"><span>Não criado para crianças</span><span>Definido por si</span></div>
      <textarea id="title-textarea">${title}</textarea>
      <div id="description-textarea" contenteditable="true" aria-placeholder="Fale do seu vídeo...">Fale do seu vídeo...</div>
      <div id="pl-wrap"><span>Playlists</span><button id="pl-trigger">Selecionar</button></div>
      <ytcp-playlist-dialog id="pl-picker"><label>League of Legends <input type="checkbox" id="pl-box"></label><button id="pl-done">Concluído</button></ytcp-playlist-dialog>
      <button id="vis-trigger" aria-haspopup="listbox">Não listado</button>
      <div id="vis-menu" role="listbox" hidden>
        <button role="option" id="vis-private">Privado</button><button role="option">Não listado</button><button role="option">Público</button>
      </div>
      <button id="done-button" disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    await page.evaluate(()=>{
      document.getElementById('pl-trigger').onclick=()=>document.getElementById('pl-picker').classList.add('open');
      document.getElementById('pl-done').onclick=()=>{document.getElementById('pl-picker').classList.remove('open');document.getElementById('pl-trigger').textContent='League of Legends';};
      document.getElementById('vis-trigger').onclick=()=>{const m=document.getElementById('vis-menu');m.hidden=!m.hidden;};
      document.getElementById('vis-private').onclick=()=>{document.getElementById('vis-trigger').textContent='Privado';document.getElementById('vis-menu').hidden=true;};
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const ev=fn=>page.evaluate(fn);
    let state=await ev(()=>VideoStudioContent.snapshot());
    assert.equal(state.channel_id,channel,'canal pelo link invisível da gaveta recolhida');
    assert.equal(state.edit_form,true);assert.equal(state.single_page_edit,true,'página única detetada sem depender do dropdown');
    assert.equal(state.privacy,'unlisted');assert.equal(state.privacy_dropdown_present,true);
    assert.equal(state.description,'','o placeholder não é conteúdo');
    assert.equal(state.audience_not_for_kids,true,'audiência lida do resumo em texto');
    assert.equal(state.audience_summary_present,true);
    assert.equal(state.playlist_selection_text,'Selecionar');
    assert.equal(state.save_present,true);assert.equal(state.save_enabled,false);
    const filled=await ev(()=>VideoStudioContent.fillDetails({title:'League of Legends 31-10-2026 a 07-11-2026 - f1ebc6b4',description:'Descrição do lote'}));
    assert.equal(filled.audience_selected,true,'sem rádio: audiência verificada pelo resumo');
    state=await ev(()=>VideoStudioContent.snapshot());assert.equal(state.description,'Descrição do lote');
    let step=null;
    for(let i=0;i<6&&!(step&&step.done);i++)step=await ev(()=>VideoStudioContent.choosePlaylist({id:'job-dom',playlist:'League of Legends'}));
    assert.equal(step.done,true);assert.equal(step.chosen,true);assert.equal(step.confirmed,true);
    assert.equal(await ev(()=>document.getElementById('pl-box').checked),true,'a caixa nativa ficou assinalada');
    state=await ev(()=>VideoStudioContent.snapshot());assert.equal(state.playlist_selection_text,'League of Legends');
    const proof=await page.evaluate(ch=>VideoStudioContent.confirmSaved({video_id:'abcdefghijk',channel_id:ch,title:'League of Legends 31-10-2026 a 07-11-2026 - f1ebc6b4',description:'Descrição do lote',privacy:'unlisted',playlist:'League of Legends'},{allowReread:true}),channel);
    assert.equal(proof.confirmed,true);assert.equal(proof.already_saved,true);assert.equal(proof.evidence,'edit_page_reread');
    assert.equal((await ev(()=>VideoStudioContent.setPrivacy('unlisted'))).already,true,'já «Não listado»: não tocou no dropdown');
    await ev(()=>VideoStudioContent.setPrivacy('private'));
    assert.equal(await ev(()=>document.getElementById('vis-menu').hidden),false,'a primeira chamada abriu a lista');
    await ev(()=>VideoStudioContent.setPrivacy('private'));
    state=await ev(()=>VideoStudioContent.snapshot());assert.equal(state.privacy,'private','opção da lista relida no gatilho');
  }finally{await browser.close();}
});

/** Forense 14/12 (dd39916c): lista aberta SEM a opção pretendida clicável — setPrivacy nunca volta
    a clicar o gatilho (fecharia a lista em toggle, ~200× em 60 s); fica à espera com
    dropdown_open e a opção, quando renderiza, é escolhida na chamada seguinte. */
test('DOM visibility dropdown: open menu without target option is never toggled closed',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext();
    const html=`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}button{margin:4px}</style>
      <textarea id="title-textarea">Titulo</textarea><textarea id="description-textarea"></textarea>
      <button id="vis-trigger" aria-haspopup="listbox">Público</button>
      <div id="vis-menu" role="listbox" hidden>
        <button role="option">Privado</button><button role="option">Público</button>
      </div>
      <button id="done-button" disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    await page.evaluate(()=>{
      document.getElementById('vis-trigger').onclick=()=>{const m=document.getElementById('vis-menu');m.hidden=!m.hidden;};
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const ev=fn=>page.evaluate(fn);
    const first=await ev(()=>VideoStudioContent.setPrivacy('unlisted'));
    assert.equal(first.dropdown_opening,true,'primeira chamada só abre a lista');
    assert.equal(await ev(()=>document.getElementById('vis-menu').hidden),false,'lista aberta');
    const second=await ev(()=>VideoStudioContent.setPrivacy('unlisted'));
    assert.equal(second.dropdown_open,true,'lista já aberta sem a opção: espera, não fecha');
    assert.equal(second.menu_option_waiting,true,'resultado diz que está à espera da opção');
    assert.equal(await ev(()=>document.getElementById('vis-menu').hidden),false,'gatilho não foi clicado outra vez (sem toggle)');
    await ev(()=>{
      const option=document.createElement('button');option.setAttribute('role','option');option.textContent='Não listado';
      option.onclick=()=>{document.getElementById('vis-trigger').textContent='Não listado';document.getElementById('vis-menu').hidden=true;};
      document.getElementById('vis-menu').prepend(option);
    });
    const third=await ev(()=>VideoStudioContent.setPrivacy('unlisted'));
    assert.equal(third.via,'dropdown_option','opção renderizada é escolhida na chamada seguinte');
    assert.equal((await ev(()=>VideoStudioContent.snapshot())).privacy,'unlisted','valor relido no gatilho');
  }finally{await browser.close();}
});

/** Releitura cega (14/12: privacy=null com dropdown presente): (a) botão simples sem aria-haspopup
    com rádios escondidos na página passa a ler o rótulo; (b) rótulo só numa sombra descendente do
    gatilho é encontrado pelos descendentes visíveis. Um valor errado nunca é inventado: os três
    rótulos juntos continuam a dar null. */
test('DOM visibility readback: plain button trigger and nested-shadow label are read on the edit page',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext();
    const load=async(html,setup)=>{
      await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
      const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
      if(setup)await page.evaluate(setup);
      for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
      return page;
    };
    // (a) Botão simples (sem aria-haspopup) + rádios de privacidade escondidos e não assinalados.
    const pageA=await load(`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}button{margin:4px}</style>
      <textarea id="title-textarea">Titulo</textarea><textarea id="description-textarea"></textarea>
      <input type="radio" name="UNLISTED" style="display:none"><input type="radio" name="PRIVATE" style="display:none"><input type="radio" name="PUBLIC" style="display:none">
      <button id="vis-trigger">Público</button>
      <button id="done-button" disabled>Guardar</button>`);
    const stateA=await pageA.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(stateA.privacy_dropdown_present,true,'(a) dropdown presente');
    assert.equal(stateA.privacy,'public','(a) rótulo do botão simples relido mesmo com rádios escondidos por perto');
    assert.equal(stateA.privacy_trigger_text,'button:Público','(a) retrato do gatilho no snapshot');
    // (b) Rótulo só na sombra de um descendente do gatilho combobox dentro do anfitrião de visibilidade.
    const pageB=await load(`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}</style>
      <textarea id="title-textarea">Titulo</textarea><textarea id="description-textarea"></textarea>
      <ytcp-video-visibility-select><span id="trig" role="combobox" style="display:block;width:200px;height:30px"></span></ytcp-video-visibility-select>
      <button id="done-button" disabled>Guardar</button>`,()=>{
      const inner=document.createElement('x-inner');inner.attachShadow({mode:'open'}).innerHTML='<span>Não listado</span>';
      document.getElementById('trig').attachShadow({mode:'open'}).append(inner);
    });
    const stateB=await pageB.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(stateB.privacy,'unlisted','(b) rótulo em sombra descendente relido pelos descendentes visíveis');
  }finally{await browser.close();}
});

/** Host zombi (diálogo fechado mas host visível) não conta como aberto; caixa Polymer sem aria-checked
    no anfitrião é encontrada pelo estado composto e o fecho Concluído (anfitrião+botão interior) fecha. */
test('DOM picker: zombie host ignored, host checkbox without aria-checked selected and closed',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>
      ytcp-playlist-dialog{display:block} tp-yt-paper-dialog{display:block}
      #zombie tp-yt-paper-dialog{display:none}
      #real{visibility:hidden} #real.open{visibility:visible}
      textarea{display:block;width:400px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <textarea id="title-textarea">Titulo</textarea><textarea id="description-textarea"></textarea>
      <div id="pl-wrap"><span>Playlists</span><button id="pl-trigger">Selecionar</button></div>
      <ytcp-playlist-dialog id="zombie"><tp-yt-paper-dialog><span>residuo</span></tp-yt-paper-dialog></ytcp-playlist-dialog>
      <ytcp-playlist-dialog id="real"><tp-yt-paper-dialog>
        <ytcp-ve><span>League of Legends</span><tp-yt-paper-checkbox id="pl-box"><input type="checkbox" id="pl-input"></tp-yt-paper-checkbox></ytcp-ve>
        <ytcp-ve><span>Outra</span><tp-yt-paper-checkbox><input type="checkbox"></tp-yt-paper-checkbox></ytcp-ve>
        <ytcp-button id="cancel-button"><button id="cancel-inner">Cancelar</button></ytcp-button>
        <ytcp-button id="done-button"></ytcp-button>
      </tp-yt-paper-dialog></ytcp-playlist-dialog>
      <button id="vis-trigger" aria-haspopup="listbox">Não listado</button>
      <button disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    await page.evaluate(()=>{
      const real=document.getElementById('real'),trigger=document.getElementById('pl-trigger'),doneHost=document.getElementById('done-button');
      doneHost.attachShadow({mode:'open'}).innerHTML='<button id="done-inner">Concluído</button>';
      doneHost.shadowRoot.querySelector('button').onclick=()=>{real.classList.remove('open');trigger.textContent='League of Legends';};
      doneHost.onclick=()=>doneHost.shadowRoot.querySelector('button').click();
      document.getElementById('cancel-inner').onclick=()=>real.classList.remove('open');
      trigger.onclick=()=>real.classList.add('open');
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const ev=fn=>page.evaluate(fn);
    let state=await ev(()=>VideoStudioContent.snapshot());
    assert.equal(state.playlist_picker_open,false,'host zombi com diálogo fechado não conta como aberto');
    let step=null;
    for(let i=0;i<6&&!(step&&step.done);i++)step=await ev(()=>VideoStudioContent.choosePlaylist({id:'job-picker',playlist:'League of Legends'}));
    assert.equal(step.done,true);assert.equal(step.chosen,true);assert.equal(step.confirmed,true);
    assert.equal(await ev(()=>document.getElementById('pl-input').checked),true,'caixa do anfitrião sem aria-checked ficou assinalada');
    state=await ev(()=>VideoStudioContent.snapshot());
    assert.equal(state.playlist_picker_open,false);
    assert.equal(state.playlist_selection_text,'League of Legends');
  }finally{await browser.close();}
});

/** Conteúdo: a pesquisa é DESCOBERTA entre os campos visíveis (sem seletor presumido), escreve o termo
    e as linhas filtradas são a prova; openDraft só clica «Editar rascunho» da linha do ID pedido. */
test('DOM content search: input discovery filters rows by marker and openDraft clicks only the proven row',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const row=(id,title)=>`<ytcp-video-row><a id="video-title" href="/video/${id}/edit">${title}</a><span data-vs-status>Carregado</span><button class="edit-draft" onclick="window.draftClicks=(window.draftClicks||0)+1">Editar rascunho</button></ytcp-video-row>`;
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-video-row{display:block}input{display:block}</style>
      <input id="content-search" type="text" placeholder="Pesquise no canal">
      ${row('abcdefghijk','League of Legends 31-10-2026 a 07-11-2026 - f1ebc6b4')}
      ${row('zyxwvutsrqp','Outro vídeo qualquer')}`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto(`https://studio.youtube.com/channel/${channel}/videos/upload`);
    await page.evaluate(()=>{
      document.getElementById('content-search').addEventListener('input',event=>{
        const term=event.target.value.toLowerCase();
        for(const rowEl of document.querySelectorAll('ytcp-video-row'))rowEl.style.display=rowEl.textContent.toLowerCase().includes(term)?'':'none';
      });
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    let state=await page.evaluate(()=>VideoStudioContent.snapshot());assert.equal(state.candidates.length,2);
    const found=await page.evaluate(()=>VideoStudioContent.searchContent({marker:'f1ebc6b4'}));
    assert.equal(found.searched,true);assert.match(found.debug.join(' '),/Pesquise no canal/);
    state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.candidates.length,1);assert.equal(state.candidates[0].video_id,'abcdefghijk');
    const opened=await page.evaluate(()=>VideoStudioContent.openDraft('abcdefghijk'));
    assert.equal(opened.opened,true);assert.equal(await page.evaluate(()=>window.draftClicks),1);
    assert.equal((await page.evaluate(()=>VideoStudioContent.openDraft('zyxwvutsrqp'))).opened,false,'linha filtrada fora não é clicada');
  }finally{await browser.close();}
});

/** Página de edição realista: título/descrição são contenteditable Polymer em shadow root cujo
    modelo só aceita eventos trusted (blur repõe o modelo); texto direto + evento sintético perde.
    A escada tem de usar execCommand (e o CDP como degrau final), e placeholders não são conteúdo. */
test('DOM edit page Polymer contenteditable: placeholders vazios, execCommand confirma no modelo, CDP reinsere, sem parecer edição manual',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const job={title:'League of Legends 31-10-2026 a 07-11-2026 - f1ebc6b4',description:'Descrição do lote'};
    const html=`<!doctype html><meta charset="utf-8"><style>#title-textarea,#description-textarea{display:block;width:400px;min-height:40px}button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <div id="aud-summary"><span>Não criado para crianças</span><span>Definido por si</span></div>
      <div id="title-textarea"></div><div id="description-textarea"></div>
      <button id="done-button" disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    await page.evaluate(()=>{
      const placeholders={'title-textarea':'Adicione um título que descreva o seu vídeo (obrigatório)','description-textarea':'Fale do seu vídeo...'};
      for(const [hostId,placeholder] of Object.entries(placeholders)){
        const host=document.getElementById(hostId),root=host.attachShadow({mode:'open'});
        root.innerHTML='<style>div{display:block;width:380px;min-height:36px}</style>';
        const box=document.createElement('div');
        box.id='textbox';box.setAttribute('contenteditable','true');box.setAttribute('role','textbox');
        box.setAttribute('aria-placeholder',placeholder);box.textContent=placeholder;
        root.append(box);box.dataset.model=box.textContent;
        box.addEventListener('input',event=>{if(event.isTrusted)box.dataset.model=box.textContent;});
        box.addEventListener('blur',()=>{box.textContent=box.dataset.model;});
      }
      window._execCalls=[];
      const original=document.execCommand.bind(document);
      document.execCommand=(...args)=>{window._execCalls.push([args[0],args[2]??null]);return original(...args);};
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    let state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.channel_id,channel);assert.equal(state.edit_form,true);assert.equal(state.edit_has_details,true);
    assert.equal(state.title,'','placeholder PT do título não é conteúdo');
    assert.equal(state.description,'','placeholder PT da descrição não é conteúdo');
    assert.equal(state.title_field_present,true);assert.equal(state.description_field_present,true);
    assert.equal(state.audience_not_for_kids,true,'resumo «não criado» já é a audiência pedida');
    const filled=await page.evaluate(job=>VideoStudioContent.fillDetails(job),job);
    assert.equal(filled.title_rung,'execCommand');assert.equal(filled.description_rung,'execCommand');
    assert.equal(filled.audience_via,'summary','sem rádios: resumo lido, nada clicado');
    assert.equal(filled.audience_selected,true);
    const execCalls=await page.evaluate(()=>window._execCalls);
    assert.ok(execCalls.some(([cmd])=>cmd==='selectAll'),'selectAll executado');
    assert.ok(execCalls.some(([cmd,arg])=>cmd==='insertText'&&arg==='Descrição do lote'),'insertText com a descrição do lote');
    state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.title,job.title);assert.equal(state.description,job.description,'o modelo Polymer guardou (blur não repôs)');
    assert.equal(state.manual_options_changed,false,'a inserção trusted da extensão não parece edição manual');
    const debug=await page.evaluate(()=>VideoStudioContent.snapshot({debug_next:true}));
    assert.match(debug.fields_debug,/title-textarea[\s\S]*ce=1/);assert.match(debug.fields_debug,/description-textarea[\s\S]*ce=1/);
    assert.match(debug.fields_debug,/audiencia radiosVis=0/);
    // Degrau final: preparar (foco+seleção) e inserir via CDP como o trabalhador faz.
    await page.evaluate(()=>VideoStudioContent.prepareEditField('description'));
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Input.insertText',{text:'Descrição via CDP'});
    state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.description,'Descrição via CDP','CDP Input.insertText substituiu a seleção no modelo');
    assert.equal(state.manual_options_changed,false,'nem o CDP próprio parece edição manual');
    const committed=await page.evaluate(()=>VideoStudioContent.commitEditField('description'));
    assert.equal(committed.committed,true);
    assert.equal(committed.value_len,'Descrição via CDP'.length,'commit não anuncia inserção vazia nem apaga o texto');
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).description,'Descrição via CDP','após commit/blur o modelo continua o texto CDP');
  }finally{await browser.close();}
});

/** Residuais: aviso de guardado aninhado em shadow root — a contenção na árvore composta reduz
    exterior→interior a UM aviso (o contains cru não atravessa a sombra e recusava tudo); com DOIS
    avisos independentes a ambiguidade continua a recusar (fail-safe sem clique cego). */
test('DOM saved notice nested in shadow root: composed containment finds one notice, ambiguity still refuses',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const job={video_id:'abcdefghijk',channel_id:channel,title:'Título do lote',description:'Descrição do lote',privacy:'private',allow_publish:true};
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog,yt-toast{display:block;width:400px}button,input,textarea{margin:5px}#title-textarea,#description-textarea{display:block}</style><div data-vs-channel-name>Canal</div><div data-vs-channel-navigation><a href="/channel/${channel}">Canal</a></div><ytcp-uploads-dialog data-vs-upload-dialog><div id="title-textarea"></div><div id="description-textarea"></div><input type="file"><button role="radio" name="NOT_MFK" onclick="this.setAttribute('aria-checked','true')">Não é para crianças</button><input type="radio" name="UNLISTED"><input type="radio" name="PRIVATE"><input type="radio" name="PUBLIC"><button id="next-button">Seguinte</button><button id="done-button" onclick="window.saved=(window.saved||0)+1">Guardar</button><a href="https://youtu.be/abcdefghijk">Vídeo</a></ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel);
    await page.evaluate(()=>{for(const id of ['title-textarea','description-textarea']){document.getElementById(id).attachShadow({mode:'open'}).innerHTML='<textarea></textarea>';}});
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    await page.evaluate(()=>VideoStudioContent.fillDetails({title:'Título do lote',description:'Descrição do lote'}));
    await page.evaluate(()=>VideoStudioContent.setPrivacy('private'));
    await page.evaluate(job=>VideoStudioContent.save(job),job);
    assert.equal(await page.evaluate(()=>window.saved),1);
    await page.evaluate(()=>{
      const outer=document.createElement('yt-toast');outer.id='outer-notice';
      outer.innerHTML='<span>As alterações foram guardadas</span>';
      const host=document.createElement('div');host.id='notice-host';outer.append(host);
      const inner=document.createElement('div');inner.setAttribute('role','alert');inner.id='inner-notice';
      inner.textContent='As alterações foram guardadas. Guardado como privado.';
      host.attachShadow({mode:'open'}).append(inner);
      document.body.append(outer);
    });
    assert.equal(await page.evaluate(()=>document.querySelector('#outer-notice').contains(document.querySelector('#notice-host').shadowRoot.querySelector('#inner-notice'))),false,'contains cru não atravessa a sombra (premissa do teste)');
    const proof=await page.evaluate(job=>VideoStudioContent.confirmSaved(job),job);
    assert.equal(proof.confirmed,true,JSON.stringify(proof));
    assert.equal(proof.notice_found,true);
    assert.equal(proof.evidence,'studio_save_notice');
    await page.evaluate(()=>{const second=document.createElement('yt-toast');second.textContent='As alterações foram guardadas. Guardado como privado.';document.body.append(second);});
    const refused=await page.evaluate(job=>VideoStudioContent.confirmSaved(job),job);
    assert.equal(refused.confirmed,false,JSON.stringify(refused));
    assert.equal(refused.notice_found,false);
  }finally{await browser.close();}
});

/** Audiência que CONTRADIZ o lote: só uma expansão provada (aria-expanded + rótulo Público) abre
    os rádios; o rádio «não criado» é então clicado e relido. */
test('DOM edit page audience contradicts job: proven expander opens radios and target is clicked',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <textarea id="title-textarea">Título do lote</textarea><textarea id="description-textarea">Descrição do lote</textarea>
      <div id="aud-section">
        <button id="aud-expander" aria-expanded="false">Público</button>
        <div id="aud-summary"><span>Criado para crianças</span><span>Definido por si</span></div>
        <div id="aud-radios" hidden>
          <button role="radio" name="NOT_MFK" aria-checked="false" id="aud-notkids">Não, não é criado para crianças</button>
          <button role="radio" name="MFK" aria-checked="false">Criado para crianças</button>
        </div>
      </div>
      <button id="done-button" disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    await page.evaluate(()=>{
      const expander=document.getElementById('aud-expander');
      expander.onclick=()=>{document.getElementById('aud-radios').hidden=false;expander.setAttribute('aria-expanded','true');window._expanded=(window._expanded||0)+1;};
      const notkids=document.getElementById('aud-notkids');
      notkids.onclick=()=>{notkids.setAttribute('aria-checked','true');document.querySelector('#aud-summary span').textContent='Não criado para crianças';};
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    let state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.audience_not_for_kids,false,'resumo positivo não é a audiência pedida');
    const filled=await page.evaluate(()=>VideoStudioContent.fillDetails({title:'Título do lote',description:'Descrição do lote'}));
    assert.equal(filled.audience_via,'radio-apos-expandir');
    assert.equal(await page.evaluate(()=>window._expanded),1,'expansor provado clicado uma vez');
    assert.equal(await page.evaluate(()=>document.getElementById('aud-notkids').getAttribute('aria-checked')),'true');
    state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.audience_not_for_kids,true);
  }finally{await browser.close();}
});

/** Guarda de validados: o sinal POSITIVO de audiência distingue «crianças assinalado»
    (rádio ou resumo) de «por assinalar»/«não criado» e da pergunta do wizard — só o primeiro
    pode lançar o erro de «detalhes alterados» no fluxo. */
test('DOM audience_kids_selected: kids checked/summary is positive signal, unset and wizard question are not',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <textarea id="title-textarea">Título do lote</textarea><textarea id="description-textarea">Descrição do lote</textarea>
      <div id="aud-slot"></div>
      <button id="done-button" disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const setSlot=slot=>page.evaluate(h=>{document.getElementById('aud-slot').innerHTML=h;},slot);
    const snap=()=>page.evaluate(()=>VideoStudioContent.snapshot());
    const radios=(kids,notkids)=>`<button role="radio" name="MFK" aria-checked="${kids}">Sim, é criado para crianças</button><button role="radio" name="NOT_MFK" aria-checked="${notkids}">Não, não é criado para crianças</button>`;
    await setSlot(radios('true','false'));
    let state=await snap();
    assert.equal(state.audience_kids_selected,true,'(d) rádio de crianças assinalado');
    assert.equal(state.audience_not_for_kids,false);
    await setSlot(radios('false','true'));
    state=await snap();
    assert.equal(state.audience_kids_selected,false,'«não criado» assinalado não casa o padrão de crianças');
    assert.equal(state.audience_not_for_kids,true);
    await setSlot(radios('false','false'));
    state=await snap();
    assert.equal(state.audience_kids_selected,false,'nada assinalado = por assinalar (perna envenenada), não contradição');
    assert.equal(state.audience_not_for_kids,false);
    await setSlot('<span>Criado para crianças</span><span>Definido por si</span>');
    state=await snap();
    assert.equal(state.audience_kids_selected,true,'resumo corrido positivo');
    assert.equal(state.audience_summary_present,true);
    assert.equal(state.audience_not_for_kids,false);
    await setSlot('<span>Não criado para crianças</span><span>Definido por si</span>');
    state=await snap();
    assert.equal(state.audience_kids_selected,false,'resumo corrido negado');
    assert.equal(state.audience_not_for_kids,true);
    await setSlot('<span>Este vídeo é conteúdo criado para crianças?</span>');
    state=await snap();
    assert.equal(state.audience_kids_selected,false,'pergunta do wizard (termina em «?») não é resposta');
    assert.equal(state.audience_summary_present,false);
    assert.equal(state.audience_not_for_kids,false,'pergunta não prova audiência nenhuma');
  }finally{await browser.close();}
});

/** A carregar: «0 formulários» tem de dizer porquê — URL do ID presente mas sinais em falta;
    quando os campos renderizam, os sub-sinais ligam (é isto que a espera sondar). */
test('DOM edit page loading: snapshot explains missing form signals, then they switch on when fields render',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8"><a href="/channel/${channel}" style="display:none">Canal</a><div>A carregar…</div>`}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    let state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.edit_url_video_id,'abcdefghijk','o ID vem da URL mesmo sem formulário');
    assert.equal(state.edit_form,false);assert.equal(state.edit_has_details,false);assert.equal(state.edit_has_details_dom,false);
    assert.equal(state.title_field_present,false);assert.equal(state.description_field_present,false);
    await page.evaluate(()=>{
      document.body.insertAdjacentHTML('beforeend','<textarea id="title-textarea" style="display:block">Título</textarea><textarea id="description-textarea" style="display:block">Descrição</textarea><div><span>Não criado para crianças</span></div><button id="done-button">Guardar</button>');
    });
    state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.edit_form,true);assert.equal(state.edit_has_details,true);assert.equal(state.edit_has_details_dom,true);
    assert.equal(state.title_field_present,true);assert.equal(state.description_field_present,true);
    assert.equal(state.title,'Título');
  }finally{await browser.close();}
});

/** Shadow DOM no dropdown de visibilidade e resumo de audiência com rádios duplicados não podem bloquear a página única. */
test('DOM edit page shadow visibility dropdown and summary audience with duplicate radios',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const title='League of Legends 31-10-2026 a 07-11-2026 - f1ebc6b4';
    const html=`<!doctype html><meta charset="utf-8"><style>
      #title-textarea,#description-textarea,ytcp-video-visibility-select{display:block;width:300px}
      button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <div id="aud-summary"><span>Este vídeo está definido como não criado para crianças</span><span>Definido por si</span></div>
      <div id="dup-radios">
        <button role="radio" name="NOT_MFK" aria-checked="true">Não criado para crianças</button>
        <button role="radio" aria-checked="false">Não, não é criado para crianças</button>
      </div>
      <textarea id="title-textarea">${title}</textarea>
      <div id="description-textarea" contenteditable="true"></div>
      <ytcp-video-visibility-select id="vis-host"></ytcp-video-visibility-select>
      <button id="done-button" disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    await page.evaluate(()=>{
      const host=document.getElementById('vis-host');
      const shadow=host.attachShadow({mode:'open'});
      shadow.innerHTML='<style>[role="button"]{display:inline-block;padding:6px}</style><div role="button" aria-haspopup="listbox">Não listado</div>';
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.single_page_edit,true);
    assert.equal(state.privacy,'unlisted','shadow root dentro de ytcp-video-visibility-select não cria ambiguidade');
    assert.equal(state.privacy_dropdown_present,true);
    const filled=await page.evaluate(t=>VideoStudioContent.fillDetails({title:t,description:'Descrição do lote'}),title);
    assert.equal(filled.title_rung,'already','título igual não é reescrito');
    assert.equal(filled.audience_via,'summary','resumo confirmado aceita mesmo com dois rádios no DOM');
    assert.equal(filled.audience_selected,true);
  }finally{await browser.close();}
});

/** Norm 14/12 (DOM): campo com ZWSP de menção + CRLF/sufixo invisível relido igual ao lote
    (normFieldText alargado) não é reescrito: degrau 'already' nos dois campos. */
test('DOM fillDetails norm: ZWSP mention/CRLF/trailing-only differences are already, not rewritten',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22),zwsp=String.fromCharCode(0x200b);
    const html=`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <div id="aud-summary"><span>Este vídeo está definido como não criado para crianças</span><span>Definido por si</span></div>
      <div id="dup-radios">
        <button role="radio" name="NOT_MFK" aria-checked="true">Não criado para crianças</button>
        <button role="radio" aria-checked="false">Não, não é criado para crianças</button>
      </div>
      <textarea id="title-textarea"></textarea>
      <div id="description-textarea" contenteditable="true"></div>
      <button id="done-button" disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    await page.evaluate(z=>{
      document.getElementById('title-textarea').value='Título do lote'+z;
      document.getElementById('description-textarea').innerHTML='Descrição <span>@canal</span>'+z+' do lote\r\n'+z;
    },zwsp);
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const filled=await page.evaluate(()=>VideoStudioContent.fillDetails({title:'Título do lote',description:'Descrição @canal do lote'}));
    assert.equal(filled.title_rung,'already','título só com ZWSP final não é reescrito');
    assert.equal(filled.description_rung,'already','descrição com menção+ZWSP/CRLF/sufixo invisível não é reescrita');
    assert.equal(filled.audience_selected,true);
  }finally{await browser.close();}
});

/** Pós-expansão: o resumo inicial CONTRADIZ o lote e não há rádios visíveis; a única expansão
    provada revela DOIS rádios-alvo duplicados mas o resumo passa a confirmar «não criado».
    Tem de aceitar pelo resumo pós-expansão, não lançar por rádios duplicados (era o defeito:
    o ramo pós-expansão lançava antes de reler o resumo). */
test('DOM edit page audience post-expansion duplicate radios + confirming summary is accepted',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <textarea id="title-textarea">Título do lote</textarea><textarea id="description-textarea">Descrição do lote</textarea>
      <div id="aud-section">
        <button id="aud-expander" aria-expanded="false">Público</button>
        <div id="aud-summary"><span>Criado para crianças</span><span>Definido por si</span></div>
        <div id="aud-radios" hidden>
          <button role="radio" name="NOT_MFK" aria-checked="false" id="aud-notkids-1">Não, não é criado para crianças</button>
          <button role="radio" aria-checked="false" id="aud-notkids-2">Não criado para crianças</button>
        </div>
      </div>
      <button id="done-button" disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    await page.evaluate(()=>{
      const expander=document.getElementById('aud-expander');
      expander.onclick=()=>{
        document.getElementById('aud-radios').hidden=false;
        expander.setAttribute('aria-expanded','true');
        document.querySelector('#aud-summary span').textContent='Não criado para crianças';
        window._expanded=(window._expanded||0)+1;
      };
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    let state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.audience_not_for_kids,false,'resumo inicial contradiz o lote: sem aceitação imediata');
    const filled=await page.evaluate(()=>VideoStudioContent.fillDetails({title:'Título do lote',description:'Descrição do lote'}));
    assert.equal(filled.audience_via,'summary-apos-expandir','resumo pós-expansão confirmado aceita antes de falhar por duplicados');
    assert.equal(filled.audience_selected,true);
    assert.equal(await page.evaluate(()=>window._expanded),1,'expansor provado clicado uma só vez');
    state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.audience_not_for_kids,true);
  }finally{await browser.close();}
});

/** Wizard de upload (edit_form=false) com a pergunta «Este vídeo é conteúdo criado para
    crianças?» e radios duplicados: dedupe lógico tem de clicar só o representante no ecrã do
    mesmo rádio, colapsar anfitrião+interior em sombra e irmãos com rótulo partilhado (aria
    curta do alargamento broad), e nunca clicar crianças nem o extra apenas broad.
    (Resumo isolado continua coberto nos testes de página única acima.) */
test('DOM wizard audience dedupe: duplicate templates, shadow host+inner and kids+broad tiers click only not-kids',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1100,height:900}}),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog{display:block;padding:20px}button{margin:4px}textarea{display:block;width:400px;height:40px}</style><div data-vs-channel-name>Canal de teste</div><div data-vs-channel-navigation><a href="/channel/${channel}">Canal</a></div><ytcp-uploads-dialog data-vs-upload-dialog><textarea id="title-textarea"></textarea><textarea id="description-textarea"></textarea><div id="aud-slot"></div><button id="next-button">Seguinte</button></ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel);
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const job={title:'Título do lote',description:'Descrição do lote'};
    const freshClicks=()=>page.evaluate(()=>{window.clicks={offscreen:0,onscreen:0,sibNamed:0,sibLabelOnly:0,host:0,inner:0,kids:0,kidsbroad:0,broad:0,notkids:0};});
    const clicks=()=>page.evaluate(()=>window.clicks);
    const fill=()=>page.evaluate(j=>VideoStudioContent.fillDetails(j),job);
    // (a) Dois hosts do MESMO rádio (mesmo name/rótulo), primeiro fora do ecrã: grupos lógicos
    // colapsam a um e o clique vai para o representante no ecrã, não para o primeiro no DOM.
    await freshClicks();
    await page.evaluate(()=>{
      document.getElementById('aud-slot').innerHTML='<span>Este vídeo é conteúdo criado para crianças?</span>'
        +'<button role="radio" id="aud-offscreen" name="NOT_MFK" aria-checked="false" style="position:absolute;left:-9999px;top:0">Não, não é criado para crianças</button>'
        +'<button role="radio" id="aud-onscreen" name="NOT_MFK" aria-checked="false">Não, não é criado para crianças</button>';
      for(const [id,key] of [['aud-offscreen','offscreen'],['aud-onscreen','onscreen']]){
        document.getElementById(id).onclick=event=>{window.clicks[key]++;event.currentTarget.setAttribute('aria-checked','true');};
      }
    });
    assert.equal(await page.evaluate(()=>document.querySelectorAll('#aud-slot [name="NOT_MFK"]').length),2,'premissa (a): dois rádios duplicados visíveis');
    let filled=await fill();
    assert.equal(filled.audience_via,'radio','(a) um grupo lógico: clique via rádio');
    assert.equal(filled.audience_selected,true);
    assert.deepEqual(await clicks(),{offscreen:0,onscreen:1,sibNamed:0,sibLabelOnly:0,host:0,inner:0,kids:0,kidsbroad:0,broad:0,notkids:0},'(a) só o duplicado no ecrã foi clicado');
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).audience_not_for_kids,true,'(a) releitura confirma não-crianças');
    // (a2) Regressão do alargamento ≤0.11.18: o irmão [role=radio] com aria curta «Não, não é
    // para crianças» só casa pelo broad (e para); com o mesmo rótulo do irmão com name, é o
    // MESMO rádio lógico e colapsa a um grupo — não são 2 candidatos, não lança no ramo inicial.
    await freshClicks();
    await page.evaluate(()=>{
      document.getElementById('aud-slot').innerHTML='<span>Este vídeo é conteúdo criado para crianças?</span>'
        +'<button role="radio" id="aud-sib-named" name="NOT_MFK" aria-checked="false" aria-label="Não, não é para crianças">Não, não é para crianças</button>'
        +'<button role="radio" id="aud-sib-label" aria-checked="false" aria-label="Não, não é para crianças">Não, não é para crianças</button>';
      for(const [id,key] of [['aud-sib-named','sibNamed'],['aud-sib-label','sibLabelOnly']]){
        document.getElementById(id).onclick=event=>{window.clicks[key]++;event.currentTarget.setAttribute('aria-checked','true');};
      }
    });
    filled=await fill();
    assert.equal(filled.audience_via,'radio','(a2) irmãos do mesmo rádio (rótulo partilhado) colapsam a um grupo lógico');
    assert.equal(filled.audience_selected,true);
    assert.deepEqual(await clicks(),{offscreen:0,onscreen:0,sibNamed:1,sibLabelOnly:0,host:0,inner:0,kids:0,kidsbroad:0,broad:0,notkids:0},'(a2) um só clique; o irmão só-rótulo não é segundo candidato');
    // (b) Anfitrião Polymer + interior em shadow root são o MESMO controlo: um só clique no anfitrião.
    // O interior usa a aria curta alargada («e para») — casa apenas pelo broad, mas a árvore
    // composta colapsa-o no anfitrião antes do agrupamento lógico.
    await freshClicks();
    await page.evaluate(()=>{
      const slot=document.getElementById('aud-slot');
      slot.innerHTML='<span>Este vídeo é conteúdo criado para crianças?</span>'
        +'<tp-yt-paper-radio-button id="aud-host" name="NOT_MFK" aria-checked="false" aria-label="Não, não é criado para crianças" style="display:block;min-height:28px"></tp-yt-paper-radio-button>';
      const host=document.getElementById('aud-host'),root=host.attachShadow({mode:'open'});
      root.innerHTML='<button role="radio" id="aud-inner" aria-checked="false" aria-label="Não, não é para crianças">Não, não é para crianças</button>';
      host.onclick=()=>{window.clicks.host++;host.setAttribute('aria-checked','true');};
      root.querySelector('#aud-inner').onclick=()=>{window.clicks.inner++;};
    });
    filled=await fill();
    assert.equal(filled.audience_via,'radio','(b) anfitrião+interior colapsam a um controlo');
    assert.equal(filled.audience_selected,true);
    assert.deepEqual(await clicks(),{offscreen:0,onscreen:0,sibNamed:0,sibLabelOnly:0,host:1,inner:0,kids:0,kidsbroad:0,broad:0,notkids:0},'(b) um clique no anfitrião, nenhum no interior');
    // (c) Crianças presente (e candidato que só casa broad com frase de crianças) + extra broad
    // não ancorado: tier ancorado vence e só o «não criado» exato é clicado; crianças nunca.
    await freshClicks();
    await page.evaluate(()=>{
      document.getElementById('aud-slot').innerHTML='<span>Este vídeo é conteúdo criado para crianças?</span>'
        +'<button role="radio" id="aud-kids" name="MFK" aria-checked="false">Sim, é criado para crianças</button>'
        +'<button role="radio" id="aud-kidsbroad" aria-checked="false">Criado para crianças (não é para crianças)</button>'
        +'<button role="radio" id="aud-broad" aria-checked="false">Escolha não criado para crianças se aplicável</button>'
        +'<button role="radio" id="aud-notkids" name="NOT_MFK" aria-checked="false">Não, não é criado para crianças</button>';
      for(const [id,key] of [['aud-kids','kids'],['aud-kidsbroad','kidsbroad'],['aud-broad','broad'],['aud-notkids','notkids']]){
        document.getElementById(id).onclick=event=>{window.clicks[key]++;if(key==='notkids')event.currentTarget.setAttribute('aria-checked','true');};
      }
    });
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).audience_not_for_kids,false,'(c) nenhum «não criado» assinalado antes');
    filled=await fill();
    assert.equal(filled.audience_via,'radio','(c) grupo ancorado único vence extras broad');
    assert.equal(filled.audience_selected,true);
    assert.deepEqual(await clicks(),{offscreen:0,onscreen:0,sibNamed:0,sibLabelOnly:0,host:0,inner:0,kids:0,kidsbroad:0,broad:0,notkids:1},'(c) crianças e broad nunca clicados; só o não-crianças exato');
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).audience_not_for_kids,true,'(c) releitura confirma não-crianças');
  }finally{await browser.close();}
});

/** Reinjeção a meio da confirmação: a mesma versão volta a registar o ouvinte guardado (sem closure
    nova) e um adaptador substituído repõe saveIntent de globalThis.__vsSaveState. */
test('DOM reinjection: same-version re-add re-registers the listener and a replaced adapter restores saveIntent',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog{display:block;padding:20px}button,input,textarea{margin:5px}#title-textarea,#description-textarea{display:block}</style><div data-vs-channel-name>Canal de teste</div><ytcp-navigation-drawer><a id="content-link" href="/channel/${channel}/videos/upload">Conteúdo</a></ytcp-navigation-drawer><ytcp-uploads-dialog data-vs-upload-dialog><div id="title-textarea"></div><div id="description-textarea"></div><input type="file"><button role="radio" name="NOT_MFK" onclick="this.setAttribute('aria-checked','true')">Não é para crianças</button><input type="radio" name="UNLISTED"><input type="radio" name="PRIVATE"><input type="radio" name="PUBLIC"><button id="next-button">Seguinte</button><button id="done-button" onclick="window.saved=(window.saved||0)+1">Guardar</button><a href="https://youtu.be/abcdefghijk">Vídeo</a><div data-vs-status>A carregar 0%</div></ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel);
    await page.evaluate(()=>{
      window.__listeners=new Set();
      globalThis.chrome={runtime:{id:'fixture-ext',onMessage:{addListener:fn=>window.__listeners.add(fn),removeListener:fn=>window.__listeners.delete(fn)},sendMessage:()=>Promise.resolve()}};
      document.getElementById('content-link').onclick=event=>{event.preventDefault();window.__contentClicked=(window.__contentClicked||0)+1;};
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    assert.deepEqual(await page.evaluate(()=>({size:window.__listeners.size,registered:window.__listeners.has(globalThis.VideoStudioContentListener)})),{size:1,registered:true});
    await page.evaluate(()=>VideoStudioContent.setPrivacy('private'));
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).privacy,'private');
    await page.evaluate(()=>VideoStudioContent.save({allow_publish:true,privacy:'private',title:'Teste',video_id:'abcdefghijk'}));
    assert.equal(await page.evaluate(()=>window.saved),1);
    assert.deepEqual(await page.evaluate(()=>globalThis.__vsSaveState?.saveIntent),{video_id:'abcdefghijk',title:'Teste',privacy:'private'});
    // O registo perde-se (contexto invalidado no reload): re-adicionar a MESMA versão regista outra vez
    // o ouvinte guardado, sem closure nova (o api continua o mesmo objeto).
    await page.evaluate(()=>{window.__apiBefore=globalThis.VideoStudioContent;window.__listeners.clear();});
    assert.equal(await page.evaluate(()=>window.__listeners.size),0);
    await page.addScriptTag({content:await readFile(new URL('../extension/studio-content.js',import.meta.url),'utf8')});
    assert.deepEqual(await page.evaluate(()=>({size:window.__listeners.size,registered:window.__listeners.has(globalThis.VideoStudioContentListener),sameApi:globalThis.VideoStudioContent===window.__apiBefore})),{size:1,registered:true,sameApi:true});
    const reply=await page.evaluate(()=>{let out=null;globalThis.VideoStudioContentListener({target:'studio-content',action:'snapshot'},{id:'fixture-ext'},value=>{out=value;});return out;});
    assert.equal(reply.ok,true);assert.equal(reply.result.channel_id,channel);
    // Adaptador substituído (closure nova, como num bump de versão): saveIntent volta do stash global e
    // o ouvinte antigo é trocado pelo novo, um só registo.
    await page.evaluate(()=>{window.__oldListener=globalThis.VideoStudioContentListener;globalThis.VideoStudioContent={contentVersion:0};});
    await page.addScriptTag({content:await readFile(new URL('../extension/studio-content.js',import.meta.url),'utf8')});
    const after=await page.evaluate(()=>({version:VideoStudioContent.contentVersion,size:window.__listeners.size,newListener:globalThis.VideoStudioContentListener!==window.__oldListener,registered:window.__listeners.has(globalThis.VideoStudioContentListener)}));
    assert.deepEqual(after,{version:18,size:1,newListener:true,registered:true});
    const confirm=await page.evaluate(ch=>VideoStudioContent.confirmSaved({video_id:'abcdefghijk',channel_id:ch,privacy:'private',title:'Teste',description:'Qualquer descrição'}),channel);
    assert.equal(confirm.save_intent_ok,true,'intenção de Guardar reconhecida depois da reinjeção');
    assert.deepEqual(await page.evaluate(()=>VideoStudioContent.showContent({video_id:'abcdefghijk',channel_id:'UC'+'b'.repeat(22)})),{opened:false});
    assert.equal((await page.evaluate(ch=>VideoStudioContent.showContent({video_id:'abcdefghijk',channel_id:ch}),channel)).opened,true);
    assert.equal(await page.evaluate(()=>window.__contentClicked),1);
  }finally{await browser.close();}
});

/** A prova de releitura repõe-se do mesmo stash e, sem saveIntent, showContent aceita rereadProof. */
test('DOM reinjection: reread proof is stashed and showContent accepts it without saveIntent',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22),title='Título do lote',description='Descrição do lote';
    const html=`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}button{margin:4px}</style>
      <ytcp-navigation-drawer><a id="content-link" href="/channel/${channel}/videos/upload">Conteúdo</a></ytcp-navigation-drawer>
      <div id="aud-summary"><span>Não criado para crianças</span><span>Definido por si</span></div>
      <textarea id="title-textarea">${title}</textarea><textarea id="description-textarea">${description}</textarea>
      <div><span>Playlists</span><button>Selecionar</button></div>
      <button id="vis-trigger" aria-haspopup="listbox">Não listado</button>
      <button id="done-button" disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    await page.evaluate(()=>{document.getElementById('content-link').onclick=event=>{event.preventDefault();window.__contentClicked=(window.__contentClicked||0)+1;};});
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const job={video_id:'abcdefghijk',channel_id:channel,title,description,privacy:'unlisted'};
    const proof=await page.evaluate(job=>VideoStudioContent.confirmSaved(job,{allowReread:true}),job);
    assert.equal(proof.confirmed,true);assert.equal(proof.already_saved,true);
    assert.deepEqual(await page.evaluate(()=>globalThis.__vsSaveState),{saveIntent:null,rereadProof:{video_id:'abcdefghijk',privacy:'unlisted'}});
    await page.evaluate(()=>{globalThis.VideoStudioContent={contentVersion:0};});
    await page.addScriptTag({content:await readFile(new URL('../extension/studio-content.js',import.meta.url),'utf8')});
    assert.equal(await page.evaluate(()=>VideoStudioContent.contentVersion),18);
    assert.equal((await page.evaluate(ch=>VideoStudioContent.showContent({video_id:'zyxwvutsrqp',channel_id:ch}),channel)).opened,false);
    assert.equal((await page.evaluate(job=>VideoStudioContent.showContent({video_id:job.video_id,channel_id:job.channel_id}),job)).opened,true,'rereadProof reposto autoriza Conteúdo sem saveIntent');
    assert.equal(await page.evaluate(()=>window.__contentClicked),1);
  }finally{await browser.close();}
});

/** Gate «Anterior» da retoma (forense 14/12, lote 97561579) com conteúdo e fluxo LIGADOS:
    D1 wizard além de Detalhes com anfitrião desativado/interior utilizável em shadow aberta
    (resume completa pelo botão interior); D1b wizard sem botão, só stepper no topo
    (via step_details); D2 anfitrião+interior desativados e sombra fechada sem navegação
    (previous_* falsos, nunca clica, retrato diz os sinais); D3 Anterior duplicado fora do
    ecrã (só o do ecrã conta); D4 já em Detalhes com campos não visíveis (sinais de onDetails);
    D5 edição multi-passo sem #back-button, só navegação (previous_present=false,
    previous_enabled=true via nav, via step_details, resume preenche); H2 sem formulário.
    Chrome descartável, HTML local, sem conta nem rede. */
test('DOM resume Anterior gate binds content snapshot to flow (D1-D5/H2)',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1100,height:900}}),channel='UC'+'a'.repeat(22);
    const machine=startStep=>`
      window.__step=${startStep};window.__backs=0;window.__saved=0;window.__labelClicks=0;window.__right=0;window.__wrong=0;
      var NAMES=['Detalhes','Elementos do vídeo','Verificações','Visibilidade'];
      var labels=[...document.querySelectorAll('ytcp-step-label')];
      var detalhesSec=document.getElementById('sec-detalhes');
      function goTo(n){window.__step=n;document.getElementById('step-heading').textContent=NAMES[n];
        labels.forEach(function(l,i){if(i===n)l.setAttribute('active','');else l.removeAttribute('active');});
        document.getElementById('sec-elementos').hidden=n!==1;
        document.getElementById('sec-checks').hidden=n!==2;
        document.getElementById('sec-vis').hidden=n!==3;
        var dlg=document.querySelector('ytcp-uploads-dialog');
        if(n===0){if(!detalhesSec.isConnected)dlg.insertBefore(detalhesSec,document.getElementById('sec-elementos'));}else detalhesSec.remove();
        document.getElementById('next-button').hidden=n===3;
        document.getElementById('done-button').hidden=n!==3;}
      window.__goToDetails=function(){goTo(0);};
      labels.forEach(function(l,i){l.onclick=function(){window.__labelClicks++;goTo(i);};});
      document.getElementById('next-button').onclick=function(){goTo(Math.min(3,window.__step+1));};
      document.getElementById('aud-notkids').onclick=function(e){e.currentTarget.setAttribute('aria-checked','true');};
      document.querySelectorAll('#sec-vis [role="radio"]').forEach(function(b){b.onclick=function(){document.querySelectorAll('#sec-vis [role="radio"]').forEach(function(x){x.setAttribute('aria-checked',String(x===b));});};});
      document.getElementById('done-button').onclick=function(){window.__saved++;var d=document.querySelector('ytcp-uploads-dialog');if(d)d.remove();
        var notice=document.createElement('div');notice.setAttribute('role','dialog');notice.setAttribute('data-vs-saved-notice','');
        notice.innerHTML='<h2>Vídeo a carregar</h2><p>O seu vídeo estará não listado quando o carregamento e o processamento terminarem.</p><a href="https://youtu.be/abcdefghijk">Vídeo</a><button id="close-notice">Fechar</button>';
        document.body.append(notice);document.getElementById('close-notice').onclick=function(){notice.remove();};};
      goTo(${startStep});`;
    const wizardHtml=({startStep=1,stepper=true,backHtml=''})=>`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog{display:block;padding:20px}ytcp-step-label{display:inline-block;padding:4px}textarea{display:block;width:400px;height:40px}button{margin:4px}ytcp-button{display:inline-block}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <ytcp-uploads-dialog data-vs-upload-dialog>
      ${stepper?'<div id="stepper"><ytcp-step-label>Detalhes</ytcp-step-label><ytcp-step-label>Elementos do vídeo</ytcp-step-label><ytcp-step-label>Verificações</ytcp-step-label><ytcp-step-label>Visibilidade</ytcp-step-label></div>':''}
      <h2 id="step-heading">Passo</h2>
      <section id="sec-detalhes"><textarea id="title-textarea"></textarea><textarea id="description-textarea"></textarea><button role="radio" name="NOT_MFK" aria-checked="false" id="aud-notkids">Não, não é criado para crianças</button></section>
      <section id="sec-elementos"><p>Elementos do vídeo</p></section>
      <section id="sec-checks"><p>Verificações</p></section>
      <section id="sec-vis"><button role="radio" name="PRIVATE" aria-checked="false">Privado</button><button role="radio" name="UNLISTED" aria-checked="false">Não listado</button><button role="radio" name="PUBLIC" aria-checked="false">Público</button></section>
      <a href="https://youtu.be/abcdefghijk">Vídeo</a><div data-vs-status>A carregar 30%</div>
      ${backHtml}
      <button id="next-button">Seguinte</button><button id="done-button" hidden>Guardar</button><input type="file">
      </ytcp-uploads-dialog><script>${machine(startStep)}</script>`;
    const editHtml=`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px;height:40px}button{margin:4px}.step-nav-item{display:block}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <nav id="step-nav"><button class="step-nav-item">Detalhes</button><button class="step-nav-item">Elementos do vídeo</button><button class="step-nav-item">Verificações</button><button class="step-nav-item" aria-current="step">Visibilidade</button></nav>
      <h2 id="step-heading">Visibilidade</h2>
      <section id="sec-detalhes"><textarea id="title-textarea"></textarea><textarea id="description-textarea"></textarea><button role="radio" name="NOT_MFK" aria-checked="false" id="aud-notkids">Não, não é criado para crianças</button></section>
      <section id="sec-vis"><button role="radio" name="PRIVATE" aria-checked="false">Privado</button><button role="radio" name="UNLISTED" aria-checked="false">Não listado</button><button role="radio" name="PUBLIC" aria-checked="false">Público</button></section>
      <button id="next-button">Seguinte</button><button id="done-button" hidden>Guardar</button>
      <script>
      window.__step=3;window.__navClicks=[0,0,0,0];window.__saved=0;
      var NAMES=['Detalhes','Elementos do vídeo','Verificações','Visibilidade'];
      var items=[...document.querySelectorAll('.step-nav-item')];
      var detalhesSec=document.getElementById('sec-detalhes');
      function goTo(n){window.__step=n;document.getElementById('step-heading').textContent=NAMES[n];
        items.forEach(function(it,i){if(i===n)it.setAttribute('aria-current','step');else it.removeAttribute('aria-current');});
        document.getElementById('sec-vis').hidden=n!==3;
        if(n===0){if(!detalhesSec.isConnected)document.body.insertBefore(detalhesSec,document.getElementById('sec-vis'));}else detalhesSec.remove();
        document.getElementById('next-button').hidden=n===3;
        document.getElementById('done-button').hidden=n!==3;}
      items.forEach(function(it,i){it.onclick=function(){window.__navClicks[i]++;goTo(i);};});
      document.getElementById('next-button').onclick=function(){goTo(Math.min(3,window.__step+1));};
      document.getElementById('aud-notkids').onclick=function(e){e.currentTarget.setAttribute('aria-checked','true');};
      document.querySelectorAll('#sec-vis [role="radio"]').forEach(function(b){b.onclick=function(){document.querySelectorAll('#sec-vis [role="radio"]').forEach(function(x){x.setAttribute('aria-checked',String(x===b));});};});
      document.getElementById('done-button').onclick=function(){window.__saved++;
        var notice=document.createElement('div');notice.setAttribute('role','dialog');notice.setAttribute('data-vs-saved-notice','');
        notice.innerHTML='<h2>Vídeo a carregar</h2><p>O seu vídeo estará não listado quando o carregamento e o processamento terminarem.</p><a href="https://youtu.be/abcdefghijk">Vídeo</a><button id="close-notice">Fechar</button>';
        document.body.append(notice);document.getElementById('close-notice').onclick=function(){notice.remove();};};
      goTo(3);
      </script>`;
    const pages={
      '/d1':wizardHtml({startStep:1,backHtml:'<ytcp-button id="back-button" disabled></ytcp-button>'}),
      '/d1b':wizardHtml({startStep:1}),
      '/d2':wizardHtml({startStep:1,stepper:false,backHtml:'<ytcp-button id="back-button" disabled><button id="back-inner" disabled onclick="window.__wrong=(window.__wrong||0)+1">Anterior</button></ytcp-button>'}),
      '/d2b':wizardHtml({startStep:1,stepper:false,backHtml:'<div id="back-slot"></div>'}),
      '/d3':wizardHtml({startStep:1,backHtml:'<button id="back-offscreen" style="position:absolute;left:-9999px;top:0" onclick="window.__wrong=(window.__wrong||0)+1">Anterior</button><button id="back-onscreen" onclick="window.__right=(window.__right||0)+1;window.__goToDetails()">Anterior</button>'}),
      '/d4':`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog{display:block;padding:20px}ytcp-step-label{display:inline-block;padding:4px}</style>
        <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
        <ytcp-uploads-dialog data-vs-upload-dialog><div><ytcp-step-label active>Detalhes</ytcp-step-label><ytcp-step-label>Elementos do vídeo</ytcp-step-label></div>
        <h2>Detalhes</h2><div id="title-textarea"></div><div id="description-textarea"></div>
        <a href="https://youtu.be/abcdefghijk">Vídeo</a></ytcp-uploads-dialog>`,
      '/blank':'<!doctype html><meta charset="utf-8"><p>Conteúdo</p>',
      '/video/abcdefghijk/edit':editHtml,
    };
    await context.route('**/*',route=>{const body=pages[new URL(route.request().url()).pathname];return body?route.fulfill({status:200,contentType:'text/html',body}):route.abort();});
    const load=async page=>{for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});};
    const snapshot=page=>page.evaluate(()=>VideoStudioContent.snapshot());
    const makeCall=(page,record)=>async(action,data)=>{
      if(action==='snapshot')return page.evaluate(opts=>VideoStudioContent.snapshot(opts),data||{});
      if(action==='fill_details')return page.evaluate(job=>VideoStudioContent.fillDetails(job),data.job);
      if(action==='has_visibility')return {visible:await page.evaluate(()=>VideoStudioContent.hasVisibility())};
      if(action==='next_step')return page.evaluate(()=>VideoStudioContent.nextStep());
      if(action==='previous_step'){const result=await page.evaluate(()=>VideoStudioContent.previousStep());record.previousResults.push(result);return result;}
      if(action==='set_privacy')return page.evaluate(privacy=>VideoStudioContent.setPrivacy(privacy),data.privacy);
      if(action==='save')return page.evaluate(job=>VideoStudioContent.save(job),data.job);
      if(action==='confirm_saved')return page.evaluate(args=>VideoStudioContent.confirmSaved(args[0],args[1]),[data.job,data.allow_reread?{allowReread:true}:{}]);
      if(action==='close_notice')return page.evaluate(args=>VideoStudioContent.closeNotice(args[0],args[1]),[data.job,data.allow_reread?{allowReread:true}:{}]);
      throw new Error('Unexpected action '+action);
    };
    const resumeJob={title:'Título do lote',description:'Descrição do lote',privacy:'unlisted',allow_publish:true,resume_preparation:true,channel_id:channel};
    // D1: anfitrião desativado + botão interior utilizável em shadow aberta, ligado ao fluxo.
    let page=await context.newPage();await page.goto('https://studio.youtube.com/d1');await load(page);
    await page.evaluate(()=>{
      const host=document.getElementById('back-button'),root=host.attachShadow({mode:'open'});
      root.innerHTML='<button id="back-inner">Anterior</button>';
      root.querySelector('button').onclick=()=>{window.__backs++;window.__goToDetails();};
    });
    let state=await snapshot(page);
    assert.equal(state.upload_dialog,true);assert.equal(state.edit_form,false);
    assert.equal(state.step_active_label,'elementos do video','D1: stepper ytcp-step-label marca Elementos só pelo atributo active');
    assert.equal(state.previous_enabled,true,'D1: enabled via botão interior utilizável apesar do anfitrião desativado');
    assert.equal(state.previous_clickable,true);
    assert.equal(state.details_ready,false,'D1: secção Detalhes fora do DOM no passo Elementos');
    let record={previousResults:[]};
    let result=await completeUploadForm(makeCall(page,record),resumeJob);
    assert.equal(result.saved,true,'D1: retoma ligada ao snapshot real completa sem timeout');
    assert.equal(await page.evaluate(()=>window.__backs),1,'D1: um clique no botão interior');
    assert.equal(await page.evaluate(()=>window.__labelClicks),0,'D1: regresso pelo botão, não pelo stepper');
    assert.deepEqual(record.previousResults,[{back:true}]);
    await page.close();
    // D1b: wizard sem botão Anterior — só o stepper do topo (gate via navegação).
    page=await context.newPage();await page.goto('https://studio.youtube.com/d1b');await load(page);
    state=await snapshot(page);
    assert.equal(state.previous_present,false,'D1b: nenhum botão Anterior presente');
    assert.equal(state.previous_enabled,true,'D1b: enabled via item Detalhes da navegação (wizard)');
    assert.equal(state.previous_clickable,true);
    assert.deepEqual(await page.evaluate(()=>VideoStudioContent.previousStep()),{back:true,via:'step_details'});
    assert.equal(await page.evaluate(()=>window.__labelClicks),1,'D1b: clique no rótulo Detalhes do stepper');
    state=await snapshot(page);
    assert.equal(state.step_active_label,'detalhes');assert.equal(state.details_ready,true,'D1b: regresso verificado na releitura');
    assert.equal(state.previous_clickable,false,'D1b: já em Detalhes, a rota de regresso fecha');
    await page.close();
    // D2 (claro): anfitrião e interior desativados, sem navegação — nunca clica às cegas.
    page=await context.newPage();await page.goto('https://studio.youtube.com/d2');await load(page);
    state=await snapshot(page);
    assert.equal(state.previous_present,true,'D2: botão presente mas desativado dos dois lados');
    assert.equal(state.previous_enabled,false);assert.equal(state.previous_clickable,false);assert.equal(state.step_details_present,false);
    assert.match(snapshotSummary(state),/step_details_present=false previous_enabled=false previous_present=true/);
    await assert.rejects(()=>page.evaluate(()=>VideoStudioContent.previousStep()),/0 candidatos/);
    assert.equal(await page.evaluate(()=>window.__wrong),0,'D2: zero cliques no Anterior desativado');
    await page.close();
    // D2 (sombra fechada): interior inalcançável conta como desativado, anfitrião presente.
    page=await context.newPage();await page.goto('https://studio.youtube.com/d2b');await load(page);
    await page.evaluate(()=>{
      const host=document.createElement('ytcp-button');host.id='back-button';host.setAttribute('disabled','');
      const root=host.attachShadow({mode:'closed'});root.innerHTML='<button>Anterior</button>';
      root.querySelector('button').onclick=()=>{window.__wrong=(window.__wrong||0)+1;};
      document.getElementById('back-slot').append(host);
    });
    state=await snapshot(page);
    assert.equal(state.previous_enabled,false,'D2 fechada: interior em sombra fechada não habilita');
    assert.equal(state.previous_present,true,'D2 fechada: anfitrião visível conta como presente');
    assert.equal(state.previous_clickable,false);
    await assert.rejects(()=>page.evaluate(()=>VideoStudioContent.previousStep()),/0 candidatos/);
    assert.equal(await page.evaluate(()=>window.__wrong||0),0,'D2 fechada: nunca clica o anfitrião desativado');
    await page.close();
    // D3: Anterior duplicado fora do ecrã — só o do ecrã é clicado, uma vez.
    page=await context.newPage();await page.goto('https://studio.youtube.com/d3');await load(page);
    state=await snapshot(page);
    assert.equal(state.previous_clickable,true,'D3: há Anterior utilizável no ecrã');
    assert.deepEqual(await page.evaluate(()=>VideoStudioContent.previousStep()),{back:true});
    assert.equal(await page.evaluate(()=>window.__wrong),0,'D3: o duplicado fora do ecrã nunca é clicado');
    assert.equal(await page.evaluate(()=>window.__right),1,'D3: um clique, no botão do ecrã');
    assert.equal((await snapshot(page)).step_active_label,'detalhes');
    await page.close();
    // D4: já em Detalhes, campos ainda não renderizados no instante da leitura (hosts vazios,
    // sem editável — um campo só escondido seria encontrado pela reserva do textField).
    page=await context.newPage();await page.goto('https://studio.youtube.com/d4');await load(page);
    state=await snapshot(page);
    assert.equal(state.form_ready,true);assert.equal(state.upload_dialog,true);
    assert.equal(state.details_ready,false,'D4: sem campos renderizados não há details_ready');
    assert.equal(state.step_details_present,true);
    assert.equal(state.step_active_label,'detalhes','D4: passo ativo Detalhes só pelo atributo active do stepper');
    assert.equal(state.previous_clickable,false,'D4: em Detalhes não há rota de regresso a aceitar');
    await page.close();
    // H2: sem formulário (diálogo fechado) — sinais que o fluxo usa para falhar já.
    page=await context.newPage();await page.goto('https://studio.youtube.com/blank');await load(page);
    state=await snapshot(page);
    assert.equal(state.form_ready,false);assert.equal(state.upload_dialog,false);assert.equal(state.edit_form,false);
    assert.equal(state.previous_enabled,false);assert.equal(state.previous_clickable,false);assert.equal(state.details_ready,false);
    await page.close();
    // D5: edição multi-passo além de Detalhes, sem #back-button — só a navegação.
    page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');await load(page);
    assert.equal(await page.evaluate(()=>!!document.querySelector('#back-button,#previous-button')),false,'D5: premissa sem botão Anterior');
    state=await snapshot(page);
    assert.equal(state.edit_form,true);assert.equal(state.single_page_edit,false,'D5: edição multi-passo, não página única');
    assert.equal(state.previous_present,false,'D5: presente só conta o botão (ausente)');
    assert.equal(state.previous_enabled,true,'D5: enabled via item Detalhes da navegação');
    assert.equal(state.previous_clickable,true);
    assert.equal(state.step_active_label,'visibilidade');
    assert.equal(state.details_ready,false,'D5: secção Detalhes fora do DOM no passo Visibilidade');
    record={previousResults:[]};
    result=await completeUploadForm(makeCall(page,record),resumeJob);
    assert.equal(result.saved,true,'D5: retoma ligada ao snapshot real preenche e guarda');
    assert.deepEqual(record.previousResults,[{back:true,via:'step_details'}],'D5: regresso pela navegação de passos');
    assert.equal(await page.evaluate(()=>window.__navClicks[0]),1,'D5: um clique no item Detalhes');
    assert.equal(await page.evaluate(()=>window.__saved),1);
    await page.close();
  }finally{await browser.close();}
});

/** D1 (forense 14/12 13:32): no wizard, nenhum rádio assinalado NÃO pode ler «unlisted» por
    fallback do dropdown (contentor/botão a dizer «Não listado» dentro do radiogroup); e
    setPrivacy clica só o rádio lógico alvo, com anfitrião+interior+clone colapsados a um clique. */
test('DOM wizard privacy D1: none checked reads null, logical unlisted radio clicked once on screen',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1100,height:900}}),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>
      ytcp-uploads-dialog{display:block;padding:20px}tp-yt-paper-radio-button{display:block;min-height:28px}button{margin:4px}</style>
      <div data-vs-channel-name>Canal de teste</div><div data-vs-channel-navigation><a href="/channel/${channel}">Canal</a></div>
      <ytcp-uploads-dialog data-vs-upload-dialog>
        <div id="priv-radiogroup" role="radiogroup">
          <button role="radio" name="PRIVATE" aria-checked="false" data-click-id="private" data-priv-gid="private">Privado</button>
          <tp-yt-paper-radio-button id="priv-host-unlisted" name="UNLISTED" aria-checked="false" data-click-id="host-unlisted" data-priv-gid="unlisted">Não listado</tp-yt-paper-radio-button>
          <button role="radio" name="UNLISTED" id="priv-clone-unlisted" aria-checked="false" data-click-id="clone-unlisted" data-priv-gid="unlisted" style="position:absolute;left:-9999px;top:0">Não listado</button>
          <button id="priv-bait" data-click-id="bait">Não listado</button>
          <button role="radio" name="PUBLIC" aria-checked="false" data-click-id="public" data-priv-gid="public">Público</button>
        </div>
        <a href="https://youtu.be/abcdefghijk">Vídeo</a>
      </ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel+'/videos/upload');
    await page.evaluate(()=>{
      window.privClicks={};
      const host=document.getElementById('priv-host-unlisted'),root=host.attachShadow({mode:'open'});
      root.innerHTML='<button role="radio" id="priv-inner-unlisted" name="UNLISTED" aria-checked="false" data-click-id="inner-unlisted" data-priv-gid="unlisted">Não listado</button><input type="radio" name="UNLISTED" id="priv-input-unlisted" data-click-id="input-unlisted" data-priv-gid="unlisted">';
      const setGroup=gid=>{
        for(const el of document.querySelectorAll('[data-priv-gid]')){
          el.setAttribute('aria-checked',String(el.dataset.privGid===gid));
          if(el.matches('input[type="radio"]'))el.checked=el.dataset.privGid===gid;
        }
        for(const el of root.querySelectorAll('[data-priv-gid]')){
          el.setAttribute('aria-checked',String(el.dataset.privGid===gid));
          if(el.matches('input[type="radio"]'))el.checked=el.dataset.privGid===gid;
        }
      };
      document.getElementById('priv-radiogroup').addEventListener('click',event=>{
        const el=event.composedPath().find(n=>n.nodeType===1&&n.dataset?.clickId);
        if(!el)return;
        window.privClicks[el.dataset.clickId]=(window.privClicks[el.dataset.clickId]||0)+1;
        if(el.dataset.privGid)setGroup(el.dataset.privGid);
      });
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const before=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(before.privacy,null,'D1: nenhum rádio assinalado lê null — o bait «Não listado» do radiogroup nunca é seleção');
    const result=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
    assert.equal(result.privacy,'unlisted','D1: privacidade relida depois do clique');
    assert.notEqual(result.already,true,'D1: sem atalho already com leitura falsa');
    const clicks=await page.evaluate(()=>window.privClicks);
    assert.equal(Object.values(clicks).reduce((a,b)=>a+b,0),1,`D1: exatamente um clique físico (${JSON.stringify(clicks)})`);
    assert.equal(clicks['clone-unlisted']||0,0,'D1: clone fora do ecrã nunca clicado');
    assert.equal(clicks.private||0,0,'D1: Privado nunca clicado');
    assert.equal(clicks.public||0,0,'D1: Público nunca clicado');
    assert.equal(clicks.bait||0,0,'D1: botão-contentor bait nunca clicado');
    assert.equal((clicks['host-unlisted']||0)+(clicks['inner-unlisted']||0)+(clicks['input-unlisted']||0),1,'D1: clique só num representante no ecrã do «Não listado»');
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).privacy,'unlisted','D1: snapshot relê unlisted do rádio assinalado');
  }finally{await browser.close();}
});

/** D3: a privacidade errada nunca é clicada — cada setPrivacy clica só o rádio do valor pedido. */
test('DOM wizard privacy D3: wrong privacy radios are never clicked',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1100,height:900}}),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog{display:block;padding:20px}button{margin:4px}</style>
      <div data-vs-channel-name>Canal de teste</div><div data-vs-channel-navigation><a href="/channel/${channel}">Canal</a></div>
      <ytcp-uploads-dialog data-vs-upload-dialog>
        <button role="radio" name="PRIVATE" aria-checked="false" data-priv="private">Privado</button>
        <button role="radio" name="UNLISTED" aria-checked="false" data-priv="unlisted">Não listado</button>
        <button role="radio" name="PUBLIC" aria-checked="false" data-priv="public">Público</button>
        <a href="https://youtu.be/abcdefghijk">Vídeo</a>
      </ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel+'/videos/upload');
    await page.evaluate(()=>{
      window.privClicks={private:0,unlisted:0,public:0};
      for(const btn of document.querySelectorAll('[data-priv]')){
        btn.onclick=()=>{
          window.privClicks[btn.dataset.priv]++;
          for(const other of document.querySelectorAll('[data-priv]'))other.setAttribute('aria-checked',String(other===btn));
        };
      }
      window.__resetPriv=()=>{
        window.privClicks={private:0,unlisted:0,public:0};
        for(const el of document.querySelectorAll('[data-priv]'))el.setAttribute('aria-checked','false');
      };
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    for(const target of ['unlisted','private','public']){
      await page.evaluate(()=>window.__resetPriv());
      assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).privacy,null,`D3: sem seleção antes de pedir ${target}`);
      const result=await page.evaluate(t=>VideoStudioContent.setPrivacy(t),target);
      assert.equal(result.privacy,target,`D3: releitura ${target}`);
      const expected={private:0,unlisted:0,public:0};expected[target]=1;
      assert.deepEqual(await page.evaluate(()=>window.privClicks),expected,`D3: só «${target}» clicado, erradas a zero`);
    }
  }finally{await browser.close();}
});

/** D2 (forense 14/12): Guardar duplicado (rodapé no ecrã anfitrião+sombra + clone fora do ecrã com
    o mesmo id/texto) não pode lançar «2 candidatos»: save() clica exatamente um representante no
    ecrã, e os gates (allow_publish/privacidade/ID) continuam antes do clique. */
test('DOM wizard save D2: duplicated Guardar clicks exactly one on-screen representative',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1100,height:900}}),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>
      ytcp-uploads-dialog{display:block;padding:20px}ytcp-button{display:inline-block;min-height:28px}button{margin:4px}</style>
      <div data-vs-channel-name>Canal de teste</div><div data-vs-channel-navigation><a href="/channel/${channel}">Canal</a></div>
      <ytcp-uploads-dialog data-vs-upload-dialog>
        <button role="radio" name="UNLISTED" aria-checked="true">Não listado</button>
        <ytcp-button id="done-button" data-click-id="save-host"></ytcp-button>
        <button id="done-button" data-click-id="save-clone" style="position:absolute;left:-9999px;top:0">Guardar</button>
        <a href="https://youtu.be/abcdefghijk">Vídeo</a>
      </ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel+'/videos/upload');
    await page.evaluate(()=>{
      window.saveClicks={};
      const host=document.querySelector('ytcp-button#done-button'),root=host.attachShadow({mode:'open'});
      root.innerHTML='<button id="save-inner" data-click-id="save-inner">Guardar</button>';
      document.querySelector('ytcp-uploads-dialog').addEventListener('click',event=>{
        const el=event.composedPath().find(n=>n.nodeType===1&&n.dataset?.clickId);
        if(!el)return;
        window.saveClicks[el.dataset.clickId]=(window.saveClicks[el.dataset.clickId]||0)+1;
      });
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    await assert.rejects(()=>page.evaluate(()=>VideoStudioContent.save({allow_publish:true,privacy:'private',title:'T',video_id:'abcdefghijk'})),/privacidade mudou/,'D2: gate de privacidade antes de qualquer clique');
    assert.deepEqual(await page.evaluate(()=>window.saveClicks),{},'D2: nada clicado com a privacidade errada');
    const result=await page.evaluate(()=>VideoStudioContent.save({allow_publish:true,privacy:'unlisted',title:'T',video_id:'abcdefghijk'}));
    assert.equal(result.clicked,true,'D2: save sem lançar por duplicados');
    const clicks=await page.evaluate(()=>window.saveClicks);
    assert.equal(Object.values(clicks).reduce((a,b)=>a+b,0),1,`D2: exatamente um clique físico (${JSON.stringify(clicks)})`);
    assert.equal(clicks['save-clone']||0,0,'D2: clone fora do ecrã nunca clicado');
    assert.equal((clicks['save-host']||0)+(clicks['save-inner']||0),1,'D2: clique só num representante no ecrã do rodapé');
  }finally{await browser.close();}
});

/** (e) Forense 14/12: anfitrião de visibilidade cujo texto contém as TRÊS opções, no wizard, não
    pode produzir «unlisted» (regex unlisted-first sobre o contentor): selectedPrivacy é null e
    setPrivacy nunca sai pelo atalho already. */
test('DOM wizard privacy (e): visibility host containing all three labels never reads as selected',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1100,height:900}}),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog{display:block;padding:20px}ytcp-video-visibility-select{display:block}</style>
      <div data-vs-channel-name>Canal de teste</div><div data-vs-channel-navigation><a href="/channel/${channel}">Canal</a></div>
      <ytcp-uploads-dialog data-vs-upload-dialog>
        <ytcp-video-visibility-select id="vis-host"><div>Privado</div><div>Não listado</div><div>Público</div></ytcp-video-visibility-select>
        <a href="https://youtu.be/abcdefghijk">Vídeo</a>
      </ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel+'/videos/upload');
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.privacy,null,'(e): host com as três opções nunca lê como seleção no wizard');
    const result=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
    assert.notEqual(result.already,true,'(e): sem atalho already por leitura falsa');
    assert.equal(result.privacy,null,'(e): releitura continua null sem rádio assinalado');
  }finally{await browser.close();}
});

/** Seguinte do wizard (forense 14/12, auditoria): anfitrião #next-button com disabled desatualizado
    e botão interior utilizável — snapshot habilita via representante lógico, cada nextStep clica
    exatamente uma vez no interior, o avanço é observado pelo rótulo ativo (ytcp-step-label[active],
    sem texto de passo clássico), e os rádios de visibilidade VISÍVEIS mas fora do ecrã (área
    rolável do diálogo) contam como Visibilidade só no passo Visibilidade. Ligado ao fluxo real. */
test('DOM wizard Next audit: disabled host/inner-enabled clicked once per step, active-label advance, offscreen visibility radios',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1100,height:600}}),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog{display:block;padding:20px}ytcp-step-label{display:inline-block;padding:4px}ytcp-button{display:inline-block}textarea{display:block;width:400px;height:40px}button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <ytcp-uploads-dialog data-vs-upload-dialog>
        <div id="stepper"><ytcp-step-label active>Detalhes</ytcp-step-label><ytcp-step-label>Elementos do vídeo</ytcp-step-label><ytcp-step-label>Verificações</ytcp-step-label><ytcp-step-label>Visibilidade</ytcp-step-label></div>
        <section id="sec-detalhes"><textarea id="title-textarea"></textarea><textarea id="description-textarea"></textarea><button role="radio" name="NOT_MFK" aria-checked="false" id="aud-notkids">Não, não é criado para crianças</button></section>
        <section id="vis-radios" style="position:absolute;top:3000px;left:0">
          <button role="radio" name="PRIVATE" aria-checked="true">Privado</button><button role="radio" name="UNLISTED" aria-checked="false">Não listado</button><button role="radio" name="PUBLIC" aria-checked="false">Público</button>
        </section>
        <a href="https://youtu.be/abcdefghijk">Vídeo</a>
        <ytcp-button id="next-button" disabled></ytcp-button>
      </ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const setup=async page=>{
      await page.evaluate(()=>{
        window.__step=0;window.__nextClicks=0;window.__hostClicks=0;
        const labels=[...document.querySelectorAll('ytcp-step-label')];
        const goTo=n=>{window.__step=n;labels.forEach((l,i)=>{if(i===n)l.setAttribute('active','');else l.removeAttribute('active');});
          document.getElementById('sec-detalhes').hidden=n!==0;
          const nextHost=document.getElementById('next-button');nextHost.hidden=n===3;nextHost.style.display=n===3?'none':'';};
        const host=document.getElementById('next-button'),root=host.attachShadow({mode:'open'});
        root.innerHTML='<button id="next-inner">Seguinte</button>';
        root.querySelector('button').onclick=()=>{window.__nextClicks++;goTo(Math.min(3,window.__step+1));};
        host.onclick=event=>{if(event.composedPath()[0]===host)window.__hostClicks++;};
        document.getElementById('aud-notkids').onclick=e=>e.currentTarget.setAttribute('aria-checked','true');
        for(const btn of document.querySelectorAll('#vis-radios [role="radio"]'))btn.onclick=()=>{for(const other of document.querySelectorAll('#vis-radios [role="radio"]'))other.setAttribute('aria-checked',String(other===btn));};
      });
      for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    };
    // Manual: habilitado via interior, transição false->true de hasVisibility SÓ no passo Visibilidade.
    let page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel+'/videos/upload');await setup(page);
    let state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.next_enabled,true,'anfitrião disabled mas interior utilizável habilita o Seguinte');
    assert.equal(state.next_clickable,true,'representante lógico utilizável existe');
    assert.equal(state.step_active_label,'detalhes','passo ativo pelo atributo active do stepper');
    assert.match(state.step_token,/detalhes/,'o token inclui o rótulo ativo do stepper');
    assert.equal(await page.evaluate(()=>VideoStudioContent.hasVisibility()),false,'Detalhes: rádios visíveis fora do ecrã não são Visibilidade');
    assert.equal(await page.evaluate(()=>document.querySelector('[name="UNLISTED"]').getBoundingClientRect().top>=innerHeight),true,'premissa: rádio fora do ecrã (600px)');
    const tokenBefore=state.step_token;
    for(const [expectedLabel,expectedVis] of [['elementos do video',false],['verificacoes',false],['visibilidade',true]]){
      assert.deepEqual(await page.evaluate(()=>VideoStudioContent.nextStep()),{advanced:true});
      state=await page.evaluate(()=>VideoStudioContent.snapshot());
      assert.equal(state.step_active_label,expectedLabel);
      assert.equal(await page.evaluate(()=>VideoStudioContent.hasVisibility()),expectedVis,`hasVisibility em ${expectedLabel}`);
    }
    assert.equal(await page.evaluate(()=>window.__nextClicks),3,'um clique físico no interior por etapa');
    assert.equal(await page.evaluate(()=>window.__hostClicks),0,'o anfitrião disabled nunca é clicado');
    assert.notEqual(state.step_token,tokenBefore,'o token mudou com o passo ativo');
    assert.equal(state.next_present,false,'no passo Visibilidade o Seguinte some');
    await page.close();
    // Ligado ao fluxo: preencher -> 3 cliques -> privacidade escolhida apesar dos rádios fora do ecrã.
    page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel+'/videos/upload');await setup(page);
    const call=async(action,data)=>{
      if(action==='snapshot')return page.evaluate(()=>VideoStudioContent.snapshot());
      if(action==='fill_details')return page.evaluate(job=>VideoStudioContent.fillDetails(job),data.job);
      if(action==='has_visibility')return {visible:await page.evaluate(()=>VideoStudioContent.hasVisibility())};
      if(action==='next_step')return page.evaluate(()=>VideoStudioContent.nextStep());
      if(action==='set_privacy')return page.evaluate(p=>VideoStudioContent.setPrivacy(p),data.privacy);
      throw new Error('Unexpected action '+action);
    };
    const result=await completeUploadForm(call,{title:'Título do lote',description:'Descrição do lote',privacy:'unlisted',allow_publish:false,channel_id:channel});
    assert.equal(result.saved,false);
    assert.equal(await page.evaluate(()=>window.__nextClicks),3,'fluxo: um clique por etapa, sem repetições');
    assert.equal(await page.evaluate(()=>window.__hostClicks),0,'fluxo: anfitrião disabled intocado');
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).privacy,'unlisted','privacidade escolhida no passo Visibilidade');
    await page.close();
    await context.close();
  }finally{await browser.close();}
});

/** Seguinte duplicado (auditoria 14/12): clone FORA do ecrã com o mesmo id + anfitrião no ecrã com
    disabled desatualizado e interior em shadow utilizável — grupos lógicos colapsam a um, vence o
    representante no ecrã, exatamente 1 clique físico por transição e 0 no clone. Rádios de
    visibilidade fora do ecrã antes do passo 3 e no ecrã no passo 3: hasVisibility false->true. */
test('DOM wizard Next audit: duplicated offscreen clone + shadow host/inner, exactly one physical click, visibility transition',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1100,height:600}}),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>ytcp-uploads-dialog{display:block;padding:20px}ytcp-step-label{display:inline-block;padding:4px}ytcp-button{display:inline-block}textarea{display:block;width:400px;height:40px}button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <ytcp-uploads-dialog data-vs-upload-dialog>
        <div id="stepper"><ytcp-step-label active>Detalhes</ytcp-step-label><ytcp-step-label>Elementos do vídeo</ytcp-step-label><ytcp-step-label>Verificações</ytcp-step-label><ytcp-step-label>Visibilidade</ytcp-step-label></div>
        <section id="vis-radios" style="position:absolute;top:3000px;left:0">
          <button role="radio" name="PRIVATE" aria-checked="true">Privado</button><button role="radio" name="UNLISTED" aria-checked="false">Não listado</button><button role="radio" name="PUBLIC" aria-checked="false">Público</button>
        </section>
        <section><textarea id="title-textarea"></textarea><textarea id="description-textarea"></textarea></section>
        <a href="https://youtu.be/abcdefghijk">Vídeo</a>
        <ytcp-button id="next-button" disabled></ytcp-button>
        <button id="next-button" style="position:absolute;top:3000px;left:0">Seguinte</button>
      </ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel+'/videos/upload');
    await page.evaluate(()=>{
      window.__step=0;window.__innerClicks=0;window.__cloneClicks=0;window.__radioClicks=0;
      const labels=[...document.querySelectorAll('ytcp-step-label')];
      const host=document.querySelector('ytcp-button#next-button'),root=host.attachShadow({mode:'open'});
      root.innerHTML='<button id="next-inner">Seguinte</button>';
      const clone=document.querySelector('button#next-button');
      const goTo=n=>{window.__step=n;labels.forEach((l,i)=>{if(i===n)l.setAttribute('active','');else l.removeAttribute('active');});
        host.hidden=n===3;clone.hidden=n===3;
        if(n===3){const vis=document.getElementById('vis-radios');vis.style.position='';vis.style.top='';}};
      root.querySelector('button').onclick=()=>{window.__innerClicks++;goTo(Math.min(3,window.__step+1));};
      clone.onclick=()=>window.__cloneClicks++;
      for(const btn of document.querySelectorAll('#vis-radios [role="radio"]'))btn.onclick=()=>{window.__radioClicks++;for(const other of document.querySelectorAll('#vis-radios [role="radio"]'))other.setAttribute('aria-checked',String(other===btn));};
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    let state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.next_enabled,true,'duplicado colapsado: utilizável no ecrã habilita');
    assert.equal(state.next_clickable,true);
    assert.equal(await page.evaluate(()=>VideoStudioContent.hasVisibility()),false,'antes do passo 3: rádios fora do ecrã não contam');
    for(const expectedVis of [false,false,true]){
      assert.deepEqual(await page.evaluate(()=>VideoStudioContent.nextStep()),{advanced:true});
      assert.equal(await page.evaluate(()=>VideoStudioContent.hasVisibility()),expectedVis);
    }
    assert.equal(await page.evaluate(()=>window.__innerClicks),3,'um clique físico por transição no interior no ecrã');
    assert.equal(await page.evaluate(()=>window.__cloneClicks),0,'o clone fora do ecrã nunca é clicado');
    state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.step_active_label,'visibilidade');
    assert.equal(state.visibility_step_present,true);
    assert.equal(await page.evaluate(()=>{const r=document.querySelector('[name="UNLISTED"]').getBoundingClientRect();return r.top<innerHeight&&r.bottom>0;}),true,'no passo 3 os rádios estão no ecrã');
    const privacy=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
    assert.equal(privacy.privacy,'unlisted');
    assert.equal(await page.evaluate(()=>window.__radioClicks),1,'privacidade: exatamente um clique no rádio');
  }finally{await browser.close();}
});

/** Guardar do wizard com 2 candidatos (forense 14/12, job dd39916c): o anfitrião #done-button
    utilizável cuja etiqueta vive em shadow FECHADA (saveLabelKey=null no anfitrião) não colapsava
    com um clone «Guardar» fora do ecrã noutra árvore (sem id, sem contenção) — 2 grupos lógicos
    recusavam mesmo com um único Guardar utilizável NO ECRÃ. Correção: grupos por contenção/id
    efetivo, primeiro os utilizáveis no ecrã (offscreen ignorado havendo um no ecrã); dois Guardar
    distintos NO ECRÃ continuam a recusar com dump; o chip «Guardado como privado» nunca é candidato. */
test('DOM wizard save 2cand: closed-shadow host + offscreen clone clicks once on screen, two onscreen Guardar refuse with dump, chip is not a candidate',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1100,height:900}}),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>
      ytcp-uploads-dialog{display:block;position:relative;min-height:420px;padding:20px}ytcp-button{display:inline-block;min-height:28px}button{margin:4px}</style>
      <div data-vs-channel-name>Canal de teste</div><div data-vs-channel-navigation><a href="/channel/${channel}">Canal</a></div>
      <ytcp-uploads-dialog data-vs-upload-dialog>
        <button role="radio" name="UNLISTED" aria-checked="true">Não listado</button>
        <div id="save-slot"></div>
        <a href="https://youtu.be/abcdefghijk">Vídeo</a>
      </ytcp-uploads-dialog>`;
    await context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/channel/'+channel+'/videos/upload');
    await page.evaluate(()=>{
      window.saveClicks={};
      document.querySelector('ytcp-uploads-dialog').addEventListener('click',event=>{
        const el=event.composedPath().find(n=>n.nodeType===1&&n.dataset?.clickId);
        if(!el)return;
        window.saveClicks[el.dataset.clickId]=(window.saveClicks[el.dataset.clickId]||0)+1;
      });
      window.__resetSaveClicks=()=>{window.saveClicks={};};
      window.__totalClicks=()=>Object.values(window.saveClicks).reduce((a,b)=>a+b,0);
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const job={allow_publish:true,privacy:'unlisted',title:'T',video_id:'abcdefghijk'};
    const save=()=>page.evaluate(j=>VideoStudioContent.save(j),job);
    const clicks=()=>page.evaluate(()=>window.saveClicks);
    // (a1+c) Mecanismo ao vivo: rodapé #done-button utilizável com etiqueta só na sombra fechada
    // (anfitrião sem texto legível) + clone «Guardar» fora do ecrã noutra árvore e sem id + chip
    // «Guardado como privado» e X no topo. Um único grupo utilizável no ecrã: clique aí, uma vez.
    await page.evaluate(()=>{
      document.getElementById('save-slot').innerHTML=
        '<button id="saved-chip" data-click-id="chip" aria-label="Guardado como privado">Guardado como privado</button>'
        +'<button id="wiz-x" data-click-id="wiz-x" aria-label="Fechar">×</button>'
        +'<ytcp-button id="done-button" data-click-id="save-host" style="position:absolute;bottom:12px;right:12px"></ytcp-button>'
        +'<button data-click-id="save-clone" style="position:absolute;left:-9999px;top:0">Guardar</button>';
      const host=document.querySelector('ytcp-button#done-button'),root=host.attachShadow({mode:'closed'});
      root.innerHTML='<button data-click-id="save-inner-closed">Guardar</button>';
      window.__resetSaveClicks();
    });
    assert.equal(await page.evaluate(()=>VideoStudioContent.snapshot().save_present),true,'(a1) Guardar presente');
    const saved1=await save();
    assert.equal(saved1.clicked,true,'(a1) um grupo utilizável no ecrã não lança por clone fora do ecrã');
    assert.equal(await page.evaluate(()=>window.__totalClicks()),1,`(a1) exatamente um clique físico (${JSON.stringify(await clicks())})`);
    assert.equal((await clicks())['save-clone']||0,0,'(a1) clone fora do ecrã nunca clicado');
    assert.equal((await clicks())['chip']||0,0,'(c) chip «Guardado como privado» nunca é candidato nem clicado');
    assert.equal((await clicks())['wiz-x']||0,0,'(a1) X do topo nunca clicado');
    assert.deepEqual(await page.evaluate(()=>globalThis.__vsSaveState?.saveIntent),{video_id:'abcdefghijk',title:'T',privacy:'unlisted'},'(a1) saveIntent registado antes do clique');
    // (a2) Anfitrião+sombra aberta com anfitrião disabled desatualizado + clone fora do ecrã com o
    // mesmo id/texto: exatamente um clique físico no botão interior NO ECRÃ, nunca disabled nem clone.
    await page.evaluate(()=>{
      document.getElementById('save-slot').innerHTML=
        '<ytcp-button id="done-button" data-click-id="save-host2" disabled style="position:absolute;bottom:12px;right:12px"></ytcp-button>'
        +'<button id="done-button" data-click-id="save-clone2" style="position:absolute;left:-9999px;top:0">Guardar</button>';
      const host=document.querySelector('ytcp-button#done-button'),root=host.attachShadow({mode:'open'});
      root.innerHTML='<button id="save-inner2" data-click-id="save-inner">Guardar</button>';
      window.__resetSaveClicks();
    });
    const saved2=await save();
    assert.equal(saved2.clicked,true,'(a2) save sem lançar por duplicados');
    assert.equal(await page.evaluate(()=>window.__totalClicks()),1,`(a2) exatamente um clique físico (${JSON.stringify(await clicks())})`);
    assert.equal((await clicks())['save-inner']||0,1,'(a2) um clique no interior no ecrã');
    assert.equal((await clicks())['save-clone2']||0,0,'(a2) clone fora do ecrã nunca clicado');
    assert.equal((await clicks())['save-host2']||0,0,'(a2) anfitrião disabled nunca clicado');
    // (b) Dois Guardar distintos NO ECRÃ (cabeçalho + rodapé #done-button): recusa, zero cliques,
    // dump dos candidatos à frente na mensagem; chip presente continua fora do dump.
    await page.evaluate(()=>{
      document.getElementById('save-slot').innerHTML=
        '<button id="saved-chip" data-click-id="chip" aria-label="Guardado como privado">Guardado como privado</button>'
        +'<button id="save-header" data-click-id="save-header">Guardar</button>'
        +'<button id="done-button" data-click-id="save-footer" style="position:absolute;bottom:12px;right:12px">Guardar</button>';
      window.__resetSaveClicks();
    });
    const debug=await page.evaluate(()=>VideoStudioContent.snapshot({debug_next:true}));
    assert.match(String(debug.save_button_debug||''),/save-header/,'(b) snapshot debug expõe os candidatos a Guardar');
    assert.match(String(debug.save_button_debug||''),/onScreen=1/,'(b) dump diz quem está no ecrã');
    assert.doesNotMatch(String(debug.save_button_debug||''),/Guardado como privado/,'(c) chip fora dos candidatos do dump');
    const failure=await save().then(()=>null,error=>String(error?.message||error));
    assert.ok(failure,'(b) dois Guardar no ecrã têm de recusar');
    assert.match(failure,/Não foi possível identificar o botão final de Guardar\/Publicar com segurança \(2 candidatos\)/,'(b) recusa por ambiguidade');
    assert.ok(failure.indexOf('Candidatos:')>=0&&failure.indexOf('Candidatos:')<400,`(b) dump dos candidatos à frente na mensagem: ${failure.slice(0,200)}`);
    assert.match(failure,/save-header/,'(b) dump inclui o Guardar do cabeçalho');
    assert.match(failure,/done-button/,'(b) dump inclui o Guardar do rodapé');
    assert.match(failure,/rect=/,'(b) dump inclui retângulos');
    assert.match(failure,/effId=/,'(b) dump inclui o id efetivo de cada candidato');
    assert.match(failure,/pairs=\[[^\]]*:distinct/,'(b) dump traz a razão par-a-par do agrupamento');
    assert.equal(await page.evaluate(()=>window.__totalClicks()),0,'(b) zero cliques em ambiguidade');
    assert.deepEqual(await clicks(),{},'(b) nenhum botão clicado');
    // (d) Guardar e Publicar distintos NO ECRÃ: ações diferentes nunca se fundem — recusa, 0 cliques.
    await page.evaluate(()=>{
      document.getElementById('save-slot').innerHTML=
        '<button id="publish-other" data-click-id="save-publish">Publicar</button>'
        +'<button id="done-button" data-click-id="save-footer-d" style="position:absolute;bottom:12px;right:12px">Guardar</button>';
      window.__resetSaveClicks();
    });
    const failureD=await save().then(()=>null,error=>String(error?.message||error));
    assert.ok(failureD,'(d) Guardar+Publicar no ecrã têm de recusar');
    assert.match(failureD,/\(2 candidatos\)/,'(d) recusa por ambiguidade entre ações');
    assert.match(failureD,/publish-other/,'(d) dump inclui o Publicar');
    assert.match(failureD,/key-conflict/,'(d) razão par-a-par assinala o conflito de ação');
    assert.equal(await page.evaluate(()=>window.__totalClicks()),0,'(d) zero cliques');
    // (e) Dois #done-button NO ECRÃ (mesmo id efetivo, mesma etiqueta) + clone abaixo da dobra:
    // um só grupo lógico no ecrã — exatamente um clique no ecrã, clone nunca clicado.
    await page.evaluate(()=>{
      document.getElementById('save-slot').innerHTML=
        '<button id="done-button" data-click-id="done-b">Guardar</button>'
        +'<button id="done-button" data-click-id="done-a" style="position:absolute;bottom:12px;right:12px">Guardar</button>'
        +'<button data-click-id="done-clone" style="position:absolute;top:3000px;left:0">Guardar</button>';
      window.__resetSaveClicks();
    });
    const savedE=await save();
    assert.equal(savedE.clicked,true,'(e) mesmo id efetivo no ecrã não recusa');
    assert.equal(await page.evaluate(()=>window.__totalClicks()),1,`(e) exatamente um clique (${JSON.stringify(await clicks())})`);
    assert.equal(((await clicks())['done-a']||0)+((await clicks())['done-b']||0),1,'(e) clique só num #done-button no ecrã');
    assert.equal((await clicks())['done-clone']||0,0,'(e) clone abaixo da dobra nunca clicado');
  }finally{await browser.close();}
});

/** Fluxo (crítico 14/12): confirmação pós-Guardar em blocos enquanto o Studio processa com o
    diálogo aberto; privacidade do wizard repetida até reler o valor (dropdown abre e só o 2.º
    set_privacy escolhe); retoma já em Visibilidade com valores iguais salta Anterior/preenchimento,
    e com valores diferentes o laço Anterior segue intacto. Relógio falso injetado (callbacks.clock/pause). */
test('DOM flow confirm blocks while processing, wizard privacy repeats until reread, resume shortcut only when values match',async()=>{
  const PAGES=['Detalhes','Elementos do vídeo','Verificações','Visibilidade'];
  const makeWizard=({startStep=0,privacyMode='radio',confirmAtPoll=null,confirmPhase='processing_queued',dialogDuringConfirm=true,titleMismatch=false}={})=>{
    let step=startStep,privacy='private',audience=false,menuOpen=false,saved=false;
    const log=[],counts={previous:0,fill:0,next:0,setPrivacy:0,save:0,confirm:0,showContent:0};
    let now=0;
    const job={title:'Título do lote',description:'Descrição do lote',privacy:'unlisted',allow_publish:true};
    const call=async(action,data)=>{
      if(action==='snapshot'){
        const duringConfirm=saved&&confirmAtPoll!=null;
        return {
          step_token:`${step}`,step_active_label:PAGES[step].toLowerCase(),current_step_text:PAGES[step],
          next_enabled:step<3,next_present:step<3,save_enabled:step===3,save_present:step===3,
          title_field_present:true,description_field_present:true,
          title:titleMismatch?'Outro título':job.title,description:job.description,
          audience_not_for_kids:audience,audience_kids_selected:false,
          privacy,video_id:'abcdefghijk',form_ready:true,edit_form:false,
          upload_dialog:duringConfirm?dialogDuringConfirm:step>=0,
          phase:duringConfirm?confirmPhase:'uploading',playlist_picker_open:false,details_ready:step===0,
          previous_enabled:true,previous_clickable:true,previous_present:true,
          row_matched:false,content_ready:false,percent:1,
        };
      }
      if(action==='fill_details'){counts.fill++;audience=true;log.push('details');return {audience_selected:true};}
      if(action==='has_visibility')return {visible:step===3};
      if(action==='next_step'){counts.next++;log.push('next');step=Math.min(3,step+1);return {advanced:true};}
      if(action==='previous_step'){counts.previous++;log.push('previous');step=Math.max(0,step-1);return {back:true};}
      if(action==='set_privacy'){
        counts.setPrivacy++;
        if(privacyMode==='dropdown'&&!menuOpen){menuOpen=true;log.push('privacy-open');return {dropdown_opening:true};}
        privacy=data.privacy;log.push('privacy-set');return {privacy};
      }
      if(action==='save'){counts.save++;saved=true;log.push('save');return {clicked:true};}
      if(action==='confirm_saved'){
        counts.confirm++;
        const confirmed=confirmAtPoll!=null?counts.confirm>=confirmAtPoll:true;
        return confirmed?{confirmed:true,video_id:'abcdefghijk',privacy:'unlisted',evidence:'video_row'}:{confirmed:false,video_id:'abcdefghijk',privacy:null};
      }
      if(action==='show_content'){counts.showContent++;log.push('show-content');return {opened:true};}
      if(action==='close_notice'){log.push('close-notice');return {closed:true};}
      throw new Error('Unexpected action '+action);
    };
    const callbacks={clock:()=>now,pause:async()=>{now+=1000;}};
    return {call,job,counts,log,callbacks,now:()=>now};
  };
  // (1) Confirmação: diálogo aberto + phase processing_queued durante >1 bloco de 60 s; a prova
  // (linha, com diálogo então fechado) só aparece na sondagem 75 — tem de sobreviver ao bloco 1.
  {
    const wiz=makeWizard({privacyMode:'radio',confirmAtPoll:75,confirmPhase:'processing_queued',dialogDuringConfirm:true});
    // Diálogo fecha quando a prova aparece: a partir da sondagem 75 o snapshot já não tem diálogo.
    const call=async(action,data)=>{
      if(action==='snapshot'&&wiz.counts.confirm>=75){
        const state=await wiz.call(action,data);return {...state,upload_dialog:false,phase:'complete',row_matched:true,content_ready:true};
      }
      return wiz.call(action,data);
    };
    const result=await completeUploadForm(call,{...wiz.job},{...wiz.callbacks});
    assert.equal(result.saved,true,'(1) confirmação em blocos sobrevive ao processamento');
    assert.ok(wiz.counts.confirm>60,`(1) a confirmação cruzou o bloco de 60 s (${wiz.counts.confirm} sondagens)`);
    assert.equal(wiz.counts.save,1,'(1) um só clique Guardar');
  }
  // (1b) Sem processamento nem diálogo, um bloco basta: nunca confirma → timeout do bloco, sem repetir blocos.
  {
    const wiz=makeWizard({privacyMode:'radio',confirmAtPoll:100000,confirmPhase:'uploading',dialogDuringConfirm:false});
    const call=async(action,data)=>{
      if(action==='snapshot'){const state=await wiz.call(action,data);return {...state,upload_dialog:false,phase:'uploading',form_ready:true};}
      return wiz.call(action,data);
    };
    await assert.rejects(()=>completeUploadForm(call,{...wiz.job},{...wiz.callbacks}),/não confirmou a resposta a Guardar\/Publicar em/,'(1b) sem processamento não estende blocos');
    assert.ok(wiz.counts.confirm>=55&&wiz.counts.confirm<=70,`${wiz.counts.confirm} registos(1 bloco)`);
  }
  // (2) Privacidade do wizard em dropdown: 1.º set_privacy só abre; o fluxo repete até reler 'unlisted'.
  {
    const wiz=makeWizard({privacyMode:'dropdown'});
    const result=await completeUploadForm(wiz.call,{...wiz.job},{...wiz.callbacks});
    assert.equal(result.saved,true,'(2) privacidade repetida até reler o valor do lote');
    assert.ok(wiz.counts.setPrivacy>=2,`(2) set_privacy repetido (${wiz.counts.setPrivacy}×)`);
    assert.deepEqual(wiz.log.filter(entry=>entry.startsWith('privacy')),['privacy-open','privacy-set'],'(2) abriu e depois escolheu');
  }
  // (3) Retoma já em Visibilidade com valores iguais: zero Anterior, zero preenchimento, zero Seguintes.
  {
    const wiz=makeWizard({startStep:3,privacyMode:'radio'});
    // Audiência já certa na leitura inicial (retoma de tentativa anterior já preenchida).
    const call=async(action,data)=>{
      if(action==='snapshot'){const state=await wiz.call(action,data);return {...state,audience_not_for_kids:true,audience_kids_selected:false};}
      return wiz.call(action,data);
    };
    const result=await completeUploadForm(call,{...wiz.job,resume_preparation:true},{...wiz.callbacks});
    assert.equal(result.saved,true,'(3) atalho Visibilidade guarda direto');
    assert.equal(wiz.counts.previous,0,'(3) nenhum clique Anterior');
    assert.equal(wiz.counts.fill,0,'(3) nenhum preenchimento repetido');
    assert.equal(wiz.counts.next,0,'(3) nenhum Seguinte');
    assert.equal(wiz.counts.save,1,'(3) um clique Guardar');
  }
  // (3b) Retoma em Visibilidade com título DIFERENTE: o atalho não se aplica — laço Anterior intacto.
  {
    const wiz=makeWizard({startStep:3,privacyMode:'radio',titleMismatch:true});
    const call=async(action,data)=>{
      if(action==='snapshot'){const state=await wiz.call(action,data);return {...state,audience_not_for_kids:true,audience_kids_selected:false};}
      if(action==='fill_details'){wiz.log.push('details-x');return wiz.call(action,data);}
      return wiz.call(action,data);
    };
    const result=await completeUploadForm(call,{...wiz.job,resume_preparation:true},{...wiz.callbacks});
    assert.equal(result.saved,true,'(3b) sem atalho, o caminho normal completa');
    assert.ok(wiz.counts.previous>=1,`(3b) laço Anterior usado (${wiz.counts.previous}×)`);
    assert.ok(wiz.counts.fill>=1,'(3b) preenchimento normal refeito');
  }
});

/** Matriz da visibilidade «Pendente» na página de edição (forense dd39916c 14/12): gatilho
    Pendente no anfitrião + listbox; a releitura tem de vir da opção ASSINALADA (aria-selected
    na sombra), nunca do texto «Pendente». Cobre: null inicial, abertura em 2 chamadas, menu
    lento sem toggle (1 clique), checked divergente/duplo, dois rótulos, dois gatilhos e o
    critério rival (clique registado: menu fechado + texto mudou de «Pendente»). */
test('DOM edit visibility Pendente: checked-option readback, slow menu anti-toggle, negatives, click-registered rival',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const channel='UC'+'a'.repeat(22);
    const shell=visHtml=>`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}button{margin:4px}ytcp-video-visibility-select{display:block;min-height:28px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <div id="aud-summary"><span>Não criado para crianças</span><span>Definido por si</span></div>
      <textarea id="title-textarea">Título do lote</textarea>
      <div id="description-textarea" contenteditable="true">Descrição do lote</div>
      ${visHtml}
      <button id="done-button" disabled>Guardar</button>`;
    const load=async(html,setup)=>{
      const context=await browser.newContext();
      await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
      const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
      if(setup)await page.evaluate(setup);
      for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
      return {context,page};
    };
    const hostSetup=markMode=>()=>{
      const host=document.getElementById('vis-host');
      const root=host.attachShadow({mode:'open'});
      root.innerHTML='<div id="vis-btn" role="button" aria-haspopup="listbox" aria-expanded="false">Pendente</div>'
        +'<div id="vis-menu" role="listbox" hidden>'
        +'<button role="option" id="opt-private">Privado</button><button role="option" id="opt-unlisted">Não listado</button><button role="option" id="opt-public">Público</button></div>';
      const btn=root.querySelector('#vis-btn'),menu=root.querySelector('#vis-menu');
      window.__triggerClicks=0;
      btn.onclick=()=>{window.__triggerClicks++;menu.hidden=!menu.hidden;btn.setAttribute('aria-expanded',String(!menu.hidden));};
      for(const key of ['private','unlisted','public']){
        root.querySelector('#opt-'+key).onclick=()=>{
          for(const other of menu.querySelectorAll('[role="option"]'))other.removeAttribute('aria-selected');
          root.querySelector('#opt-'+key).setAttribute('aria-selected','true');
          menu.hidden=true;btn.setAttribute('aria-expanded','false');
        };
      }
    };
    // (1)+(2) Forma ao vivo: Pendente -> null; call1 abre; call2 clica a opção que NÃO muda o
    // texto (só aria-selected na sombra) -> snapshot relê unlisted pela opção assinalada.
    {
      const {context,page}=await load(shell('<ytcp-video-visibility-select id="vis-host"></ytcp-video-visibility-select>'),hostSetup());
      const ev=fn=>page.evaluate(fn);
      let state=await ev(()=>VideoStudioContent.snapshot());
      assert.equal(state.single_page_edit,true,'(1) página única');
      assert.equal(state.privacy_dropdown_present,true,'(1) dropdown presente com «Pendente»');
      assert.equal(state.privacy,null,'(1) «Pendente» sem opção assinalada lê null, nunca unlisted');
      const first=await ev(()=>VideoStudioContent.setPrivacy('unlisted'));
      assert.equal(first.dropdown_opening,true,'(2) 1.ª chamada só abre a lista');
      assert.notEqual(first.already,true,'(2) «Pendente» nunca devolve already');
      assert.equal(await ev(()=>document.getElementById('vis-host').shadowRoot.querySelector('#vis-menu').hidden),false,'(2) menu aberto na sombra');
      assert.equal((await ev(()=>VideoStudioContent.snapshot())).privacy,null,'(2) menu aberto sem seleção continua null');
      const second=await ev(()=>VideoStudioContent.setPrivacy('unlisted'));
      assert.equal(second.privacy,'unlisted','(2) releitura pela opção aria-selected');
      assert.equal(second.via,'dropdown_option');
      state=await ev(()=>VideoStudioContent.snapshot());
      assert.equal(state.privacy,'unlisted','(2) snapshot relê unlisted com o gatilho ainda «Pendente»');
      assert.equal(await ev(()=>window.__triggerClicks),1,'(2) um só clique no gatilho');
      // Negativos de checked: dois assinalados distintos -> null; um -> esse valor.
      await ev(()=>{
        const root=document.getElementById('vis-host').shadowRoot;
        root.querySelector('#opt-private').setAttribute('aria-selected','true');
      });
      assert.equal((await ev(()=>VideoStudioContent.snapshot())).privacy,null,'dois checked distintos -> null');
      await ev(()=>{
        const root=document.getElementById('vis-host').shadowRoot;
        root.querySelector('#opt-unlisted').removeAttribute('aria-selected');
      });
      assert.equal((await ev(()=>VideoStudioContent.snapshot())).privacy,'private','checked único privado relê private');
      // Dois rótulos de privacidade no texto do gatilho -> null.
      await ev(()=>{
        const root=document.getElementById('vis-host').shadowRoot;
        root.querySelector('#opt-private').removeAttribute('aria-selected');
        root.querySelector('#vis-btn').textContent='Não listado Privado';
      });
      assert.equal((await ev(()=>VideoStudioContent.snapshot())).privacy,null,'dois rótulos no gatilho -> null');
      // Dois gatilhos -> null e dropdown_present=false.
      await ev(()=>{
        const host=document.createElement('ytcp-video-visibility-select');host.id='vis-host-2';document.body.append(host);
        host.attachShadow({mode:'open'}).innerHTML='<div role="button" aria-haspopup="listbox">Público</div>';
      });
      state=await ev(()=>VideoStudioContent.snapshot());
      assert.equal(state.privacy,null,'dois gatilhos -> null');
      assert.equal(state.privacy_dropdown_present,false,'dois gatilhos -> present=false');
      await context.close();
    }
    // Menu lento (3 sondagens): exatamente UM clique no gatilho (anti-toggle).
    {
      const {context,page}=await load(shell('<ytcp-video-visibility-select id="vis-host"></ytcp-video-visibility-select>'),()=>{
        const host=document.getElementById('vis-host');
        const root=host.attachShadow({mode:'open'});
        root.innerHTML='<div id="vis-btn" role="button" aria-haspopup="listbox" aria-expanded="false">Pendente</div>'
          +'<div id="vis-menu" role="listbox" hidden><button role="option" id="opt-unlisted">Não listado</button><button role="option" id="opt-private">Privado</button></div>';
        const btn=root.querySelector('#vis-btn'),menu=root.querySelector('#vis-menu');
        window.__tc=0;
        btn.onclick=()=>{
          window.__tc++;
          if(window.__pending||!menu.hidden){window.__pending=false;menu.hidden=true;btn.setAttribute('aria-expanded','false');return;}
          window.__pending=true;
          setTimeout(()=>{window.__pending=false;menu.hidden=false;btn.setAttribute('aria-expanded','true');},650);
        };
        root.querySelector('#opt-unlisted').onclick=()=>{
          root.querySelector('#opt-unlisted').setAttribute('aria-selected','true');
          menu.hidden=true;btn.setAttribute('aria-expanded','false');
        };
      });
      let result=null;
      for(let i=0;i<16&&!(result&&result.privacy==='unlisted');i++){
        result=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
        if(result.privacy!=='unlisted')await page.waitForTimeout(250);
      }
      assert.equal(result.privacy,'unlisted','menu lento: seleção relida');
      assert.equal(await page.evaluate(()=>window.__tc),1,'menu lento (poll 3): exatamente 1 clique no gatilho, sem toggle');
      assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).privacy,'unlisted');
      await context.close();
    }
    // Critério rival: opção não muda texto para rótulo nem assinala — muda de «Pendente» para
    // «✓» e fecha o menu -> clique registado relê o valor pedido.
    {
      const {context,page}=await load(shell('<ytcp-video-visibility-select id="vis-host"></ytcp-video-visibility-select>'),()=>{
        const host=document.getElementById('vis-host');
        const root=host.attachShadow({mode:'open'});
        root.innerHTML='<div id="vis-btn" role="button" aria-haspopup="listbox" aria-expanded="false">Pendente</div>'
          +'<div id="vis-menu" role="listbox" hidden><button role="option" id="opt-unlisted">Não listado</button><button role="option" id="opt-private">Privado</button></div>';
        const btn=root.querySelector('#vis-btn'),menu=root.querySelector('#vis-menu');
        btn.onclick=()=>{menu.hidden=!menu.hidden;btn.setAttribute('aria-expanded',String(!menu.hidden));};
        root.querySelector('#opt-unlisted').onclick=()=>{menu.hidden=true;btn.setAttribute('aria-expanded','false');btn.textContent='✓';};
      });
      const first=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
      assert.equal(first.dropdown_opening,true,'rival: 1.ª abre');
      const second=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
      assert.equal(second.click_registered,true,'rival: menu fechado + texto mudou de «Pendente» = registado');
      assert.equal(second.privacy,'unlisted','rival: valor do pedido via evidência');
      assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).privacy,'unlisted','rival: snapshot subsequente mantém');
      await context.close();
    }
  }finally{await browser.close();}
});

/** Desativado a processar falha JÁ com retrato e zero cliques; escada CDP: sintético inerte no
    gatilho/opção escala UMA vez para coordenadas verificadas (rato real no teste = pouso CDP). */
test('DOM edit visibility: disabled fail-fast with dump and CDP trigger/option rungs land once',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const channel='UC'+'a'.repeat(22);
    const shell=visHtml=>`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}button{margin:4px}ytcp-video-visibility-select{display:block;min-height:28px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <div id="aud-summary"><span>Não criado para crianças</span><span>Definido por si</span></div>
      <textarea id="title-textarea">Título do lote</textarea>
      <div id="description-textarea" contenteditable="true">Descrição do lote</div>
      ${visHtml}
      <button id="done-button" disabled>Guardar</button>`;
    const load=async(setup)=>{
      const context=await browser.newContext();
      await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:shell('<ytcp-video-visibility-select id="vis-host"></ytcp-video-visibility-select>')}));
      const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
      await page.evaluate(setup);
      for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
      return {context,page};
    };
    // (c) Desativado a processar: erro estaged imediato com dump, zero cliques.
    {
      const {context,page}=await load(()=>{
        const host=document.getElementById('vis-host');
        const root=host.attachShadow({mode:'open'});
        root.innerHTML='<div id="vis-btn" role="button" aria-haspopup="listbox" aria-expanded="false" disabled aria-disabled="true">Pendente</div>'
          +'<div id="vis-menu" role="listbox" hidden><button role="option" id="opt-unlisted">Não listado</button></div>';
        const btn=root.querySelector('#vis-btn');
        window.__tc=0;window.__opt=0;
        btn.onclick=()=>{window.__tc++;};
        root.querySelector('#opt-unlisted').onclick=()=>{window.__opt++;};
      });
      const state=await page.evaluate(()=>VideoStudioContent.snapshot());
      assert.equal(state.privacy,null,'desativado: privacy null');
      assert.equal(state.privacy_dropdown_present,true,'desativado: dropdown presente (mas inutilizável)');
      await assert.rejects(()=>page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted')),/visibilidade-desativada[\s\S]*disabled=1/,'desativado: falha estaged com dump');
      assert.equal(await page.evaluate(()=>window.__tc),0,'desativado: zero cliques no gatilho');
      assert.equal(await page.evaluate(()=>window.__opt),0,'desativado: zero cliques na opção');
      await context.close();
    }
    // CDP no gatilho: sintético inerte (só trusted abre); após a espera anti-toggle o conteúdo
    // devolve coordenadas do centro verificadas e o pouso real abre o menu.
    {
      const {context,page}=await load(()=>{
        window.__trustedOnly=true;
        const host=document.getElementById('vis-host');
        const root=host.attachShadow({mode:'open'});
        root.innerHTML='<div id="vis-btn" role="button" aria-haspopup="listbox" aria-expanded="false">Pendente</div>'
          +'<div id="vis-menu" role="listbox" hidden><button role="option" id="opt-unlisted">Não listado</button><button role="option" id="opt-private">Privado</button></div>';
        const btn=root.querySelector('#vis-btn'),menu=root.querySelector('#vis-menu');
        window.__synthetic=0;window.__trusted=0;
        btn.onclick=event=>{
          if(event.isTrusted)window.__trusted++;else window.__synthetic++;
          if(!event.isTrusted)return;
          menu.hidden=false;btn.setAttribute('aria-expanded','true');
        };
        root.querySelector('#opt-unlisted').onclick=()=>{
          root.querySelector('#opt-unlisted').setAttribute('aria-selected','true');
          menu.hidden=true;btn.setAttribute('aria-expanded','false');
        };
      });
      let request=null;
      for(let i=0;i<12&&!request;i++){
        const result=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
        if(result.cdp_click_request)request=result.cdp_click_request;
        else await page.waitForTimeout(400);
      }
      assert.ok(request,'CDP gatilho: pedido emitido após sintético inerte');
      assert.equal(request.kind,'trigger');
      assert.ok(Number.isFinite(request.x)&&Number.isFinite(request.y),'CDP gatilho: coordenadas finitas');
      assert.equal(await page.evaluate(()=>window.__synthetic),1,'CDP gatilho: sintético uma só vez');
      await page.mouse.click(request.x,request.y);
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(()=>window.__trusted),1,'CDP gatilho: pouso trusted uma vez');
      assert.equal(await page.evaluate(()=>document.getElementById('vis-host').shadowRoot.querySelector('#vis-menu').hidden),false,'CDP gatilho: menu aberto pelo pouso');
      const result=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
      assert.equal(result.privacy,'unlisted','CDP gatilho: opção seguinte seleciona');
      await context.close();
    }
    // CDP na opção: sintético na opção inerte com menu aberto -> pedido CDP na mesma chamada;
    // pouso real marca aria-selected e a releitura checked confirma.
    {
      const {context,page}=await load(()=>{
        window.__optTrustedOnly=true;
        const host=document.getElementById('vis-host');
        const root=host.attachShadow({mode:'open'});
        root.innerHTML='<div id="vis-btn" role="button" aria-haspopup="listbox" aria-expanded="false">Pendente</div>'
          +'<div id="vis-menu" role="listbox" hidden><button role="option" id="opt-unlisted">Não listado</button><button role="option" id="opt-private">Privado</button></div>';
        const btn=root.querySelector('#vis-btn'),menu=root.querySelector('#vis-menu');
        window.__optSynthetic=0;
        btn.onclick=()=>{menu.hidden=!menu.hidden;btn.setAttribute('aria-expanded',String(!menu.hidden));};
        root.querySelector('#opt-unlisted').onclick=event=>{
          if(!event.isTrusted){window.__optSynthetic++;return;}
          root.querySelector('#opt-unlisted').setAttribute('aria-selected','true');
          menu.hidden=true;btn.setAttribute('aria-expanded','false');
        };
      });
      const first=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
      assert.equal(first.dropdown_opening,true,'CDP opção: 1.ª abre');
      const second=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
      assert.ok(second.cdp_click_request,'CDP opção: pedido imediato após sintético inerte');
      assert.equal(second.cdp_click_request.kind,'option');
      assert.equal(await page.evaluate(()=>window.__optSynthetic),1,'CDP opção: sintético uma vez');
      await page.mouse.click(second.cdp_click_request.x,second.cdp_click_request.y);
      await page.waitForTimeout(200);
      assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).privacy,'unlisted','CDP opção: checked relido no snapshot');
      await context.close();
    }
  }finally{await browser.close();}
});

/** Ramo <select> nativo da visibilidade: placeholder sem valor lê null; setPrivacy muda o
    selectedIndex + dispara input/change e a releitura devolve o valor (via:'select'). */
test('DOM edit visibility native select: placeholder reads null, setPrivacy selects and rereads via select',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const html=`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px}select{display:block;margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <div id="aud-summary"><span>Não criado para crianças</span><span>Definido por si</span></div>
      <textarea id="title-textarea">Título do lote</textarea>
      <div id="description-textarea" contenteditable="true">Descrição do lote</div>
      <select id="vis-select" aria-label="Visibilidade">
        <option value="">Pendente</option><option value="private">Privado</option><option value="unlisted">Não listado</option><option value="public">Público</option>
      </select>
      <button id="done-button" disabled>Guardar</button>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    let state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.privacy_dropdown_present,true,'select: dropdown presente');
    assert.equal(state.privacy,null,'select: placeholder sem valor lê null');
    const result=await page.evaluate(()=>VideoStudioContent.setPrivacy('unlisted'));
    assert.equal(result.via,'select');
    assert.equal(result.privacy,'unlisted','select: releitura do valor escolhido');
    assert.equal(await page.evaluate(()=>document.getElementById('vis-select').selectedIndex),2,'select: selectedIndex mudou');
    state=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(state.privacy,'unlisted','select: snapshot relê unlisted');
  }finally{await browser.close();}
});

/** Playlist em lista longa/virtualizada: nunca declara missing na 1.ª sondagem sem match —
    filtra pela pesquisa do seletor (com pesquisa) ou rola a lista (sem pesquisa) até a linha
    alvo ser renderizada; contagem/rótulos enumerados viajam no resultado. */
test('DOM playlist ladder: search filter inside picker and scroll through virtualized list before missing',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const channel='UC'+'a'.repeat(22);
    const load=async(withSearch)=>{
      const context=await browser.newContext();
      const html=`<!doctype html><meta charset="utf-8"><style>
        textarea{display:block;width:400px}button{margin:4px}
        ytcp-playlist-dialog{display:none}ytcp-playlist-dialog.open{display:block}
        #pl-list{height:90px;overflow-y:auto}#pl-inner{position:relative}
        #pl-list label{display:block;height:18px}</style>
        <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
        <div id="aud-summary"><span>Não criado para crianças</span></div>
        <textarea id="title-textarea">Título</textarea><textarea id="description-textarea" contenteditable="true"></textarea>
        <div><span>Playlists</span><button id="pl-trigger">Selecionar</button></div>
        <ytcp-playlist-dialog id="pl-picker"><tp-yt-paper-dialog>
          ${withSearch?'<input id="pl-search" placeholder="Pesquisar playlists">':''}
          <div id="pl-list"><div id="pl-inner"></div></div>
          <button id="pl-done">Concluído</button><button id="pl-cancel">Cancelar</button>
        </tp-yt-paper-dialog></ytcp-playlist-dialog>
        <button id="done-button" disabled>Guardar</button>`;
      await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
      const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
      await page.evaluate(()=>{
        const all=[...Array(30).keys()].map(i=>i===24?'League of Legends':'Playlist '+i);
        const list=document.getElementById('pl-list'),inner=document.getElementById('pl-inner'),search=document.getElementById('pl-search');
        const ROW=18;const checkedNames=new Set(); // o modelo virtualizado guarda o assinalado fora do DOM
        function render(){
          const q=search?search.value.trim().toLowerCase():'';
          const filtered=q?all.filter(t=>t.toLowerCase().includes(q)):all;
          const start=q?0:Math.floor(list.scrollTop/ROW);
          inner.style.height=(filtered.length*ROW)+'px';
          inner.innerHTML=filtered.slice(start,start+5).map(t=>`<label><input type="checkbox" class="pl-box" ${checkedNames.has(t)?'checked':''}> ${t}</label>`).join('');
        }
        inner.addEventListener('change',event=>{
          const name=event.target.closest('label')?.textContent.trim();
          if(name){if(event.target.checked)checkedNames.add(name);else checkedNames.delete(name);}
        });
        list.addEventListener('scroll',()=>requestAnimationFrame(render));
        if(search)search.addEventListener('input',render);
        render();
        document.getElementById('pl-trigger').onclick=()=>{document.getElementById('pl-picker').classList.add('open');render();};
        document.getElementById('pl-done').onclick=()=>{document.getElementById('pl-picker').classList.remove('open');document.getElementById('pl-trigger').textContent='League of Legends';};
        document.getElementById('pl-cancel').onclick=()=>{document.getElementById('pl-picker').classList.remove('open');};
      });
      for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
      return {context,page};
    };
    const drive=async(page,id)=>{
      const steps=[];
      for(let i=0;i<24;i++){
        const step=await page.evaluate(jid=>VideoStudioContent.choosePlaylist({id:jid,playlist:'League of Legends'}),id);
        steps.push(step);
        if(step.done)break;
        await page.waitForTimeout(120);
      }
      return steps;
    };
    // Com pesquisa: filtra dentro do seletor em vez de declarar missing.
    {
      const {context,page}=await load(true);
      const steps=await drive(page,'job-pl-filter');
      assert.ok(steps.some(step=>step.filtering===true),'filtro: passo filtering antes de qualquer missing');
      assert.ok(!steps.some(step=>step.missing_pending),'filtro: nunca missing_pending com match filtrável');
      const filtered=steps.find(step=>step.filtering===true);
      assert.ok(filtered.enumerated>=5,`filtro: enumeração (${filtered.enumerated}) no resultado`);
      assert.ok(Array.isArray(filtered.labels)&&filtered.labels.length>=1,'filtro: rótulos enumerados no resultado');
      const last=steps[steps.length-1];
      assert.equal(last.done,true);assert.equal(last.chosen,true);assert.equal(last.confirmed,true,'filtro: escolhida e confirmada');
      await context.close();
    }
    // Sem pesquisa: rola a lista virtualizada até renderizar a linha alvo.
    {
      const {context,page}=await load(false);
      const steps=await drive(page,'job-pl-scroll');
      assert.ok(steps.some(step=>step.scrolling===true),'scroll: passos scrolling na lista longa');
      assert.ok(Math.max(...steps.map(step=>step.scrolls||0))>=2,'scroll: vários ecrãs rolados');
      assert.ok(!steps.slice(0,2).some(step=>step.missing_pending),'scroll: sem missing nas primeiras sondagens');
      const last=steps[steps.length-1];
      assert.equal(last.done,true);assert.equal(last.chosen,true);assert.equal(last.confirmed,true,'scroll: escolhida e confirmada');
      await context.close();
    }
  }finally{await browser.close();}
});

/** Lote a926f65c (L2C8BrAUJZM): rascunho «Pendente» aberto em /video/ID/edit com o rádio «Não listado»
    já pintado mas sem escolha no modelo do Studio; a descrição preenchida por eventos sintéticos não
    regista sujo e reclicar o rádio assinalado não muda nada — Guardar ficava desativado para sempre.
    A retoma tem de reescolher a visibilidade (outra e de volta) para ativar Guardar, guardar e provar. */
test('DOM single-page draft: Save disabled with matching values forces a real visibility choice, then saves',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const title='League of Legends 01-12-2026 a 07-12-2026 - a926f65c';
    const html=`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px;height:40px}button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <div id="aud-summary"><span>Não criado para crianças</span><span>Definido por si</span></div>
      <textarea id="title-textarea">${title}</textarea><textarea id="description-textarea"></textarea>
      <section id="sec-vis"><button role="radio" name="PRIVATE" aria-checked="false">Privado</button><button role="radio" name="UNLISTED" aria-checked="true">Não listado</button><button role="radio" name="PUBLIC" aria-checked="false">Público</button></section>
      <button id="done-button" disabled>Guardar</button>
      <script>
      window.__saved=0;window.__radioClicks=[];var original=null,model=null;var done=document.getElementById('done-button');
      document.querySelectorAll('#sec-vis [role="radio"]').forEach(function(b){b.onclick=function(){
        window.__radioClicks.push(b.getAttribute('name'));
        if(b.getAttribute('aria-checked')==='true')return;
        document.querySelectorAll('#sec-vis [role="radio"]').forEach(function(x){x.setAttribute('aria-checked',String(x===b));});
        model=b.getAttribute('name').toLowerCase();done.disabled=model===original;};});
      done.onclick=function(){window.__saved++;original=model;done.disabled=true;var p=document.createElement('p');p.textContent='Alterações guardadas';document.body.append(p);};
      </script>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const first=await page.evaluate(()=>VideoStudioContent.snapshot());
    assert.equal(first.single_page_edit,true);assert.equal(first.privacy,'unlisted');assert.equal(first.privacy_dropdown_present,false);
    assert.equal(first.save_present,true);assert.equal(first.save_enabled,false);
    const call=async(action,data)=>{
      if(action==='snapshot')return page.evaluate(opts=>VideoStudioContent.snapshot(opts),data||{});
      if(action==='fill_details')return page.evaluate(job=>VideoStudioContent.fillDetails(job),data.job);
      if(action==='set_privacy')return page.evaluate(privacy=>VideoStudioContent.setPrivacy(privacy),data.privacy);
      if(action==='save')return page.evaluate(job=>VideoStudioContent.save(job),data.job);
      if(action==='confirm_saved')return page.evaluate(args=>VideoStudioContent.confirmSaved(args[0],args[1]),[data.job,data.allow_reread?{allowReread:true}:{}]);
      if(action==='close_notice')return page.evaluate(args=>VideoStudioContent.closeNotice(args[0],args[1]),[data.job,data.allow_reread?{allowReread:true}:{}]);
      throw new Error('Unexpected action '+action);
    };
    const job={title,description:'Descrição do lote',privacy:'unlisted',allow_publish:true,resume_preparation:true,channel_id:channel};
    const notices=[];
    const result=await completeUploadForm(call,job,{notice:async message=>notices.push(message)});
    assert.equal(result.saved,true);assert.equal(result.already_saved,undefined,'guardou de verdade, sem prova de releitura de página intocada');
    assert.equal(await page.evaluate(()=>window.__saved),1,'clicou Guardar uma vez');
    assert.deepEqual(await page.evaluate(()=>window.__radioClicks),['PRIVATE','UNLISTED'],'escolha real: outra visibilidade e de volta à do lote');
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).privacy,'unlisted');
    assert.ok(notices.some(message=>/reescolher a visibilidade/.test(message)));
  }finally{await browser.close();}
});

/** 0.11.x: o X «Guardar e fechar» nunca conta como Guardar; depois de um clique, a confirmação exige
    sinal pós-clique (duas leituras seguidas com Guardar desativado, sem aviso de erro). */
test('X «Guardar e fechar» fora de save_*; confirmação pós-clique exige duas leituras sem erro',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH||resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext(),channel='UC'+'a'.repeat(22);
    const title='Título do lote';
    const html=`<!doctype html><meta charset="utf-8"><style>textarea{display:block;width:400px;height:40px}button{margin:4px}</style>
      <ytcp-navigation-drawer style="display:none"><a href="/channel/${channel}">Canal</a></ytcp-navigation-drawer>
      <div id="aud-summary"><span>Não criado para crianças</span><span>Definido por si</span></div>
      <textarea id="title-textarea">${title}</textarea><textarea id="description-textarea">Descrição do lote</textarea>
      <section id="sec-vis"><button role="radio" name="PRIVATE" aria-checked="false">Privado</button><button role="radio" name="UNLISTED" aria-checked="true">Não listado</button><button role="radio" name="PUBLIC" aria-checked="false">Público</button></section>
      <ytcp-button id="ytcp-uploads-dialog-close-button"><button aria-label="Guardar e fechar">X</button></ytcp-button>
      <button id="done-button" disabled>Guardar</button>
      <script>window.__saved=0;var done=document.getElementById('done-button');
      done.onclick=function(){window.__saved++;if(window.__keepEnabled)return;done.disabled=true;};</script>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    const snap=()=>page.evaluate(()=>VideoStudioContent.snapshot());
    // Item 10: só o X habilitado — Guardar continua desativado; sem #done-button, nem presente.
    let state=await snap();
    assert.equal(state.save_enabled,false,'o X «Guardar e fechar» não habilita Guardar');assert.equal(state.save_present,true);
    await page.evaluate(()=>document.getElementById('done-button').remove());
    state=await snap();
    assert.equal(state.save_present,false,'o X sozinho não é Guardar presente');assert.equal(state.save_enabled,false);
    await page.evaluate(()=>{const b=document.createElement('button');b.id='done-button';b.textContent='Guardar';b.onclick=function(){window.__saved++;if(window.__keepEnabled)return;b.disabled=true;};document.body.append(b);});
    assert.equal((await snap()).save_enabled,true);
    const job={title,description:'Descrição do lote',privacy:'unlisted',allow_publish:true,channel_id:channel,video_id:'abcdefghijk'};
    const confirm=(options={})=>page.evaluate(args=>VideoStudioContent.confirmSaved(args[0],args[1]),[job,options]);
    // Item 2: Guardar continua habilitado depois do clique → valores iguais NUNCA confirmam (nem com allowReread).
    await page.evaluate(()=>{window.__keepEnabled=true;});
    await page.evaluate(j=>VideoStudioContent.save(j),job);
    for(let i=0;i<3;i++)assert.equal((await confirm({allowReread:true})).confirmed,false,'só a releitura não prova guardado');
    // Guardar desativado: a 1.ª leitura não chega, a 2.ª seguida confirma.
    await page.evaluate(()=>{window.__keepEnabled=false;});
    await page.evaluate(j=>VideoStudioContent.save(j),job);
    assert.equal((await confirm({allowReread:true})).confirmed,false,'uma só leitura desativada logo após o clique não conta');
    assert.equal((await confirm({allowReread:true})).confirmed,true,'duas leituras seguidas desativadas confirmam');
    // Com aviso de erro visível, nem duas leituras desativadas confirmam.
    await page.evaluate(()=>{const b=document.getElementById('done-button');b.disabled=false;});
    await page.evaluate(j=>VideoStudioContent.save(j),job);
    await page.evaluate(()=>{const a=document.createElement('div');a.setAttribute('role','alert');a.textContent='Erro ao guardar. Tenta novamente.';document.body.append(a);});
    for(let i=0;i<3;i++)assert.equal((await confirm({allowReread:true})).confirmed,false,'aviso de erro anula o sinal');
  }finally{await browser.close();}
});

/** 0.11.33: rascunho na página de edição — o lápis «Editar estado» abre uma JANELA com rádios
    (não uma lista); a extensão escolhe o rádio do lote e fecha com Concluído. */
test('edit page draft: visibility pencil opens a radio dialog that is chosen and closed',async()=>{
  const runtime=process.env.VS_PLAYWRIGHT_PATH || resolve(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.js');
  const {chromium}=createRequire(import.meta.url)(runtime);
  const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  try{
    const context=await browser.newContext();
    const html=`<!doctype html><meta charset="utf-8"><div id="edit">
      <textarea id="title-textarea">Titulo</textarea><textarea id="description-textarea"></textarea>
      <ytcp-video-metadata-visibility><span id="vis-label">Pendente</span>
        <ytcp-icon-button id="select-button" aria-label="Editar estado" role="button" style="display:inline-block;width:30px;height:30px">✎</ytcp-icon-button>
      </ytcp-video-metadata-visibility>
      <button id="page-save" disabled>Guardar</button></div>
      <tp-yt-paper-dialog id="vis-dialog" style="display:none">
        <tp-yt-paper-radio-button name="PRIVATE" role="radio" aria-checked="false">Privado</tp-yt-paper-radio-button>
        <tp-yt-paper-radio-button name="UNLISTED" role="radio" aria-checked="false">Não listado</tp-yt-paper-radio-button>
        <tp-yt-paper-radio-button name="PUBLIC" role="radio" aria-checked="false">Público</tp-yt-paper-radio-button>
        <button id="done-button">Concluído</button>
      </tp-yt-paper-dialog>`;
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto('https://studio.youtube.com/video/abcdefghijk/edit');
    await page.evaluate(()=>{
      const dlg=document.getElementById('vis-dialog');window.publicClicks=0;
      document.getElementById('select-button').onclick=()=>{dlg.style.display='block';};
      for(const r of dlg.querySelectorAll('[role=radio]'))r.onclick=()=>{if(r.getAttribute('name')==='PUBLIC')window.publicClicks++;for(const o of dlg.querySelectorAll('[role=radio]'))o.setAttribute('aria-checked',String(o===r));};
      document.getElementById('done-button').onclick=()=>{const c=dlg.querySelector('[aria-checked=true]');document.getElementById('vis-label').textContent=c?c.textContent:'Pendente';dlg.style.display='none';document.getElementById('page-save').disabled=false;};
    });
    for(const file of ['studio-progress.js','studio-content.js'])await page.addScriptTag({content:await readFile(new URL('../extension/'+file,import.meta.url),'utf8')});
    let last=null;
    for(let i=0;i<8&&!(last&&last.dialog_done);i++){
      last=await page.evaluate(()=>{try{return VideoStudioContent.setPrivacy('unlisted');}catch(e){return {error:String(e.message||e)};}});
      await page.waitForTimeout(50);
    }
    assert.equal(last?.dialog_done,true,JSON.stringify(last));
    assert.equal(await page.evaluate(()=>document.getElementById('vis-dialog').style.display),'none');
    assert.equal(await page.evaluate(()=>document.getElementById('vis-label').textContent),'Não listado');
    assert.equal(await page.evaluate(()=>window.publicClicks),0);
    assert.equal((await page.evaluate(()=>VideoStudioContent.snapshot())).privacy,'unlisted');
  }finally{await browser.close();}
});
