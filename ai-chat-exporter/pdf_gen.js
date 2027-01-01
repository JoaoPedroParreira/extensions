const statusEl=document.getElementById('status');
const content=document.getElementById('content');
const retry=document.getElementById('retry');
let rendering=false;
function text(tag,value,parent=content){const el=document.createElement(tag);el.textContent=value;parent.append(el);return el;}
async function waitImages(root){await Promise.all([...root.querySelectorAll('img')].map(async image=>{try{await Promise.race([image.decode(),new Promise((_,reject)=>setTimeout(()=>reject(Error('Timeout')),20000))]);}catch{const note=document.createElement('p');note.textContent='[Não foi possível renderizar esta imagem: '+(image.alt||'imagem')+']';image.replaceWith(note);}}));}
async function generate(){
 if(rendering)return;rendering=true;retry.hidden=true;
 const pending=(await chrome.storage.local.get('pendingPdf')).pendingPdf;
 try{
  if(!pending)throw Error('Não existe uma exportação PDF pendente. Volta à extensão para iniciar uma.');
  content.replaceChildren();
  text('h1','Conversas exportadas');text('p',new Date().toLocaleString('pt-PT')).className='meta';
  if(pending.errors.length)text('p',`${pending.errors.length} conversas não puderam ser exportadas.`);
  for(const record of pending.records){
   const section=document.createElement('section');section.className='chat-container';content.append(section);
   text('h2',record.title,section);const link=text('p',record.url,section);link.className='meta';
   for(const message of record.messages){
    const article=document.createElement('article');article.className='message '+(message.role==='User'?'msg-user':'msg-ai');section.append(article);
    text('h3',message.role==='User'?'Tu':'Assistente',article);
    const body=document.createElement('div');body.className='chat-body';
    // HTML comes from the content script's allowlisted, attribute-stripped DOM.
    body.innerHTML=message.html;article.append(body);
   }
  }
  statusEl.textContent='A carregar imagens e tipos de letra…';
  await document.fonts.ready;await waitImages(content);
  const options={margin:10,html2canvas:{scale:1.5,useCORS:false,backgroundColor:'#ffffff',logging:false},jsPDF:{unit:'mm',format:'a4',orientation:'portrait'}};
  // Render one message at a time to avoid the browser's full-document canvas limit.
  const seed=document.createElement('div');seed.textContent=' ';content.append(seed);
  const pdf=await html2pdf().set(options).from(seed).toPdf().get('pdf');seed.remove();
  let y=10;const width=190,bottom=287;
  const blocks=[...content.children].flatMap(el=>el.classList.contains('chat-container')?[...el.children]:[el]);
  for(let index=0;index<blocks.length;index++){
   statusEl.textContent=`A gerar PDF: ${index+1}/${blocks.length} blocos…`;
   const canvas=await html2pdf().set(options).from(blocks[index]).toCanvas().get('canvas');
   if(!canvas.width||!canvas.height)continue;
   const ratio=width/canvas.width;let offset=0;
   if(canvas.height*ratio<=277 && canvas.height*ratio>bottom-y){pdf.addPage();y=10;}
   while(offset<canvas.height){
    if(bottom-y<2){pdf.addPage();y=10;}
    const height=Math.min(canvas.height-offset,Math.floor((bottom-y)/ratio));
    const tile=document.createElement('canvas');tile.width=canvas.width;tile.height=height;
    tile.getContext('2d').drawImage(canvas,0,offset,canvas.width,height,0,0,canvas.width,height);
    pdf.addImage(tile.toDataURL('image/jpeg',.94),'JPEG',10,y,width,height*ratio);
    offset+=height;y+=height*ratio;
    tile.width=tile.height=0;
    if(offset<canvas.height){pdf.addPage();y=10;}
   }
   y+=4;canvas.width=canvas.height=0;
  }
  const blobUrl=URL.createObjectURL(pdf.output('blob'));
  try {
   const downloadId=await chrome.downloads.download({url:blobUrl,filename:pending.filename,saveAs:true});
   statusEl.textContent='A aguardar que o navegador guarde o PDF…';
   for(;;){
    const [download]=await chrome.downloads.search({id:downloadId});
    if(!download)throw Error('O download não foi encontrado.');
    if(download.state==='complete')break;
    if(download.state==='interrupted')throw Error('Download interrompido: '+(download.error||'cancelado'));
    await new Promise(resolve=>setTimeout(resolve,500));
   }
  }finally{URL.revokeObjectURL(blobUrl);}
  const job=(await chrome.storage.local.get('exportJob')).exportJob;
  if(job?.id===pending.jobId){job.status='done';await chrome.storage.local.set({exportJob:job});}
  await chrome.storage.local.remove('pendingPdf');
  statusEl.textContent='PDF guardado. Podes fechar este separador.';
 }catch(error){statusEl.textContent='Erro: '+error.message;retry.hidden=false;
  const job=(await chrome.storage.local.get('exportJob')).exportJob;
  if(job&&(!pending||job.id===pending.jobId)){job.status='error';job.error=error.message;await chrome.storage.local.set({exportJob:job});}
 }finally{rendering=false;}
}
retry.addEventListener('click',generate);generate();
