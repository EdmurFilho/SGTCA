'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('public/document-preparations.js','utf8');
class Element{constructor(tag){this.tag=tag;this.children=[];this.listeners={};this.dataset={};this.value='';this.files=[];this.textContent='';}append(...n){this.children.push(...n);}prepend(...n){this.children.unshift(...n);}replaceChildren(...n){this.children=n;}setAttribute(){}addEventListener(k,f){this.listeners[k]=f;}focus(){this.focused=true;}async click(){if(!this.disabled)await this.listeners.click?.();}}
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(setImmediate);};
const row=(changes={})=>({id:'attempt',id_projeto:'project',nome_original:'Trabalho.pdf',estado:'pronta_previa',expira_em:new Date(Date.now()+60000).toISOString(),versao_controle:2,versao_confirmada:null,acoes:{visualizar_previa:true,confirmar:true,descartar:true},...changes});
const response=(data,status=200)=>({ok:status===200,status,headers:{get:()=>null},json:async()=>({data})});
async function setup(handler, settings={}){const root=new Element('root'),form=new Element('form'),input=new Element('input'),submit=new Element('button'),feedback=new Element('p'),listeners={},calls=[],timeouts=new Map();let id=0;const state={session:{access_token:'token-A',user:{id:'A'}},opened:0,cleared:0,confirmed:0};const window={addEventListener:(k,f)=>listeners[k]=f,SgtcaPdfPreview:()=>({clear(){state.cleared++;},async open(){state.opened++;}})};const document={hidden:false,createElement:t=>new Element(t),addEventListener:(k,f)=>listeners[k]=f};const context={window,document,Uint8Array,AbortController,Date,crypto:{randomUUID:()=>`request-${++id}`},setTimeout:(f,n)=>{const key=++id;timeouts.set(key,{f,n});return key;},clearTimeout:key=>timeouts.delete(key),fetch:async(url,options)=>{calls.push({url,options});return handler?handler(url,options,calls):response({projeto:{id:'project'},itens:[row()],proxima_pagina:null});}};vm.runInNewContext(source,context);const app=window.SgtcaDocumentPreparations({root,form,input,submit,feedback,getSession:async()=>{state.sessionReads=(state.sessionReads||0)+1;if(state.sessionHook)await state.sessionHook();return state.session;},getOwner:()=> 'A',onConfirmed:async()=>state.confirmed++,...settings});app.setProject('project');await settle();const all=(n=root)=>[n,...n.children.flatMap(x=>all(x))];const button=text=>[...all(),...all(form)].find(n=>n.tag==='button'&&n.textContent===text)||all().find(n=>n.textContent===text);return{app,root,form,input,submit,feedback,state,calls,button,listeners,timeouts,all};}
const submitFile=async(a,file={name:'Trabalho.pdf',type:'application/pdf',size:30})=>{a.input.files=[file];a.form.listeners.submit({preventDefault(){}});await settle();};
const exitWarns=a=>{let prevented=false;const event={preventDefault(){prevented=true;}};a.listeners.beforeunload(event);return prevented&&event.returnValue==='';};

