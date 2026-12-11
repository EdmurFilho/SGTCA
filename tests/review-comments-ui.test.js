'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const project='11111111-1111-4111-8111-111111111111',version='22222222-2222-4222-8222-222222222222';
class Element {
 constructor(tag='div'){this.tag=tag;this.value='';this.textContent='';this.children=[];this.listeners={};this.className='';}
 appendChild(n){this.children.push(n);n.parent=this;return n;} replaceChildren(){this.children=[];} setAttribute(){} addEventListener(k,f){this.listeners[k]=f;} emit(k){return this.listeners[k]?.();} remove(){this.parent.children=this.parent.children.filter(n=>n!==this);}
}
const item=(actions={})=>({id:'comment',id_versao:version,id_autor:'author',nome_autor:'<img onerror=x>',texto:'<script>texto</script>',estado:'aberto',publicado_em:null,versao_controle:1,ancora:{pagina:2,regiao:null,trecho:null},acoes:{editar:true,publicar:true,...actions}});
function setup({post,valid=()=>true,items=[item()],next=null,eventNext=null,locate,selectRegion,follow,composerTools}={}) {
 const root=new Element(),calls=[],events={}; const data={projeto:{id:project},versao:{id:version,id_projeto:project},ator:{id:'author',papel:'orientador'},itens:items,proxima_pagina:next,acoes:{criar_rascunho:true}};
 const response=(data,status=200)=>({ok:status===200,status,json:async()=>({data})});
 const window={addEventListener(k,f){events[k]=f;}};let located;
 vm.runInNewContext(fs.readFileSync('public/review-comments.js','utf8'),{window,document:{createElement:tag=>new Element(tag)},URLSearchParams,crypto:{randomUUID:()=> 'key'},Date});
 const app=window.SgtcaReviewComments({root,projectId:project,versionId:version,isSessionValid:valid,onSelectRegion:selectRegion,composerTools,onLocate:async a=>{located=a;if(locate)return locate(a);return 3;},request:async(url,options)=>{calls.push({url,...options});if(options)return post?post(options):response({id_comentario:'comment'});if(follow&&url.includes('/api/review-followup/'))return response(follow);if(url.includes('/comment?'))return response({comentario:items[0],eventos:[{id:'event',nome_autor:'Aluno',tipo:'resposta',texto:'<svg onload=x>',criado_em:'2026-01-01'}],proxima_pagina:url.includes('antes_id=event-last')?null:eventNext});return response(data);}});
 const nodes=()=>{const out=[];function walk(n){out.push(n);n.children.forEach(walk);}walk(root);return out;};
 return {app,root,calls,events,nodes,button:title=>nodes().find(n=>n.tag==='button'&&n.textContent===title),text:()=>nodes().find(n=>n.tag==='textarea'),get located(){return located;}};
}
test('comentários e eventos usam texto literal; localização e histórico sem HTML executável',async()=>{const a=setup();await a.app.load();assert.ok(a.nodes().some(n=>n.textContent==='<script>texto</script>'));await a.button('Ver na página 2').emit('click');assert.equal(a.located.pagina,2);await a.button('Abrir conversa').emit('click');assert.equal(a.text().value,'<script>texto</script>');assert.ok(a.nodes().some(n=>n.textContent==='<svg onload=x>'));});
test('criação privada e publicação explícita; duplo clique e replay mantêm o payload original',async()=>{let release;const gate=new Promise(r=>release=r);let count=0;const a=setup({post:async()=>{count++;if(count===1){await gate;throw Error('rede');}return {ok:true,status:200,json:async()=>({data:{id_comentario:'comment'}})};}});await a.app.load();a.text().value='Texto original';const saving=a.button('Publicar para o aluno').emit('click');await a.button('Publicar para o aluno').emit('click');release();await saving;assert.equal(count,1);a.text().value='Outro texto';await a.button('Reenviar mesma tentativa').emit('click');const posts=a.calls.filter(n=>n.method);assert.equal(posts[0].body,posts[1].body);assert.equal(JSON.parse(posts[0].body).acao,'publicar');assert.equal(JSON.parse(posts[0].body).ancora.pagina,null);});
test('409 preserva conteúdo, impede nova escrita até atualização e preserva filtros/paginação',async()=>{const a=setup({next:{antes:'2026-01-01',antes_id:'last'},post:async()=>({ok:false,status:409})});await a.app.load();a.text().value='Texto preservado';await a.button('Salvar rascunho privado').emit('click');assert.equal(a.text().value,'Texto preservado');await a.button('Salvar rascunho privado').emit('click');assert.equal(a.calls.filter(n=>n.method).length,1);await a.app.load();assert.equal(a.text().value,'Texto preservado');await a.button('Mais comentários').emit('click');assert.match(a.calls.at(-1).url,/antes_id=last/);});
test('sessão assíncrona e resposta atrasada não restauram conteúdo após pagehide',async()=>{let resolve;let alive=true;const a=setup({valid:async()=>{await new Promise(r=>resolve=r);return alive;}});const loading=a.app.load();a.events.pagehide();alive=false;resolve();await loading;assert.equal(a.calls.length,0);assert.equal(a.text().value,'');assert.equal(a.app.hasUnsavedChanges(),false);});
test('ações negadas pelo DTO e região inválida não enviam mutações',async()=>{const a=setup({items:[item({editar:false,publicar:false,responder:false})]});await a.app.load();await a.button('Abrir conversa').emit('click');assert.equal(a.button('Publicar para o aluno').hidden,true);await a.button('Publicar para o aluno').emit('click');assert.equal(a.calls.some(n=>n.method),false);});
test('campos de âncora também acionam aviso de perda e página atual pode ser preenchida',async()=>{const a=setup();await a.app.load();assert.equal(a.app.hasUnsavedChanges(),false);await a.button('Usar página atual do PDF').emit('click');assert.equal(a.app.hasUnsavedChanges(),true);let prevented=false;a.events.beforeunload({preventDefault(){prevented=true;}});assert.equal(prevented,true);a.app.clear();assert.equal(a.app.hasUnsavedChanges(),false);});

