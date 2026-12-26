'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/my-boards.js', 'utf8');
const boardId = '22222222-2222-4222-8222-222222222222';
const versionId = '33333333-3333-4333-8333-333333333333';
class Element {
  constructor(tag='div') { this.tagName=tag; this.children=[]; this.listeners={}; this.textContent=''; this.hidden=false; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children=items; }
  addEventListener(name, fn) { this.listeners[name]=fn; }
  emit(name) { return this.listeners[name]?.(); }
  removeAttribute(name) { delete this[name]; }
  focus() {}
  click() { this.clicked=true; }
  remove() {}
}
function setup({ state='leitura_liberada', board={}, documentResponse, listStatus=200 }={}, extra={}) {
  const ids=['boards-list','board-error','board-status','boards-more','boards-refresh','document-panel','document-frame','document-status','document-close'];
  const nodes=Object.fromEntries(ids.map(id=>[id,new Element()]));
  const calls=[], created=[], revoked=[];
  let listener;
  const session={access_token:'synthetic-token',user:{id:'member'}};
  const client={auth:{async getSession(){return {data:{session}};},onAuthStateChange(fn){listener=fn;}}};
  const metis=Object.hasOwn(extra,'metis')?extra.metis:{pronto:Promise.resolve({perfil:{nome:'Avaliadora'},menu:[],itens:[]}),cliente:client};
  let clientsCreated=0;
  const context=vm.createContext({ window:{supabase:{createClient:()=>{clientsCreated++;return client;}},metis}, document:{getElementById:id=>nodes[id],createElement:tag=>new Element(tag),body:new Element('body')},
    AbortController,Blob, URL:{createObjectURL(blob){created.push(blob);return 'blob:synthetic';},revokeObjectURL(url){revoked.push(url);}},
    setTimeout(fn,ms){return ms===30000?0:setTimeout(fn,ms);},clearTimeout,
    fetch:async(path,options)=>{calls.push({path,options});
      if(path==='/api/config')return {ok:true,json:async()=>({supabaseUrl:'http://local',supabaseAnon:'synthetic'})};
      if(path.startsWith('/api/board/mine'))return {ok:listStatus===200,status:listStatus,json:async()=>({data:{bancas:[{id_banca:boardId,posicao:'especialista',estado_acesso:state,tema:'<script>privado</script>',id_versao:versionId,...board}],proximo_cursor:null}})};
      return documentResponse?await documentResponse():new Response(new Uint8Array([1,2,3]),{headers:{'content-length':'3','content-type':'application/pdf'}});
    }});
  vm.runInContext(script,context);
  return {nodes,calls,created,revoked,clients:()=>clientsCreated,ready:context.window.sgtcaMyBoardsReady,logout(){listener('SIGNED_OUT',null);},refreshToken(){session.access_token='renewed-token';listener('TOKEN_REFRESHED',session);}};
}
async function settle(){for(let i=0;i<8;i++)await new Promise(setImmediate);}
test('espera não exibe tema, versão nem controles de documento',async()=>{
  const app=setup({state:'aguardando_leitura'});await app.ready;
  const card=app.nodes['boards-list'].children[0];
  assert.equal(card.children[1].textContent,'Trabalho da banca');
  assert.equal(card.children.length,3);
});
test('126: avaliação encerrada, suspensa e ausência têm frase própria; Avaliar só com a janela aberta e membro presente',async()=>{
  const actions=card=>(card.children[3]?.children||[]).map(item=>item.textContent);
  for(const [state,board,phrase,evaluate] of [
    ['leitura_liberada',{situacao_avaliacao:'nao_aberta'},/ainda não está disponível/,false],
    ['avaliacao_liberada',{situacao_avaliacao:'aberta'},/Use o botão Avaliar/,true],
    ['leitura_liberada',{situacao_avaliacao:'suspensa'},/pausou a avaliação/,false],
    ['leitura_liberada',{situacao_avaliacao:'encerrada'},/^Prazo de avaliação encerrado/,false],
    ['avaliacao_liberada',{situacao_avaliacao:'aberta',ausencia:'ausente'},/registrou sua ausência/,false],
    ['leitura_liberada',{situacao_avaliacao:'encerrada',ausencia:'impedido'},/registrou seu impedimento/,false],
  ]){
    const app=setup({state,board});await app.ready;const card=app.nodes['boards-list'].children[0];
    assert.match(card.children[2].textContent,phrase);assert.equal(actions(card).includes('Avaliar'),evaluate);assert.ok(actions(card).includes('Visualizar PDF'));
  }
  const waiting=setup({state:'aguardando_envio',board:{tema:null,id_versao:null,ausencia:'ausente'}});await waiting.ready;
  assert.match(waiting.nodes['boards-list'].children[0].children[2].textContent,/registrou sua ausência/);
  const unknown=setup({board:{situacao_avaliacao:'constructor'}});await unknown.ready;
  assert.equal(unknown.nodes['boards-list'].children.length,0);assert.match(unknown.nodes['board-error'].textContent,/veio incompleta/);
});
test('tema é texto e prévia privada usa Bearer, limite e Blob revogável',async()=>{
  const app=setup();await app.ready;
  const card=app.nodes['boards-list'].children[0];
  assert.equal(card.children[1].textContent,'<script>privado</script>');
  card.children[3].children[0].emit('click');await settle();
  assert.equal(app.created.length,1);
  assert.equal(app.nodes['document-frame'].src,'blob:synthetic');
  const call=app.calls.find(item=>item.path.endsWith('/preview'));
  assert.equal(call.options.headers.Authorization,'Bearer synthetic-token');
  assert.equal(call.options.cache,'no-store');
  app.nodes['document-close'].emit('click');
  assert.equal(app.revoked.length,1);
  assert.equal(app.nodes['document-frame'].src,undefined);
});
test('arquivo maior que limite ou incompleto não gera Blob de prévia',async()=>{
  for(const response of [()=>new Response(new Uint8Array([1]),{headers:{'content-length':'15728641','content-type':'application/pdf'}}),
    ()=>new Response(new Uint8Array([1]),{headers:{'content-length':'3','content-type':'application/pdf'}})]){
    const app=setup({documentResponse:response});await app.ready;
    app.nodes['boards-list'].children[0].children[3].children[0].emit('click');await settle();
    assert.equal(app.created.length,0);
    assert.equal(app.nodes['document-panel'].hidden,true);
    assert.ok(app.nodes['board-error'].textContent);
  }
});
test('prévia simultânea é bloqueada e fechamento impede resposta tardia',async()=>{
  let release;
  const app=setup({documentResponse:()=>new Promise(resolve=>{release=resolve;})});await app.ready;
  const button=app.nodes['boards-list'].children[0].children[3].children[0];
  button.emit('click');await settle();button.emit('click');await settle();
  assert.equal(app.calls.filter(item=>item.path.endsWith('/preview')).length,1);
  app.nodes['document-close'].emit('click');
  release(new Response(new Uint8Array([1]),{headers:{'content-length':'1','content-type':'application/pdf'}}));await settle();
  assert.equal(app.created.length,0);
});
test('logout remove dados privados e revoga prévia; 403 mantém lista vazia',async()=>{
  const app=setup();await app.ready;
  app.nodes['boards-list'].children[0].children[3].children[0].emit('click');await settle();app.logout();
  assert.equal(app.nodes['boards-list'].children.length,0);assert.equal(app.revoked.length,1);
  const denied=setup({listStatus:403});await denied.ready;
  assert.equal(denied.nodes['boards-list'].children.length,0);assert.equal(denied.nodes['boards-refresh'].disabled,true);
});
test('cabeçalhos binários inválidos cancelam corpo pendente e abortam requisição',async()=>{
  for(const headers of [{'content-type':'text/html','content-length':'1'},
    {'content-type':'application/pdf'}, {'content-type':'application/pdf','content-length':'15728641'}]){
    let cancelled=false;
    const app=setup({documentResponse:()=>({ok:true,status:200,headers:new Headers(headers),body:{async cancel(){cancelled=true;}}})});await app.ready;
    app.nodes['boards-list'].children[0].children[3].children[0].emit('click');await settle();
    assert.equal(cancelled,true);assert.equal(app.created.length,0);
    assert.equal(app.calls.find(item=>item.path.endsWith('/preview')).options.signal.aborted,true);
  }
});
test('renovação do token da mesma conta conserva tela e próxima chamada usa novo token',async()=>{
  let release;
  const app=setup({documentResponse:()=>new Promise(resolve=>{release=resolve;})});await app.ready;
  app.nodes['boards-list'].children[0].children[3].children[0].emit('click');await settle();app.refreshToken();
  release(new Response(new Uint8Array([1]),{headers:{'content-length':'1','content-type':'application/pdf'}}));await settle();
  assert.equal(app.created.length,1);assert.equal(app.nodes['boards-list'].children.length,1);
  app.nodes['boards-refresh'].emit('click');await settle();
  const lists=app.calls.filter(item=>item.path.startsWith('/api/board/mine'));
  assert.equal(lists.at(-1).options.headers.Authorization,'Bearer renewed-token');
});