test('saída avisa durante upload e mantém arquivo/UUID ao cancelar navegação',async()=>{
 let release;const gate=new Promise(r=>release=r);let posts=0;
 const a=await setup((u,o)=>o.method==='POST'?(++posts===1?gate:response(row({estado:'quarentena'}))):response({projeto:{id:'project'},itens:[],proxima_pagina:null}));
 assert.equal(exitWarns(a),false);const file={name:'a.pdf',size:9,type:'application/pdf'};await submitFile(a,file);assert.equal(exitWarns(a),true);
 release(Promise.reject(new Error('rede')));await settle();a.input.files=[];assert.equal(exitWarns(a),true);
 await a.button('Tentar novamente a mesma operação').click();const writes=a.calls.filter(x=>x.options.method==='POST');assert.equal(writes[1].options.body,file);assert.equal(writes[0].options.headers['Idempotency-Key'],writes[1].options.headers['Idempotency-Key']);assert.equal(exitWarns(a),false);
});
for(const action of ['Confirmar como versão oficial','Descartar preparação'])test(`saída avisa com ${action} ambíguo sem arquivo selecionado`,async()=>{
 const a=await setup((u,o)=>{if(o.method==='POST')throw new Error('rede');return response({projeto:{id:'project'},itens:[row()],proxima_pagina:null});});
 await a.button(action).click();assert.equal(a.input.files.length,0);assert.equal(exitWarns(a),true);await a.button('Tentar novamente a mesma operação').click();const writes=a.calls.filter(x=>x.options.method==='POST');assert.equal(writes[0].options.body,writes[1].options.body);assert.equal(writes[0].options.headers['Idempotency-Key'],writes[1].options.headers['Idempotency-Key']);
 a.listeners.pagehide();assert.equal(exitWarns(a),false);assert.equal(a.button('Tentar novamente a mesma operação'),undefined);
});
test('ações seguem flags do servidor; PDF só é buscado em clique explícito; confirmação atualiza oficial',async()=>{const a=await setup((url,o)=>o.method==='POST'?response({tentativa:row({estado:'confirmada',versao_confirmada:{id:'attempt',numero_versao:3},acoes:{visualizar_previa:false,confirmar:false,descartar:false}}),replay:false}):response({projeto:{id:'project'},itens:[row({acoes:{visualizar_previa:false,confirmar:true,descartar:false}})],proxima_pagina:null}));assert.equal(a.button('Conferir PDF'),undefined);assert.equal(a.button('Descartar preparação'),undefined);assert.equal(a.calls.length,1);await a.button('Confirmar como versão oficial').click();assert.equal(a.state.confirmed,1);assert.match(a.feedback.textContent,/3 confirmada/);assert.equal(a.calls[1].url,'/api/aluno/projetos/project/preparacoes/attempt/confirmacao');assert.equal(a.calls[1].options.body,'{"versao_esperada":2}');});
test('resultado ambíguo congela operação, UUID e bytes; replay não envia outro arquivo',async()=>{let posts=0;const a=await setup((u,o)=>{if(o.method==='POST'){if(++posts===1)throw new Error('rede');return response(row({estado:'quarentena'}));}return response({projeto:{id:'project'},itens:[],proxima_pagina:null});});const file={name:'a.pdf',size:9,type:'application/pdf'};await submitFile(a,file);assert.equal(a.input.disabled,true);assert.ok(a.button('Tentar novamente a mesma operação'));a.input.files=[{name:'b.pdf',size:4,type:'application/pdf'}];await a.button('Tentar novamente a mesma operação').click();const writes=a.calls.filter(x=>x.options.method==='POST');assert.equal(writes.length,2);assert.equal(writes[0].options.body,file);assert.equal(writes[1].options.body,file);assert.equal(writes[0].options.headers['Idempotency-Key'],writes[1].options.headers['Idempotency-Key']);});
test('DOCX, vazio e tamanho inválido não fazem POST; 413 informa limite e libera seleção',async()=>{const a=await setup((u,o)=>o.method==='POST'?response(null,413):response({projeto:{id:'project'},itens:[],proxima_pagina:null}));await submitFile(a,{name:'arquivo.docx',size:10,type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});assert.match(a.feedback.textContent,/DOCX/);await submitFile(a,{name:'x.pdf',size:0});await submitFile(a,{name:'x.pdf',size:15728641});assert.equal(a.calls.filter(x=>x.options.method==='POST').length,0);await submitFile(a);assert.match(a.feedback.textContent,/15 MB/);assert.equal(a.input.disabled,false);});
test('mudança de A para B antes do envio e replay produz zero POST adicional',async()=>{const a=await setup();a.state.session={access_token:'B',user:{id:'B'}};await submitFile(a);assert.equal(a.calls.filter(x=>x.options.method==='POST').length,0);assert.equal(a.root.children[1].children.length,0);});
test('resposta tardia de outro projeto não repõe preparação anterior',async()=>{let resolve;const gate=new Promise(r=>resolve=r);const a=await setup((u)=>u.includes('/other/')?response({projeto:{id:'other'},itens:[],proxima_pagina:null}):gate);a.app.setProject('other');await settle();resolve(response({projeto:{id:'project'},itens:[row()],proxima_pagina:null}));await settle();assert.equal(a.button('Confirmar como versão oficial'),undefined);});
test('JSON vazio de escrita mantém resultado incerto; lista vazia malformada falha fechada',async()=>{const a=await setup((u,o)=>o.method==='POST'?{ok:true,status:200,json:async()=>({})}:response({projeto:{id:'project'},itens:[row()],proxima_pagina:null}));await a.button('Descartar preparação').click();assert.ok(a.button('Tentar novamente a mesma operação'));assert.match(a.feedback.textContent,/não confirmado/);const b=await setup(()=>response({}));assert.equal(b.button('Confirmar como versão oficial'),undefined);assert.match(b.feedback.textContent,/indisponível/);});
test('cursor composto não repete primeira página depois do último lote',async()=>{let gets=0;const a=await setup(()=>response({projeto:{id:'project'},itens:[row({id:++gets===1?'first':'last'})],proxima_pagina:gets===1?{antes:'2026-01-01',antes_id:'first'}:null}));await a.button('Carregar mais preparações').click();assert.match(a.calls[1].url,/antes=2026-01-01&antes_id=first/);assert.equal(a.button('Carregar mais preparações').hidden,true);assert.equal(a.all().filter(n=>n.tag==='article').length,2);});
test('revogação durante leitura impede abrir PDF; pagehide apaga arquivo pendente e ações',async()=>{const a=await setup((u)=>u.endsWith('/previa')?{ok:true,status:200,headers:{get:k=>k==='content-type'?'application/pdf':null},body:{getReader:()=>({async read(){a.state.session=null;return {done:false,value:new Uint8Array([1])};},async cancel(){}})}}:response({projeto:{id:'project'},itens:[row()],proxima_pagina:null}));await a.button('Conferir PDF').click();assert.equal(a.state.opened,0);assert.equal(a.button('Confirmar como versão oficial'),undefined);a.listeners.pagehide();assert.equal(a.input.value,'');assert.equal(a.submit.disabled,true);});

test('troca de conta entre as duas verificações anteriores à escrita impede POST',async()=>{const a=await setup();let reads=0;a.state.sessionHook=()=>{if(++reads===2)a.state.session={access_token:'B',user:{id:'B'}};};await a.button('Confirmar como versão oficial').click();assert.equal(a.calls.filter(x=>x.options.method==='POST').length,0);});
test('conflito pede atualização e remove ações obsoletas sem repetir confirmação',async()=>{const a=await setup((u,o)=>o.method==='POST'?response(null,409):response({projeto:{id:'project'},itens:[row()],proxima_pagina:null}));await a.button('Confirmar como versão oficial').click();assert.match(a.feedback.textContent,/Atualize/);assert.equal(a.button('Confirmar como versão oficial'),undefined);assert.equal(a.button('Tentar novamente a mesma operação'),undefined);assert.equal(a.button('Atualizar preparações').disabled,false);});
test('prévia explícita abre bytes e descarte limpa visualizador',async()=>{let delivered=false;const a=await setup((u,o)=>u.endsWith('/previa')?{ok:true,status:200,headers:{get:k=>k==='content-type'?'application/pdf':null},body:{getReader:()=>({async read(){if(delivered)return{done:true};delivered=true;return{done:false,value:new Uint8Array([37,80,68,70])};},async cancel(){}})}}:o.method==='POST'?response({tentativa:row({estado:'descartada',acoes:{visualizar_previa:false,confirmar:false,descartar:false}}),replay:false}):response({projeto:{id:'project'},itens:[row()],proxima_pagina:null}));assert.equal(a.state.opened,0);await a.button('Conferir PDF').click();assert.equal(a.state.opened,1);const clears=a.state.cleared;await a.button('Descartar preparação').click();assert.ok(a.state.cleared>clears);assert.equal(a.button('Conferir PDF'),undefined);});