test('aluno responde, orientador resolve/reabre; apenas ações fornecidas são enviadas', async () => {
 for (const [action,title] of [['responder','Enviar resposta'],['resolver','Marcar como resolvido'],['reabrir','Reabrir comentário']]) {
  const a=setup({items:[item({editar:false,publicar:false,[action]:true})]}); await a.app.load(); await a.button('Abrir conversa').emit('click');
  if(action==='responder')a.text().value='Resposta do aluno';
  await a.button(title).emit('click'); const body=JSON.parse(a.calls.find(n=>n.method).body);
  assert.equal(body.acao,action); assert.equal(body.id_comentario,'comment'); assert.equal(body.versao_esperada,1); assert.equal(body.ancora,null);
 }
});

test('região fora da página falha antes da requisição e filtro estado só acompanha lista',async()=>{
 const a=setup();await a.app.load(); a.text().value='Comentário localizado';
 const inputs=a.nodes().filter(n=>n.tag==='input'); inputs[0].value='2'; inputs[2].value='90';inputs[3].value='10';inputs[4].value='50';inputs[5].value='20';
 await a.button('Salvar rascunho privado').emit('click');assert.equal(a.calls.some(n=>n.method),false);
 a.app.clear();await a.app.load(); const state=a.nodes().find(n=>n.tag==='select');state.value='aberto';await state.emit('change');assert.match(a.calls.at(-1).url,/estado=aberto/);
 await a.button('Abrir conversa').emit('click');assert.equal(a.calls.at(-1).url.includes('estado='),false);
});

test('histórico pagina eventos com cursor próprio sem repetir os filtros das raízes',async()=>{
 const a=setup({eventNext:{antes:'2026-01-01',antes_id:'event-last'}});await a.app.load();await a.button('Abrir conversa').emit('click');
 assert.ok(a.button('Mais eventos'));await a.button('Mais eventos').emit('click');
 assert.match(a.calls.at(-1).url,/comment\?antes=2026-01-01&antes_id=event-last/);assert.equal(a.button('Mais eventos'),undefined);
 assert.equal(a.nodes().filter(n=>n.textContent==='<svg onload=x>').length,2);
});

