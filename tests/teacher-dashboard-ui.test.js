'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');
const {readFileSync}=require('node:fs');
const source=readFileSync('public/teacher-dashboard.js','utf8');
const id=n=>`123e4567-e89b-42d3-a456-${String(n).padStart(12,'0')}`;
const project=n=>({id:id(n),tema_proposto:null,status:'inscrito',aluno_info:{nome:null,email:'private@example.test'}});
class Element {
 constructor(){this.children=[];this.listeners={};this.style={};this.textContent='';this.hidden=false;this.disabled=false;this.attributes={};this.classes=new Set();this.classList={add:k=>this.classes.add(k),remove:k=>this.classes.delete(k),contains:k=>this.classes.has(k)};this.parts=new Map();}
 set innerHTML(value){this.html=value;this.children=[];} get innerHTML(){return this.html||'';}
 addEventListener(name,callback){this.listeners[name]=callback;} emit(name){return this.listeners[name]?.({preventDefault(){},currentTarget:this,target:this});}
 setAttribute(key,value){this.attributes[key]=value;} getAttribute(key){return key in this.attributes?this.attributes[key]:null;} removeAttribute(key){delete this.attributes[key];}
 replaceChildren(...children){this.children=children;} appendChild(child){this.children.push(child);} append(...children){this.children.push(...children);}
 querySelector(key){if(!this.parts.has(key))this.parts.set(key,new Element());return this.parts.get(key);} focus(){}
 click(){this.clicked=true;} remove(){this.removed=true;}
}
const settle=async()=>{for(let i=0;i<10;i++)await new Promise(setImmediate);};
const reply=(data,status=200)=>({ok:status<400,status,json:async()=>({data})});
function setup(handler,extraWindow={}){
 const nodes=new Map();const node=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
 const created=[];const state={session:{access_token:'first',user:{id:'A'}},signedOut:0};const requests=[];const lifecycle={};
 const window={location:{origin:'http://local.test',protocol:'http:',href:'/teacher'},addEventListener:(name,callback)=>lifecycle[name]=callback,
  SgtcaProfileMenu:{mount:(_root,options)=>{state.menu=options;}}, // a moldura é dona do menu da conta: a página não pode montá-lo
  supabase:{createClient:()=>({auth:{getSession:async()=>({data:{session:state.session}}),onAuthStateChange:fn=>state.change=fn,signOut:async()=>{state.signedOut++;state.session=null;state.change('SIGNED_OUT',null);}}})},...extraWindow};
 const context=vm.createContext({window,document:{getElementById:node,createElement:()=>{const e=new Element();created.push(e);return e;},addEventListener(){},body:new Element()},
  fetch:async(url,options)=>{if(url.endsWith('/api/config'))return {ok:true,json:async()=>({supabaseUrl:'local',supabaseAnon:'synthetic'})};requests.push({url,options});return handler(url,options);},
  URLSearchParams,URL,Blob,Option:class extends Element{constructor(text,value){super();this.textContent=text;this.value=value;}},console:{error(){},warn(){}},setTimeout:()=>{},crypto:{randomUUID:()=>id(99)}});
 window.metis={pronto:Promise.resolve({perfil:{},menu:[],itens:[]}),cliente:window.supabase.createClient()}; // moldura: o cliente é o da <metis-shell>
 vm.runInContext(source,context);
 return {nodes,node,state,requests,window,lifecycle,created,ready:settle()};
}
const page=(projetos,cursor=null,nome='Orientador')=>({perfil:{nome},vaga:{estado:'indisponivel'},projetos,paginacao:{limite:20,proximo_cursor:cursor}});
test('docente pagina mantendo IDs de arquivos/mensagens; tema NULL e lotação indisponível',async()=>{
 const app=setup(url=>reply(new URL(url).searchParams.has('cursor')?page([project(21)]):page(Array.from({length:20},(_,i)=>project(i+1)),id(20))));await app.ready;
 assert.equal(app.node('alunos-grid').children.length,20);assert.equal(app.node('btn-mais-projetos').hidden,false);
 const first=app.node('alunos-grid').children[0];assert.match(first.innerHTML,/Tema pendente/);assert.doesNotMatch(first.innerHTML,/private@example/);
 assert.match(first.innerHTML,new RegExp('btn-files-'+id(1)));assert.match(first.innerHTML,new RegExp('/messages\\?project='+id(1)));
 assert.equal(app.node('stat-total').textContent,'—');assert.equal(app.node('vagas-progressbar').hidden,true);assert.equal(app.node('vagas-pct').textContent,'Lotação legada indisponível');
 app.node('btn-mais-projetos').emit('click');await settle();assert.equal(app.node('alunos-grid').children.length,21);
 assert.equal(new URL(app.requests.at(-1).url).searchParams.get('cursor'),id(20));assert.equal(app.node('alunos-count-num').textContent,21);assert.equal(app.node('btn-mais-projetos').hidden,true);
 app.node('btn-atualizar-projetos').emit('click');await settle();assert.equal(app.node('alunos-grid').children.length,20);assert.equal(new URL(app.requests.at(-1).url).searchParams.get('cursor'),null);
});
test('docente rejeita páginas duplicadas conservando cards existentes',async()=>{
 let count=0;const app=setup(()=>reply(++count===1?page(Array.from({length:20},(_,i)=>project(i+1)),id(20)):page([project(1)],null)));await app.ready;
 app.node('btn-mais-projetos').emit('click');await settle();assert.equal(app.node('alunos-grid').children.length,20);assert.equal(app.node('btn-mais-projetos').hidden,false);
});
test('docente troca de identidade descarta JSON tardio e limpa modais/controles',async()=>{
 let release;const gate=new Promise(resolve=>release=resolve);let count=0;
 const app=setup(()=>++count===1?{ok:true,status:200,json:async()=>{await gate;return {data:page([project(1)],null,'Nome privado A')};}}:reply(page([],null,'Orientador B')));await app.ready;
 app.state.session={access_token:'other',user:{id:'B'}};app.state.change('SIGNED_IN',app.state.session);release();await settle();
 assert.equal(app.node('nome-professor-header').textContent,'Orientador');assert.equal(app.node('alunos-grid').children.length,0);assert.equal(app.node('modal-banca').classList.contains('open'),false);
 assert.equal(app.state.menu,undefined,'menu de perfil é da moldura');app.lifecycle.pagehide();await settle();assert.equal(app.node('nome-professor-header').textContent,'');assert.equal(app.node('btn-mais-projetos').hidden,true);assert.equal(app.node('btn-atualizar-projetos').disabled,true);
});
test('docente 403 e pagehide removem privados; BFCache reconsulta sessão',async()=>{
 const denied=setup(()=>reply({},403));await denied.ready;assert.equal(denied.state.signedOut,1);assert.equal(denied.node('alunos-grid').children.length,0);
 const app=setup(()=>reply(page([project(1)],null,'Nome privado')));await app.ready;app.lifecycle.pagehide();assert.equal(app.node('nome-professor-header').textContent,'');assert.equal(app.node('alunos-grid').children.length,0);
 await app.lifecycle.pageshow({persisted:true});assert.equal(app.node('nome-professor-header').textContent,'Nome');assert.equal(app.requests.length,2);
});