test('falha de processamento orienta novo preparo sem declarar arquivo inválido nem continuar polling',async()=>{const a=await setup(()=>response({projeto:{id:'project'},itens:[row({estado:'falha_processamento',acoes:{visualizar_previa:false,confirmar:false,descartar:true}})],proxima_pagina:null}));assert.ok(a.button('Não foi possível processar'));assert.ok(a.button('Você pode descartar este envio e preparar novamente.'));assert.equal(a.button('Arquivo recusado'),undefined);assert.equal(a.button('Conferir PDF'),undefined);assert.equal(a.button('Confirmar como versão oficial'),undefined);assert.ok(a.button('Descartar preparação'));assert.equal(a.timeouts.size,0);});

// ---- DOCX (desligado por padrão; habilitado só quando a API informa) ----
const DOCX_TYPE='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const list=(itens,docx=false)=>response({projeto:{id:'project'},itens,proxima_pagina:null,configuracao:{docx_habilitado:docx}});
const singleOptions={singleConfirmation:true,checklist:true};
const official=row({estado:'confirmada',versao_confirmada:{id:'official',numero_versao:3},acoes:{visualizar_previa:false,confirmar:false,descartar:false}});
const uploaded=row({tipo_original:'application/pdf',tamanho_original:9,estado:'quarentena',versao_controle:1,acoes:{visualizar_previa:false,confirmar:false,descartar:true}});
const selectedPdf={name:'Trabalho.pdf',type:'application/pdf',size:9};
const writes=a=>a.calls.filter(c=>c.options.method==='POST');

// R6-C: com o DOCX, o aluno vê o PDF convertido antes de a versão oficial ser pedida.
const reviewBox=a=>a.all().find(n=>n.className==='preparation-review stack stack--sm');
const docxAttempt=(changes={})=>row({tipo_original:DOCX_TYPE,nome_original:'Trabalho.docx',tamanho_original:9,previa:{tipo:'application/pdf',paginas:2},...changes});
const docxConverting=docxAttempt({estado:'quarentena',versao_controle:1,previa:null,acoes:{visualizar_previa:false,confirmar:false,descartar:true}});
const docxOfficial={...official,tipo_original:DOCX_TYPE,tamanho_original:9};
const docxSelected={name:'Trabalho.docx',type:DOCX_TYPE,size:9};


