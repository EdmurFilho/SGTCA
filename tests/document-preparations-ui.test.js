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

test('confirmação antes dos bytes e acompanhamento exclusivo da tentativa devolvida no envio',async()=>{
 let uploadedFile=false;
 const legacy=row({id:'legacy'});
 const a=await setup((url,options)=>{
  if(url.endsWith('/conferencia'))return response({id_projeto:'project',itens:[{id:'check',texto:'Confira as páginas'}]});
  if(options.method!=='POST')return list(uploadedFile?[legacy,{...uploaded,...row(),tipo_original:uploaded.tipo_original,tamanho_original:uploaded.tamanho_original}]:[legacy]);
  if(url.endsWith('/confirmacao'))return response({tentativa:official});
  uploadedFile=true;
  return response(uploaded);
 },singleOptions);
 a.input.listeners.click=()=>{a.input.files=[selectedPdf];a.input.listeners.change();};
 await a.submit.click();
 await settle();
 assert.equal(writes(a).length,0);
 assert.equal(a.button('Confirmar envio').disabled,true);
 const [box]=a.all(a.form).filter(n=>n.type==='checkbox');
 box.checked=true;
 box.listeners.change();
 await a.button('Confirmar envio').click();
 await settle();
 assert.equal(writes(a)[0].options.body,selectedPdf);
 assert.equal(writes(a).length,1);
 assert.equal(exitWarns(a),true);
 const poll=[...a.timeouts.values()].find(t=>t.n===2000);
 assert.ok(poll);
 await poll.f();
 await settle();
 assert.equal(writes(a).length,2);
 assert.match(writes(a)[1].url,/\/attempt\/confirmacao$/);
 assert.deepEqual(JSON.parse(writes(a)[1].options.body),{versao_esperada:2,itens_conferidos:['check']});
 assert.equal(a.state.confirmed,1);
 assert.match(a.feedback.textContent,/3 confirmada/);
 assert.equal(exitWarns(a),false);
 // R6-C: o PDF segue como antes do ajuste do DOCX: uma confirmação com a lista antes do envio, sem prévia obrigatória.
 assert.equal(a.state.opened,0);
 assert.equal(a.calls.some(c=>c.url.endsWith('/previa')),false);
});

test('cancelar, consentimento pendente e troca de conta não enviam bytes',async()=>{
 const a=await setup(()=>list([]),{singleConfirmation:true});
 a.form.hidden=true;
 await a.app.selectFile(selectedPdf);
 assert.equal(a.button('Confirmar envio'),undefined);
 a.form.hidden=false;
 await a.app.selectFile(selectedPdf);
 await a.button('Cancelar').click();
 assert.equal(exitWarns(a),false);
 await a.app.selectFile(selectedPdf);
 a.state.session={access_token:'B',user:{id:'B'}};
 await a.button('Confirmar envio').click();
 await settle();
 assert.equal(writes(a).length,0);
 assert.equal(a.button('Confirmar envio'),undefined);
});

// R6-C: com o DOCX, o aluno vê o PDF convertido antes de a versão oficial ser pedida.
const reviewBox=a=>a.all().find(n=>n.className==='preparation-review stack stack--sm');
const docxAttempt=(changes={})=>row({tipo_original:DOCX_TYPE,nome_original:'Trabalho.docx',tamanho_original:9,previa:{tipo:'application/pdf',paginas:2},...changes});
const docxConverting=docxAttempt({estado:'quarentena',versao_controle:1,previa:null,acoes:{visualizar_previa:false,confirmar:false,descartar:true}});
const docxOfficial={...official,tipo_original:DOCX_TYPE,tamanho_original:9};
const docxSelected={name:'Trabalho.docx',type:DOCX_TYPE,size:9};

