'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('public/student-dashboard.js','utf8');
class Element {
 constructor(){this.style={};this.listeners={};this.children=[];this.textContent='';this.value='';this.classList={add(){},remove(){}};}
 addEventListener(k,f){this.listeners[k]=f;}replaceChildren(...c){this.children=c;}add(c){this.children.push(c);}appendChild(c){this.children.push(c);}setAttribute(){}
 get options(){return this.children;}
}
async function setup(owner,{project=null,projects=[],moreProjects=[],myResult={liberado:false}}={}){
 const nodes=new Map(),node=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
 const state={session:{access_token:`token-${owner}`,user:{id:owner}},reloads:0,clears:0},listeners={},requests=[];
 const window={location:{origin:'http://local.test',protocol:'http:',href:'http://local.test/project',search:'',reload(){state.reloads++;}},addEventListener:(k,f)=>listeners[k]=f,
 SgtcaDocumentPreparations:()=>({clear(){state.clears++;},setProject(){}}),supabase:{createClient:()=>({auth:{getSession:async()=>({data:{session:state.session}}),onAuthStateChange:f=>state.change=f}})}};
 window.metis = { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente: window.supabase.createClient() }; // moldura: o cliente é o da <metis-shell>
 vm.runInNewContext(source,{window,document:{getElementById:node,querySelectorAll:()=>[],createElement:()=>new Element()},URL,URLSearchParams,Option:class extends Element{constructor(text,value){super();this.textContent=text;this.value=value;}},console,
 fetch:async(url,options)=>{if(url.endsWith('/api/config'))return {ok:true,json:async()=>({supabaseUrl:'local',supabaseAnon:'synthetic'})};requests.push({url,options});return {ok:true,json:async()=>({data:url.includes('/my-result/')?myResult:url.includes('/projetos?')?(url.includes('&cursor=')?{projetos:moreProjects}:{projetos:projects,proximo_cursor:moreProjects.length?'next':null}):url.includes('/versoes')?{versoes:[]}:{perfil:{funcao:'aluno',nome:`Conta ${owner}`},projeto:project,orientadores:[]}})};}});
 for(let i=0;i<12;i++)await new Promise(setImmediate);return{state,listeners,node,requests};
}
test('BFCache elimina privados e recarrega documento para reconstruir controles e validar a conta atual',async()=>{
 const a=await setup('A');assert.equal(a.node('user-display-name').textContent,'','o nome no topo é da moldura');
 a.listeners.pageshow({persisted:false});assert.equal(a.state.reloads,0);
 a.listeners.pagehide();assert.equal(a.node('user-display-name').textContent,'');assert.equal(a.node('btn-upload-documento').disabled,true);
 a.state.session={access_token:'token-B',user:{id:'B'}};
 a.listeners.pageshow({persisted:true});assert.equal(a.state.reloads,1);assert.equal(a.node('user-display-name').textContent,'');assert.equal(a.node('estado-erro-sessao').style.display,'block');
 // The reload creates a fresh document; its initial API calls must use B.
 const b=await setup('B');assert.equal(b.node('user-display-name').textContent,'','o nome no topo é da moldura');assert.ok(b.node('select-projeto').listeners.change);assert.ok(b.requests.every(r=>r.options.headers.Authorization==='Bearer token-B'));
});
test('troca de projeto conserva pendência até beforeunload e limpa somente ao sair',async()=>{
 const a=await setup('A'),clears=a.state.clears;a.node('select-projeto').value='outro';a.node('select-projeto').listeners.change();assert.equal(a.state.clears,clears);assert.match(a.state.session.access_token,/A/);a.listeners.pagehide();assert.ok(a.state.clears>clears);
});
test('projeto padrão sem query aparece selecionado e paginação preserva seleção sem duplicá-lo',async()=>{
 const project={id:'default-project',tema_proposto:'Projeto padrão',status:'inscrito'};
 // The contextual default may not be in the first project-list page.
 const a=await setup('A',{project,projects:[{id_projeto:'other',tema:'Outro'}],moreProjects:[{id_projeto:project.id,tema:project.tema_proposto}]});
 const select=a.node('select-projeto');assert.equal(select.value,project.id);assert.equal(a.node('projeto-tema').textContent,project.tema_proposto);assert.equal(select.options.filter(o=>o.value===project.id).length,1);
 await a.node('mais-projetos').listeners.click();assert.equal(select.value,project.id);assert.equal(select.options.filter(o=>o.value===project.id).length,1);
});
test('fase da banca: nota só após liberação, ajustes pós-banca e TCA aprovado (061)',async()=>{
 const base={id:'p1',tema_proposto:'Tema',status:'ajustes_requeridos'};
 const k={estado_projeto:'ajustes_requeridos',aprovacao_registrada_em:'2026-11-08T12:00:00Z'};
 const a=await setup('A',{project:base,myResult:{liberado:true,nota_final:7.5,nota_maxima:10,casas_decimais:1,situacao:null,conclusao:k}});
 assert.equal(a.node('projeto-banca').hidden,false);assert.match(a.node('projeto-banca-texto').textContent,/Nota final: 7,5 de 10,0\. Aprovação registrada\. .*versão corrigida/);
 assert.ok(a.requests.some(r=>r.url.includes('/api/board/my-result/p1')));
 const b=await setup('A',{project:{...base,status:'aprovado'},myResult:{liberado:true,nota_final:9,nota_maxima:10,casas_decimais:0,conclusao:{estado_projeto:'aprovado',versao_final_numero:3}}});
 assert.match(b.node('projeto-banca-texto').textContent,/Nota final: 9 de 10\. TCA aprovado\. Versão final: versão 3\./);
 const c=await setup('A',{project:{...base,status:'enviado_banca'}});
 assert.match(c.node('projeto-banca-texto').textContent,/está com a banca/);assert.ok(!/Nota/.test(c.node('projeto-banca-texto').textContent));
 const d=await setup('A',{project:{...base,status:'em_producao'}});
 assert.ok(!d.requests.some(r=>r.url.includes('/my-result/')));
});