test('orientador baixa DOCX como PDF derivado: botão "Baixar PDF", MIME PDF exigido e DOCX bruto recusado',async()=>{
 const DOCX='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
 const versions=[{id:id(7),numero_versao:1,nome_original:'Trabalho Final.docx',tipo_original:DOCX,estado:'pronto',inspecao_estado:'aprovado',documentos:{original:{disponivel:true,tipo:DOCX,nome:'Trabalho Final.docx',tamanho:10},previa:{tipo:'application/pdf',paginas:3}},revisao:null}];
 const file=type=>({ok:true,status:200,headers:{get:k=>k==='content-type'?type:k==='content-length'?'4':null},body:{cancel:async()=>{},getReader:()=>{let sent=false;return {read:async()=>sent?{done:true}:(sent=true,{done:false,value:new Uint8Array([1,2,3,4])}),cancel:async()=>{},releaseLock(){}};}}});
 for(const [type,accepted] of [['application/pdf',true],[DOCX,false]]){
  const app=setup(url=>url.endsWith('/versoes')?reply({versoes:versions}):url.endsWith('/arquivo')?file(type):reply(page([project(1)])));await app.ready;
  const card=app.node('alunos-grid').children[0];
  card.querySelector(`#versions-${id(1)}`).hidden=true;card.querySelector(`#btn-files-${id(1)}`).emit('click');await settle();
  const row=card.querySelector(`#versions-${id(1)}`).children[0];
  const download=row.children[1].children[0];
  assert.equal(download.textContent,'Baixar PDF');assert.equal(download.disabled,false);
  download.emit('click');await settle();
  assert.equal(app.requests.filter(r=>r.url.endsWith('/arquivo')).length,1);
  const link=app.created.find(e=>e.download);
  if(accepted){assert.equal(link.download,'Trabalho Final.pdf');assert.equal(link.clicked,true);}
  else assert.equal(app.created.some(e=>e.download),false,'DOCX bruto nunca vira download do orientador');
 }
});
function moldura(extra){
 const nodes=new Map();const node=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};const requests=[];let created=0;
 const window={location:{origin:'http://local.test',protocol:'http:',href:'/teacher'},addEventListener(){},supabase:{createClient:()=>{created++;return {};}},...extra};
 vm.runInContext(source,vm.createContext({window,document:{getElementById:node,createElement:()=>new Element(),addEventListener(){},body:new Element()},fetch:async url=>{requests.push(url);return reply(page([]));},URLSearchParams,URL,Blob,Option:Element,console:{error(){},warn(){}},setTimeout:()=>{},crypto:{randomUUID:()=>id(99)}}));
 return {node,requests,created:()=>created};
}
test('na moldura: sem window.metis ou sem cliente mostra o erro de sessão e não chama a API; semAcesso também não chama',async()=>{
 const a=moldura({});await settle();assert.equal(a.requests.length,0);assert.equal(a.node('estado-erro-sessao').style.display,'block');assert.equal(a.created(),0);
 const b=moldura({metis:{pronto:Promise.resolve({}),cliente:null}});await settle();assert.equal(b.requests.length,0);assert.equal(b.node('estado-erro-sessao').style.display,'block');
 const c=moldura({metis:{pronto:Promise.resolve({semAcesso:true}),cliente:{auth:{}}}});await settle();assert.equal(c.requests.length,0);assert.notEqual(c.node('estado-erro-sessao').style.display,'block');
});
test('na moldura: a página tem os ids do painel, do diálogo de envio e dos estados, sem navegação própria',()=>{
 const html=require('node:fs').readFileSync('dashboard_professor.html','utf8');
 assert.match(html,/<metis-shell atual="orientandos" trilha="Orientandos">/);
 assert.doesNotMatch(html,/SGTCA|<header|<main|<script>|\son[a-z]+=|profile-menu|user-display-name|fonts\.googleapis/);
 for(const idn of ['loading-state','painel-professor','estado-erro-sessao','alunos-grid','empty-state','alunos-count-num','btn-mais-projetos','btn-atualizar-projetos','modal-banca','modal-aluno-nome','modal-versao-select','modal-versao-status','btn-modal-cancel','btn-modal-confirm','toast-container','stat-total','vagas-progressbar'])assert.ok(html.includes('id="'+idn+'"'),idn);
});