// ---- UI-ENVIO: janela "Enviar nova versão" em 3 passos (confirmação única, como no Meu TCA) ----
// DOM falso com pai, foco e busca de focáveis, para conferir passos, foco preso, Esc e inert.
class DialogElement{
 constructor(tag,doc){this.tag=tag;this.doc=doc;this.children=[];this.listeners={};this.dataset={};this.attrs={};this.value='';this.files=[];this.textContent='';this.parentNode=null;this.hidden=false;this.className='';}
 detach(x){if(x.parentNode)x.parentNode.children=x.parentNode.children.filter(c=>c!==x);x.parentNode=this;}
 append(...n){for(const x of n)this.detach(x);this.children.push(...n);}
 prepend(...n){for(const x of n)this.detach(x);this.children.unshift(...n);}
 replaceChildren(...n){for(const x of this.children)x.parentNode=null;for(const x of n)this.detach(x);this.children=n;}
 setAttribute(k,v){this.attrs[k]=v;}
 addEventListener(k,f){this.listeners[k]=f;}
 focus(){this.doc.activeElement=this;}
 querySelectorAll(){return tree(this).slice(1).filter(n=>['button','input','select','textarea','a'].includes(n.tag)||'tabIndex' in n);}
 async click(){if(!this.disabled)await this.listeners.click?.();}
}
const tree=n=>[n,...n.children.flatMap(tree)];
const shown=n=>{for(let p=n;p;p=p.parentNode)if(p.hidden)return false;return true;};
async function dialogSetup(handler,{checklist=true,items=[{id:'check',texto:'Confira as páginas'}]}={}){
 const docListeners={},winListeners={},calls=[],timeouts=new Map();let id=0;
 const document={hidden:false,activeElement:null,createElement:t=>new DialogElement(t,document),addEventListener:(k,f)=>{(docListeners[k]??=[]).push(f);},removeEventListener:(k,f)=>{docListeners[k]=(docListeners[k]||[]).filter(x=>x!==f);}};
 const el=t=>new DialogElement(t,document);
 const state={session:{access_token:'token-A',user:{id:'A'}},opened:0,cleared:0,confirmed:0,events:[]};
 const window={addEventListener:(k,f)=>winListeners[k]=f,SgtcaPdfPreview:()=>({clear(){state.cleared++;},async open(){state.opened++;}})};
 const context={window,document,Uint8Array,AbortController,Date,crypto:{randomUUID:()=>`request-${++id}`},setTimeout:(f,n)=>{const key=++id;timeouts.set(key,{f,n});return key;},clearTimeout:key=>timeouts.delete(key),
  fetch:async(url,options)=>{calls.push({url,options});if(url.endsWith('/conferencia'))return response({id_projeto:'project',itens:items});return handler(url,options,calls);}};
 vm.runInNewContext(source,context);
 const root=el('root'),form=el('form'),input=el('input'),submit=el('button'),feedback=el('p'),body=el('body'),shell=el('metis-shell'),opener=el('button'),step1=el('div');
 input.hidden=true;submit.textContent='Escolher arquivo';opener.textContent='Enviar nova versão';step1.hidden=true;step1.append(form);form.append(submit,input);shell.append(opener,root);body.append(shell);
 const app=window.SgtcaDocumentPreparations({root,form,input,submit,feedback,getSession:async()=>state.session,getOwner:()=>'A',onConfirmed:async()=>state.confirmed++,onState:e=>state.events.push(e),singleConfirmation:true,checklist,dialog:{host:body,opener,step1,inertRoot:()=>shell}});
 app.setProject('project');await settle();
 const scrim=body.children.find(n=>n!==shell);
 const visible=()=>tree(scrim).filter(shown);
 const a={app,root,form,input,submit,feedback,state,calls,timeouts,shell,opener,scrim,document,winListeners,
  box:scrim.children[0],
  open:async()=>{await opener.click();await settle();},
  line:()=>scrim.children[0].children[0].children[0].children[1].textContent,
  segs:()=>scrim.children[0].children[0].children[2].children.map(s=>s.className),
  button:text=>visible().find(n=>n.tag==='button'&&n.textContent===text),
  anyButton:text=>tree(scrim).find(n=>n.tag==='button'&&n.textContent===text),
  listButton:text=>tree(root).find(n=>n.tag==='button'&&n.textContent===text),
  text:()=>visible().map(n=>n.textContent).filter(Boolean).join('|'),
  boxes:()=>visible().filter(n=>n.type==='checkbox'),
  key:async(key,shiftKey=false)=>{let prevented=false;for(const f of docListeners.keydown||[])f({key,shiftKey,preventDefault(){prevented=true;},stopPropagation(){}});await settle();return prevented;},
  poll:async()=>{const t=[...timeouts.entries()].at(-1);assert.ok(t,'consulta agendada');timeouts.delete(t[0]);await t[1].f();await settle();},
  last:()=>state.events.at(-1),
 };
 return a;
}
const tick=async box=>{box.checked=true;box.listeners.change();await settle();};
const readyPdf=row({tipo_original:'application/pdf',tamanho_original:9});
const doneText=n=>`Versão ${n} confirmada. O orientador foi avisado.`;

test('PDF em 3 passos: escolher, preparar e conferir o PDF com a lista antes de confirmar; nada é confirmado sozinho',async()=>{
 let sent=false;
 const a=await dialogSetup((url,options)=>{
  if(url.endsWith('/previa'))return pdfReply();
  if(options.method!=='POST')return list(sent?[readyPdf]:[]);
  if(url.endsWith('/confirmacao'))return response({tentativa:official});
  sent=true;return response(uploaded);
 });
 assert.equal(a.scrim.hidden,true);
 await a.open();
 // Janela acessível, sobre a página inerte.
 assert.equal(a.scrim.hidden,false);
 assert.equal(a.box.attrs.role,'dialog');assert.equal(a.box.attrs['aria-modal'],'true');
 assert.equal(a.shell.inert,true);
 assert.equal(a.document.activeElement,a.box);
 assert.equal(a.line(),'Passo 1 de 3 · Escolher o arquivo');
 assert.deepEqual(a.segs(),['is-current','','']);
 assert.equal(a.button('Continuar').disabled,true,'sem arquivo não continua');
 assert.ok(a.button('Cancelar'));
 // Escolher pelo botão abre o seletor; o arquivo escolhido só fica guardado.
 a.input.listeners.click=()=>{a.input.files=[selectedPdf];a.input.listeners.change();};
 await a.button('Escolher arquivo').click();await settle();
 assert.equal(writes(a).length,0);
 assert.equal(a.last().fileName,'Trabalho.pdf');assert.equal(a.last().fileSize,9);
 assert.equal(a.button('Continuar').disabled,false);
 await a.button('Continuar').click();await settle();
 // Passo 2: só o envio, à espera da preparação real.
 assert.equal(writes(a).length,1);
 assert.equal(writes(a)[0].options.body,selectedPdf);
 assert.equal(writes(a)[0].options.headers['Content-Type'],'application/pdf');
 assert.equal(a.line(),'Passo 2 de 3 · Preparar o documento');
 assert.deepEqual(a.segs(),['is-done','is-current','']);
 assert.match(a.text(),/Verificando o documento…/);
 assert.match(a.text(),/Isso leva alguns segundos\. Você pode fechar e voltar depois: o envio continua de onde parou\./);
 assert.ok(a.button('Fechar'));
 assert.equal(a.button('Confirmar nova versão'),undefined);
 assert.equal(exitWarns({listeners:a.winListeners}),false,'sair na preparação é seguro: a janela retoma');
 await a.poll();
 // Passo 3: pronto; nenhuma confirmação automática; a prévia autenticada abre e a lista aparece.
 assert.equal(writes(a).length,1);
 assert.ok(a.calls.some(c=>c.url.endsWith('/attempt/previa')&&c.options.headers.Authorization==='Bearer token-A'));
 assert.equal(a.state.opened,1);
 assert.equal(a.line(),'Passo 3 de 3 · Conferir e confirmar');
 assert.equal(a.document.activeElement.textContent,'Passo 3 de 3 · Conferir e confirmar','o foco acompanha o passo');
 assert.match(a.text(),/Antes de confirmar/);
 assert.doesNotMatch(a.text(),/PDF convertido a partir do seu DOCX/);
 const confirm=a.button('Confirmar nova versão');
 assert.equal(confirm.disabled,true,'falta marcar a lista de conferência');
 assert.ok(a.button('Descartar e escolher outro'));
 await tick(a.boxes()[0]);
 assert.equal(confirm.disabled,false);
 await confirm.click();await settle();
 assert.equal(writes(a).length,2);
 assert.match(writes(a)[1].url,/\/attempt\/confirmacao$/);
 assert.deepEqual(JSON.parse(writes(a)[1].options.body),{versao_esperada:2,itens_conferidos:['check']});
 assert.equal(a.state.confirmed,1);
 assert.match(a.text(),new RegExp(doneText(3)));
 assert.deepEqual(a.segs(),['is-done','is-done','is-done']);
 assert.equal(a.button('Confirmar nova versão'),undefined);
 await a.button('Fechar').click();await settle();
 assert.equal(a.scrim.hidden,true);
 assert.equal(a.shell.inert,false);
 assert.equal(a.document.activeElement,a.opener,'o foco volta ao botão');
 // Ao reabrir, começa de novo no passo 1.
 await a.open();
 assert.equal(a.line(),'Passo 1 de 3 · Escolher o arquivo');
});

