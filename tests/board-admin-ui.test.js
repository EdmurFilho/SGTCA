'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('coordenacao_bancas.html', 'utf8');
const script = fs.readFileSync('public/board-admin.js', 'utf8');
const projectId = '11111111-1111-4111-8111-111111111111';
const boardId = '22222222-2222-4222-8222-222222222222';
const specialistId = '33333333-3333-4333-8333-333333333333';
const thirdId = '44444444-4444-4444-8444-444444444444';
class Element {
  constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.children = []; this.listeners = {}; this.elements = {}; this.textContent = ''; this.value = ''; this.checked = false; this.hidden = false; this.disabled = false; }
  set innerHTML(value) { throw new Error('HTML dinâmico não permitido no teste de DOM'); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; this.value = ''; }
  removeChild(child) { this.children = this.children.filter(item => item !== child); }
  addEventListener(name, listener) { this.listeners[name] = listener; }
  async emit(name) { return this.listeners[name]?.({ preventDefault() {}, currentTarget: this, target: this }); }
  querySelectorAll(selector) { const names = selector.split(',').map(s => s.trim().toUpperCase()); return this.children.flatMap(child => [...(names.includes(child.tagName) ? [child] : []), ...child.querySelectorAll(selector)]); }
  setAttribute() {}
  focus() { this.focused = true; }
  reset() { for (const child of Object.values(this.elements)) { child.value = ''; child.checked = false; } }
}
function form(names) { const node = new Element('form'); for (const name of names) { const child = new Element(name === 'reason' ? 'textarea' : name === 'action' || name === 'specialist' || name === 'third' ? 'select' : 'input'); node.elements[name] = child; node.append(child); } return node; }
function response(status, payload) { return { ok: status < 400, status, json: async () => payload }; }
async function settle() { for (let i = 0; i < 10; i++) await new Promise(setImmediate); }
function setup({ picker = null, tab = 'composicao', coordination = null, coordinationStatus = 200, semMetis = false, semCliente = false, semAcesso = false, intercept = null, projects = null, existingBoard = false, listStatus = 200, rubricStatus = 200, saveStatus = 200, rubricState = 'ausente', scheduleStatus = 200, scheduleSaveStatus = 200, configuredSchedule = false } = {}) {
  const ids = ['board-error','board-status','project-list','board-workspace','projects-panel','projects-refresh','projects-more','candidates-more','candidate-status','selected-title','selected-meta','composition-section','release-section','evaluation-window','board-back','board-refresh','board-next-step','rubric-section','rubric-status','rubric-criteria','rubric-add'];
  const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
  for (const id of ['composition-production-notice', 'prepare-blocked-reason', 'schedule-section', 'schedule-status', 'composition-advisor', 'agenda-panel', 'composition-panel', 'results-panel', 'agenda-body', 'results-body', 'agenda-empty', 'results-empty', 'agenda-pager', 'results-pager', 'agenda-more', 'results-more', 'agenda-count', 'results-count', 'agenda-refresh', 'results-refresh']) nodes[id] = new Element();
  for (const id of ['specialist-picker', 'third-picker']) nodes[id] = Object.assign(new Element(), { querySelector() { return null; } });
  nodes['schedule-form'] = form(['startsAt', 'endsAt', 'location', 'format', 'reason', 'confirm']);
  nodes['prepare-form'] = form(['specialist','third','confirm']); nodes['release-form'] = form(['action','startsAt','endsAt','reason','confirm']);
  nodes['rubric-form'] = form(['reason','confirm']); nodes['rubric-publish-form'] = form(['reason','confirm']);
  nodes['model-apply-form'] = form(['model','reason']); nodes['model-apply-status'] = new Element(); nodes['model-apply-aviso'] = Object.assign(new Element(), { hidden: true });
  const pushes = [], calls = [], state = { session: { access_token: 'test-token', user: { id: 'coordinator' } }, signedOut: false };
  let currentRubric = rubricState === 'ausente' ? { id_banca: boardId, versao: 0, estado: 'ausente', criterios: [], quantidade_criterios: 0, peso_total: 0 } : { id_banca: boardId, versao: 1, estado: rubricState, criterios: [{ nome: '<img onerror=alert(1)>', descricao: 'Descrição', ordem: 1, peso: 2 }], quantidade_criterios: 1, peso_total: 2 };
  let authListener;
  const client = { auth: { async getSession() { return { data: { session: state.session } }; }, onAuthStateChange(listener) { authListener = listener; }, async signOut() { state.signedOut = true; } } };
  const document = { createElement: tag => new Element(tag), createTextNode: text => Object.assign(new Element('#text'), { textContent: text }), getElementById: id => nodes[id] || null };
  let hook = null;
  const context = vm.createContext({ URLSearchParams, window: { MetisPicker: picker ? { attach: picker } : undefined, location: { search: tab === null ? '' : `?aba=${tab}` }, history: { pushState(...args) { pushes.push(args); } }, metis: semMetis ? undefined : { pronto: Promise.resolve({ perfil: { nome: 'Coord' }, menu: [], itens: [], semAcesso: semAcesso === true }), cliente: semCliente ? null : client } }, document, AbortController, Date, setTimeout, clearTimeout,
    fetch: async (url, options = {}) => { if (hook && url.startsWith('/api/busca/')) return hook(url, options); calls.push({ url, ...options });
      if (intercept) { const result = await intercept(url,options); if (result) return result; }
      if (url.startsWith('/api/board/coordination?')) { const filter = new URL(url, 'http://x').searchParams.get('filtro'); return response(coordinationStatus, coordinationStatus === 200 ? { data: coordination ? coordination(filter, url) : { itens: [], mais: false, proximo: null } } : { error: 'Lista indisponível' }); }
      if (url === '/api/config') return response(200, { supabaseUrl: 'http://local', supabaseAnon: 'anon' });
      if (url.startsWith('/api/board/projects?')) return response(listStatus, listStatus === 200 ? { data: { projetos: projects || [{ id_projeto: projectId, tema: '<img onerror=alert(1)>', estado_projeto: 'em_producao', aluno_nome: 'Aluno <script>', orientador_nome: 'Professora', id_banca: existingBoard ? boardId : null, estado_banca: existingBoard ? 'enviada' : null }], proximo_cursor: null } } : { error: 'negado' });
      if (url.includes('/candidates?')) return response(200, { data: { candidatos: [{ id_usuario: specialistId, nome: 'Especialista' }, { id_usuario: thirdId, nome: 'Terceiro' }], proximo_cursor: null } });
      if (url.endsWith('/prepare')) return response(201, { data: { id: boardId, id_projeto: projectId, estado: 'preparada' } });
      if (url.endsWith('/schedule') && options.method === 'POST') { const body = JSON.parse(options.body); return response(scheduleSaveStatus, scheduleSaveStatus === 200 ? { data: { id_banca: boardId, versao: body.versao_esperada + 1, inicio: body.inicio, fim: body.fim, local: body.local, formato: body.formato, motivo: 'não exibir' } } : { error: 'Conflito sintético' }); }
      if (url.endsWith('/schedule')) return response(scheduleStatus, scheduleStatus === 200 ? { data: configuredSchedule ? { id_banca: boardId, versao: 1, inicio: '2026-10-01T13:00:00Z', fim: '2026-10-01T14:00:00Z', local: '<img onerror=alert(1)>', formato: 'presencial' } : { id_banca: boardId, versao: 0, inicio: null, fim: null, local: null, formato: null } } : { error: 'Agenda indisponível' });
      if (url.endsWith('/releases')) { const body = JSON.parse(options.body); return response(200, { data: { id: boardId, leitura_liberada: body.leitura_liberada, avaliacao_liberada: body.avaliacao_liberada } }); }
      if (url.endsWith('/rubric') && options.method === 'POST') { if (saveStatus !== 200) return response(saveStatus, { error: 'Conflito sintético' }); const body = JSON.parse(options.body); currentRubric = { id_banca: boardId, versao: body.versao_esperada + 1, estado: 'rascunho', criterios: body.criterios, quantidade_criterios: body.criterios.length, peso_total: body.criterios.reduce((sum, item) => sum + item.peso, 0) }; return response(200, { data: currentRubric }); }
      if (url.endsWith('/rubric/publish')) { const body = JSON.parse(options.body); currentRubric = { ...currentRubric, versao: body.versao_esperada, estado: 'publicada' }; return response(200, { data: currentRubric }); }
      if (url.endsWith('/rubric')) return response(rubricStatus, rubricStatus === 200 ? { data: currentRubric } : { error: 'Rubrica indisponível' });
      throw new Error(`unexpected ${url}`);
    } });
  vm.runInContext(script, context);
  return { fetchHook: fn => { hook = fn; }, nodes, calls, pushes, state, ready: context.window.sgtcaBoardAdminReady, authChange: session => authListener?.('SIGNED_OUT', session) };
}

