'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('public/access-admin.js','utf8');
const id = '123e4567-e89b-42d3-a456-426614174000';
const otherId = '123e4567-e89b-42d3-a456-426614174001';
const thirdId = '123e4567-e89b-42d3-a456-426614174002';
const person = { id, nome: '<img onerror=alert(1)>', ativo: true };
const model = { acoes:['pesquisar_pessoas','consultar_acessos'], funcoes:[{ codigo:'orientacao',nome:'Orientação',ativa:true }] };
const row = entryId => ({ id:entryId,tipo:'funcao',funcao:'orientacao',escopo_rotulo:'Escola inteira',inicia_em:'-infinity',termina_em:null,revogada_em:null,situacao:'vigente',motivo:'segredo',email:'privado' });
const detail = (personValue = person, rows = [row(otherId)]) => ({ pessoa:personValue, atribuicoes:rows,bloqueios:[],proximo_cursor_funcao:null,proximo_cursor_bloqueio:null });
class Element {
    constructor() { this.children=[]; this.listeners={}; this.textContent=''; this.value=''; this.disabled=false; this.hidden=false; this.attrs={}; }
    setAttribute(key,value) { this.attrs[key]=String(value); }
    append(...items) { this.children.push(...items); } replaceChildren(...items) { this.children=items; }
    addEventListener(name,callback) { this.listeners[name]=callback; } emit(name) { return this.listeners[name]?.({preventDefault(){}}); }
}
function deferred() { let resolve; const promise = new Promise(done => {resolve=done;}); return {promise,resolve}; }
function reply(data,status=200) { return { ok:status<400,status,json:async()=>({data}) }; }
function setup(handler, shell) {
    const nodes=Object.fromEntries(['error','status','retry','search-form','search','search-button','people','people-more','detail','person-name','person-state','functions','blocks','refresh','functions-more','blocks-more'].map(key=>[`access-${key}`,new Element()]));
    let listener; const state={session:{access_token:'token',user:{id:'manager'}}}, calls=[], lifecycle={};
    const client={auth:{getSession:async()=>({data:{session:state.session}}),onAuthStateChange(callback){listener=callback;}}};
    // acessos está dentro da moldura: o cliente vem de window.metis (a moldura já buscou /api/config).
    let created=0;
    const window={supabase:{createClient:()=>{created++;return client;}},metis:{pronto:Promise.resolve({perfil:{nome:'Gestora'},menu:[],itens:[],semAcesso:false}),cliente:client},addEventListener(name,cb){lifecycle[name]=cb;}};
    if(shell)Object.assign(window,{metis:shell(client)});
    vm.runInNewContext(script,{window,document:{getElementById:key=>nodes[key],createElement:()=>new Element()},Date,AbortController,setTimeout,clearTimeout,fetch:async(url,options)=>{calls.push({url,...options});return handler(url,options,calls);}});
    return {nodes,calls,state,created:()=>created,ready:window.sgtcaAccessAdminReady,change(event,value){state.session=value;listener(event,value);},lifecycle(name,event={}){return lifecycle[name]?.(event);},search(value=''){nodes['access-search'].value=value;return nodes['access-search-form'].emit('submit');},select(index=0){return nodes['access-people'].children[index].children[2].children[0].emit('click');}};
}
function text(node) { return [node.textContent,...node.children.map(text)].join(' '); }
async function settle() {for(let i=0;i<5;i++)await new Promise(setImmediate);}
test('F04 UI consulta por nome, textos seguros e rótulos sem ID/motivo/dados pessoais extras',async()=>{
    const app=setup(url=>reply(url.endsWith('/model')?model:url.includes('/access?')?detail():{pessoas:[{...person,email:'privado'}],proximo_cursor:null}));
    await app.ready;await app.search('%_');await app.select();
    assert.match(app.calls[1].url,/search=%25_&limit=20/);assert.equal(app.nodes['access-person-name'].textContent,person.nome);
    assert.match(text(app.nodes['access-functions']),/Orientação|Escola inteira|Vigente|Sem data finita/);assert.doesNotMatch(text(app.nodes['access-functions']),/segredo|privado|123e4567/);
    assert.equal(app.nodes['access-detail'].hidden,false);
});
test('F04 UI pagina busca e funções independentemente e conserva histórico em falha recuperável',async()=>{
    let detailCall=0,searchCall=0;
    const app=setup(url=>{if(url.endsWith('/model'))return reply(model);if(!url.includes('/access?'))return reply(++searchCall===1?{pessoas:[person],proximo_cursor:id}:{pessoas:[{...person,id:thirdId}],proximo_cursor:null});detailCall++;if(detailCall===1)return reply({...detail(),proximo_cursor_funcao:otherId});if(detailCall===2)return reply(null,503);return reply(detail(person,[row(thirdId)]));});
    await app.ready;await app.search();await app.nodes['access-people-more'].emit('click');assert.equal(app.nodes['access-people'].children.length,2);
    await app.select();await app.nodes['access-functions-more'].emit('click');assert.equal(app.nodes['access-functions'].children.length,1);assert.equal(app.nodes['access-functions-more'].hidden,false);
    await app.nodes['access-functions-more'].emit('click');assert.equal(app.nodes['access-functions'].children.length,2);assert.equal(app.nodes['access-functions-more'].hidden,true);
    assert.match(app.calls.at(-1).url,new RegExp(`function_cursor=${otherId}`));assert.equal(app.nodes['access-search'].value,'');
});
test('F04 UI troca de identidade durante JSON tardio apaga nome, listas, entrada e páginas; token renovado conserva',async()=>{
    for(const switching of [true,false]){
        const gate=deferred();const app=setup(url=>url.endsWith('/model')?reply(model):{ok:true,status:200,json:async()=>{await gate.promise;return {data:{pessoas:[person],proximo_cursor:id}};}});
        await app.ready;const pending=app.search('nome');await settle();app.change(switching?'SIGNED_IN':'TOKEN_REFRESHED',{access_token:'renewed',user:{id:switching?'other':'manager'}});gate.resolve();await pending;
        assert.equal(app.nodes['access-people'].children.length,switching?0:1);assert.equal(app.nodes['access-search'].value,switching?'':'nome');assert.equal(app.nodes['access-search-button'].disabled,switching);assert.equal(app.nodes['access-people-more'].hidden,switching);
    }
});
test('F04 UI seleção nova e busca nova invalidam detalhe/resposta antigos sem misturar pessoas',async()=>{
    const gate=deferred();let count=0;
    const app=setup(url=>{if(url.endsWith('/model'))return reply(model);if(!url.includes('/access?'))return reply({pessoas:[person,{...person,id:thirdId,nome:'Outra pessoa'}],proximo_cursor:null});if(++count===1)return {ok:true,status:200,json:async()=>{await gate.promise;return {data:detail()};}};return reply(detail({...person,id:thirdId,nome:'Outra pessoa'},[row(thirdId)]));});
    await app.ready;await app.search();const first=app.select(0);await settle();await app.select(1);gate.resolve();await first;
    assert.equal(app.nodes['access-person-name'].textContent,'Outra pessoa');assert.equal(app.nodes['access-functions'].children.length,1);
    await app.search('nova');assert.equal(app.nodes['access-detail'].hidden,true);assert.equal(app.nodes['access-person-name'].textContent,'');
});
test('F04 UI 403/logout/pagehide removem dados; falha de atualização mantém histórico legítimo e nenhuma mutação',async()=>{
    let status=200;const app=setup(url=>reply(url.endsWith('/model')?model:url.includes('/access?')?detail():{pessoas:[person],proximo_cursor:null},status));
    await app.ready;await app.search('nome');await app.select();status=503;await app.nodes['access-refresh'].emit('click');assert.equal(app.nodes['access-functions'].children.length,1);
    status=403;await app.nodes['access-refresh'].emit('click');assert.equal(app.nodes['access-functions'].children.length,0);assert.equal(app.nodes['access-person-name'].textContent,'');assert.equal(app.nodes['access-search'].value,'');assert.equal(app.nodes['access-search-button'].disabled,true);
    assert.ok(app.calls.every(call=>call.method===undefined));
    for(const lifecycle of ['logout','pagehide']){const next=setup(url=>reply(url.endsWith('/model')?model:{pessoas:[person],proximo_cursor:null}));await next.ready;await next.search('nome');if(lifecycle==='logout')next.change('SIGNED_OUT',null);else next.lifecycle('pagehide');assert.equal(next.nodes['access-people'].children.length,0);assert.equal(next.nodes['access-search'].value,'');}
});
test('F04 UI rejeita canal de outra pessoa e cursor repetido preservando página anterior',async()=>{
    let calls=0;const app=setup(url=>{if(url.endsWith('/model'))return reply(model);if(url.includes('/access?'))return reply(detail({...person,id:thirdId}));return reply(++calls===1?{pessoas:[person],proximo_cursor:id}:{pessoas:[{...person,id:otherId}],proximo_cursor:id});});
    await app.ready;await app.search();await app.nodes['access-people-more'].emit('click');assert.equal(app.nodes['access-people'].children.length,1);await app.select();assert.equal(app.nodes['access-functions'].children.length,0);assert.match(app.nodes['access-error'].textContent,/outra pessoa/);
});
test('F04 UI cursores de bloqueios não duplicam funções e logout invalida detalhe ainda em voo',async()=>{
    let count=0;const block={...row(thirdId),tipo:'bloqueio',permissao:'projeto.ler'};
    const app=setup(url=>{
        if(url.endsWith('/model'))return reply(model);
        if(!url.includes('/access?'))return reply({pessoas:[person],proximo_cursor:null});
        if(++count===1)return reply({...detail(),bloqueios:[block],proximo_cursor_bloqueio:thirdId});
        return reply({...detail(),bloqueios:[{...block,id:'123e4567-e89b-42d3-a456-426614174003'}]});
    });
    await app.ready;await app.search();await app.select();await app.nodes['access-blocks-more'].emit('click');
    assert.equal(app.nodes['access-functions'].children.length,1);assert.equal(app.nodes['access-blocks'].children.length,2);assert.match(app.calls.at(-1).url,new RegExp(`block_cursor=${thirdId}`));
    const gate=deferred();const pending=setup(url=>url.endsWith('/model')?reply(model):url.includes('/access?')?{ok:true,status:200,json:async()=>{await gate.promise;return {data:detail()};}}:reply({pessoas:[person],proximo_cursor:null}));
    await pending.ready;await pending.search('nome');const inFlight=pending.select();await settle();pending.change('SIGNED_OUT',null);gate.resolve();await inFlight;
    assert.equal(pending.nodes['access-functions'].children.length,0);assert.equal(pending.nodes['access-person-name'].textContent,'');assert.equal(pending.nodes['access-search'].value,'');
});
test('F04 BFCache revalida mesma identidade/modelo com token renovado e recomeça sem privados',async()=>{
    const app=setup(url=>reply(url.endsWith('/model')?model:url.includes('/access?')?detail():{pessoas:[person],proximo_cursor:id}));
    await app.ready;await app.search('nome');await app.select();app.lifecycle('pagehide');
    assert.equal(app.nodes['access-people'].children.length,0);assert.equal(app.nodes['access-functions'].children.length,0);assert.equal(app.nodes['access-search'].value,'');assert.equal(app.nodes['access-search-button'].disabled,true);
    app.change('TOKEN_REFRESHED',{access_token:'renewed',user:{id:'manager'}});
    await app.lifecycle('pageshow',{persisted:false});assert.equal(app.calls.length,3);
    await app.lifecycle('pageshow',{persisted:true});assert.equal(app.calls.length,4);assert.equal(app.calls.at(-1).url,'/api/access-admin/model');assert.equal(app.calls.at(-1).headers.Authorization,'Bearer renewed');
    assert.equal(app.nodes['access-search-button'].disabled,false);assert.equal(app.nodes['access-detail'].hidden,true);assert.equal(app.nodes['access-people'].children.length,0);assert.equal(app.nodes['access-person-name'].textContent,'');assert.equal(app.nodes['access-people-more'].hidden,true);
});
test('F04 BFCache não reabre após logout/troca e reautorização negada conserva tela vazia',async()=>{
    for(const mode of ['logout','switch','missing','denied']){
        let status=200;const app=setup(url=>reply(url.endsWith('/model')?model:{pessoas:[person],proximo_cursor:null},status));
        await app.ready;await app.search('nome');app.lifecycle('pagehide');
        if(mode==='logout') {app.change('SIGNED_OUT',null);app.state.session={access_token:'new',user:{id:'manager'}};}
        if(mode==='switch')app.state.session={access_token:'other',user:{id:'other'}};
        if(mode==='missing')app.state.session=null;
        if(mode==='denied')status=403;
        await app.lifecycle('pageshow',{persisted:true});assert.equal(app.calls.length,mode==='denied'?3:2);assert.equal(app.nodes['access-search-button'].disabled,true);assert.equal(app.nodes['access-people'].children.length,0);assert.equal(app.nodes['access-search'].value,'');
    }
});
test('F04 BFCache invalida resposta pendente mesmo depois de reabrir modelo autorizado',async()=>{
    const gate=deferred();const app=setup(url=>url.endsWith('/model')?reply(model):{ok:true,status:200,json:async()=>{await gate.promise;return {data:{pessoas:[person],proximo_cursor:id}};}});
    await app.ready;const pending=app.search('nome');await settle();const old=app.calls.at(-1);app.lifecycle('pagehide');assert.equal(old.signal.aborted,true);
    await app.lifecycle('pageshow',{persisted:true});gate.resolve();await pending;assert.equal(app.nodes['access-people'].children.length,0);assert.equal(app.nodes['access-search-button'].disabled,false);assert.equal(app.nodes['access-people-more'].hidden,true);
});
test('F04 alterna páginas de funções/bloqueios com cursores independentes sem substituir histórico',async()=>{
    const function2='123e4567-e89b-42d3-a456-426614174004',block2='123e4567-e89b-42d3-a456-426614174005';
    const block={...row(thirdId),tipo:'bloqueio',permissao:'projeto.ler'};let query=0;
    const app=setup(url=>{
        if(url.endsWith('/model'))return reply(model);if(!url.includes('/access?'))return reply({pessoas:[person],proximo_cursor:null});query++;
        return reply({pessoa:person,atribuicoes:query===1?[row(otherId)]:[row(function2)],bloqueios:query<3?[block]:[{...block,id:block2}],proximo_cursor_funcao:query===1?otherId:null,proximo_cursor_bloqueio:query<3?thirdId:null});
    });
    await app.ready;await app.search();await app.select();await app.nodes['access-functions-more'].emit('click');assert.equal(app.nodes['access-functions'].children.length,2);assert.equal(app.nodes['access-blocks'].children.length,1);assert.equal(app.nodes['access-blocks-more'].hidden,false);
    await app.nodes['access-blocks-more'].emit('click');assert.equal(app.nodes['access-functions'].children.length,2);assert.equal(app.nodes['access-blocks'].children.length,2);assert.equal(app.nodes['access-functions-more'].hidden,true);assert.equal(app.nodes['access-blocks-more'].hidden,true);
    assert.match(app.calls.at(-2).url,new RegExp(`function_cursor=${otherId}.*block_cursor=${thirdId}`));assert.match(app.calls.at(-1).url,new RegExp(`block_cursor=${thirdId}`));
});
test('moldura: usa o cliente da moldura, não busca /api/config nem cria outro cliente',async()=>{
    const app=setup(url=>reply(url.endsWith('/model')?model:{pessoas:[person],proximo_cursor:null}));
    await app.ready;
    assert.equal(app.created(),0);assert.equal(app.calls.some(call=>call.url==='/api/config'),false);
    assert.equal(app.calls[0].url,'/api/access-admin/model');assert.equal(app.nodes['access-search-button'].disabled,false);
});
test('moldura: sem window.metis.cliente a página explica e não chama a API',async()=>{
    const app=setup(()=>{throw new Error('não deveria chamar');},()=>({pronto:Promise.resolve({perfil:null,menu:[],itens:[]}),cliente:null}));
    await app.ready;
    assert.equal(app.calls.length,0);assert.match(app.nodes['access-error'].textContent,/Não foi possível iniciar a consulta/);assert.equal(app.nodes['access-error'].hidden,false);
});
test('moldura: com "sem acesso" a página não chama a API e desliga a tentativa de novo',async()=>{
    const app=setup(()=>{throw new Error('não deveria chamar');},client=>({pronto:Promise.resolve({perfil:null,menu:[],itens:[],semAcesso:true}),cliente:client}));
    await app.ready;
    assert.equal(app.calls.length,0);assert.equal(app.nodes['access-retry'].disabled,true);
});
test('moldura: menu indisponível (pronto rejeita) não impede a consulta; servidor decide',async()=>{
    const app=setup(url=>reply(url.endsWith('/model')?model:{pessoas:[],proximo_cursor:null}),client=>({pronto:Promise.reject(new Error('menu')),cliente:client}));
    await app.ready;
    assert.equal(app.calls[0].url,'/api/access-admin/model');
});
test('gestao_acessos.html: dentro da moldura, cabeça padrão, sem tema antigo nem topo próprio',()=>{
    const html=fs.readFileSync('gestao_acessos.html','utf8');
    assert.match(html,/<metis-shell atual="acessos" trilha="Administração \/ Acessos">/);
    assert.match(html,/<title>Gestão de acessos · METIS<\/title>/);
    assert.doesNotMatch(html,/<script(?![^>]*\ssrc=)|\son[a-z]+=|https?:\/\/|calendar\.css|site-header|SGTCA|<main/);
    assert.ok(html.indexOf('/assets/metis-shell.js')<html.indexOf('/assets/access-admin.js'));
    for(const key of ['error','status','retry','search-form','search','search-button','people','people-more','detail','person-name','person-state','functions','blocks','refresh','functions-more','blocks-more'])assert.match(html,new RegExp(`id="access-${key}"`));
    for(const key of ['panel','error','status','person','form','function','scope-type','scope-item','scope-item-label','end','reason','submit','revocable','revoke-title','reset-mfa'])assert.match(html,new RegExp(`id="grant-${key}"`));
});
