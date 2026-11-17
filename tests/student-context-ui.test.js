'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');
const {readFileSync}=require('node:fs');const {join}=require('node:path');
const source=readFileSync(join(__dirname,'../public/student-dashboard.js'),'utf8');
const project='123e4567-e89b-42d3-a456-426614174002';
class Element {
 constructor(){this.style={};this.value='';this.textContent='';this.children=[];this.listeners={};this.classList={add(){},remove(){}};}
 addEventListener(name,fn){this.listeners[name]=fn;} replaceChildren(...children){this.children=children;} appendChild(child){this.children.push(child);} append(...children){this.children.push(...children);} add(child){this.children.push(child);} setAttribute(){} focus(){}
 get options(){return this.children;}
}
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(setImmediate);};
async function setup({late=false,status=200,downloadSwitch=null}={}){
 const nodes=new Map();const node=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
 const state={session:{access_token:'first',user:{id:'A'}},signedOut:0};let release;const gate=new Promise(resolve=>release=resolve);const requests=[];
 const window={listeners:{},addEventListener(k,f){this.listeners[k]=f;},SgtcaDocumentPreparations:()=>({clear(){},setProject(){}}),location:{origin:'http://local.test',protocol:'http:',search:'?project='+project,href:'http://local.test/project?project='+project},supabase:{createClient:()=>({auth:{getSession:async()=>({data:{session:state.session}}),onAuthStateChange(fn){state.authChanged=fn;},async signOut(){state.signedOut++;}}})}};
 const fetch=async(url,options={})=>{requests.push({url,options});const path=new URL(url).pathname;
 if(path.endsWith('/arquivo')){let read=false;return {ok:true,json:async()=>({}),headers:{get:key=>key==='content-type'?'application/pdf':'4'},body:{getReader:()=>({async read(){if(read)return {done:true};read=true;if(downloadSwitch){state.session={access_token:'renewed',user:{id:downloadSwitch}};state.authChanged(downloadSwitch==='A'?'TOKEN_REFRESHED':'SIGNED_IN',state.session);}return {done:false,value:new Uint8Array([37,80,68,70])};},releaseLock(){},async cancel(){}})}};}
 return {ok:path.includes('dashboard')?status===200:true,status:path.includes('dashboard')?status:200,json:async()=>{
  if(path==='/api/config')return {supabaseUrl:'local',supabaseAnon:'synthetic'};
  if(path==='/api/aluno/projetos')return {data:{projetos:[{id_projeto:project,tema:'Privado'}],proximo_cursor:project}};
  if(path.endsWith('/dashboard')){if(late)await gate;return {data:{perfil:{nome:'Aluno A',funcao:'aluno'},projeto:{id:project,tema_proposto:'Tema privado A',status:'em_producao',usuarios_professor:{nome:'Docente A'}}}};}
  return {data:{versoes:[]}};
 }};};
 const context=vm.createContext({window,document:{getElementById:node,querySelectorAll:()=>[],createElement:()=>new Element()},fetch,Blob,Uint8Array,URL,URLSearchParams,Option:class extends Element{constructor(text,value){super();this.textContent=text;this.value=value;}},WeakMap,console:{error(){}},setTimeout,crypto:{randomUUID:()=>project}});
 window.metis = { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente: window.supabase.createClient() }; // moldura: o cliente é o da <metis-shell>
 vm.runInContext(source,context);
 await settle();return {state,nodes,requests,release,window,download:vm.runInContext('lerArquivoAutenticado',context)};
}
test('painel limpa privados ao trocar conta e recusa resposta tardia',async()=>{
 for(const late of [false,true]){const app=await setup({late});if(!late)assert.equal(app.nodes.get('projeto-tema').textContent,'Tema privado A');
  app.state.session={access_token:'other',user:{id:'B'}};app.state.authChanged('SIGNED_IN',app.state.session);app.release();await settle();
  assert.equal(app.nodes.get('projeto-tema').textContent,'');assert.equal(app.nodes.has('user-display-name'),false,'o nome no topo é da moldura');assert.equal(app.nodes.get('select-projeto').children.length,0);assert.equal(app.nodes.get('version-list').children.length,0);
  assert.equal(app.state.signedOut,0);
 }
});
test('download conserva renovação de token, mas recusa troca de identidade durante Blob',async()=>{
 const renewed=await setup({downloadSwitch:'A'});
 assert.equal((await renewed.download('/api/aluno/projeto/versoes/'+project+'/arquivo',['application/pdf'])).size,4);
 assert.equal(renewed.nodes.get('projeto-tema').textContent,'Tema privado A');
 const changed=await setup({downloadSwitch:'B'});
 await assert.rejects(changed.download('/api/aluno/projeto/versoes/'+project+'/arquivo',['application/pdf']),/sessão mudou/);
 assert.equal(changed.nodes.get('projeto-tema').textContent,'');assert.equal(changed.state.signedOut,0);
});
test('renovação mantém projeto e paginação usa token atual; contexto negado preserva sessão',async()=>{
 const app=await setup();app.state.session={access_token:'renewed',user:{id:'A'}};app.state.authChanged('TOKEN_REFRESHED',app.state.session);
 assert.equal(app.nodes.get('projeto-tema').textContent,'Tema privado A');await app.nodes.get('mais-projetos').listeners.click();
 const request=app.requests.at(-1);assert.equal(request.options.headers.Authorization,'Bearer renewed');assert.equal(new URL(request.url).searchParams.get('project'),project);
 const denied=await setup({status:403});assert.equal(denied.state.signedOut,0);assert.equal(denied.window.location.href,'http://local.test/project?project='+project);
});

test("pagehide remove dados do projeto antes do retorno BFCache",async()=>{const app=await setup();app.window.listeners.pagehide();assert.equal(app.nodes.get("projeto-tema").textContent,"");assert.equal(app.nodes.get("version-list").children.length,0);});