test('catálogo misto mostra Tema pendente sem HTML e mantém projeto selecionado e sessão',async()=>{
  const unsafe='<img src=x onerror=alert(1)>';
  const base={id_projeto:projectId,tema:null,estado_projeto:'em_producao',aluno_nome:'Aluno',orientador_nome:'Docente',id_banca:null,estado_banca:null};
  const rows=[base,{...base,id_projeto:thirdId,tema:unsafe}];
  const app=setup({projects:rows});await app.ready;
  assert.deepEqual(app.nodes['project-list'].children.map(card=>card.children[0].children[1].textContent),['Tema pendente',unsafe]);
  assert.ok(app.nodes['project-list'].children.every(card=>card.children[0].children[1].children.length===0));
  await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click');await settle();
  assert.equal(app.nodes['selected-title'].textContent,'Tema pendente');
  assert.ok(!app.calls.some(call=>call.url.includes('/candidates')),'composição usa o seletor com busca no servidor, não a lista inteira');
  assert.equal(app.nodes['composition-advisor'].textContent,'Docente');
  assert.equal(app.state.session.user.id,'coordinator');
  const fields=app.nodes['prepare-form'].elements;fields.specialist.value=specialistId;fields.third.value=thirdId;fields.confirm.checked=true;
  await app.nodes['prepare-form'].emit('submit');
  const post=app.calls.find(call=>call.url.endsWith('/prepare'));
  assert.equal(post.url,`/api/board/projects/${projectId}/prepare`);
  assert.deepEqual(JSON.parse(post.body),{id_especialista:specialistId,id_terceiro:thirdId});
  assert.equal(base.tema,null);assert.equal(rows[1].tema,unsafe);
  assert.equal(app.nodes['release-section'].hidden,true,'preparação não libera leitura ou avaliação');
  app.authChange(null);await settle();
  assert.equal(app.nodes['selected-title'].textContent,'');
  assert.equal(app.nodes['board-workspace'].hidden,true);
  const writes=app.calls.filter(call=>call.method==='POST').length;
  await app.nodes['prepare-form'].emit('submit');assert.equal(app.calls.filter(call=>call.method==='POST').length,writes);
});