test('DOCX: envio sem confirmação oficial; a prévia convertida abre sozinha e só "Confirmar esta versão" pede a versão, com a mesma chave após resposta incerta',async()=>{
 let confirmations=0,sent=false;
 const a=await setup((url,options)=>{
  if(url.endsWith('/conferencia'))return response({id_projeto:'project',itens:[{id:'check',texto:'Confira as páginas'}]});
  if(url.endsWith('/previa'))return pdfReply();
  if(options.method!=='POST')return list(sent?[docxAttempt()]:[],true);
  if(!url.endsWith('/confirmacao')){sent=true;return response(docxConverting);}
  if(++confirmations===1)throw new Error('rede');
  return response({tentativa:docxOfficial});
 },singleOptions);
 await a.app.selectFile(docxSelected);
 // Antes do PDF existir não há lista de conferência para marcar.
 assert.equal(a.all(a.form).filter(n=>n.type==='checkbox').length,0);
 assert.equal(a.button('Confirmar envio'),undefined);
 await a.button('Enviar para conversão').click();
 await settle();
 assert.equal(writes(a).length,1);
 assert.equal(writes(a)[0].options.headers['Content-Type'],DOCX_TYPE);
 assert.match(a.feedback.textContent,/convertido em PDF/);
 assert.equal(exitWarns(a),false,'sair durante a conversão é seguro: a conferência é retomada');
 assert.equal(reviewBox(a).hidden,true);
 await [...a.timeouts.values()].find(t=>t.n===2000).f();
 await settle();
 // Pronto: nenhuma confirmação automática; a prévia autenticada abriu e a conferência aparece junto dela.
 assert.equal(writes(a).length,1);
 assert.equal(a.state.opened,1);
 assert.ok(a.calls.some(c=>c.url.endsWith('/attempt/previa')&&c.options.headers.Authorization==='Bearer token-A'));
 assert.equal(reviewBox(a).hidden,false);
 assert.match(a.feedback.textContent,/Confira o PDF convertido/);
 assert.equal(a.all().some(n=>n.tag==='button'&&/Confirmar.*versão oficial/.test(n.textContent)),false,'a lista não oferece confirmar o DOCX');
 const confirm=a.button('Confirmar esta versão');
 assert.equal(confirm.disabled,true,'falta marcar a lista de conferência');
 const box=a.all(reviewBox(a)).find(n=>n.type==='checkbox');
 box.checked=true;box.listeners.change();
 assert.equal(confirm.disabled,false);
 await confirm.click();
 await settle();
 assert.equal(writes(a).length,2);
 assert.match(writes(a)[1].url,/\/attempt\/confirmacao$/);
 assert.deepEqual(JSON.parse(writes(a)[1].options.body),{versao_esperada:2,itens_conferidos:['check']});
 assert.match(a.feedback.textContent,/não confirmado/);
 await a.button('Tentar novamente a mesma operação').click();
 await settle();
 assert.deepEqual(writes(a)[1].options.headers,writes(a)[2].options.headers);
 assert.equal(writes(a)[1].options.body,writes(a)[2].options.body);
 assert.equal(a.state.confirmed,1);
 assert.match(a.feedback.textContent,/3 confirmada/);
});

test('DOCX: sem a prévia aberta não há confirmação; fechar o PDF tira o botão e reabrir devolve',async()=>{
 const a=await setup((url,options)=>url.endsWith('/previa')?pdfReply():options.method==='POST'?response({tentativa:docxOfficial}):list([docxAttempt()],true),{singleConfirmation:true});
 assert.equal(a.state.opened,1);
 await a.button('Fechar PDF').click();
 assert.equal(reviewBox(a).hidden,true);
 assert.equal(a.button('Confirmar esta versão').disabled,true);
 await a.button('Confirmar esta versão').listeners.click();
 await settle();
 assert.equal(writes(a).length,0);
 // Uma nova consulta não reabre sozinha nem confirma.
 await a.button('Atualizar preparações').click();
 await settle();
 assert.equal(a.state.opened,1);
 assert.equal(writes(a).length,0);
 await a.button('Conferir PDF convertido').click();
 await settle();
 assert.equal(a.state.opened,2);
 assert.equal(reviewBox(a).hidden,false);
 await a.button('Confirmar esta versão').click();
 await settle();
 assert.equal(writes(a).length,1);
 assert.deepEqual(JSON.parse(writes(a)[0].options.body),{versao_esperada:2});
 assert.equal(a.state.confirmed,1);
});

test('DOCX: "Descartar e enviar outro arquivo" descarta sem criar versão e devolve o foco à escolha do arquivo',async()=>{
 let discarded=false;
 const a=await setup((url,options)=>{
  if(url.endsWith('/previa'))return pdfReply();
  if(options.method==='POST')return url.endsWith('/descarte')?(discarded=true,response({tentativa:docxAttempt({estado:'descartada',acoes:{visualizar_previa:false,confirmar:false,descartar:false}})})):response({tentativa:docxOfficial});
  return list(discarded?[]:[docxAttempt()],true);
 },{singleConfirmation:true});
 assert.equal(reviewBox(a).hidden,false);
 await a.button('Descartar e enviar outro arquivo').click();
 await settle();
 assert.equal(writes(a).length,1);
 assert.match(writes(a)[0].url,/\/attempt\/descarte$/);
 assert.equal(a.state.confirmed,0);
 assert.equal(reviewBox(a).hidden,true);
 assert.match(a.feedback.textContent,/Escolha outro arquivo/);
 assert.equal(a.submit.focused,true);
 assert.equal(a.submit.disabled,false);
});