test('banca: download e prévia só aceitam PDF; DOCX bruto é recusado sem gerar Blob',async()=>{
  const DOCX='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  for(const index of [0,1]){
    const raw=setup({documentResponse:()=>({ok:true,status:200,headers:new Headers({'content-type':DOCX,'content-length':'3'}),body:{async cancel(){}}})});await raw.ready;
    raw.nodes['boards-list'].children[0].children[3].children[index].emit('click');await settle();
    assert.equal(raw.created.length,0);assert.equal(raw.nodes['document-frame'].src,undefined);
  }
  const ok=setup();await ok.ready;
  const actions=ok.nodes['boards-list'].children[0].children[3].children;
  assert.equal(actions[1].textContent,'Baixar PDF');
  actions[1].emit('click');await settle();
  assert.equal(ok.calls.some(item=>item.path.endsWith('/file')),true);assert.equal(ok.created.length,1);
});

test('na moldura: usa o cliente de window.metis; não busca /api/config nem cria outro cliente',async()=>{
  const app=setup();await app.ready;
  assert.equal(app.clients(),0);
  assert.equal(app.calls.some(item=>item.path==='/api/config'),false);
  assert.equal(app.calls.some(item=>item.path.startsWith('/api/board/mine')),true);
});
test('sem o cliente da moldura a página explica e não chama a API',async()=>{
  const semCliente=setup({},{metis:{pronto:Promise.reject(new Error('x')),cliente:null}});await semCliente.ready;
  assert.match(semCliente.nodes['board-error'].textContent,/Não foi possível iniciar/);
  const semMoldura=setup({},{metis:undefined});await semMoldura.ready;
  assert.match(semMoldura.nodes['board-error'].textContent,/Não foi possível iniciar/);
  assert.equal(semCliente.calls.length+semMoldura.calls.length,0);
});
test('com "sem acesso" da moldura a página não chama a API de bancas',async()=>{
  const app=setup({},{metis:{pronto:Promise.resolve({perfil:{},menu:[],itens:[],semAcesso:true}),cliente:{}}});await app.ready;
  assert.equal(app.calls.length,0);assert.equal(app.nodes['board-error'].textContent,'');
});
test('página: dentro da moldura, sem tema antigo, sem topo próprio e com o PDF só em iframe protegido',()=>{
  const html=fs.readFileSync('minhas_bancas.html','utf8');
  assert.match(html,/<metis-shell atual="minhas-bancas" trilha="Minhas bancas">/);
  assert.doesNotMatch(html,/my-boards\.css|SGTCA|site-header|<main|<script(?![^>]*src=)/);
  assert.match(html,/sandbox="allow-same-origin"/);
});