test('resolver preserva resposta digitada e não publica transição antes de enviar ou limpar',async()=>{
 const a=setup({items:[item({editar:false,publicar:false,responder:true,resolver:true})]});await a.app.load();await a.button('Abrir conversa').emit('click');
 a.text().value='Minha resposta ainda não enviada'; await a.button('Marcar como resolvido').emit('click');
 assert.equal(a.text().value,'Minha resposta ainda não enviada');assert.equal(a.calls.some(n=>n.method),false);assert.equal(a.app.hasUnsavedChanges(),true);
});

test('atualizar conversa preserva resposta e baseline de alterações; reabrir não apaga campos editados',async()=>{
 const a=setup({items:[item({editar:false,publicar:false,responder:true,reabrir:true})]});await a.app.load();await a.button('Abrir conversa').emit('click');
 a.text().value='Resposta que deve permanecer';await a.app.load();assert.equal(a.text().value,'Resposta que deve permanecer');assert.equal(a.app.hasUnsavedChanges(),true);
 await a.button('Reabrir comentário').emit('click');assert.equal(a.calls.some(n=>n.method),false);assert.equal(a.text().value,'Resposta que deve permanecer');
});

test('atualizar rascunho mantém texto, localização e baseline do usuário',async()=>{
 const a=setup();await a.app.load();await a.button('Abrir conversa').emit('click');a.text().value='Texto local alterado';
 const page=a.nodes().find(n=>n.tag==='input');page.value='3';await a.app.load();
 assert.equal(a.text().value,'Texto local alterado');assert.equal(page.value,'3');assert.equal(a.app.hasUnsavedChanges(),true);
});

test('descartar alterações restaura rascunho e âncora salvos sem excluir comentário nem enviar ação',async()=>{
 const a=setup();await a.app.load();await a.button('Abrir conversa').emit('click');a.text().value='';a.nodes().find(n=>n.tag==='input').value='3';
 assert.equal(a.app.hasUnsavedChanges(),true);await a.button('Descartar alterações').emit('click');
 assert.equal(a.text().value,'<script>texto</script>');assert.equal(a.nodes().find(n=>n.tag==='input').value,2);assert.equal(a.app.hasUnsavedChanges(),false);assert.equal(a.calls.some(n=>n.method),false);
});
test('tentativa ambígua impede descartar payload ainda não confirmado',async()=>{
 const a=setup({post:async()=>{throw Error('rede');}});await a.app.load();a.text().value='Texto pendente';await a.button('Salvar rascunho privado').emit('click');
 assert.equal(a.button('Descartar alterações').disabled,true);await a.button('Descartar alterações').emit('click');assert.equal(a.text().value,'Texto pendente');assert.equal(a.app.hasUnsavedChanges(),true);
});
test('erro de navegação PDF em página atual ou âncora é tratado e oferece mensagem',async()=>{
 const a=setup({locate:async()=>{throw Error('render');}});await a.app.load();await a.button('Usar página atual do PDF').emit('click');assert.ok(a.nodes().some(n=>n.textContent.includes('Não foi possível obter a página')));
 await a.button('Ver na página 2').emit('click');assert.ok(a.nodes().some(n=>n.textContent.includes('Não foi possível localizar')));
});

test('porcentagens acessíveis geram a mesma âncora normalizada da API',async()=>{
 const a=setup();await a.app.load();a.text().value='Ajuste nesta região';const n=a.nodes().filter(n=>n.tag==='input');n[0].value='2';n[2].value='10';n[3].value='20';n[4].value='30';n[5].value='40';
 await a.button('Salvar rascunho privado').emit('click');assert.deepEqual(JSON.parse(a.calls.find(n=>n.method).body).ancora,{pagina:2,trecho:null,regiao:{x:.1,y:.2,largura:.3,altura:.4}});
});
test('seleção exige PDF aberto, preenche porcentagens e ignora retorno após clear',async()=>{
 let resolve;const a=setup({selectRegion:()=>new Promise(r=>resolve=r)});await a.app.load();assert.equal(a.button('Selecionar região no PDF').disabled,true);
 a.app.setPdfAvailable(true);assert.equal(a.button('Selecionar região no PDF').disabled,false);const choosing=a.button('Selecionar região no PDF').emit('click');resolve({pagina:2,regiao:{x:.1,y:.2,largura:.3,altura:.4}});await choosing;
 assert.deepEqual(a.nodes().filter(n=>n.tag==='input').map(n=>n.value),['2','','10.00','20.00','30.00','40.00']);
 const stale=a.button('Selecionar região no PDF').emit('click');a.app.clear();resolve({pagina:3,regiao:{x:.2,y:.2,largura:.3,altura:.3}});await stale;assert.ok(a.nodes().filter(n=>n.tag==='input').every(n=>n.value===''));assert.equal(a.app.hasUnsavedChanges(),false);
});