test('F4-A: /teacher?projeto=<id> (busca da paleta) leva o foco ao cartão do orientando, carregando as próximas páginas se preciso',async()=>{
 const pages=url=>reply(new URL(url).searchParams.has('cursor')?page([project(21)]):page(Array.from({length:20},(_,i)=>project(i+1)),id(20)));
 const app=setup(pages,{location:{origin:'http://local.test',protocol:'http:',href:'/teacher',search:'?projeto='+id(21).toUpperCase()}});await app.ready;await settle();
 const grid=app.node('alunos-grid');assert.equal(grid.children.length,21,'buscou a página seguinte');
 const card=grid.children[20];assert.equal(card.getAttribute('data-projeto-id'),id(21));assert.equal(card.getAttribute('tabindex'),'-1');
 const first=setup(pages,{location:{origin:'http://local.test',protocol:'http:',href:'/teacher',search:'?projeto='+id(3)}});await first.ready;await settle();
 assert.equal(first.node('alunos-grid').children.length,20,'já estava na primeira página: não pede mais');assert.equal(first.node('alunos-grid').children[2].getAttribute('tabindex'),'-1');
 for(const search of ['?projeto=nao-e-id','?projeto='+id(77),'']){
  const other=setup(url=>reply(page([project(1)])),{location:{origin:'http://local.test',protocol:'http:',href:'/teacher',search}});await other.ready;await settle();
  assert.equal(other.requests.length,1,search);assert.equal(other.node('alunos-grid').children[0].getAttribute('tabindex'),null,search);
 }
});
