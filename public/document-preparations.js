(() => {
'use strict';
const LIMIT = 15 * 1024 * 1024;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
// UI-ENVIO: na confirmação única (Meu TCA), o envio acontece numa janela em 3 passos (escolher, preparar, conferir e
// confirmar). PDF e DOCX passam pelos mesmos passos: o aluno sempre vê o PDF (o convertido, no caso do DOCX) antes de
// confirmar. O servidor continua exigindo a prévia só do DOCX (123); para o PDF, a prévia é passo de interface.
// O modo antigo (sem confirmação única) continua como estava; só os testes o usam.
window.SgtcaDocumentPreparations = function ({root, form, input, submit, feedback, getSession, getOwner, onConfirmed, help = null, apiBase = '', onState = null, checklist = false, singleConfirmation = false, dialog = null}) {
 let project = null, epoch = 0, rows = [], cursor = null, pending = null, busy = false, timer, viewerId = null, viewerEpoch = 0, docxEnabled = false;
 let configReady = false, selection = null, approved = null, pickerOpen = false;
 let focusAfterDiscard = false;
 // Janela de envio (só na confirmação única): aberta?, tentativa que ela acompanha, número da versão confirmada,
 // passo mostrado por último e a tentativa cuja prévia falhou (não reabre sozinha em laço).
 let dialogOpen = false, dialogAttempt = null, dialogDone = null, shownStep = 0, previewFailed = null, inertBefore = false, inertNode = null;
 const requests = new Set();
 const live = t => Date.parse(t.expira_em) > Date.now();
 const docxReady = t => t.tipo_original===DOCX_MIME&&t.estado==='pronta_previa'&&t.acoes.visualizar_previa===true&&t.acoes.confirmar===true&&live(t);
 // Pronta para conferir na janela: qualquer tipo, com prévia e confirmação liberadas pelo servidor e dentro do prazo.
 const reviewReady = t => t.estado==='pronta_previa'&&t.acoes.visualizar_previa===true&&t.acoes.confirmar===true&&live(t);
 const node = (tag, text) => { const n = document.createElement(tag); if (text) n.textContent = text; return n; };
 const list = node('div'), refresh = node('button', 'Atualizar preparações'), more = node('button', 'Carregar mais preparações');
 const notice = node('p'); notice.className = 'preparation-notice'; notice.hidden = true; notice.setAttribute('role','note');
 // F1-J: lista de conferência da campanha (opcional; a página liga). Um só bloco, posto antes do primeiro "Confirmar".
 // O servidor confere de novo na confirmação; aqui só se libera o botão quando tudo está marcado.
 let checks = [], checksReady = !checklist, confNote = ''; const confirmButtons = [];
 const conf = node('fieldset'); conf.className = 'conferencia'; conf.hidden = true;
 const confLegend = node('legend', singleConfirmation ? 'Antes de confirmar' : 'Antes de confirmar, confira'); const confWhy = node('p', 'A coordenação pede que você confira estes pontos em cada versão. O botão de confirmar só libera com todos marcados, e o que você marcou fica registrado junto com a versão.'); confWhy.className = 'muted';
 const confItems = node('div'); confItems.className = 'stack stack--sm'; const confState = node('p'); confState.className = 'muted conferencia__estado'; confState.setAttribute('aria-live','polite');
 conf.append(confLegend, confWhy, confItems, confState);
 function allChecked(){return checksReady&&checks.every(c=>c.box.checked===true);}
 function gate(){const pendentes=checks.filter(c=>c.box.checked!==true).length;confState.textContent=(confNote?confNote+' ':'')+(!checksReady?'Não foi possível carregar a lista de conferência. '+(singleConfirmation?'Feche e abra a janela de novo.':'Use "Atualizar preparações".'):checks.length&&pendentes?`Falta marcar ${pendentes} de ${checks.length}.`:checks.length?'Tudo conferido. Você já pode confirmar.':'');for(const b of confirmButtons)b.disabled=b.dataset.base==='1'||!allChecked();}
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
 const host = node('div'); host.className = 'pdf-canvas-scroll'; host.append(canvas);
 // Conferência do DOCX no modo antigo: aparece só com o PDF convertido aberto no visualizador.
 const review = node('section'); review.className = 'preparation-review stack stack--sm'; review.hidden = true; review.setAttribute('aria-label','Conferência do PDF convertido');
 const reviewTitle = node('h3','Confira o PDF convertido'); reviewTitle.tabIndex = -1;
 const reviewText = node('p','Se o PDF estiver como você espera, confirme esta versão. A versão oficial guardará o seu DOCX e este PDF. Se algo saiu diferente, descarte e envie outro arquivo.');
 const reviewChecks = node('div'), reviewActions = node('div'); reviewActions.className = 'row row--wrap';
 // Na janela, os mesmos dois botões vão para o rodapé do passo 3, com os nomes aprovados.
 const reviewConfirm = node('button',singleConfirmation?'Confirmar nova versão':'Confirmar esta versão'), reviewDiscard = node('button',singleConfirmation?'Descartar e escolher outro':'Descartar e enviar outro arquivo');
 reviewConfirm.className = 'btn btn--primary'; reviewDiscard.className = 'btn';
 for (const b of [refresh,more,close,previous,next,zoomOut,zoomIn,fit,search,reviewConfirm,reviewDiscard]) b.type='button';
 if (singleConfirmation) {
  // O leitor mora no passo 3 da janela, sem "Fechar PDF": fechar é fechar a janela.
  // Barra curta, numa linha só: rótulos breves com o nome completo para leitor de tela. A busca no texto fica de fora:
  // aqui o aluno confere a aparência do PDF; a busca continua no leitor da versão oficial.
  close.hidden = true; query.hidden = search.hidden = result.hidden = true;
  for (const [b,text,label] of [[previous,'Anterior','Página anterior'],[next,'Próxima','Próxima página'],[zoomOut,'−','Diminuir o zoom'],[zoomIn,'+','Ampliar o zoom'],[fit,'Ajustar','Ajustar à largura']]) { b.className = 'btn btn--sm'; b.textContent = text; b.setAttribute('aria-label',label); }
  panel.className = 'envio-previa'; panel.append(toolbar,notice,host,result);
  root.append(refresh,list,more);
 } else {
  reviewActions.append(reviewConfirm,reviewDiscard); review.append(reviewTitle,reviewText,reviewChecks,reviewActions);
  panel.append(toolbar,notice,host,result,review); root.append(refresh,list,more,panel);
 }
 root.className = 'document-preparations';
 const viewer = window.SgtcaPdfPreview({root:panel,canvas,previous,next,indicator,zoomOut,zoomIn,fit,query,search,result});
 let lastTone = '';
 // Aviso fora da janela: o que a janela diria quando ela está fechada. No Meu TCA (UI-DOCS) a lista saiu da página e
 // quem mostra o aviso é a dica sob "Enviar nova versão" (onState); a raiz pode ficar fora do documento.
 const listNote = node('p'); listNote.className = 'repository-feedback'; listNote.setAttribute('role','status');
 if (singleConfirmation) root.prepend(listNote);
 // Aviso opcional à página (nome do arquivo, cor da mensagem, retomada); só descreve o estado, nenhuma decisão passa por aqui.
 function emit() { try { onState?.({ busy, uploading: busy && pending?.upload === true, processing: !!approved && !pending, converting: !!approved && !pending && approved.mime === DOCX_MIME, reviewing: rows.some(singleConfirmation?reviewReady:docxReady), retry: !!pending, fileName: selection?.file.name ?? (pending?.upload ? pending.body.name : ''), fileSize: selection?.file.size ?? null, tone: lastTone, message: feedback.textContent, dialogOpen, step: dialogOpen ? currentStep() : 0, resumable: !!pending || !!approved || rows.some(resumable), count: rows.length, active: rows.filter(resumable).length }); } catch { /* a página decide como mostrar */ } }
 function say(text, tone = 'error') { feedback.textContent = text; lastTone = text ? tone : ''; if (singleConfirmation) listNote.textContent = dialogOpen ? '' : text; emit(); }
 const PDF_HELP = 'PDF até 15 MB. Confira o documento após a inspeção e confirme para criar uma versão oficial.';
 const DOCX_HELP = 'PDF ou DOCX até 15 MB. O DOCX é convertido em PDF para você conferir; só depois da sua confirmação vira versão oficial.';
 function applyConfig(config) { docxEnabled = config?.docx_habilitado === true; input.accept = docxEnabled ? `.pdf,.docx,application/pdf,${DOCX_MIME}` : '.pdf,application/pdf'; submit.textContent = singleConfirmation ? 'Escolher arquivo' : docxEnabled ? 'Preparar documento' : 'Preparar PDF'; if (help) help.textContent = singleConfirmation ? (docxEnabled ? 'PDF ou DOCX de até 15 MB.' : 'PDF de até 15 MB.') : docxEnabled ? DOCX_HELP : PDF_HELP + ' DOCX aguarda conversão segura.'; }
 function clearViewer() { viewerEpoch++;viewerId=null;notice.hidden=true;notice.textContent='';review.hidden=true;reviewConfirm.disabled=reviewDiscard.disabled=true; viewer.clear(); }
 function reset() { epoch++; clearTimeout(timer); for(const c of requests)c.abort(); requests.clear(); if(dialogOpen)closeDialog(false); project=null; rows=[];cursor=null;pending=null;approved=null;configReady=false;pickerOpen=false;clearSelection();busy=false;checks=[];checksReady=!checklist;confItems.replaceChildren();clearViewer();focusAfterDiscard=false;dialogAttempt=null;dialogDone=null;previewFailed=null;shownStep=0;applyConfig(null);input.disabled=singleConfirmation;submit.disabled=true;list.replaceChildren();more.hidden=true;say('');if(D)renderDialog(); }
 async function guard(stamp, id, owner = getOwner()) { const session = await getSession(); if(stamp!==epoch || project!==id || !session?.access_token || !session.user?.id || session.user.id!==owner || owner!==getOwner()) { if(stamp===epoch){reset();say('A sessão ou o projeto mudou. Entre novamente.');} throw new Error('A sessão ou o projeto mudou. Entre novamente.'); } return session; }
 async function request(suffix='', options={}, binary=false) {
  const stamp=epoch,id=project,owner=getOwner(); await guard(stamp,id,owner); const controller=new AbortController();requests.add(controller); const timeout=setTimeout(()=>controller.abort(),30000);
  try { const session=await guard(stamp,id,owner); // Revalidate immediately before any write, including a replay.
   const response=await fetch(`${apiBase}/api/aluno/projetos/${encodeURIComponent(id)}/preparacoes${suffix}`,{...options,cache:'no-store',signal:controller.signal,headers:{...options.headers,Authorization:`Bearer ${session.access_token}`}});
   await guard(stamp,id,owner);
   if([401,403].includes(response.status)){reset();say('Sua sessão não permite mais acessar esta preparação.');throw new Error('Sua sessão não permite mais acessar esta preparação.');}
   if(!response.ok){ const detail=await response.json().catch(()=>null);const friendly=['DOCX_PREPARATION_DISABLED','DOCX_PREPARATION_INVALID','CONFERENCIA_INCOMPLETA','CONFERENCIA_DESATUALIZADA','CONFERENCIA_INVALIDA','TENTATIVA_PREVIA_NAO_VISTA','ACERVO_AUTORIZACAO_PENDENTE','RATE_LIMITED'].includes(detail?.code)&&typeof detail.error==='string'?detail.error:null; const e=new Error(friendly||(response.status===413?'O arquivo excede 15 MB.':response.status===415||response.status===422?'Este arquivo não pôde ser aceito. Envie um PDF'+(docxEnabled?' ou um DOCX válido':'')+'.':response.status===409?'A preparação mudou. Atualize a lista antes de continuar.':'Não foi possível concluir.'));e.status=response.status;e.code=detail?.code;e.definitive=response.status>=400&&response.status<500&&response.status!==429;throw e; }
   if(binary){if(response.headers.get('content-type')?.split(';')[0].trim()!=='application/pdf'||Number(response.headers.get('content-length'))>LIMIT)throw new Error('PDF indisponível.');const reader=response.body?.getReader();if(!reader)throw new Error('PDF indisponível.');const chunks=[];let size=0;try{while(true){const part=await reader.read();await guard(stamp,id);if(part.done)break;size+=part.value.byteLength;if(size>LIMIT)throw new Error('O arquivo excede 15 MB.');chunks.push(part.value);}}catch(e){await reader.cancel().catch(()=>{});throw e;}if(!size)throw new Error('PDF vazio.');const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}await guard(stamp,id);return bytes;}
   const body=await response.json();await guard(stamp,id,owner);if(!body||!Object.hasOwn(body,'data')||!body.data)throw new Error('Resposta não confirmada. Tente novamente.');return body.data;
  }finally{clearTimeout(timeout);requests.delete(controller);}
 }
 function convertingMessage(t){const at=Date.parse(t.expira_em);const base='Convertendo e verificando o documento. Isso pode levar alguns minutos e pode haver espera se o serviço de conversão estiver ocupado ou indisponível.';if(!Number.isFinite(at))return base;return `${base} Esta preparação expira em ${new Date(at).toLocaleString('pt-BR')}; se a conversão não terminar até lá, descarte ou aguarde a expiração e envie novamente.`;}
 function valid(t){return t&&typeof t.id==='string'&&t.id_projeto===project&&Number.isSafeInteger(t.versao_controle)&&t.versao_controle>0&&['recebendo','quarentena','pronta_previa','rejeitada','falha_processamento','descartada','expirada','confirmada'].includes(t.estado)&&t.acoes&&['visualizar_previa','confirmar','descartar'].every(k=>typeof t.acoes[k]==='boolean');}
 const waiting = t => ['recebendo','quarentena'].includes(t.estado);
 // Pode ser retomada pela janela: ainda em preparação dentro do prazo, ou pronta para conferir.
 const resumable = t => waiting(t)&&live(t)||reviewReady(t);
 const unavailable = () => pickerOpen || busy || !!pending || !!approved || !project || !configReady || form.hidden || singleConfirmation && (!!dialogAttempt || !!dialogDone);
 const processingMessage='Arquivo recebido. Mantenha esta página aberta enquanto o sistema verifica o arquivo e registra a versão oficial.';
 const convertingNotice='Arquivo recebido. O documento está sendo convertido em PDF e verificado. Quando terminar, o PDF convertido abre aqui para você conferir antes de confirmar.';
 // Na janela, o passo 2 já diz o que está acontecendo; a mensagem fica livre para avisos.
 const processingText=()=>singleConfirmation?'':approved?.mime===DOCX_MIME?convertingNotice:processingMessage;
 const ENDED={
  rejeitada:'O arquivo foi recusado na inspeção. Revise o documento e tente novamente.',
  falha_processamento:'Não foi possível processar o arquivo. Tente enviar novamente.',
  descartada:'A preparação foi descartada.',
  expirada:'O prazo da preparação terminou. Envie o arquivo novamente.',
 };

 function clearSelection(){
  selection=null;
  input.value='';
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

 // Passo 1: escolher (pelo botão ou arrastando) só valida e guarda o arquivo. Nada vai ao servidor antes de "Continuar".
 async function selectFile(file){
  if(!singleConfirmation||!file||unavailable())return;
  clearSelection();
  let mime;
  try{mime=fileMime(file);}catch(e){say(e.message);render();schedule();return;}
  clearViewer();
  selection={file,mime};
  say('');render();
 }
 // "Continuar": envia o arquivo para preparação. PDF e DOCX param em "pronta para conferir"; nada é confirmado sozinho.
 function continueUpload(){
  const chosen=selection;
  if(!chosen||busy||pending||approved||!project||!configReady||form.hidden)return;
  try{fileMime(chosen.file);}catch(e){clearSelection();say(e.message);render();schedule();return;}
  clearSelection();
  queueUpload(chosen.file,chosen.mime,{items:null,owner:getOwner(),review:true});
 }

 function advanceApproved(t){
  if(!approved)return;
  if(!t||t.tipo_original!==approved.mime||t.tamanho_original!==approved.size||t.versao_controle<approved.revision||approved.owner!==getOwner()){
   approved=null;
   if(singleConfirmation)dialogAttempt=null;
   say(singleConfirmation?'Não foi possível acompanhar este envio. Feche a janela e use Enviar nova versão de novo.':'Não foi possível acompanhar este envio. Confira a lista de preparações.');
   return;
  }
  approved.revision=t.versao_controle;
  if(waiting(t)&&live(t))return;
  if(t.tipo_original===DOCX_MIME||approved.review){
   // Nunca há confirmação automática do DOCX nem do que passa pela janela: para aqui e leva o aluno à conferência.
   const inDialog=approved.review===true;
   approved=null;
   if(inDialog&&reviewReady(t))return;
   if(!inDialog&&docxReady(t)){say('A conversão terminou. Confira o PDF convertido e, se estiver certo, confirme esta versão.','info');return;}
  }else if(t.estado==='pronta_previa'&&t.acoes.confirmar&&live(t)){
   pending=actionOperation(t,'confirmacao',approved.items);
   return;
  }
  approved=null;
  if(singleConfirmation)dialogAttempt=null;
  say(ENDED[t.estado]||(waiting(t)?ENDED.expirada:singleConfirmation?'Esta preparação não pode ser conferida agora. Escolha o arquivo de novo.':t.tipo_original===DOCX_MIME?'Esta preparação não pode ser conferida agora. Confira a lista de preparações.':'A confirmação automática não está disponível. Confira a lista de preparações.'));
 }

 const labels={recebendo:'Recebendo arquivo',quarentena:'Inspeção em andamento',pronta_previa:'Pronto para conferir',rejeitada:'Arquivo recusado',falha_processamento:'Não foi possível processar',descartada:'Descartado',expirada:'Prazo encerrado',confirmada:'Confirmado'};
 function render(){list.replaceChildren();confirmButtons.length=0;let confPlaced=false;submit.disabled=singleConfirmation?busy||!!pending||!!approved||!configReady:busy||!!pending||!project;input.disabled=submit.disabled;more.hidden=!cursor;more.disabled=busy||!!selection||!!approved||!!pending;refresh.disabled=busy||!!selection||!!pending;
  if(singleConfirmation)renderListSingle();
  else{
   if(reviewRow()&&checklist&&(checks.length||!checksReady)){conf.hidden=false;reviewChecks.replaceChildren(conf);confPlaced=true;}
   for(const t of rows){const item=node('article');const isDocx=t.tipo_original===DOCX_MIME;item.append(node('h3',t.nome_original),node('p',isDocx&&t.estado==='quarentena'?convertingMessage(t):isDocx&&t.estado==='recebendo'?'Recebendo o DOCX':labels[t.estado]));
    if(t.estado==='rejeitada')item.append(node('p','O arquivo não pôde ser aceito. Descarte este envio, revise o documento e envie novamente.'));
    if(isDocx&&t.estado==='pronta_previa')item.append(node('p',t.acoes.confirmar===true?'Abra o PDF convertido para conferir. A confirmação desta versão fica junto do PDF aberto.':'Confira o PDF convertido antes de confirmar. A versão oficial guardará o seu DOCX e este PDF.'));if(t.estado==='falha_processamento')item.append(node('p','Você pode descartar este envio e preparar novamente.'));
    if(t.versao_confirmada)item.append(officialLink(t));
    for(const [flag,title,action] of [['visualizar_previa',isDocx?'Conferir PDF convertido':'Conferir PDF','preview'],['confirmar','Confirmar como versão oficial','confirmacao'],['descartar','Descartar preparação','descarte']]){if(t.acoes[flag]!==true||isDocx&&action==='confirmacao')continue;const b=node('button',title);b.type='button';b.disabled=busy||!!pending||!!approved||!!selection;if(action==='confirmacao'&&checklist){b.dataset.base=b.disabled?'1':'0';confirmButtons.push(b);if(!confPlaced&&(checks.length||!checksReady)){conf.hidden=false;item.append(conf);confPlaced=true;}}b.addEventListener('click',()=>perform(t,action,b));item.append(b);}list.append(item);}
   confPlaced=renderReview(confPlaced);
   if(!confPlaced)conf.hidden=true;
   if(pending){const retry=node('button','Tentar novamente a mesma operação');retry.type='button';retry.disabled=busy;retry.addEventListener('click',replay);list.prepend(retry);}
  }
  if(D)renderDialog();
  gate();
  if(!rows.length)list.append(node('p','Nenhum envio em preparação.'));
 emit();
 }
 function officialLink(t){const a=node('a',`Abrir versão oficial ${t.versao_confirmada.numero_versao}`);a.href=`/review?project=${encodeURIComponent(project)}&version=${encodeURIComponent(t.versao_confirmada.id)}`;return a;}
 // Lista na confirmação única (fora da página no Meu TCA desde a UI-DOCS): só mostra a situação, deixa continuar na janela e descartar.
 // Conferir e confirmar acontecem só dentro da janela, com o PDF aberto.
 function renderListSingle(){
  // Uma operação da lista (descartar) com resposta incerta: repete com a mesma chave. As da janela se repetem lá dentro.
  if(pending&&!pending.upload&&pending.attemptId!==dialogAttempt){const retry=node('button','Tentar novamente a mesma operação');retry.type='button';retry.disabled=busy||dialogOpen;retry.addEventListener('click',replay);list.append(retry);}
  for(const t of rows){
   const item=node('article');const isDocx=t.tipo_original===DOCX_MIME;
   item.append(node('h3',t.nome_original),node('p',isDocx&&t.estado==='quarentena'?convertingMessage(t):isDocx&&t.estado==='recebendo'?'Recebendo o DOCX':labels[t.estado]));
   if(t.estado==='rejeitada')item.append(node('p','O arquivo não pôde ser aceito. Descarte este envio, revise o documento e envie novamente.'));
   if(t.estado==='falha_processamento')item.append(node('p','Você pode descartar este envio e preparar novamente.'));
   if(t.versao_confirmada)item.append(officialLink(t));
   const off=busy||!!pending||!!approved||!!selection||dialogOpen;
   if(resumable(t)){const b=node('button',reviewReady(t)?'Conferir e confirmar':'Acompanhar envio');b.type='button';b.disabled=off;b.addEventListener('click',()=>openDialog(t.id));item.append(b);}
   if(t.acoes.descartar===true){const b=node('button','Descartar preparação');b.type='button';b.disabled=off;b.addEventListener('click',()=>perform(t,'descarte',b));item.append(b);}
   list.append(item);
  }
 }
 // A conferência do DOCX (modo antigo) só aparece com o PDF convertido desta tentativa aberto no visualizador.
 // Na janela, vale para PDF e DOCX: a tentativa acompanhada, com o PDF dela aberto agora.
 function reviewRow(){const t=viewerId&&rows.find(x=>x.id===viewerId);if(!t)return null;if(singleConfirmation)return t.id===dialogAttempt&&reviewReady(t)?t:null;return docxReady(t)?t:null;}
 function renderReview(confPlaced){
  const t=reviewRow();
  review.hidden=!t;
  reviewConfirm.disabled=reviewDiscard.disabled=!t||busy||!!pending||!!approved||!!selection;
  reviewDiscard.hidden=!t||t.acoes.descartar!==true;
  if(t&&checklist){reviewConfirm.dataset.base=reviewConfirm.disabled?'1':'0';confirmButtons.push(reviewConfirm);}
  return confPlaced;
 }
 reviewConfirm.addEventListener('click',()=>{const t=reviewRow();return t?perform(t,'confirmacao'):undefined;});
 reviewDiscard.addEventListener('click',()=>{
  if(singleConfirmation){const t=dialogAttempt&&rows.find(x=>x.id===dialogAttempt);if(!t||busy||pending||approved||selection||t.acoes.descartar!==true)return undefined;focusAfterDiscard=true;return perform(t,'descarte');}
  const t=reviewRow();if(!t||busy||pending||approved||selection)return undefined;focusAfterDiscard=true;return perform(t,'descarte');
 });
 function schedule(){
  clearTimeout(timer);
  if(!project||document.hidden||pickerOpen||selection||pending)return;
  const displayed=rows.find(t=>t.id===viewerId);
  if(displayed){
   const remaining=Date.parse(displayed.expira_em)-Date.now();
   if(!(remaining>0)){clearViewer();render();return;}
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
   if(viewerId&&!rows.some(t=>t.id===viewerId&&t.acoes.visualizar_previa&&live(t)))clearViewer();
   if(approved&&!append){
    advanceApproved(data.itens.find(t=>t.id===approved.id));
    if(approved&&!pending)say(processingText(),'info');
   }
   // A janela acompanha uma tentativa que sumiu da lista (outra aba descartou, por exemplo): volta ao passo 1 avisando.
   if(singleConfirmation&&!append&&dialogAttempt&&!rows.some(t=>t.id===dialogAttempt)&&pending?.attemptId!==dialogAttempt){dialogAttempt=null;clearViewer();say(singleConfirmation?'Não foi possível acompanhar este envio. Feche a janela e use Enviar nova versão de novo.':'Não foi possível acompanhar este envio. Confira a lista de preparações.');}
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
    else{render();schedule();ensurePreview();}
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
  let updateChecklist=false,reloadAfter=false;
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
    if(singleConfirmation){
     // Passo 3 concluído: a janela mostra o resultado até o aluno fechar.
     dialogAttempt=null;dialogDone=t.versao_confirmada.numero_versao;say('');
    }else say(`Versão oficial ${t.versao_confirmada.numero_versao} confirmada.`,'ok');
    try{await onConfirmed(t);}catch{if(stamp===epoch)say('Versão salva. Recarregue a página para atualizar o histórico.','info');}
   }else if(op.approval){
    approved={...op.approval,id:t.id,mime:t.tipo_original,size:t.tamanho_original,revision:t.versao_controle,delay:2000};
    if(singleConfirmation)dialogAttempt=t.id;
    say(processingText(),'info');
    advanceApproved(t);
    updateChecklist=!approved;
   }else{
    if(singleConfirmation&&t.id===dialogAttempt){dialogAttempt=null;clearViewer();}
    say(op.upload?'Arquivo recebido. Aguarde a inspeção.':focusAfterDiscard?'Preparação descartada. Escolha outro arquivo para enviar.':'Preparação descartada.','ok');
   }
  }catch(e){
   focusAfterDiscard=false;
   if(stamp===epoch){
    say(e.definitive||e.status===429?e.message:'Resultado ainda não confirmado. Tente novamente a mesma operação.');
    if(e.definitive){
     pending=null;approved=null;input.value='';
     if(e.status===409){rows=[];cursor=null;clearViewer();}
     if(/^CONFERENCIA_/.test(e.code||'')){confNote=e.message;updateChecklist=true;}
     // 123: o servidor não viu a prévia do PDF convertido. A lista recarrega e, na janela, o PDF abre de novo.
     if(e.code==='TENTATIVA_PREVIA_NAO_VISTA'&&op.attemptId){
      previewFailed=null;reloadAfter=true;
      // A frase do servidor cita o botão "Conferir PDF convertido", que não existe na janela: aqui o PDF reabre sozinho.
      if(singleConfirmation)say('Antes de confirmar, confira o PDF convertido do seu DOCX. Ele foi aberto de novo aqui: confira e confirme a nova versão.');
     }
     // Na janela, qualquer outro conflito também recarrega a lista, para o passo refletir o estado real.
     else if(singleConfirmation&&e.status===409)reloadAfter=true;
    }
   }
  }finally{
   if(stamp===epoch){
    busy=false;
    if(op.upload&&pending&&pending!==op)void replay();
    else if(updateChecklist)void loadChecklist(stamp).then(()=>{if(stamp===epoch)render();});
    else if(reloadAfter)void load();
    render();schedule();
    if(focusAfterDiscard&&!pending){focusAfterDiscard=false;submit.focus();}
    ensurePreview();
   }
  }
 }
 async function perform(t,action,button){if(busy||pending||approved||selection||!rows.includes(t))return;if(action==='preview'){clearViewer();const stamp=epoch,viewStamp=viewerEpoch,id=project,owner=getOwner();busy=true;render();try{const bytes=await request(`/${encodeURIComponent(t.id)}/previa`,{},true);await guard(stamp,id,owner);if(viewStamp!==viewerEpoch||document.hidden)return;viewerId=t.id;await viewer.open(bytes);await guard(stamp,id,owner);if(viewStamp!==viewerEpoch||document.hidden){clearViewer();return;}if(t.tipo_original===DOCX_MIME){notice.textContent='Você está vendo o PDF convertido a partir do seu DOCX. Confira o layout, as tabelas e as imagens antes de confirmar.';notice.hidden=false;}if(singleConfirmation)fit.click();else panel.focus();schedule();}catch(e){if(stamp===epoch){clearViewer();if(singleConfirmation)previewFailed=t.id;say(e.message);}}finally{if(stamp===epoch){busy=false;render();}}return;}
  // DOCX: só confirma com o PDF convertido desta tentativa aberto agora (nunca a partir da lista nem automaticamente).
  // Na janela, a mesma regra vale para o PDF: a confirmação sai só do passo 3, com o PDF aberto.
  if(action==='confirmacao'&&(singleConfirmation?viewerId!==t.id||!reviewReady(t):t.tipo_original===DOCX_MIME&&(viewerId!==t.id||!docxReady(t)))){say(t.tipo_original===DOCX_MIME?'Abra o PDF convertido e confira antes de confirmar esta versão.':'Abra o PDF e confira antes de confirmar esta versão.');return;}
  if(!(singleConfirmation&&(action==='confirmacao'||action==='descarte'&&t.id!==viewerId)))clearViewer();if(action==='confirmacao'&&checklist&&!allChecked()){gate();say('Marque todos os itens da lista de conferência antes de confirmar a versão oficial.');return;}pending=actionOperation(t,action,action==='confirmacao'&&checklist?checks.map(c=>c.id):null);await replay();}

 // ───── Janela "Enviar nova versão" (confirmação única) ─────
 const D = singleConfirmation ? buildDialog() : null;
 function icon(name){
  if(typeof document.createElementNS!=='function')return null;
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
  svg.setAttribute('class','i');svg.setAttribute('aria-hidden','true');use.setAttribute('href',`/assets/metis-icons.svg#${name}`);svg.append(use);return svg;
 }
 function buildDialog(){
  const d={};
  d.scrim=node('div');d.scrim.className='scrim scrim--top scrim--envio';d.scrim.hidden=true;
  d.box=node('section');d.box.className='dialog dialog--envio';d.box.tabIndex=-1;
  d.box.setAttribute('role','dialog');d.box.setAttribute('aria-modal','true');d.box.setAttribute('aria-labelledby','envio-dialogo-titulo');d.box.setAttribute('aria-describedby','envio-dialogo-passo');
  const head=node('div');head.className='dialog__head';
  const headText=node('div');
  d.title=node('h2','Enviar nova versão');d.title.className='h-sec';d.title.id='envio-dialogo-titulo';
  d.stepLine=node('p');d.stepLine.className='envio-passo';d.stepLine.id='envio-dialogo-passo';d.stepLine.tabIndex=-1;
  headText.append(d.title,d.stepLine);
  d.x=node('button');d.x.type='button';d.x.className='iconbtn';d.x.setAttribute('aria-label','Fechar a janela');
  const xi=icon('x');if(xi)d.x.append(xi);else d.x.textContent='×';
  d.bar=node('div');d.bar.className='envio-etapas';d.bar.setAttribute('aria-hidden','true');d.segs=[node('i'),node('i'),node('i')];d.bar.append(...d.segs);
  head.append(headText,d.x,d.bar);
  const body=node('div');body.className='dialog__body';
  // Passo 1: a página entrega a zona de envio (formulário, autorização do acervo); aqui só se mostra ou esconde.
  d.s1=node('div');d.s1.className='envio-etapa';
  if(dialog?.step1){dialog.step1.hidden=false;d.s1.append(dialog.step1);}else d.s1.append(form);
  // Passo 2: as três barras da marca pulsam enquanto o servidor converte, guarda em quarentena e inspeciona.
  d.s2=node('div');d.s2.className='envio-etapa envio-espera';
  d.bars=node('div');d.bars.className='envio-carregando';d.bars.setAttribute('aria-hidden','true');d.bars.append(node('i'),node('i'),node('i'));
  d.waitTitle=node('p');d.waitTitle.className='envio-espera__titulo';
  d.waitNote=node('p','Isso leva alguns segundos. Você pode fechar e voltar depois: o envio continua de onde parou.');d.waitNote.className='muted';
  d.s2.append(d.bars,d.waitTitle,d.waitNote);
  // Passo 3: o PDF (o convertido, no caso do DOCX) numa área com rolagem e a lista "Antes de confirmar".
  d.s3=node('div');d.s3.className='envio-etapa stack stack--sm';
  d.previewState=node('p');d.previewState.className='muted';d.previewState.setAttribute('role','status');
  d.reopen=node('button','Abrir o PDF de novo');d.reopen.type='button';d.reopen.className='btn btn--sm';
  d.done=node('p');d.done.className='envio-feito';d.done.setAttribute('role','status');d.done.tabIndex=-1;
  d.s3.append(panel,d.previewState,d.reopen,conf,d.done);
  // UI-DOCS: mais de uma preparação ativa: a janela acompanha a mais recente e deixa descartar as outras daqui.
  d.outros=node('div');d.outros.className='envio-outros';d.outros.hidden=true;
  body.append(d.outros,d.s1,d.s2,d.s3,feedback);
  const foot=node('div');foot.className='dialog__foot';
  const button=(text,cls='btn')=>{const b=node('button',text);b.type='button';b.className=cls;return b;};
  d.cancel=button('Cancelar');d.next=button('Continuar','btn btn--primary');
  d.closeWait=button('Fechar');d.retry=button('Tentar novamente a mesma operação','btn btn--primary');
  d.closeDone=button('Fechar','btn btn--primary');
  foot.append(d.cancel,d.next,d.closeWait,reviewDiscard,d.retry,reviewConfirm,d.closeDone);
  d.box.append(head,body,foot);d.scrim.append(d.box);
  (dialog?.host||root).append(d.scrim);
  d.x.addEventListener('click',()=>closeDialog());
  d.cancel.addEventListener('click',()=>closeDialog());
  d.closeWait.addEventListener('click',()=>closeDialog());
  d.closeDone.addEventListener('click',()=>closeDialog());
  d.next.addEventListener('click',continueUpload);
  d.retry.addEventListener('click',()=>replay());
  d.reopen.addEventListener('click',()=>{previewFailed=null;say('');ensurePreview();});
  return d;
 }
 function currentStep(){
  if(dialogDone)return 3;
  if(pending?.upload||approved)return 2;
  if(!dialogAttempt)return 1;
  if(pending&&pending.attemptId===dialogAttempt)return 3;
  const t=rows.find(x=>x.id===dialogAttempt);
  if(!t)return shownStep||2; // a lista está sendo recarregada: fica onde estava
  if(waiting(t)&&live(t))return 2;
  if(reviewReady(t))return 3;
  return 1;
 }
 // A tentativa acompanhada terminou sem confirmação (recusada, expirada, descartada em outro lugar): volta ao passo 1 dizendo por quê.
 function syncDialog(){
  if(!dialogAttempt||approved||pending)return;
  const t=rows.find(x=>x.id===dialogAttempt);
  if(!t||resumable(t))return;
  dialogAttempt=null;
  if(viewerId===t.id)clearViewer();
  say(t.estado==='confirmada'?'Esta preparação já foi confirmada.':ENDED[t.estado]||(waiting(t)?ENDED.expirada:'Esta preparação não pode ser conferida agora. Escolha o arquivo de novo.'));
 }
 const STEP_NAMES=['Escolher o arquivo','Preparar o documento','Conferir e confirmar'];
 function renderDialog(){
  syncDialog();
  const step=currentStep(),t=dialogAttempt?rows.find(x=>x.id===dialogAttempt):null,isDocx=(pending?.upload?pending.headers['Content-Type']:approved?.mime??t?.tipo_original)===DOCX_MIME;
  D.stepLine.textContent=`Passo ${step} de 3 · ${dialogDone?'Versão confirmada':STEP_NAMES[step-1]}`;
  D.segs.forEach((s,i)=>{s.className=i+1<step||dialogDone?'is-done':i+1===step?'is-current':'';});
  D.s1.hidden=step!==1;D.s2.hidden=step!==2;D.s3.hidden=step!==3;
  // Passo 1
  D.cancel.hidden=D.next.hidden=step!==1;
  D.next.disabled=!selection||busy||!!pending||!!approved||!configReady||form.hidden;
  // Passo 2: enviando, preparando ou esperando a nova tentativa da mesma operação.
  const stalled=!!pending&&pending.upload&&!busy;
  D.bars.hidden=stalled;
  D.waitTitle.textContent=stalled?'O envio não foi confirmado.':pending?.upload?'Enviando o arquivo…':isDocx?'Convertendo e verificando o documento…':'Verificando o documento…';
  D.waitNote.hidden=stalled;
  D.closeWait.hidden=step!==2;
  D.retry.hidden=!(pending&&!busy);
  renderOutros();
  // Passo 3
  const reviewing=step===3&&!dialogDone;
  const open=reviewing&&!!t&&viewerId===t.id;
  panel.hidden=!open;
  D.previewState.hidden=!reviewing||open;
  D.previewState.textContent=!reviewing||open?'':previewFailed&&previewFailed===t?.id?'Não foi possível abrir o PDF.':pending?'':'Abrindo o PDF…';
  D.reopen.hidden=!(reviewing&&t&&previewFailed===t.id&&!busy&&!pending);
  conf.hidden=!(reviewing&&checklist&&(checks.length||!checksReady));
  reviewDiscard.hidden=!reviewing||!t||t.acoes.descartar!==true;
  reviewDiscard.disabled=!t||busy||!!pending||!!approved||!!selection;
  reviewConfirm.hidden=!reviewing;
  reviewConfirm.disabled=!open||busy||!!pending||!!approved||!!selection;
  if(reviewing&&checklist){reviewConfirm.dataset.base=reviewConfirm.disabled?'1':'0';confirmButtons.push(reviewConfirm);}
  D.done.hidden=!dialogDone;
  D.done.textContent=dialogDone?`Versão ${dialogDone} confirmada. O orientador foi avisado.`:'';
  D.closeDone.hidden=!dialogDone;
  if(dialog?.opener)dialog.opener.disabled=!project;
  // Ao trocar de passo, o foco vai para a linha do passo: o leitor de tela anuncia e o Tab segue dentro da janela.
  if(dialogOpen&&step!==shownStep){shownStep=step;(dialogDone?D.done:D.stepLine).focus();}
  shownStep=dialogOpen?step:0;
 }
 // "Há outro envio em andamento: descartar". Só as ativas (contam para o limite do servidor), fora a acompanhada.
 function renderOutros(){
  const outros=dialogDone?[]:rows.filter(t=>t.id!==dialogAttempt&&resumable(t)&&t.acoes.descartar===true);
  D.outros.hidden=!outros.length;
  const off=busy||!!pending||!!approved||!!selection;
  D.outros.replaceChildren(...outros.map(t=>{
   const linha=node('p');linha.className='envio-outro';
   linha.append(node('span',`Há outro envio em andamento (${t.nome_original}, ${(labels[t.estado]||'').toLowerCase()}): `));
   const b=node('button','descartar');b.type='button';b.className='link-button';b.disabled=off;b.setAttribute('aria-label',`Descartar o outro envio em andamento, ${t.nome_original}`);
   b.addEventListener('click',()=>perform(t,'descarte',b));linha.append(b);return linha;
  }));
 }
 // Na janela aberta no passo 3, o PDF da tentativa acompanhada fica aberto (busca a prévia autenticada quando falta).
 function ensurePreview(){
  if(!D||!dialogOpen||dialogDone||busy||pending||approved||selection||document.hidden)return;
  const t=dialogAttempt&&rows.find(x=>x.id===dialogAttempt);
  if(!t||!reviewReady(t)||viewerId===t.id||previewFailed===t.id)return;
  void perform(t,'preview');
 }
 function focusables(){
  const all=typeof D.box.querySelectorAll==='function'?[...D.box.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]:[];
  return all.filter(n=>{if(n.disabled||n.tabIndex<0)return false;for(let p=n;p&&p!==D.scrim;p=p.parentNode)if(p.hidden)return false;return true;});
 }
 function keys(event){
  if(!dialogOpen)return;
  // Esc só fecha: no passo 2 o envio continua; no passo 3 nada é descartado.
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation?.();closeDialog();return;}
  // A paleta "Ir para…" (Ctrl K) da moldura fica de fora enquanto a janela está aberta.
  if((event.ctrlKey||event.metaKey)&&String(event.key).toLowerCase()==='k'){event.preventDefault();event.stopPropagation?.();return;}
  if(event.key!=='Tab')return;
  const items=focusables();
  if(!items.length){event.preventDefault();D.box.focus();return;}
  const first=items[0],last=items[items.length-1],current=document.activeElement;
  if(event.shiftKey&&(current===first||!items.includes(current))){event.preventDefault();last.focus();}
  else if(!event.shiftKey&&(current===last||!items.includes(current))){event.preventDefault();first.focus();}
 }
 // Abre a janela no passo certo: a tentativa pedida, a que já estava sendo acompanhada ou a mais recente que pode ser retomada.
 function openDialog(attemptId=null){
  if(!D||dialogOpen||!project)return;
  if(attemptId&&!pending&&!approved&&!dialogDone&&rows.some(t=>t.id===attemptId&&resumable(t)))dialogAttempt=attemptId;
  else if(!dialogAttempt&&!pending&&!approved&&!dialogDone){const t=rows.find(resumable);if(t)dialogAttempt=t.id;}
  const t=dialogAttempt&&!approved&&!pending?rows.find(x=>x.id===dialogAttempt):null;
  // Retomada no passo 2: acompanha de perto, como logo depois do envio.
  if(t&&waiting(t)&&live(t))approved={items:null,owner:getOwner(),review:true,id:t.id,mime:t.tipo_original,size:t.tamanho_original,revision:t.versao_controle,delay:2000};
  dialogOpen=true;shownStep=0;
  listNote.textContent='';
  inertNode=dialog?.inertRoot?.()||null;
  if(inertNode){inertBefore=inertNode.inert===true;inertNode.inert=true;}
  D.scrim.hidden=false;
  document.addEventListener('keydown',keys,true);
  render();
  D.box.focus();
  shownStep=currentStep();
  // Ao reabrir no passo 2, consulta já e recomeça o intervalo curto (fechar e abrir não deve alongar a espera).
  if(approved){approved.delay=2000;if(!busy)void load();}else{schedule();ensurePreview();}
 }
 function closeDialog(restoreFocus=true){
  if(!D||!dialogOpen)return;
  dialogOpen=false;
  document.removeEventListener('keydown',keys,true);
  D.scrim.hidden=true;
  if(inertNode){inertNode.inert=inertBefore;inertNode=null;}
  // Fechar não cancela nada no servidor: só deixa de mostrar. O arquivo escolhido e ainda não enviado é esquecido;
  // a prévia é liberada da memória e volta a ser buscada quando a janela abrir de novo.
  if(selection)clearSelection();
  if(dialogDone){dialogDone=null;say('');}
  clearViewer();previewFailed=null;
  if(feedback.textContent)listNote.textContent=feedback.textContent;
  shownStep=0;
  if(project)render();
  if(!approved)schedule(); // com envio em preparação a consulta já agendada continua como estava
  if(restoreFocus)dialog?.opener?.focus?.();
 }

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
  dialog?.opener?.addEventListener('click',()=>openDialog());
 }
 refresh.addEventListener('click',()=>load());more.addEventListener('click',()=>load(true));close.addEventListener('click',()=>{clearViewer();refresh.focus();});
 document.addEventListener('visibilitychange',()=>{if(document.hidden){clearTimeout(timer);clearViewer();if(D)render();}else{void load();}});
 window.addEventListener('pagehide',reset);window.addEventListener('pageshow',e=>{if(e.persisted)reset();});
 window.addEventListener('beforeunload',e=>{if(pending||approved&&!approved.review||selection||!singleConfirmation&&input.files?.length){e.preventDefault();e.returnValue='';}});
 return {clear:reset,selectFile,open:openDialog,close:closeDialog,setProject(id){reset();project=id;render();void load();}};
};
})();