test('seleção pendente bloqueia troca de conversa, atualização e filtros até concluir',async()=>{
 let resolve;const a=setup({selectRegion:()=>new Promise(r=>resolve=r)});await a.app.load();a.app.setPdfAvailable(true);const choosing=a.button('Selecionar região no PDF').emit('click'),before=a.calls.length;
 assert.equal(a.button('Abrir conversa').disabled,true);assert.equal(a.button('Atualizar comentários').disabled,true);assert.equal(a.nodes().find(n=>n.tag==='select').disabled,true);
 await a.button('Abrir conversa').emit('click');await a.app.load();await a.nodes().find(n=>n.tag==='select').emit('change');await a.button('Fechar conversa').emit('click');assert.equal(a.calls.length,before);
 resolve({pagina:2,regiao:{x:.06218487394957983,y:.1,largura:.742857142857,altura:.2}});await choosing;
 assert.equal(a.text().value,'');assert.deepEqual(a.nodes().filter(n=>n.tag==='input').slice(2).map(n=>n.value),['6.21','10.00','74.28','20.00']);
});
test('porcentagens arredondadas mantêm região positiva dentro da borda de 100%',async()=>{
 for(const r of [{x:.9309,y:.98765,largura:.0691,altura:.01235},{x:.9999,y:.9999,largura:.0001,altura:.0001}]) {
  const a=setup({selectRegion:async()=>({pagina:1,regiao:r})});await a.app.load();a.app.setPdfAvailable(true);await a.button('Selecionar região no PDF').emit('click');a.text().value='Região junto à borda';
  const values=a.nodes().filter(n=>n.tag==='input').slice(2).map(n=>n.value);assert.ok(values.every(n=>/^\d+\.\d{2}$/.test(n)));await a.button('Salvar rascunho privado').emit('click');
  const body=JSON.parse(a.calls.find(n=>n.method).body),b=body.ancora.regiao;assert.ok(b.largura>0&&b.altura>0&&b.x+b.largura<=1&&b.y+b.altura<=1);
 }
});