test('logout e troca de identidade apagam todos os formulários, opções e avisos privados; respostas antigas não restauram DOM',async()=>{
  for(const replacement of [null,{access_token:'user-b-token',user:{id:'user-b'}}]) {
    for(const outcome of ['success','error','network']) {
      let delay=false,resolvePending,rejectPending;
      const pending=new Promise((resolve,reject)=>{resolvePending=resolve;rejectPending=reject;});
      const app=setup({intercept(url){if(delay&&url.startsWith('/api/board/projects?'))return pending;}});
      await app.ready;await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click');await settle();
      for(const id of ['prepare-form','release-form','rubric-form','rubric-publish-form','schedule-form']) {
        for(const field of Object.values(app.nodes[id].elements)) {field.value='DADO PRIVADO SINTÉTICO';field.checked=true;}
      }
      for(const id of ['selected-title','selected-meta','board-next-step','rubric-status','composition-advisor','schedule-status','board-status','board-error']) app.nodes[id].textContent='DADO PRIVADO SINTÉTICO';
      await app.nodes['rubric-add'].emit('click');assert.ok(app.nodes['rubric-criteria'].children.length);
      delay=true;const inFlight=app.nodes['projects-more'].emit('click');await settle();
      app.state.session=replacement;app.authChange(replacement);await settle();
      const assertCleared=()=>{
        for(const id of ['prepare-form','release-form','rubric-form','rubric-publish-form','schedule-form'])for(const field of Object.values(app.nodes[id].elements)) {assert.equal(field.value,'',id);assert.equal(field.checked,false,id);assert.equal(field.disabled,true,id);}
        assert.equal(app.nodes['prepare-form'].elements.specialist.children.length,0);
        assert.equal(app.nodes['prepare-form'].elements.third.children.length,0);
        for(const id of ['selected-title','selected-meta','board-next-step','rubric-status','composition-advisor','schedule-status','board-status'])assert.equal(app.nodes[id].textContent,'',id);
        assert.equal(app.nodes['project-list'].children.length,0);assert.equal(app.nodes['rubric-criteria'].children.length,0);
        assert.equal(app.nodes['board-workspace'].hidden,true);assert.doesNotMatch(app.nodes['board-error'].textContent,/PRIVADO|Especialista|Terceiro/);
      };
      assertCleared();
      if(outcome==='network')rejectPending(new Error('DADO PRIVADO na falha antiga'));
      else resolvePending(response(outcome==='error'?503:200,outcome==='error'?{error:'DADO PRIVADO na resposta antiga'}:{data:{projetos:[{id_projeto:specialistId,tema:'DADO PRIVADO tema antigo',estado_projeto:'em_producao',aluno_nome:'DADO PRIVADO',orientador_nome:'X',id_banca:null,estado_banca:null}],proximo_cursor:null}}));
      await inFlight;await settle();assertCleared();
      const writes=app.calls.filter(call=>call.method==='POST').length;
      for(const id of ['prepare-form','release-form','rubric-form','rubric-publish-form','schedule-form'])await app.nodes[id].emit('submit');
      assert.equal(app.calls.filter(call=>call.method==='POST').length,writes);
      assert.equal(app.state.session,replacement);
    }
  }
});
test('página externa mantém estados acessíveis e o script é válido', () => { assert.match(html, /role="alert"/); assert.match(html, /role="status"/); assert.doesNotMatch(html, /<script(?![^>]*src=)/); assert.doesNotThrow(() => new vm.Script(script)); });
test('lista nomes autorizados como texto; o seletor da composição busca candidatos no servidor para o projeto aberto', async () => {
  let attached = null;
  const app = setup({ picker: (root, options) => { attached ??= []; attached.push({ root, options }); return { clear() {}, value: () => '' }; } }); await app.ready;
  const card = app.nodes['project-list'].children[0]; assert.equal(card.children[0].children[1].textContent, '<img onerror=alert(1)>');
  await card.children.at(-1).children[0].emit('click'); await settle();
  assert.equal(attached.length, 2, 'especialista e terceiro membro usam o seletor');
  const searchCalls = [];
  app.fetchHook((url, options) => { searchCalls.push({ url, options }); return response(200, { data: { itens: [{ id: specialistId, rotulo: 'Especialista', detalhe: 'es***@x' }], mais: false } }); });
  const found = await attached[0].options.search('Espe', { signal: null });
  assert.equal(searchCalls[0].url, `/api/busca/candidatos-banca?projeto=${projectId}&q=Espe`);
  assert.equal(searchCalls[0].options.headers.Authorization, 'Bearer test-token');
  assert.equal(found.itens[0].rotulo, 'Especialista');
  assert.ok(!app.calls.some(call => call.url.includes('/candidates')));
});
test('impede membros repetidos e prepara sem liberar banca antes do envio da versão', async () => { const app = setup(); await app.ready; await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); const form = app.nodes['prepare-form']; form.elements.specialist.value = specialistId; form.elements.third.value = specialistId; form.elements.confirm.checked = true; await form.emit('submit'); assert.equal(app.calls.filter(call => call.method === 'POST').length, 0); form.elements.third.value = thirdId; await form.emit('submit'); const post = app.calls.find(call => call.method === 'POST'); assert.deepEqual(JSON.parse(post.body), { id_especialista: specialistId, id_terceiro: thirdId }); assert.doesNotMatch(post.body, /coordinator|role|userId/); assert.equal(app.nodes['release-section'].hidden, true); assert.match(app.nodes['board-next-step'].textContent, /orientador precisa enviar/); });
test('liberação de leitura separada da avaliação e janela finita', async () => { const app = setup({ existingBoard: true }); await app.ready; await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); const form = app.nodes['release-form']; form.elements.action.value = 'reading'; form.elements.reason.value = 'Acesso aprovado pela coordenação'; form.elements.confirm.checked = true; await form.emit('submit'); let posts = app.calls.filter(call => call.method === 'POST'); assert.deepEqual(JSON.parse(posts[0].body), { leitura_liberada: true, avaliacao_liberada: false, avaliacao_inicio: null, avaliacao_fim: null, motivo: 'Acesso aprovado pela coordenação' }); form.elements.action.value = 'evaluation'; form.elements.reason.value = 'Janela de avaliação definida'; form.elements.confirm.checked = true; form.elements.startsAt.value = '2026-10-01T10:00'; form.elements.endsAt.value = '2026-10-01T09:00'; await form.emit('submit'); assert.equal(app.calls.filter(call => call.method === 'POST').length, 1); form.elements.endsAt.value = '2026-10-01T12:00'; await form.emit('submit'); posts = app.calls.filter(call => call.method === 'POST'); const payload = JSON.parse(posts[1].body); assert.equal(payload.leitura_liberada, true); assert.equal(payload.avaliacao_liberada, true); assert.match(payload.avaliacao_inicio, /Z$/); assert.match(payload.avaliacao_fim, /Z$/); });
test('403 limpa dados privados e bloqueia nova consulta', async () => { const app = setup({ listStatus: 403 }); await app.ready; assert.equal(app.nodes['project-list'].children.length, 0); assert.equal(app.nodes['projects-refresh'].disabled, true); assert.match(app.nodes['board-error'].textContent, /não possui acesso/); });
test('rubrica consulta estado autorizado e mostra conteúdo não confiável como texto', async () => { const app = setup({ existingBoard: true, rubricState: 'rascunho' }); await app.ready; await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); assert.ok(app.calls.some(call => call.url === `/api/board/${boardId}/rubric` && call.method === 'GET')); assert.equal(app.nodes['rubric-criteria'].children[0].criterionFields.name.value, '<img onerror=alert(1)>'); assert.equal(app.nodes['rubric-form'].hidden, false); assert.equal(app.nodes['rubric-publish-form'].hidden, false); });
test('rubrica salva critérios configuráveis com CAS e publica somente após decisão separada', async () => { const app = setup({ existingBoard: true }); await app.ready; await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); await app.nodes['rubric-add'].emit('click'); const row = app.nodes['rubric-criteria'].children[0]; row.criterionFields.name.value = 'Metodologia'; row.criterionFields.description.value = 'Pesquisa documentada'; row.criterionFields.weight.value = '2.5'; const form = app.nodes['rubric-form']; form.elements.reason.value = 'Critério definido pela coordenação'; form.elements.confirm.checked = true; await form.emit('submit'); const save = app.calls.find(call => call.url.endsWith('/rubric') && call.method === 'POST'); assert.deepEqual(JSON.parse(save.body), { versao_esperada: 0, criterios: [{ nome: 'Metodologia', descricao: 'Pesquisa documentada', ordem: 1, peso: 2.5 }], motivo: 'Critério definido pela coordenação' }); assert.equal(app.nodes['rubric-publish-form'].hidden, false); const publish = app.nodes['rubric-publish-form']; publish.elements.reason.value = 'Rubrica aprovada pela coordenação'; publish.elements.confirm.checked = true; await publish.emit('submit'); const publishCall = app.calls.find(call => call.url.endsWith('/rubric/publish')); assert.deepEqual(JSON.parse(publishCall.body), { versao_esperada: 1, motivo: 'Rubrica aprovada pela coordenação' }); assert.equal(app.nodes['rubric-form'].hidden, true); assert.equal(app.nodes['rubric-publish-form'].hidden, true); });
test('falha de leitura não presume versão e conflito preserva campos para revisão', async () => { const unavailable = setup({ existingBoard: true, rubricStatus: 503 }); await unavailable.ready; await unavailable.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); assert.equal(unavailable.nodes['rubric-form'].hidden, true); assert.equal(unavailable.nodes['rubric-publish-form'].hidden, true); const app = setup({ existingBoard: true, saveStatus: 409 }); await app.ready; await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); await app.nodes['rubric-add'].emit('click'); const row = app.nodes['rubric-criteria'].children[0]; row.criterionFields.name.value = 'Argumentação'; row.criterionFields.weight.value = '3'; const form = app.nodes['rubric-form']; form.elements.reason.value = 'Justificativa para alteração'; form.elements.confirm.checked = true; await form.emit('submit'); assert.equal(row.criterionFields.name.value, 'Argumentação'); assert.equal(form.elements.reason.value, 'Justificativa para alteração'); assert.equal(form.elements.confirm.checked, true); assert.equal(app.nodes['rubric-publish-form'].hidden, true); await form.emit('submit'); const attempts = app.calls.filter(call => call.url.endsWith('/rubric') && call.method === 'POST'); assert.equal(JSON.parse(attempts[0].body).versao_esperada, 0); assert.equal(JSON.parse(attempts[1].body).versao_esperada, 0); });
test('F3-R2 (I-2): modelos vêm da banca; lista vazia e 403 aparecem no aviso sem fechar a página', async () => {
  const model = { id: '55555555-5555-4555-8555-555555555555', nome: 'Modelo <b>', versao: 2, criterios: [{}, {}], nota_maxima: 10 };
  for (const [status, data, expected] of [[200, [model], null], [200, [], /Nenhum modelo de avaliação está cadastrado/], [403, null, /Sua conta não pode aplicar modelos de avaliação a esta banca/], [503, null, /Não foi possível carregar os modelos/]]) {
    const app = setup({ existingBoard: true, intercept: url => url === `/api/board/${boardId}/evaluation-models` ? response(status, status === 200 ? { data } : { error: 'Sem acesso sintético' }) : null });
    await app.ready; await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); await settle();
    assert.ok(app.calls.some(call => call.url === `/api/board/${boardId}/evaluation-models`), 'pede os modelos desta banca');
    assert.ok(!app.calls.some(call => call.url === '/api/board/evaluation-models'), 'não pede o catálogo global');
    const aviso = app.nodes['model-apply-aviso'];
    if (expected) { assert.equal(aviso.hidden, false); assert.match(aviso.textContent, expected); assert.equal(app.nodes['model-apply-form'].hidden, true); }
    else { assert.equal(aviso.hidden, true); assert.equal(app.nodes['model-apply-form'].hidden, false); assert.equal(app.nodes['model-apply-form'].elements.model.children[0].textContent, 'Modelo <b> (v2, 2 critérios, nota máxima 10)'); }
    assert.equal(app.nodes['board-error'].textContent, '', 'o 403 dos modelos não fecha a página da banca');
    assert.equal(app.state.signedOut, false);
  }
});
test('rubrica publicada é somente leitura após reabrir a banca', async () => { const app = setup({ existingBoard: true, rubricState: 'publicada' }); await app.ready; await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); assert.equal(app.nodes['rubric-form'].hidden, true); assert.equal(app.nodes['rubric-publish-form'].hidden, true); assert.match(app.nodes['rubric-status'].textContent, /publicada/); });
async function openSchedule(options = {}) { const app = setup({ existingBoard: true, ...options }); await app.ready; await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); return app; }
function fillSchedule(app) { const fields = app.nodes['schedule-form'].elements; fields.startsAt.value = '2026-10-01T10:00'; fields.endsAt.value = '2026-10-01T11:00'; fields.location.value = 'Sala 2'; fields.format.value = 'presencial'; fields.reason.value = 'Agenda aprovada pela coordenação'; fields.confirm.checked = true; return fields; }
test('agenda carrega mesmo com rubrica indisponível e renderiza local como texto', async () => { const app = await openSchedule({ rubricStatus: 503, configuredSchedule: true }); assert.equal(app.nodes['schedule-form'].hidden, false); assert.equal(app.nodes['schedule-form'].elements.location.value, '<img onerror=alert(1)>'); assert.match(app.nodes['schedule-status'].textContent, /<img onerror=alert\(1\)>/); });
test('agenda recusa horários civis inválidos, intervalo invertido e decisão incompleta', async () => { const app = await openSchedule(); const fields = fillSchedule(app); for (const value of ['2026-02-30T10:00', 'inválido', '2026-10-01T12:00']) { fields.startsAt.value = value; await app.nodes['schedule-form'].emit('submit'); } fields.startsAt.value = '2026-10-01T10:00'; fields.confirm.checked = false; await app.nodes['schedule-form'].emit('submit'); fields.confirm.checked = true; fields.reason.value = 'curta'; await app.nodes['schedule-form'].emit('submit'); assert.equal(app.calls.filter(call => call.method === 'POST').length, 0); });
test('agenda converte horário local para UTC, salva versão e apaga justificativa sem exibir auditoria', async () => { const app = await openSchedule(); const fields = fillSchedule(app); await app.nodes['schedule-form'].emit('submit'); const post = app.calls.find(call => call.url.endsWith('/schedule') && call.method === 'POST'); assert.deepEqual(JSON.parse(post.body), { versao_esperada: 0, inicio: new Date('2026-10-01T10:00').toISOString(), fim: new Date('2026-10-01T11:00').toISOString(), local: 'Sala 2', formato: 'presencial', motivo: 'Agenda aprovada pela coordenação' }); assert.equal(fields.reason.value, ''); assert.equal(fields.confirm.checked, false); assert.doesNotMatch(app.nodes['schedule-status'].textContent, /não exibir|coordenação/); fillSchedule(app); await app.nodes['schedule-form'].emit('submit'); assert.equal(JSON.parse(app.calls.filter(call => call.url.endsWith('/schedule') && call.method === 'POST')[1].body).versao_esperada, 1); });
test('conflito da agenda preserva conteúdo e versão sem consulta automática', async () => { const app = await openSchedule({ scheduleSaveStatus: 409 }); const fields = fillSchedule(app); await app.nodes['schedule-form'].emit('submit'); assert.equal(fields.location.value, 'Sala 2'); assert.equal(fields.reason.value, 'Agenda aprovada pela coordenação'); assert.equal(fields.confirm.checked, true); await app.nodes['schedule-form'].emit('submit'); const attempts = app.calls.filter(call => call.url.endsWith('/schedule') && call.method === 'POST'); assert.deepEqual(attempts.map(call => JSON.parse(call.body).versao_esperada), [0, 0]); assert.equal(app.calls.filter(call => call.url.endsWith('/schedule') && call.method === 'GET').length, 1); });
test('126: conflito de local ou de pessoa na agenda mostra a frase específica e mantém o que foi preenchido', async () => {
  for (const [code, expected] of [['BANCA_AGENDA_LOCAL_OCUPADO', /outra apresentação nesse local e horário/], ['BANCA_AGENDA_CONFLITO', /participante já possui outra apresentação/], ['BANCA_AGENDA_VERSAO_DIVERGENTE', /agenda mudou/]]) {
    const app = await openSchedule({ intercept: (url, options) => url.endsWith('/schedule') && options.method === 'POST' ? response(409, { code, error: 'x' }) : null });
    const fields = fillSchedule(app); await app.nodes['schedule-form'].emit('submit');
    assert.match(app.nodes['board-error'].textContent, expected); assert.match(app.nodes['board-error'].textContent, /foi mantido/);
    assert.equal(fields.location.value, 'Sala 2'); assert.equal(fields.confirm.checked, true);
  }
});
test('trocar de banca limpa todas as confirmações e justificativas', async () => {
  const app = await openSchedule({ rubricState: 'rascunho' });
  const forms = ['release-form', 'rubric-form', 'rubric-publish-form', 'schedule-form', 'prepare-form'].map(id => app.nodes[id].elements);
  for (const fields of forms) { fields.confirm.checked = true; if (fields.reason) fields.reason.value = 'Justificativa da banca anterior'; }
  app.nodes['model-apply-form'].elements.reason.value = 'Justificativa da banca anterior';
  await app.nodes['board-back'].emit('click');
  await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click');
  for (const fields of forms) { assert.equal(fields.confirm.checked, false); assert.equal(fields.reason?.value || '', ''); }
  assert.equal(app.nodes['model-apply-form'].elements.reason.value, '');
});
test('enquanto a banca abre, nada mais abre nem é editável; a agenda digitada depois não é sobrescrita', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const app = setup({ existingBoard: true, intercept: async url => { if (url.endsWith('/evaluation-models')) { await gate; return response(200, { data: [] }); } return null; } });
  await app.ready;
  const open = app.nodes['project-list'].children[0].children.at(-1).children[0];
  const first = open.emit('click'); await settle();
  assert.equal(app.nodes['board-back'].disabled, true); assert.equal(app.nodes['schedule-form'].elements.location.disabled, true);
  await app.nodes['board-back'].emit('click'); await open.emit('click'); await settle();
  assert.equal(app.calls.filter(call => call.url.endsWith('/rubric')).length, 1, 'a segunda abertura espera a primeira terminar');
  release(); await first;
  const fields = fillSchedule(app); assert.equal(fields.location.disabled, false); assert.equal(app.nodes['board-back'].disabled, false); await settle();
  assert.equal(fields.location.value, 'Sala 2'); assert.equal(app.calls.filter(call => call.url.endsWith('/schedule')).length, 1);
});
test('agenda indisponível não presume versão; saída do projeto e sessão limpam campos privados', async () => { const unavailable = await openSchedule({ scheduleStatus: 503 }); assert.equal(unavailable.nodes['schedule-form'].hidden, true); fillSchedule(unavailable); await unavailable.nodes['schedule-form'].emit('submit'); assert.equal(unavailable.calls.filter(call => call.method === 'POST').length, 0); const app = await openSchedule(); let fields = fillSchedule(app); await app.nodes['board-back'].emit('click'); assert.equal(fields.reason.value, ''); assert.equal(app.nodes['schedule-status'].textContent, ''); await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); fields = fillSchedule(app); app.authChange(null); assert.equal(fields.reason.value, ''); assert.equal(fields.location.value, ''); assert.equal(app.nodes['schedule-section'].hidden, true); assert.equal(fields.startsAt.disabled, true); });
test('na moldura: usa o cliente da moldura, sem /api/config nem createClient', async () => { const app = setup(); await app.ready; assert.ok(!app.calls.some(call => call.url === '/api/config')); assert.ok(app.calls.some(call => call.url.startsWith('/api/boards') || call.url.includes('/api/')), 'chamou a API'); assert.ok(app.nodes['project-list'].children.length); });
test('sem o cliente ou sem a moldura mostra erro em frase e não chama a API', async () => { for (const options of [{ semCliente: true }, { semMetis: true }]) { const app = setup(options); await app.ready; assert.match(app.nodes['board-error'].textContent, /Não foi possível iniciar a página/); assert.equal(app.calls.length, 0); } });
test('com semAcesso a página não chama a API', async () => { const app = setup({ semAcesso: true }); await app.ready; assert.equal(app.calls.length, 0); assert.equal(app.nodes['board-error'].textContent, ''); });
test('documento está na moldura METIS, sem tema antigo, topo próprio nem SGTCA visível', () => { assert.match(html, /<metis-shell atual="bancas" trilha="Coordenação \/ Bancas">/); assert.doesNotMatch(html, /board-admin\.css|Voltar ao início|SGTCA/); assert.match(html, /<span class="label">Motivo/); });