test('DOCX em 3 passos: o PDF convertido aparece antes de confirmar; resposta incerta repete a mesma chave',async()=>{
 let confirmations=0,sent=false;
 const a=await dialogSetup((url,options)=>{
  if(url.endsWith('/previa'))return pdfReply();
  if(options.method!=='POST')return list(sent?[docxAttempt()]:[],true);
  if(!url.endsWith('/confirmacao')){sent=true;return response(docxConverting);}
  if(++confirmations===1)throw new Error('rede');
  return response({tentativa:docxOfficial});
 });
 await a.open();
 await a.app.selectFile(docxSelected);
 await a.button('Continuar').click();await settle();
 assert.equal(writes(a)[0].options.headers['Content-Type'],DOCX_TYPE);
 assert.match(a.text(),/Convertendo e verificando o documento…/);
 await a.poll();
 assert.equal(writes(a).length,1,'nenhuma confirmação automática');
 assert.equal(a.state.opened,1);
 assert.match(a.text(),/PDF convertido a partir do seu DOCX/);
 await tick(a.boxes()[0]);
 await a.button('Confirmar nova versão').click();await settle();
 assert.match(a.feedback.textContent,/não confirmado/);
 assert.equal(a.line(),'Passo 3 de 3 · Conferir e confirmar');
 assert.equal(a.button('Confirmar nova versão').disabled,true);
 await a.button('Tentar novamente a mesma operação').click();await settle();
 assert.deepEqual(writes(a)[1].options.headers,writes(a)[2].options.headers);
 assert.equal(writes(a)[1].options.body,writes(a)[2].options.body);
 assert.equal(a.state.confirmed,1);
 assert.match(a.text(),new RegExp(doneText(3)));
});

test('retomada: a página não abre a janela sozinha; o botão reabre no passo 3 com o PDF, e fechar não confirma nem descarta',async()=>{
 const a=await dialogSetup((url,options)=>url.endsWith('/previa')?pdfReply():options.method==='POST'?response({tentativa:docxOfficial}):list([row({id:'legacy-pdf',estado:'rejeitada',acoes:{visualizar_previa:false,confirmar:false,descartar:true}}),docxAttempt()],true));
 assert.equal(a.scrim.hidden,true);
 assert.equal(a.state.opened,0);
 assert.equal(a.calls.some(c=>c.url.endsWith('/previa')),false);
 assert.equal(a.last().resumable,true,'a página sabe que há envio para retomar');
 // "Envios em preparação" continua listando, sem confirmar fora da janela.
 assert.ok(a.listButton('Conferir e confirmar'));
 assert.equal(a.listButton('Confirmar como versão oficial'),undefined);
 assert.equal(a.listButton('Conferir PDF convertido'),undefined);
 await a.open();
 assert.equal(a.line(),'Passo 3 de 3 · Conferir e confirmar');
 assert.equal(a.state.opened,1);
 assert.ok(a.calls.some(c=>c.url.endsWith('/attempt/previa')));
 assert.equal(a.calls.some(c=>c.url.endsWith('/legacy-pdf/previa')),false);
 assert.equal(await a.key('Escape'),true);
 assert.equal(a.scrim.hidden,true);
 assert.ok(a.state.cleared>0,'a prévia sai da memória ao fechar');
 assert.equal(writes(a).length,0);
 // Saiu da página e voltou.
 a.winListeners.pagehide();
 a.app.setProject('project');await settle();
 assert.equal(a.scrim.hidden,true);
 await a.listButton('Conferir e confirmar').click();await settle();
 assert.equal(a.line(),'Passo 3 de 3 · Conferir e confirmar');
 assert.equal(a.state.opened,2);
 assert.equal(writes(a).length,0);
});