// F1-I: cartões .corr com a marca e as respostas do aluno (F1-G), numeração da publicação e conversa dentro do cartão.
test('cartão mostra número, trecho, página, marca "feita" do aluno e a resposta dele; rascunho fica sem número',async()=>{
 const pub=(id,extra)=>({...item({editar:false,publicar:false,responder:true}),id,publicado_em:'2026-11-10T10:00:00Z',estado:'respondido',ancora:{pagina:4,regiao:null,trecho:'como mostra a figura'},...extra});
 const items=[pub('c2',{texto:'Segundo'}),pub('c1',{texto:'Primeiro'}),{...item(),id:'d1',texto:'Rascunho meu'}];
 const follow={papel:'orientador',versao:{id:version,id_projeto:project,numero_versao:1},parecer:null,marcas:[
  {id_comentario:'c1',estado:'feito',marcado_em:'2026-11-11T10:00:00Z',respostas:[{id:'r1',texto:'<b>Corrigi a legenda.</b>',criado_em:'2026-11-11T09:00:00Z',do_aluno:true,nome_autor:'Aluno Sintético'}]},
  {id_comentario:'c2',estado:'a_fazer',marcado_em:null,respostas:[]}]};
 const a=setup({items,follow});await a.app.load();
 assert.ok(a.calls[0].url.includes('/api/review-followup/projects/'+project+'/versions/'+version),'o acompanhamento é lido antes da lista');
 const cards=a.nodes().filter(n=>n.tag==='article'&&/\bcorr\b/.test(n.className));assert.equal(cards.length,3);
 const text=n=>{const out=[];(function w(x){out.push(x.textContent);x.children.forEach(w);})(n);return out;};
 const [c2,c1,d1]=cards;
 assert.ok(text(c1).includes('1')&&text(c1).includes('Feita pelo aluno')&&text(c1).includes('<b>Corrigi a legenda.</b>')&&text(c1).includes('Aluno Sintético'));
 assert.ok(/is-done/.test(c1.className));
 assert.ok(text(c2).includes('2')&&text(c2).includes('A fazer pelo aluno')&&text(c2).includes('“como mostra a figura”')&&text(c2).includes('Página 4'));
 assert.ok(text(d1).includes('Rascunho privado')&&!text(d1).some(t=>/pelo aluno/.test(t)));
 assert.ok(a.nodes().some(n=>n.textContent==='O aluno marcou 1 de 2 como feitas.'));
});
test('acompanhamento indisponível não impede os comentários; cartões ficam sem a marca do aluno',async()=>{
 const a=setup({follow:{papel:'aluno',versao:{id:version},marcas:[]}});await a.app.load();
 assert.ok(a.nodes().some(n=>n.textContent==='<script>texto</script>'));assert.equal(a.nodes().some(n=>/pelo aluno/.test(n.textContent)),false);
});
test('abrir conversa leva o histórico e a caixa de texto para dentro do cartão; fechar devolve a caixa ao topo',async()=>{
 const a=setup({items:[item({editar:false,publicar:false,responder:true})]});await a.app.load();
 const card=a.nodes().find(n=>n.tag==='article'&&/\bcorr\b/.test(n.className));
 await a.button('Abrir conversa').emit('click');
 const inside=n=>{for(let x=n;x;x=x.parent)if(x===card)return true;return false;};
 assert.ok(/is-sel/.test(card.className));assert.ok(inside(a.text()));assert.ok(inside(a.nodes().find(n=>n.textContent==='Histórico da conversa')));
 await a.button('Fechar conversa').emit('click');
 assert.equal(inside(a.text()),false);assert.equal(a.nodes().some(n=>n.textContent==='Histórico da conversa'),false);
});
test('ferramentas da caixa: o hook recebe a caixa de texto e é bloqueado/limpo junto com ela',async()=>{
 const seen=[];const a=setup({composerTools:(textarea,slot)=>{seen.push({textarea,slot});return {setDisabled:v=>seen.push(v),clear:()=>seen.push('clear')};}});
 assert.equal(seen[0].textarea.tag,'textarea');assert.ok(seen.includes('clear'));
 await a.app.load();assert.equal(seen.at(-1),false);
});

// 125 "Publicar junto": contagem dos rascunhos próprios para a confirmação do parecer (todas as páginas, sem filtros).
test('rascunhosProprios conta só rascunhos do próprio orientador, pede autor e limite 50 e ignora os filtros da tela', async () => {
 const items=[item(),{...item({editar:false,publicar:false}),id:'published',publicado_em:'2026-01-01T00:00:00Z'},{...item(),id:'other',id_autor:'someone'},{...item(),id:'draft2'}];
 const a=setup({items});await a.app.load();
 const state=a.nodes().find(n=>n.tag==='select');state.value='resolvido';
 const before=a.calls.length; assert.equal(await a.app.rascunhosProprios(),2);
 const url=a.calls.slice(before).find(c=>c.url.includes('/api/review-comments/'))?.url||'';
 assert.match(url,/autor=author/); assert.match(url,/limite=50/); assert.doesNotMatch(url,/estado=/);
 assert.equal(a.calls.some(n=>n.method),false,'contar não grava nada');
});
test('rascunhosProprios devolve null sem modelo e quando o cursor não termina (nunca inventa número)', async () => {
 const none=setup(); assert.equal(await none.app.rascunhosProprios(),null);
 const loop=setup({next:{antes:'2026-01-01',antes_id:'last'}}); await loop.app.load(); const before=loop.calls.length;
 assert.equal(await loop.app.rascunhosProprios(),null); assert.equal(loop.calls.length-before,10,'no máximo 10 páginas');
});