test('DOCX (123): se o servidor recusa por prévia não vista, a tela diz o que fazer e reabre o PDF convertido; nada é confirmado',async()=>{
 const said='Antes de confirmar, abra o PDF convertido do seu DOCX e confira. Use "Conferir PDF convertido" e depois confirme esta versão.';
 let posts=0;
 const a=await setup((url,options)=>url.endsWith('/previa')?pdfReply():options.method==='POST'?(posts++,posts===1?errorReply(409,'TENTATIVA_PREVIA_NAO_VISTA',said):response({tentativa:docxOfficial})):list([docxAttempt()],true),{singleConfirmation:true});
 assert.equal(a.state.opened,1);
 await a.button('Confirmar esta versão').click();
 await settle();
 assert.equal(writes(a).length,1);
 assert.equal(a.feedback.textContent,said);
 assert.equal(a.state.confirmed,0);
 assert.equal(a.button('Tentar novamente a mesma operação'),undefined,'recusa definitiva: não repete a mesma chave');
 // A lista recarrega sozinha e a prévia do PDF convertido abre de novo, pronta para conferir e confirmar.
 assert.equal(a.state.opened,2);
 assert.equal(reviewBox(a).hidden,false);
 await a.button('Confirmar esta versão').click();
 await settle();
 assert.equal(writes(a).length,2);
 assert.notEqual(writes(a)[0].options.headers['Idempotency-Key'],writes(a)[1].options.headers['Idempotency-Key']);
 assert.equal(a.state.confirmed,1);
});

test('DOCX: quem sai e volta cai na conferência do PDF convertido, sem confirmação automática; PDF legado não abre sozinho',async()=>{
 const pdfLegacy=row({id:'legacy-pdf'});
 const a=await setup((url,options)=>url.endsWith('/previa')?pdfReply():options.method==='POST'?response({tentativa:docxOfficial}):list([pdfLegacy,docxAttempt()],true),singleOptions);
 assert.equal(a.state.opened,1);
 assert.ok(a.calls.some(c=>c.url.endsWith('/attempt/previa')));
 assert.equal(a.calls.some(c=>c.url.endsWith('/legacy-pdf/previa')),false);
 assert.equal(reviewBox(a).hidden,false);
 assert.equal(writes(a).length,0);
 // Saiu da página e voltou: de novo na conferência, de novo sem pedir a versão oficial.
 a.listeners.pagehide();
 a.app.setProject('project');
 await settle();
 assert.equal(a.state.opened,2);
 assert.equal(reviewBox(a).hidden,false);
 assert.equal(writes(a).length,0);
});
test('tentativa recusada e preparações legadas nunca são promovidas automaticamente',async()=>{
 let sent=false;
 const rejected={...uploaded,estado:'rejeitada',versao_controle:2};
 const a=await setup((_url,options)=>{
  if(options.method==='POST'){sent=true;return response(uploaded);}
  return list([row({id:'legacy'}),...(sent?[rejected]:[])]);
 },{singleConfirmation:true});
 await a.app.selectFile(selectedPdf);
 await a.button('Confirmar envio').click();
 await settle();
 await [...a.timeouts.values()].find(t=>t.n===2000).f();
 assert.equal(writes(a).length,1);
 assert.match(a.feedback.textContent,/recusado na inspeção/);
 assert.equal(a.button('Confirmar como versão oficial').disabled,false);
 a.app.setProject('project');
 await settle();
 assert.equal(writes(a).length,1);
});

test('resposta de inspeção já iniciada antes de recarregar não reaplica a autorização local',async()=>{
 let release, sending=false;
 const held=new Promise(resolve=>{release=resolve;});
 const ready={...row(),tipo_original:uploaded.tipo_original,tamanho_original:uploaded.tamanho_original};
 const a=await setup((url,options)=>{
  if(options.method==='POST'){sending=true;return response(uploaded);}
  if(url.includes('limite=50'))return held;
  return list(sending?[ready]:[]);
 },{singleConfirmation:true});
 await a.app.selectFile(selectedPdf);
 await a.button('Confirmar envio').click();
 await settle();
 const polling=[...a.timeouts.values()].find(t=>t.n===2000).f();
 await settle();
 a.app.setProject('project');
 await settle();
 release(list([ready]));
 await polling;
 assert.equal(writes(a).length,1);
 assert.equal(a.button('Confirmar como versão oficial').disabled,false);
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