test('retomada no passo 2 e Esc: fechar durante a preparação não cancela; ao voltar, a janela segue até o passo 3',async()=>{
 let ready=false;
 const a=await dialogSetup((url,options)=>url.endsWith('/previa')?pdfReply():options.method==='POST'?response({tentativa:official}):list([ready?readyPdf:{...uploaded}]));
 await a.open();
 assert.equal(a.line(),'Passo 2 de 3 · Preparar o documento');
 assert.equal(await a.key('Escape'),true);
 assert.equal(a.scrim.hidden,true);
 assert.equal(a.calls.some(c=>c.url.endsWith('/descarte')),false,'Esc no passo 2 só fecha');
 assert.equal(a.last().resumable,true);
 ready=true;
 await a.poll();
 assert.equal(a.state.opened,0,'com a janela fechada a prévia não abre');
 assert.equal(writes(a).length,0);
 await a.open();
 assert.equal(a.line(),'Passo 3 de 3 · Conferir e confirmar');
 assert.equal(a.state.opened,1);
 // Esc no passo 1 esquece o arquivo escolhido sem enviar nada.
 const b=await dialogSetup(()=>list([]));
 await b.open();await b.app.selectFile(selectedPdf);
 assert.equal(b.button('Continuar').disabled,false);
 await b.key('Escape');
 await b.open();
 assert.equal(b.button('Continuar').disabled,true);
 assert.equal(writes(b).length,0);
});

test('"Descartar e escolher outro" descarta sem criar versão e volta ao passo 1 com o foco em "Escolher arquivo"',async()=>{
 let discarded=false;
 const a=await dialogSetup((url,options)=>{
  if(url.endsWith('/previa'))return pdfReply();
  if(options.method==='POST')return url.endsWith('/descarte')?(discarded=true,response({tentativa:docxAttempt({estado:'descartada',acoes:{visualizar_previa:false,confirmar:false,descartar:false}})})):response({tentativa:docxOfficial});
  return list(discarded?[]:[docxAttempt()],true);
 });
 await a.open();
 assert.equal(a.line(),'Passo 3 de 3 · Conferir e confirmar');
 await a.button('Descartar e escolher outro').click();await settle();
 assert.equal(writes(a).length,1);
 assert.match(writes(a)[0].url,/\/attempt\/descarte$/);
 assert.equal(a.state.confirmed,0);
 assert.equal(a.line(),'Passo 1 de 3 · Escolher o arquivo');
 assert.match(a.feedback.textContent,/Escolha outro arquivo/);
 assert.equal(a.document.activeElement,a.submit);
 assert.equal(a.submit.disabled,false);
});

test('DOCX (123): recusa por prévia não vista diz o que fazer, reabre o PDF convertido na janela e a nova confirmação usa outra chave',async()=>{
 const said='Antes de confirmar, abra o PDF convertido do seu DOCX e confira. Use "Conferir PDF convertido" e depois confirme esta versão.';
 let posts=0;
 const a=await dialogSetup((url,options)=>url.endsWith('/previa')?pdfReply():options.method==='POST'?(posts++,posts===1?errorReply(409,'TENTATIVA_PREVIA_NAO_VISTA',said):response({tentativa:docxOfficial})):list([docxAttempt()],true),{checklist:false});
 await a.open();
 assert.equal(a.state.opened,1);
 await a.button('Confirmar nova versão').click();await settle();
 assert.equal(writes(a).length,1);
 assert.equal(a.feedback.textContent,'Antes de confirmar, confira o PDF convertido do seu DOCX. Ele foi aberto de novo aqui: confira e confirme a nova versão.','a frase não cita botão que a janela não tem');
 assert.equal(a.state.confirmed,0);
 assert.equal(a.anyButton('Tentar novamente a mesma operação').hidden,true,'recusa definitiva: não repete a mesma chave');
 assert.equal(a.state.opened,2,'a prévia do PDF convertido abriu de novo');
 assert.equal(a.line(),'Passo 3 de 3 · Conferir e confirmar');
 await a.button('Confirmar nova versão').click();await settle();
 assert.equal(writes(a).length,2);
 assert.notEqual(writes(a)[0].options.headers['Idempotency-Key'],writes(a)[1].options.headers['Idempotency-Key']);
 assert.equal(a.state.confirmed,1);
});

test('foco preso na janela: Tab e Shift+Tab circulam só pelos controles visíveis do passo; a página fica inerte',async()=>{
 const a=await dialogSetup(()=>list([]));
 await a.open();
 await a.app.selectFile(selectedPdf);
 const items=a.box.querySelectorAll().filter(n=>!n.disabled&&!(n.tabIndex<0)&&shown(n));
 assert.deepEqual(items.map(n=>n.attrs['aria-label']||n.textContent),['Fechar a janela','Escolher arquivo','Cancelar','Continuar']);
 a.button('Continuar').focus();
 assert.equal(await a.key('Tab'),true);
 assert.equal(a.document.activeElement.attrs['aria-label'],'Fechar a janela');
 assert.equal(await a.key('Tab',true),true);
 assert.equal(a.document.activeElement.textContent,'Continuar');
 a.opener.focus();
 await a.key('Tab');
 assert.equal(a.document.activeElement.attrs['aria-label'],'Fechar a janela','foco fora da janela volta para dentro');
 assert.equal(a.shell.inert,true);
 await a.anyButton('Cancelar').click();await settle();
 assert.equal(a.shell.inert,false);
 assert.equal(a.document.activeElement,a.opener);
 assert.equal(await a.key('Tab'),false,'fechada, a janela não prende mais o Tab');
});

test('arquivo recusado na inspeção volta ao passo 1 dizendo por quê; nada é promovido',async()=>{
 let sent=false;
 const rejected={...uploaded,estado:'rejeitada',versao_controle:2};
 const a=await dialogSetup((_url,options)=>{if(options.method==='POST'){sent=true;return response(uploaded);}return list(sent?[rejected]:[]);});
 await a.open();await a.app.selectFile(selectedPdf);
 await a.button('Continuar').click();await settle();
 await a.poll();
 assert.equal(writes(a).length,1);
 assert.equal(a.line(),'Passo 1 de 3 · Escolher o arquivo');
 assert.match(a.feedback.textContent,/recusado na inspeção/);
});