// ---------- F2-F: abas, Agenda e Resultados ----------
const boardItem = (n, extra = {}) => ({ id_banca: `2222222${n}-2222-4222-8222-222222222222`, id_projeto: `1111111${n}-1111-4111-8111-111111111111`, tema: '<img onerror=alert(1)>', aluno: 'Aluna <b>Fictícia</b>', estado_projeto: 'enviado_banca', estado_banca: 'enviada',
  membros: [{ posicao: 'orientador', nome: 'Orientadora Fictícia', avaliacao: 'confirmada', ausencia: null }, { posicao: 'especialista', nome: 'Especialista Fictício', avaliacao: 'confirmada', ausencia: null }, { posicao: 'terceiro', nome: 'Terceira Fictícia', avaliacao: 'impedido', ausencia: 'impedido' }],
  agenda: { versao: 1, inicio: '2026-12-07T13:00:00Z', fim: '2026-12-07T14:00:00Z', local: 'Sala 12', formato: 'presencial' },
  acesso: { leitura_liberada: true, avaliacao_liberada: true, suspensa: false, encerrada_em: null }, rubrica: { publicada: true, versao: 1 },
  resultado: { modelo_definido: true, completo: true, nota_final: 8.25, nota_maxima: 10, casas_decimais: 1, erro_calculo: null, confirmadas: 2, ausencias: 1, liberado_aluno: false, situacao: null }, conclusao: null, ...extra });
