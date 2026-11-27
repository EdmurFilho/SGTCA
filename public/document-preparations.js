(() => {
'use strict';
const LIMIT = 15 * 1024 * 1024;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
window.SgtcaDocumentPreparations = function ({root, form, input, submit, feedback, getSession, getOwner, onConfirmed, help = null, apiBase = '', onState = null, checklist = false, singleConfirmation = false}) {
 let project = null, epoch = 0, rows = [], cursor = null, pending = null, busy = false, timer, viewerId = null, viewerEpoch = 0, docxEnabled = false;
 let configReady = false, selection = null, approved = null, pickerOpen = false;
 const viewed = new Set();
 const requests = new Set();
 const node = (tag, text) => { const n = document.createElement(tag); if (text) n.textContent = text; return n; };
 const list = node('div'), refresh = node('button', 'Atualizar preparações'), more = node('button', 'Carregar mais preparações');
 const notice = node('p'); notice.className = 'preparation-notice'; notice.hidden = true; notice.setAttribute('role','note');
// F1-J: lista de conferência da campanha (opcional; a página liga). Um só bloco, posto antes do primeiro "Confirmar".
 // O servidor confere de novo na confirmação; aqui só se libera o botão quando tudo está marcado.
 let checks = [], checksReady = !checklist, confNote = ''; const confirmButtons = [];
 const conf = node('fieldset'); conf.className = 'conferencia'; conf.hidden = true;
 const confLegend = node('legend', 'Antes de confirmar, confira'); const confWhy = node('p', 'A coordenação pede que você confira estes pontos em cada versão. O botão de confirmar só libera com todos marcados, e o que você marcou fica registrado junto com a versão.'); confWhy.className = 'muted';
 const confItems = node('div'); confItems.className = 'stack stack--sm'; const confState = node('p'); confState.className = 'muted conferencia__estado'; confState.setAttribute('aria-live','polite');
 conf.append(confLegend, confWhy, confItems, confState);
 function allChecked(){return checksReady&&checks.every(c=>c.box.checked===true);}
 function gate(){const pendentes=checks.filter(c=>c.box.checked!==true).length;confState.textContent=(confNote?confNote+' ':'')+(!checksReady?'Não foi possível carregar a lista de conferência. Use "Atualizar preparações".':checks.length&&pendentes?`Falta marcar ${pendentes} de ${checks.length}.`:checks.length?'Tudo conferido. Você já pode confirmar.':'');for(const b of confirmButtons)b.disabled=b.dataset.base==='1'||!allChecked();}
 function setChecklist(items){const old=new Map(checks.map(c=>[c.id,c.box.checked===true]));checks=items.map(item=>{const label=node('label');label.className='check';const box=node('input');box.type='checkbox';box.checked=old.get(item.id)===true;box.addEventListener('change',()=>{confNote='';gate();});label.append(box,node('span',item.texto));return {id:item.id,box,label};});confItems.replaceChildren(...checks.map(c=>c.label));checksReady=true;}
 function clearChecks(){confNote='';for(const c of checks)c.box.checked=false;}
 async function fetchChecklist(){
  if(!checklist)return [];
  const data=await request('/conferencia');
  if(data?.id_projeto!==project||!Array.isArray(data.itens)||data.itens.length>8||!data.itens.every(i=>i&&typeof i.id==='string'&&typeof i.texto==='string')||new Set(data.itens.map(i=>i.id)).size!==data.itens.length)throw new Error('Lista de conferência indisponível.');
  return data.itens;
 }
 async function loadChecklist(stamp){if(!checklist)return;try{const items=await fetchChecklist();if(stamp===epoch)setChecklist(items);}catch{if(stamp===epoch){checks=[];confItems.replaceChildren();checksReady=false;}}}
 const panel = node('section'), close = node('button', 'Fechar PDF'), canvas = node('canvas'), previous = node('button','Página anterior'), next = node('button','Próxima página'), indicator = node('span'), zoomOut = node('button','Diminuir'), zoomIn = node('button','Ampliar'), fit = node('button','Ajustar largura'), query = node('input'), search = node('button','Buscar na página'), result = node('p');
 query.setAttribute('aria-label','Texto para buscar no PDF'); panel.setAttribute('aria-label','Conferência do PDF'); panel.tabIndex = -1;
 const toolbar = node('div'); toolbar.className = 'pdf-toolbar'; toolbar.append(close,previous,next,indicator,zoomOut,zoomIn,fit,query,search);
 const host = node('div'); host.className = 'pdf-canvas-scroll'; host.append(canvas); panel.append(toolbar,notice,host,result); root.append(refresh,list,more,panel); root.className = 'document-preparations';
 for (const b of [refresh,more,close,previous,next,zoomOut,zoomIn,fit,search]) b.type='button';
 const viewer = window.SgtcaPdfPreview({root:panel,canvas,previous,next,indicator,zoomOut,zoomIn,fit,query,search,result});
 let lastTone = '';
 // Aviso opcional à página (barra de envio, mensagem em cor): só descreve o estado; nenhuma decisão passa por aqui.
 function emit() { try { onState?.({ busy, uploading: busy && pending?.upload === true, processing: !!approved && !pending, retry: !!pending, fileName: selection?.file.name ?? (pending?.upload ? pending.body.name : ''), tone: lastTone, message: feedback.textContent }); } catch { /* a página decide como mostrar */ } }
 function say(text, tone = 'error') { feedback.textContent = text; lastTone = text ? tone : ''; emit(); }
 const PDF_HELP = 'PDF até 15 MB. Confira o documento após a inspeção e confirme para criar uma versão oficial.';
 const DOCX_HELP = 'PDF ou DOCX até 15 MB. O DOCX é convertido em PDF para você conferir; só depois da sua confirmação vira versão oficial.';
 function applyConfig(config) { docxEnabled = config?.docx_habilitado === true; input.accept = docxEnabled ? `.pdf,.docx,application/pdf,${DOCX_MIME}` : '.pdf,application/pdf'; submit.textContent = singleConfirmation ? 'Escolher arquivo' : docxEnabled ? 'Preparar documento' : 'Preparar PDF'; if (help) help.textContent = singleConfirmation ? (docxEnabled ? 'PDF ou DOCX de até 15 MB.' : 'PDF de até 15 MB.') : docxEnabled ? DOCX_HELP : PDF_HELP + ' DOCX aguarda conversão segura.'; }
 function clearViewer() { viewerEpoch++;viewerId=null;notice.hidden=true;notice.textContent=''; viewer.clear(); }
 function reset() { epoch++; clearTimeout(timer); for(const c of requests)c.abort(); requests.clear(); project=null; rows=[];cursor=null;pending=null;approved=null;configReady=false;pickerOpen=false;clearSelection();busy=false;checks=[];checksReady=!checklist;confItems.replaceChildren();clearViewer();viewed.clear();applyConfig(null);input.disabled=singleConfirmation;submit.disabled=true;list.replaceChildren();more.hidden=true;say(''); }
 async function guard(stamp, id, owner = getOwner()) { const session = await getSession(); if(stamp!==epoch || project!==id || !session?.access_token || !session.user?.id || session.user.id!==owner || owner!==getOwner()) { if(stamp===epoch){reset();say('A sessão ou o projeto mudou. Entre novamente.');} throw new Error('A sessão ou o projeto mudou. Entre novamente.'); } return session; }
 async function request(suffix='', options={}, binary=false) {
  const stamp=epoch,id=project,owner=getOwner(); await guard(stamp,id,owner); const controller=new AbortController();requests.add(controller); const timeout=setTimeout(()=>controller.abort(),30000);
  try { const session=await guard(stamp,id,owner); // Revalidate immediately before any write, including a replay.
   const response=await fetch(`${apiBase}/api/aluno/projetos/${encodeURIComponent(id)}/preparacoes${suffix}`,{...options,cache:'no-store',signal:controller.signal,headers:{...options.headers,Authorization:`Bearer ${session.access_token}`}});
   await guard(stamp,id,owner);
   if([401,403].includes(response.status)){reset();say('Sua sessão não permite mais acessar esta preparação.');throw new Error('Sua sessão não permite mais acessar esta preparação.');}
   if(!response.ok){ const detail=await response.json().catch(()=>null);const friendly=['DOCX_PREPARATION_DISABLED','DOCX_PREPARATION_INVALID','CONFERENCIA_INCOMPLETA','CONFERENCIA_DESATUALIZADA','CONFERENCIA_INVALIDA','ACERVO_AUTORIZACAO_PENDENTE','RATE_LIMITED'].includes(detail?.code)&&typeof detail.error==='string'?detail.error:null; const e=new Error(friendly||(response.status===413?'O arquivo excede 15 MB.':response.status===415||response.status===422?'Este arquivo não pôde ser aceito. Envie um PDF'+(docxEnabled?' ou um DOCX válido':'')+'.':response.status===409?'A preparação mudou. Atualize a lista antes de continuar.':'Não foi possível concluir.'));e.status=response.status;e.code=detail?.code;e.definitive=response.status>=400&&response.status<500&&response.status!==429;throw e; }
   if(binary){if(response.headers.get('content-type')?.split(';')[0].trim()!=='application/pdf'||Number(response.headers.get('content-length'))>LIMIT)throw new Error('PDF indisponível.');const reader=response.body?.getReader();if(!reader)throw new Error('PDF indisponível.');const chunks=[];let size=0;try{while(true){const part=await reader.read();await guard(stamp,id);if(part.done)break;size+=part.value.byteLength;if(size>LIMIT)throw new Error('O arquivo excede 15 MB.');chunks.push(part.value);}}catch(e){await reader.cancel().catch(()=>{});throw e;}if(!size)throw new Error('PDF vazio.');const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}await guard(stamp,id);return bytes;}
   const body=await response.json();await guard(stamp,id,owner);if(!body||!Object.hasOwn(body,'data')||!body.data)throw new Error('Resposta não confirmada. Tente novamente.');return body.data;
  }finally{clearTimeout(timeout);requests.delete(controller);}
 }
 function convertingMessage(t){const at=Date.parse(t.expira_em);const base='Convertendo e verificando o documento. Isso pode levar alguns minutos e pode haver espera se o serviço de conversão estiver ocupado ou indisponível.';if(!Number.isFinite(at))return base;return `${base} Esta preparação expira em ${new Date(at).toLocaleString('pt-BR')}; se a conversão não terminar até lá, descarte ou aguarde a expiração e envie novamente.`;}
 function valid(t){return t&&typeof t.id==='string'&&t.id_projeto===project&&Number.isSafeInteger(t.versao_controle)&&t.versao_controle>0&&['recebendo','quarentena','pronta_previa','rejeitada','falha_processamento','descartada','expirada','confirmada'].includes(t.estado)&&t.acoes&&['visualizar_previa','confirmar','descartar'].every(k=>typeof t.acoes[k]==='boolean');}
 const waiting = t => ['recebendo','quarentena'].includes(t.estado);
 const unavailable = () => pickerOpen || busy || !!pending || !!approved || !project || !configReady || form.hidden;
 const processingMessage='Arquivo recebido. Mantenha esta página aberta enquanto o sistema verifica o arquivo e registra a versão oficial.';
 const confirmation = node('section');
 confirmation.className='preparation-confirm stack stack--sm';
 confirmation.hidden=true;
 if(singleConfirmation)form.append(confirmation);

 function clearSelection(){
  selection=null;
  input.value='';
  confirmation.hidden=true;
  confirmation.replaceChildren();
 }

 function fileMime(file){
  const docx=/\.docx$/i.test(file.name), isDocx=docx&&(!file.type||file.type===DOCX_MIME);
  const isPdf=/\.pdf$/i.test(file.name)&&(!file.type||file.type==='application/pdf');
  if(docx&&!docxEnabled)throw new Error('O envio de DOCX não está habilitado no momento. Envie o documento em PDF.');
  if(!isPdf&&!isDocx)throw new Error(docxEnabled?'Selecione um arquivo PDF ou DOCX.':'Selecione um PDF.');
  if(!file.size||file.size>LIMIT)throw new Error(`Selecione ${isDocx?'um DOCX':'um PDF'} de até 15 MB.`);
  return isDocx?DOCX_MIME:'application/pdf';
 }

 function queueUpload(file,mime,approval=null){
  pending={upload:true,approval,path:'',body:file,headers:{'Content-Type':mime,'X-File-Name':encodeURIComponent(file.name),'Idempotency-Key':crypto.randomUUID()}};
  void replay();
 }

 async function selectFile(file){
  if(!singleConfirmation||!file||unavailable())return;
  clearSelection();
  let mime;
  try{mime=fileMime(file);}catch(e){say(e.message);schedule();return;}
  clearViewer();
  clearTimeout(timer);
  const stamp=epoch,id=project,owner=getOwner();
  const selected={file,mime,items:null};
  selection=selected;
  say('');render();
  const title=node('h3','Confirmar envio');
  const filename=node('p',file.name);
  filename.className='envio__arquivo';
  const explanation=node('p',mime===DOCX_MIME
   ?'O documento será convertido em PDF e inspecionado. Se passar nas verificações, será registrado como versão oficial.'
   :'O PDF será inspecionado. Se passar nas verificações, será registrado como versão oficial.');
  const checklistHost=node('div'), status=node('p');
  status.className='muted';
  status.setAttribute('role','status');
  const actions=node('div');actions.className='row row--wrap';
  const send=node('button','Confirmar envio'), cancel=node('button','Cancelar');
  send.type=cancel.type='button';
  send.className='btn btn--primary';cancel.className='btn';
  send.disabled=true;
  actions.append(send,cancel);
  confirmation.replaceChildren(title,filename,explanation,checklistHost,status,actions);
  confirmation.hidden=false;
  title.tabIndex=-1;
  title.focus();
  cancel.addEventListener('click',()=>{
   if(selection!==selected)return;
   clearSelection();say('');render();submit.focus();schedule();
  });
  send.addEventListener('click',()=>{
   if(selection!==selected||stamp!==epoch||id!==project||owner!==getOwner()||unavailable()||!selected.items?.every(item=>item.box.checked))return;
   try{fileMime(file);}catch(e){clearSelection();say(e.message);render();schedule();return;}
   const approval={items:selected.items.map(item=>item.id),owner};
   clearSelection();
   queueUpload(file,mime,approval);
  });
  status.textContent=checklist?'Carregando a lista de conferência…':'';
  try{
   const items=await fetchChecklist();
   if(stamp!==epoch||selection!==selected)return;
   status.textContent='';
   selected.items=items.map(item=>{
    const label=node('label');label.className='check';
    const box=node('input');box.type='checkbox';
    label.append(box,node('span',item.texto));
    box.addEventListener('change',()=>{send.disabled=!selected.items.every(entry=>entry.box.checked);});
    return {id:item.id,box,label};
   });
   if(selected.items.length){
    const fieldset=node('fieldset');fieldset.className='conferencia stack stack--sm';
    fieldset.append(node('legend','Confira seu documento'),...selected.items.map(item=>item.label));
    checklistHost.append(fieldset);
   }
   send.disabled=selected.items.length>0;
  }catch{
   if(stamp===epoch&&selection===selected)status.textContent='A lista de conferência está indisponível. Escolha o arquivo novamente para tentar de novo.';
  }
 }

 function advanceApproved(t){
  if(!approved)return;
  if(!t||t.tipo_original!==approved.mime||t.tamanho_original!==approved.size||t.versao_controle<approved.revision||approved.owner!==getOwner()){
   approved=null;
   say('Não foi possível acompanhar este envio. Confira a lista de preparações.');
   return;
  }
  approved.revision=t.versao_controle;
  if(waiting(t)&&Date.parse(t.expira_em)>Date.now())return;
  if(t.estado==='pronta_previa'&&t.acoes.confirmar&&Date.parse(t.expira_em)>Date.now()){
   pending=actionOperation(t,'confirmacao',approved.items);
   return;
  }
  approved=null;
  const messages={
   rejeitada:'O arquivo foi recusado na inspeção. Revise o documento e tente novamente.',
   falha_processamento:'Não foi possível processar o arquivo. Tente enviar novamente.',
   descartada:'A preparação foi descartada.',
   expirada:'O prazo da preparação terminou. Envie o arquivo novamente.',
  };
  say(messages[t.estado]||(waiting(t)?messages.expirada:'A confirmação automática não está disponível. Confira a lista de preparações.'));
 }

 function render(){list.replaceChildren();confirmButtons.length=0;let confPlaced=false;submit.disabled=singleConfirmation?busy||!!pending||!!approved||!configReady:busy||!!pending||!project;input.disabled=submit.disabled;more.hidden=!cursor;more.disabled=busy||!!selection||!!approved||!!pending;refresh.disabled=busy||!!selection||!!pending;
  const labels={recebendo:'Recebendo arquivo',quarentena:'Inspeção em andamento',pronta_previa:'Pronto para conferir',rejeitada:'Arquivo recusado',falha_processamento:'Não foi possível processar',descartada:'Descartado',expirada:'Prazo encerrado',confirmada:'Confirmado'};
  for(const t of rows){const item=node('article');const isDocx=t.tipo_original===DOCX_MIME;item.append(node('h3',t.nome_original),node('p',isDocx&&t.estado==='quarentena'?convertingMessage(t):isDocx&&t.estado==='recebendo'?'Recebendo o DOCX':labels[t.estado]));
   if(t.estado==='rejeitada')item.append(node('p','O arquivo não pôde ser aceito. Descarte este envio, revise o documento e envie novamente.'));
   if(isDocx&&t.estado==='pronta_previa')item.append(node('p','Confira o PDF convertido antes de confirmar. A versão oficial guardará o seu DOCX e este PDF.'));if(t.estado==='falha_processamento')item.append(node('p','Você pode descartar este envio e preparar novamente.'));
   if(t.versao_confirmada){const a=node('a',`Abrir versão oficial ${t.versao_confirmada.numero_versao}`);a.href=`/review?project=${encodeURIComponent(project)}&version=${encodeURIComponent(t.versao_confirmada.id)}`;item.append(a);}
   for(const [flag,title,action] of [['visualizar_previa',isDocx?'Conferir PDF convertido':'Conferir PDF','preview'],['confirmar',isDocx?'Confirmar este PDF convertido como versão oficial':'Confirmar como versão oficial','confirmacao'],['descartar','Descartar preparação','descarte']]){if(t.acoes[flag]!==true)continue;const b=node('button',title);b.type='button';b.disabled=busy||!!pending||!!approved||!!selection||(isDocx&&action==='confirmacao'&&!viewed.has(t.id));if(action==='confirmacao'&&checklist){b.dataset.base=b.disabled?'1':'0';confirmButtons.push(b);if(!confPlaced&&(checks.length||!checksReady)){conf.hidden=false;item.append(conf);confPlaced=true;}}b.addEventListener('click',()=>perform(t,action,b));item.append(b);}list.append(item);}
  if(!confPlaced)conf.hidden=true;gate();
  if(!rows.length)list.append(node('p','Nenhum envio em preparação.'));
  if(pending){const retry=node('button','Tentar novamente a mesma operação');retry.type='button';retry.disabled=busy;retry.addEventListener('click',replay);list.prepend(retry);}
 emit();
 }
 function schedule(){
  clearTimeout(timer);
  if(!project||document.hidden||pickerOpen||selection||pending)return;
  const displayed=rows.find(t=>t.id===viewerId);
  if(displayed){
   const remaining=Date.parse(displayed.expira_em)-Date.now();
   if(!(remaining>0)){clearViewer();return;}
   timer=setTimeout(()=>{if(Date.parse(displayed.expira_em)<=Date.now())clearViewer();void load();},Math.min(remaining,15000));
  }else if(approved){
   // Acompanhar o envio sem esgotar o limite da API compartilhado com o envio e a confirmação.
   const delay=approved.delay;
   approved.delay=Math.min(delay*2,30000);
   timer=setTimeout(()=>load(),delay);
  }else if(rows.some(waiting))timer=setTimeout(()=>load(),15000);
 }

 async function load(append=false){
  if(busy||pending||!project||pickerOpen||selection)return;
  const stamp=epoch;
  busy=true;render();
  try{
   const q=append&&cursor?`?antes=${encodeURIComponent(cursor.antes)}&antes_id=${encodeURIComponent(cursor.antes_id)}`:approved?'?limite=50':'';
   const data=await request(q);
   if(data.projeto?.id!==project||!Array.isArray(data.itens)||!data.itens.every(valid)||!(data.proxima_pagina===null||data.proxima_pagina&&typeof data.proxima_pagina.antes==='string'&&typeof data.proxima_pagina.antes_id==='string'))throw new Error('Lista indisponível.');
   applyConfig(data.configuracao);
   configReady=true;
   rows=append?[...rows,...data.itens.filter(t=>!rows.some(old=>old.id===t.id))]:data.itens;
   cursor=data.proxima_pagina;
   if(viewerId&&!rows.some(t=>t.id===viewerId&&t.acoes.visualizar_previa&&Date.parse(t.expira_em)>Date.now()))clearViewer();
   if(approved&&!append){
    advanceApproved(data.itens.find(t=>t.id===approved.id));
    if(approved&&!pending)say(processingMessage,'info');
   }
   if(checklist&&!approved&&data.itens.some(t=>t.acoes.confirmar===true))await loadChecklist(stamp);
  }catch(e){
   if(stamp===epoch){
    clearViewer();
    say(approved?'Não foi possível consultar o processamento agora. O sistema tentará novamente.':e.message);
   }
  }finally{
   if(stamp===epoch){
    busy=false;
    if(pending&&approved)void replay();
    else{render();schedule();}
   }
  }
 }

 function actionOperation(t,action,items){
  const payload={versao_esperada:t.versao_controle};
  if(items?.length)payload.itens_conferidos=items;
  return {attemptId:t.id,path:`/${encodeURIComponent(t.id)}/${action}`,body:JSON.stringify(payload),headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()}};
 }

 async function replay(){
  if(!pending||busy)return;
  const op=pending,stamp=epoch, context=op.approval||approved;
  let updateChecklist=false;
  if(context&&context.owner!==getOwner()){reset();return;}
  busy=true;render();
  try{
   const data=await request(op.path,{method:'POST',headers:op.headers,body:op.body});
   const t=op.upload?data:data.tentativa;
   const confirming=op.path.endsWith('/confirmacao');
   if(!valid(t)||op.approval&&(t.tipo_original!==op.headers['Content-Type']||t.tamanho_original!==op.body.size)||!op.upload&&(t.id!==op.attemptId||t.estado!==(confirming?'confirmada':'descartada'))||
    t.estado==='confirmada'&&(!t.versao_confirmada||typeof t.versao_confirmada.id!=='string'||!Number.isSafeInteger(t.versao_confirmada.numero_versao)))throw new Error('Resposta não confirmada. Tente novamente.');
   pending=null;
   input.value='';
   rows=[t,...rows.filter(x=>x.id!==t.id)];
   if(t.estado==='confirmada'){
    approved=null;clearViewer();clearChecks();
    say(`Versão oficial ${t.versao_confirmada.numero_versao} confirmada.`,'ok');
    try{await onConfirmed(t);}catch{if(stamp===epoch)say('Versão salva. Recarregue a página para atualizar o histórico.','info');}
   }else if(op.approval){
    approved={...op.approval,id:t.id,mime:t.tipo_original,size:t.tamanho_original,revision:t.versao_controle,delay:2000};
    say(processingMessage,'info');
    advanceApproved(t);
    updateChecklist=!approved;
   }else say(op.upload?'Arquivo recebido. Aguarde a inspeção.':'Preparação descartada.','ok');
  }catch(e){
   if(stamp===epoch){
    say(e.definitive||e.status===429?e.message:'Resultado ainda não confirmado. Tente novamente a mesma operação.');
    if(e.definitive){
     pending=null;approved=null;input.value='';
     if(e.status===409){rows=[];cursor=null;clearViewer();}
     if(/^CONFERENCIA_/.test(e.code||'')){confNote=e.message;updateChecklist=true;}
    }
   }
  }finally{
   if(stamp===epoch){
    busy=false;
    if(op.upload&&pending&&pending!==op)void replay();
    else if(updateChecklist)void loadChecklist(stamp).then(()=>{if(stamp===epoch)render();});
    render();schedule();
   }
  }
 }
 async function perform(t,action,button){if(busy||pending||approved||selection||!rows.includes(t))return;if(action==='preview'){clearViewer();const stamp=epoch,viewStamp=viewerEpoch,id=project,owner=getOwner();busy=true;render();try{const bytes=await request(`/${encodeURIComponent(t.id)}/previa`,{},true);await guard(stamp,id,owner);if(viewStamp!==viewerEpoch||document.hidden)return;viewerId=t.id;await viewer.open(bytes);await guard(stamp,id,owner);if(viewStamp!==viewerEpoch||document.hidden){clearViewer();return;}if(t.tipo_original===DOCX_MIME){notice.textContent='Você está vendo o PDF convertido a partir do seu DOCX. Confira o layout, as tabelas e as imagens antes de confirmar.';notice.hidden=false;viewed.add(t.id);}panel.focus();schedule();}catch(e){if(stamp===epoch){clearViewer();say(e.message);}}finally{if(stamp===epoch){busy=false;render();}}return;}
  clearViewer();if(action==='confirmacao'&&checklist&&!allChecked()){gate();say('Marque todos os itens da lista de conferência antes de confirmar a versão oficial.');return;}pending=actionOperation(t,action,action==='confirmacao'&&checklist?checks.map(c=>c.id):null);await replay();}
 form.addEventListener('submit',event=>{
  event.preventDefault();
  if(singleConfirmation||busy||pending||!project)return;
  const file=input.files?.[0];
  if(!file)return;
  try{queueUpload(file,fileMime(file));}catch(e){say(e.message);}
 });
 if(singleConfirmation){
  submit.type='button';
  submit.addEventListener('click',()=>{
   if(unavailable())return;
   pickerOpen=true;
   clearTimeout(timer);
   input.click();
  });
  input.addEventListener('change',()=>{
   if(!pickerOpen)return;
   pickerOpen=false;
   void selectFile(input.files?.[0]);
   schedule();
  });
  input.addEventListener('cancel',()=>{pickerOpen=false;schedule();});
 }
 refresh.addEventListener('click',()=>load());more.addEventListener('click',()=>load(true));close.addEventListener('click',()=>{clearViewer();refresh.focus();});
 document.addEventListener('visibilitychange',()=>{if(document.hidden){clearTimeout(timer);clearViewer();}else{void load();}});
 window.addEventListener('pagehide',reset);window.addEventListener('pageshow',e=>{if(e.persisted)reset();});
 window.addEventListener('beforeunload',e=>{if(pending||approved||selection||!singleConfirmation&&input.files?.length){e.preventDefault();e.returnValue='';}});
 return {clear:reset,selectFile,setProject(id){reset();project=id;render();void load();}};
};
})();