test('envio com resposta incerta: o passo 2 oferece repetir a mesma operação, com o mesmo arquivo e a mesma chave',async()=>{
 let posts=0;
 const a=await dialogSetup((url,options)=>{if(options.method==='POST'){if(++posts===1)throw new Error('rede');return response(uploaded);}return list([]);});
 await a.open();await a.app.selectFile(selectedPdf);
 await a.button('Continuar').click();await settle();
 assert.equal(a.line(),'Passo 2 de 3 · Preparar o documento');
 assert.match(a.text(),/O envio não foi confirmado/);
 assert.equal(exitWarns({listeners:a.winListeners}),true,'sair agora perderia o arquivo');
 // Fechar e voltar mantém a mesma operação pendente.
 await a.button('Fechar').click();await settle();
 await a.open();
 await a.button('Tentar novamente a mesma operação').click();await settle();
 assert.equal(writes(a).length,2);
 assert.equal(writes(a)[1].options.body,selectedPdf);
 assert.equal(writes(a)[0].options.headers['Idempotency-Key'],writes(a)[1].options.headers['Idempotency-Key']);
 assert.match(a.text(),/Verificando o documento…/);
});

test('consentimento pendente, troca de conta e DOCX desligado não enviam bytes',async()=>{
 const a=await dialogSetup(()=>list([]));
 await a.open();
 a.form.hidden=true;
 await a.app.selectFile(selectedPdf);
 assert.equal(a.button('Continuar').disabled,true);
 a.form.hidden=false;
 await a.app.selectFile(docxSelected);
 assert.match(a.feedback.textContent,/DOCX não está habilitado/);
 assert.equal(a.button('Continuar').disabled,true);
 await a.app.selectFile(selectedPdf);
 a.state.session={access_token:'B',user:{id:'B'}};
 await a.button('Continuar').click();await settle();
 assert.equal(writes(a).length,0);
 assert.equal(a.scrim.hidden,true,'a sessão mudou: a janela fecha');
});

test('resposta de inspeção já iniciada antes de recarregar não reaplica a autorização local',async()=>{
 let release, sending=false;
 const held=new Promise(resolve=>{release=resolve;});
 const a=await dialogSetup((url,options)=>{
  if(url.endsWith('/previa'))return pdfReply();
  if(options.method==='POST'){sending=true;return response(uploaded);}
  if(url.includes('limite=50'))return held;
  return list(sending?[readyPdf]:[]);
 });
 await a.open();await a.app.selectFile(selectedPdf);
 await a.button('Continuar').click();await settle();
 const polling=[...a.timeouts.values()].find(t=>t.n===2000).f();
 await settle();
 a.app.setProject('project');
 await settle();
 release(list([readyPdf]));
 await polling;await settle();
 assert.equal(writes(a).length,1);
 assert.equal(a.scrim.hidden,true);
 assert.equal(a.state.opened,0);
});

const pdfReply=()=>{let sent=false;return {ok:true,status:200,headers:{get:k=>k==='content-type'?'application/pdf':null},body:{getReader:()=>({async read(){if(sent)return{done:true};sent=true;return{done:false,value:new Uint8Array([37,80,68,70])};},async cancel(){}})}};};
const errorReply=(status,code,error)=>({ok:false,status,headers:{get:()=>null},json:async()=>({error,code})});
const docxFile={name:'Relatório.docx',type:DOCX_TYPE,size:40};

test('DOCX desligado: seletor só aceita PDF e .docx não gera POST',async()=>{
 const a=await setup(()=>list([],false));
 assert.equal(a.input.accept,'.pdf,application/pdf');
 await submitFile(a,docxFile);
 assert.equal(a.calls.filter(x=>x.options.method==='POST').length,0);assert.match(a.feedback.textContent,/DOCX não está habilitado/);
});

test('DOCX habilitado pela API: seletor aceita .docx e o envio usa o MIME DOCX e nome codificado com a mesma Idempotency-Key no replay',async()=>{
 let posts=0;const a=await setup((u,o)=>o.method==='POST'?(++posts===1?(()=>{throw new Error('rede');})():response(row({estado:'quarentena',tipo_original:DOCX_TYPE,nome_original:'Relatório.docx',acoes:{visualizar_previa:false,confirmar:false,descartar:true}}))):list([],true));
 assert.match(a.input.accept,/\.docx/);assert.match(a.input.accept,/wordprocessingml/);assert.equal(a.submit.textContent,'Preparar documento');
 await submitFile(a,docxFile);
 await a.button('Tentar novamente a mesma operação').click();
 const writes=a.calls.filter(x=>x.options.method==='POST');
 assert.equal(writes.length,2);assert.equal(writes[0].options.headers['Content-Type'],DOCX_TYPE);assert.equal(writes[0].options.headers['X-File-Name'],encodeURIComponent('Relatório.docx'));
 assert.equal(writes[0].options.headers['Idempotency-Key'],writes[1].options.headers['Idempotency-Key']);assert.equal(writes[1].options.body,docxFile);
 await submitFile(a,{name:'x.txt',type:'text/plain',size:3});assert.match(a.feedback.textContent,/PDF ou DOCX/);
});