const textOf = node => [node.textContent, ...node.children.map(textOf)].join(' ');

test('aba Agenda é a inicial: lista "Próximas" desde hoje, só texto, estado em frase e "Abrir" leva à composição', async () => {
  const app = setup({ tab: null, coordination: () => ({ itens: [boardItem(1), boardItem(2, { estado_banca: 'preparada', resultado: null, agenda: { versao: 0, inicio: null, fim: null, local: null, formato: null } })], mais: true, proximo: { quando: '2026-12-07T13:00:00Z', id: boardItem(1).id_banca } }) });
  await app.ready;
  const call = app.calls.find(c => c.url.startsWith('/api/board/coordination?'));
  const url = new URL(call.url, 'http://x'); assert.equal(url.searchParams.get('filtro'), 'agendadas'); assert.ok(url.searchParams.get('desde')); assert.equal(url.searchParams.get('limit'), '50');
  assert.ok(!app.calls.some(c => c.url.startsWith('/api/board/projects?')), 'a lista de trabalhos só carrega na aba Composição');
  const rows = app.nodes['agenda-body'].children; assert.equal(rows.length, 2);
  const text = textOf(rows[0]); assert.match(text, /<img onerror=alert\(1\)>/); assert.match(text, /Aluna <b>Fictícia<\/b>/); assert.match(text, /Terceira Fictícia/); assert.match(text, /impedido/); assert.match(text, /Notas completas/);
  assert.match(textOf(rows[1]), /Sem data/); assert.match(textOf(rows[1]), /Aguardando a versão/); assert.equal(rows[1].children.at(-1).children[0].textContent, 'Marcar data');
  assert.equal(app.nodes['agenda-more'].hidden, false);
  await app.nodes['agenda-more'].emit('click');
  const next = new URL(app.calls.filter(c => c.url.startsWith('/api/board/coordination?')).at(-1).url, 'http://x');
  assert.equal(next.searchParams.get('apos_id'), boardItem(1).id_banca); assert.equal(next.searchParams.get('apos_quando'), '2026-12-07T13:00:00Z');
  assert.equal(app.nodes['agenda-body'].children.length, 2, 'repetidos não duplicam');
  await rows[0].children.at(-1).children[0].emit('click'); await settle();
  assert.equal(app.nodes['composition-panel'].hidden, false); assert.equal(app.nodes['agenda-panel'].hidden, true);
  assert.deepEqual(app.pushes.at(-1).slice(2), ['/board-admin?aba=composicao']);
  assert.equal(app.nodes['board-workspace'].hidden, false); assert.equal(app.nodes['selected-title'].textContent, '<img onerror=alert(1)>');
  assert.ok(app.calls.some(c => c.url === `/api/board/${boardItem(1).id_banca}/schedule`));
});