test('DOCX em processamento mostra fase amigável sem termos técnicos; prévia convertida aberta é a única via de confirmação',async()=>{
 let state='quarentena';
 const mk=()=>row({tipo_original:DOCX_TYPE,nome_original:'Relatório.docx',estado:state,previa:state==='pronta_previa'?{tipo:'application/pdf',paginas:3}:null,acoes:{visualizar_previa:state==='pronta_previa',confirmar:state==='pronta_previa',descartar:true}});
 const a=await setup((u,o)=>u.endsWith('/previa')?pdfReply():o.method==='POST'?response({tentativa:row({estado:'confirmada',tipo_original:DOCX_TYPE,versao_confirmada:{id:'attempt',numero_versao:2},acoes:{visualizar_previa:false,confirmar:false,descartar:false}}),replay:false}):list([mk()],true));
 const text=()=>a.all().map(n=>n.textContent).join('|');
 assert.match(text(),/Convertendo e verificando o documento/);assert.doesNotMatch(text(),/LibreOffice|ClamAV|qpdf|hash|execu/i);
 assert.match(text(),/pode haver espera.*expira em .+descarte ou aguarde a expiração/);assert.doesNotMatch(text(),/em até \d|garant/i);
 state='pronta_previa';await a.button('Atualizar preparações').click();await settle();
 // R6-C: a lista não confirma DOCX; a confirmação só existe com o PDF convertido aberto.
 const confirm='Confirmar esta versão';
 assert.equal(a.all().some(n=>n.tag==='button'&&/Confirmar.*versão oficial/.test(n.textContent)),false);
 assert.equal(reviewBox(a).hidden,true);assert.equal(a.button(confirm).disabled,true);await a.button(confirm).listeners.click();assert.equal(a.calls.filter(x=>x.options.method==='POST').length,0);
 await a.button('Conferir PDF convertido').click();
 assert.equal(a.state.opened,1);const notice=a.all().find(n=>/PDF convertido a partir do seu DOCX/.test(n.textContent));assert.ok(notice);assert.equal(notice.hidden,false);
 assert.equal(reviewBox(a).hidden,false);assert.equal(a.button(confirm).disabled,false);
 await a.button(confirm).click();assert.equal(a.state.confirmed,1);assert.equal(a.calls.at(-1).options.body,'{"versao_esperada":2}');
});

test('mensagens de rejeição e falha: estado rejeitada orienta; 415/422/409 do servidor viram texto amigável',async()=>{
 let step=0;
 const a=await setup((u,o)=>{if(o.method==='POST'){step++;return step===1?errorReply(409,'DOCX_PREPARATION_DISABLED','O envio de arquivos DOCX não está habilitado no momento. Envie o documento em PDF.'):step===2?errorReply(422,'DOCX_PREPARATION_INVALID','Não foi possível aceitar este DOCX. Confira se é um documento do Word válido.'):errorReply(415,'UNSUPPORTED','x');}return list([row({estado:'rejeitada',tipo_original:DOCX_TYPE,acoes:{visualizar_previa:false,confirmar:false,descartar:true}})],true);});
 assert.ok(a.all().some(n=>/não pôde ser aceito/.test(n.textContent)));
 await submitFile(a,docxFile);assert.match(a.feedback.textContent,/não está habilitado/);
 await submitFile(a,docxFile);assert.match(a.feedback.textContent,/documento do Word válido/);
 await submitFile(a,docxFile);assert.match(a.feedback.textContent,/Envie um PDF ou um DOCX válido/);
});

// UI-DOCS: o Meu TCA não tem mais a lista "Envios em preparação". Com duas preparações ativas, o botão abre a mais
// recente no passo certo e a janela deixa descartar a outra ("Há outro envio em andamento: descartar").
test('retomada sem a lista: com duas preparações ativas a janela abre a mais recente e descarta a outra por dentro',async()=>{
 let itens=[row({id:'recente',nome_original:'Versão nova.pdf'}),row({id:'antiga',nome_original:'Versão <b>antiga</b>.pdf',estado:'quarentena',acoes:{visualizar_previa:false,confirmar:false,descartar:true}}),row({id:'recusada',estado:'rejeitada',acoes:{visualizar_previa:false,confirmar:false,descartar:true}})];
 const a=await dialogSetup((url,options)=>{
  if(url.endsWith('/previa'))return pdfReply();
  if(options.method==='POST'){const id=url.split('/').at(-2);itens=itens.filter(t=>t.id!==id);return response({tentativa:row({id,estado:'descartada',acoes:{visualizar_previa:false,confirmar:false,descartar:false}})});}
  return list(itens);
 });
 assert.equal(a.last().active,2,'a página sabe quantas estão ativas');
 await a.open();
 assert.equal(a.line(),'Passo 3 de 3 · Conferir e confirmar','abre a mais recente, no passo certo');
 assert.ok(a.calls.some(c=>c.url.endsWith('/recente/previa')));
 assert.match(a.text(),/Há outro envio em andamento \(Versão <b>antiga<\/b>\.pdf, inspeção em andamento\): /,'nome literal, sem HTML');
 assert.doesNotMatch(a.text(),/recusada/,'só as ativas aparecem');
 const descartar=a.button('descartar');
 assert.ok(descartar);
 const aberto=a.state.opened;
 await descartar.click();await settle();
 const post=writes(a).at(-1);
 assert.equal(post.url,'/api/aluno/projetos/project/preparacoes/antiga/descarte');
 assert.equal(a.button('descartar'),undefined,'a outra some depois de descartada');
 assert.equal(a.line(),'Passo 3 de 3 · Conferir e confirmar','a conferência da mais recente continua');
 assert.equal(a.state.opened,aberto,'o PDF aberto não é recarregado');
 assert.equal(writes(a).some(c=>c.url.includes('/recente/')),false,'nada é confirmado nem descartado na mais recente');
});