test('aba Resultados: notas entregues, nota final formatada, liberação e link para o resultado; resposta incompleta vira erro em frase', async () => {
  const items = [boardItem(1, { resultado: { ...boardItem(1).resultado, liberado_aluno: true }, conclusao: { aprovacao_registrada_em: '2026-12-08T10:00:00Z', versao_final_confirmada_em: null } }), boardItem(2, { resultado: { ...boardItem(2).resultado, nota_final: null, completo: false, confirmadas: 1 } })];
  const app = setup({ tab: 'resultados', coordination: filter => (filter === 'enviadas' ? { itens: items, mais: false, proximo: null } : { itens: [], mais: false, proximo: null }) });
  await app.ready;
  assert.match(app.calls.find(c => c.url.startsWith('/api/board/coordination?')).url, /filtro=enviadas/);
  const [first, second] = app.nodes['results-body'].children;
  assert.match(textOf(first), /2 de 2/); assert.match(textOf(first), /1 ausência/); assert.match(textOf(first), /8,3|8,2/); assert.match(textOf(first), /Nota liberada/); assert.match(textOf(first), /Aprovado, em ajustes/);
  assert.equal(first.children.at(-1).children[0].href, `/board-result?banca=${items[0].id_banca}`);
  assert.match(textOf(second), /Aguardando notas/); assert.match(textOf(second), /Não liberada/);
  const broken = setup({ tab: 'resultados', coordination: () => ({ itens: [{ id_banca: 'x' }], mais: false }) }); await broken.ready;
  assert.match(broken.nodes['board-error'].textContent, /incompleta/); assert.equal(broken.nodes['results-body'].children.length, 0);
});

test('Agenda: 403 limpa e bloqueia; troca de sessão apaga as listas', async () => {
  const denied = setup({ tab: null, coordinationStatus: 403 }); await denied.ready;
  assert.match(denied.nodes['board-error'].textContent, /não possui acesso/); assert.equal(denied.nodes['agenda-body'].children.length, 0); assert.equal(denied.nodes['agenda-refresh'].disabled, true);
  const app = setup({ tab: null, coordination: () => ({ itens: [boardItem(1)], mais: false, proximo: null }) }); await app.ready;
  assert.equal(app.nodes['agenda-body'].children.length, 1);
  app.state.session = { access_token: 'b', user: { id: 'user-b' } }; app.authChange(app.state.session); await settle();
  assert.equal(app.nodes['agenda-body'].children.length, 0); assert.match(app.nodes['board-error'].textContent, /Entre novamente/);
});

test('documento: abas como links (Agenda, Composição, Modelos, Resultados), seletores no lugar das listas e script do seletor antes do da página', () => {
  assert.match(html, /<nav class="tabs[^"]*" id="board-tabs" aria-label="Bancas">/);
  for (const href of ['/board-admin?aba=agenda', '/board-admin?aba=composicao', '/evaluation-models', '/board-admin?aba=resultados']) assert.ok(html.includes(`href="${href}"`), href);
  assert.match(html, /id="specialist-picker"[\s\S]*name="specialist"/); assert.match(html, /id="third-picker"[\s\S]*name="third"/);
  assert.doesNotMatch(html, /<select[^>]*name="(specialist|third)"/);
  assert.ok(html.indexOf('/assets/metis-picker.js') < html.indexOf('/assets/board-admin.js'));
});

test('trabalho fora de produção mostra aviso, desativa preparar e não esconde o projeto; em produção não há aviso', async () => {
  const row = { id_projeto: projectId, tema: 'Tema', estado_projeto: 'inscrito', aluno_nome: 'Aluno', orientador_nome: 'Docente', id_banca: null, estado_banca: null };
  const app = setup({ projects: [row] }); await app.ready;
  await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); await settle();
  assert.equal(app.nodes['composition-production-notice'].hidden, false);
  assert.equal(app.nodes['prepare-blocked-reason'].hidden, false);
  assert.equal(app.nodes['composition-section'].hidden, false, 'projeto continua visível');
  assert.match(app.nodes['selected-meta'].textContent, /Inscrito/);
  const fields = app.nodes['prepare-form'].elements; fields.specialist.value = specialistId; fields.third.value = thirdId; fields.confirm.checked = true;
  await app.nodes['prepare-form'].emit('submit');
  assert.ok(!app.calls.some(call => call.url.endsWith('/prepare')), 'não chama o servidor');
  assert.match(app.nodes['board-error'].textContent, /ainda não está em produção/);
  const ok = setup({ projects: [{ ...row, estado_projeto: 'em_producao' }] }); await ok.ready;
  await ok.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); await settle();
  assert.equal(ok.nodes['composition-production-notice'].hidden, true);
  assert.equal(ok.nodes['prepare-blocked-reason'].hidden, true);
});

test('cada código de conflito da banca mostra frase específica; código desconhecido cai na frase genérica', async () => {
  const cases = { BANCA_ESTADO_INVALIDO: /ainda não está em produção/, BANCA_MEMBRO_INATIVO: /conta inativa/, BANCA_MEMBROS_REPETIDOS: /mais de uma vez/, BANCA_JA_PREPARADA: /já tem banca preparada/, BANCA_VERSAO_INVALIDA: /versão final ainda não foi enviada/, BANCA_MEMBRO_NAO_HABILITADO: /não está habilitada/, BANCA_COMPOSICAO_INVALIDA: /composição da banca/, BANCA_ESTADO_ALTERADO: /mudou enquanto/ };
  for (const [code, pattern] of [...Object.entries(cases), ['OUTRO_CODIGO', /A banca mudou ou a ação não atende/]]) {
    const app = setup({ intercept: async url => url.endsWith('/prepare') ? response(409, { error: 'x', code }) : null }); await app.ready;
    await app.nodes['project-list'].children[0].children.at(-1).children[0].emit('click'); await settle();
    const fields = app.nodes['prepare-form'].elements; fields.specialist.value = specialistId; fields.third.value = thirdId; fields.confirm.checked = true;
    await app.nodes['prepare-form'].emit('submit'); await settle();
    assert.match(app.nodes['board-error'].textContent, pattern, code);
  }
});

test('HTML da composição tem aviso com link para a campanha e sem script inline', () => {
  assert.match(html, /id="composition-production-notice"[^>]*hidden/);
  assert.ok(html.includes('href="/campaign-admin"'));
  assert.match(html, /id="prepare-blocked-reason"[^>]*hidden/);
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html));
});
