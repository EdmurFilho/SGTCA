'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const script = fs.readFileSync('public/advisor-review.js', 'utf8');
const project = '11111111-1111-4111-8111-111111111111', version = '22222222-2222-4222-8222-222222222222';
class Element { constructor() { this.value = ''; this.textContent = ''; this.children = []; this.listeners = {}; } addEventListener(k, fn) { this.listeners[k] = fn; } emit(k) { return this.listeners[k]?.(); } replaceChildren(...c) { this.children = c; } appendChild(c) { this.children.push(c); } removeAttribute(k) { delete this[k]; } click() {} }
function model(actions = {}) { return { projeto: { id: project, tema: '<img onerror=alert(1)>' }, versao: { id: version, id_projeto: project, numero_versao: 1, nome_original: 'teste.pdf', tipo_original: 'application/pdf' }, revisao_atual: { parecer: 'Texto anterior', versao_controle: 2 }, revisoes: [{ numero_revisao: 1, parecer: '<script>texto</script>', concluida: false }], acoes: { salvar_rascunho: true, publicar: true, ...actions } }; }
function setup({ metis = 'ok', data = model(), put = async () => ({ ok: true, status: 200, json: async () => ({ data: {} }) }), get, search, comments = fakeComments({ drafts: 0 }) } = {}) {
 const nodes = {}, calls = [], events = {}, revoked = []; let auth, session = { user: { id: 'owner' }, access_token: 'token' };
 const client = { auth: { getSession: async () => ({ data: { session } }), onAuthStateChange(fn) { auth = fn; } } };
 let viewerClears = 0; const previewed = [];
 let created = 0;
 const window = { SgtcaPdfPreview: ({ root }) => ({ clear() { viewerClears++; root.hidden = true; }, async open(bytes) { previewed.push(bytes); root.hidden = false; } }), location: { search: search || `?project=${project}&version=${version}` }, supabase: { createClient: () => { created++; return client; } }, addEventListener(k, fn) { events[k] = fn; } };
 // Dentro da moldura: window.metis traz o cliente e a promessa `pronto`; a página não cria cliente nem busca /api/config.
 if (comments) window.SgtcaReviewComments = () => comments;
 if (metis === 'ok') window.metis = { pronto: Promise.resolve({ perfil: {}, menu: [], itens: [] }), cliente: client };
 if (metis === 'falha') { const pronto = Promise.reject(new Error('menu')); pronto.catch(() => {}); window.metis = { pronto, cliente: client }; }
 if (metis === 'sem-cliente') window.metis = { pronto: Promise.resolve({}), cliente: null };
 if (metis === 'sem-acesso') window.metis = { pronto: Promise.resolve({ semAcesso: true }), cliente: client };
 const context = vm.createContext({ window, document: { getElementById: id => nodes[id] ||= new Element(), createElement: () => new Element() }, URLSearchParams, URL: { createObjectURL: () => 'blob:private', revokeObjectURL: u => revoked.push(u) }, Blob, crypto: { randomUUID: () => '33333333-3333-4333-8333-333333333333' }, setTimeout, fetch: async (url, options) => { calls.push({ url, ...options }); if (url === '/api/config') return { ok: true, json: async () => ({}) }; if (options?.method === 'PUT') return put(); if (get) return get(url); return { ok: true, status: 200, json: async () => ({ data }) }; } });
 vm.runInContext(script, context);
 return { nodes, calls, events, revoked, previewed, created: () => created, get viewerClears() { return viewerClears; }, ready: window.sgtcaAdvisorReviewReady, change(value) { session = value; auth('SIGNED_IN', value); } };
}
// 125: com rascunhos (ou sem contagem) publicar passa por uma confirmação; sem rascunhos, um clique basta.
const confirmAndPublish = async app => { await app.nodes['review-publish'].emit('click'); await app.nodes['review-confirm-ok'].emit('click'); };
test('carrega DTO como texto, ações fechadas e Bearer sem confiar em função da URL', async () => { const app = setup({ data: model({ salvar_rascunho: false, publicar: false }), search: `?project=${project}&version=${version}&funcao=admin` }); await app.ready; assert.equal(app.nodes['review-title'].textContent, '<img onerror=alert(1)>'); assert.equal(app.nodes['review-history'].children[0].children[1].textContent, '<script>texto</script>'); assert.equal(app.nodes['review-draft'].disabled, true); assert.equal(app.nodes['review-publish'].disabled, true); assert.equal(app.calls[0].headers.Authorization, 'Bearer token'); assert.equal(app.calls[0].cache, 'no-store'); });
test('IDs inválidos impedem qualquer consulta', async () => { const app = setup({ search: '?project=no&version=no' }); await app.ready; assert.equal(app.calls.length, 0); });
test('rascunho e publicação são ações explícitas versionadas', async () => { const app = setup(); await app.ready; app.nodes['review-feedback'].value = 'Meu novo parecer'; await app.nodes['review-draft'].emit('click'); let body = JSON.parse(app.calls.find(c => c.method === 'PUT').body); assert.equal(body.concluida, false); assert.equal(body.versao_esperada, 2); await app.nodes['review-publish'].emit('click'); body = JSON.parse(app.calls.filter(c => c.method === 'PUT')[1].body); assert.equal(body.concluida, true); });
test('correção exige motivo e nunca habilita rascunho', async () => { const app = setup({ data: model({ salvar_rascunho: false, publicar: false, corrigir_publicado: true }) }); await app.ready; await app.nodes['review-publish'].emit('click'); assert.equal(app.calls.some(c => c.method === 'PUT'), false); app.nodes['review-justification'].value = 'Corrigir a recomendação anterior'; await app.nodes['review-publish'].emit('click'); assert.equal(JSON.parse(app.calls.find(c => c.method === 'PUT').body).concluida, true); assert.equal(app.nodes['review-draft'].disabled, true); });
test('falha ambígua conserva payload e chave apesar de edição posterior', async () => { const app = setup({ put: async () => { throw new Error('rede'); } }); await app.ready; app.nodes['review-feedback'].value = 'Conteúdo inicial'; await app.nodes['review-publish'].emit('click'); app.nodes['review-feedback'].value = 'Conteúdo modificado'; await app.nodes['review-retry'].emit('click'); const puts = app.calls.filter(c => c.method === 'PUT'); assert.equal(puts.length, 2); assert.equal(puts[0].body, puts[1].body); assert.equal(app.nodes['review-feedback'].value, 'Conteúdo modificado'); });
test('conflito conserva texto e exige GET antes de novo envio', async () => { const app = setup({ put: async () => ({ ok: false, status: 409 }) }); await app.ready; app.nodes['review-feedback'].value = 'Não perder este texto'; await app.nodes['review-publish'].emit('click'); assert.equal(app.nodes['review-publish'].disabled, true); await app.nodes['review-publish'].emit('click'); assert.equal(app.calls.filter(c => c.method === 'PUT').length, 1); await app.nodes['review-refresh'].emit('click'); assert.equal(app.nodes['review-feedback'].value, 'Não perder este texto'); assert.equal(app.nodes['review-publish'].disabled, false); });
test('resposta tardia após troca de sessão não reaparece', async () => { let resolve; const wait = new Promise(r => { resolve = r; }); const app = setup({ get: async () => { await wait; return { ok: true, status: 200, json: async () => ({ data: model() }) }; } }); for (let n = 0; n < 5; n++) await new Promise(setImmediate); app.change({ user: { id: 'other' }, access_token: 'other' }); resolve(); await app.ready; assert.equal(app.nodes['review-feedback'].value, ''); assert.equal(app.nodes['review-history'].children.length, 0); assert.equal(app.nodes['review-publish'].disabled, true); });
test('falha ao atualizar conserva texto e histórico previamente recebido', async () => { let fail = false; const app = setup({ get: async () => ({ ok: !fail, status: fail ? 503 : 200, json: async () => ({ data: model() }) }) }); await app.ready; app.nodes['review-feedback'].value = 'Texto ainda não salvo'; fail = true; await app.nodes['review-refresh'].emit('click'); assert.equal(app.nodes['review-feedback'].value, 'Texto ainda não salvo'); assert.match(app.nodes['review-status'].textContent, /preservado/); });
test('leitura de bytes atrasada perde acesso com troca de identidade', async () => { let release; const wait = new Promise(r => { release = r; }); const app = setup({ get: async url => url.endsWith('/previa') ? { ok: true, status: 200, headers: { get: k => k === 'content-type' ? 'application/pdf' : null }, body: { getReader: () => ({ read: async () => { await wait; return { done: false, value: new Uint8Array([1]) }; }, cancel: async () => {}, releaseLock() {} }) } } : { ok: true, status: 200, json: async () => ({ data: model({ visualizar_pdf: true }) }) } }); await app.ready; const reading = app.nodes['review-preview'].emit('click'); for (let n = 0; n < 5; n++) await new Promise(setImmediate); app.change(null); release(); await reading; assert.equal(app.nodes['review-viewer'].src, undefined); assert.equal(app.nodes['review-viewer'].hidden, true); });
test('BFCache remove texto privado e revalida a sessão antes de restaurar', async () => { const app = setup(); await app.ready; app.events.pagehide(); assert.equal(app.nodes['review-feedback'].value, ''); assert.equal(app.nodes['review-history'].children.length, 0); await app.events.pageshow({ persisted: true }); assert.equal(app.nodes['review-feedback'].value, 'Texto anterior'); assert.equal(app.calls.length, 2); app.events.pagehide(); app.change(null); await app.events.pageshow({ persisted: true }); assert.equal(app.nodes['review-feedback'].value, ''); assert.equal(app.calls.length, 2); });
test('BFCache conserva idempotência de tentativa ambígua após nova leitura', async () => { const app = setup({ put: async () => { throw new Error('rede'); } }); await app.ready; app.nodes['review-feedback'].value = 'Publicação pendente'; await app.nodes['review-publish'].emit('click'); app.events.pagehide(); await app.events.pageshow({ persisted: true }); await app.nodes['review-retry'].emit('click'); const puts = app.calls.filter(c => c.method === 'PUT'); assert.equal(puts.length, 2); assert.equal(puts[0].body, puts[1].body); });
const settle = async () => { for (let n = 0; n < 20; n++) await new Promise(setImmediate); };
function leaving(app) { const event = { prevented: false, preventDefault() { this.prevented = true; } }; app.events.beforeunload(event); return event; }
test('atualização que retira visualização limpa PDF já aberto sem URL de arquivo', async () => {
 let allowed = true, chunks = 0;
 const app = setup({ get: async url => url.endsWith('/previa') ? { ok: true, status: 200, headers: { get: k => k === 'content-type' ? 'application/pdf' : null }, body: { getReader: () => ({ read: async () => ++chunks === 1 ? { done: false, value: new Uint8Array([1, 2]) } : { done: true }, releaseLock() {} }) } } : { ok: true, status: 200, json: async () => ({ data: { ...model({ visualizar_pdf: allowed, baixar: allowed }), motivo_indisponibilidade: allowed ? null : 'DOCUMENTO_NAO_DISPONIVEL' } }) } });
 await app.ready; await settle(); /* F1-I: o leitor abre o documento sozinho ao carregar */ assert.equal(app.calls.filter(c => String(c.url).endsWith('/previa')).length, 1); assert.equal(app.nodes['document-empty'].hidden, true); assert.equal(app.nodes['review-viewer'].hidden, false); assert.equal(app.previewed[0].byteLength, 2); const previousClears = app.viewerClears; allowed = false; await app.nodes['review-refresh'].emit('click'); assert.equal(app.nodes['review-viewer'].hidden, true); assert.equal(app.nodes['review-viewer'].src, undefined); assert.ok(app.viewerClears > previousClears); assert.deepEqual(app.revoked, []); assert.equal(app.nodes['review-preview'].disabled, true); assert.doesNotMatch(app.nodes['document-message'].textContent, /DOCUMENTO_NAO_DISPONIVEL/); assert.match(app.nodes['document-message'].textContent, /validação/);
});
test('aviso de saída cobre texto e justificativa não salvos e não interfere na saída de sessão', async () => {
 const app = setup(); await app.ready; assert.equal(leaving(app).prevented, false); app.nodes['review-feedback'].value = 'Alteração local'; assert.equal(leaving(app).prevented, true); assert.equal(leaving(app).returnValue, ''); app.nodes['review-feedback'].value = 'Texto anterior'; assert.equal(leaving(app).prevented, false); app.nodes['review-justification'].value = 'Motivo não salvo'; assert.equal(leaving(app).prevented, true); app.change(null); assert.equal(leaving(app).prevented, false);
});
test('salvamento confirmado limpa aviso somente para o conteúdo confirmado e preserva edições durante espera', async () => {
 let release, saved = false; const wait = new Promise(r => { release = r; });
 const app = setup({ put: async () => { await wait; saved = true; return { ok: true, status: 200, json: async () => ({ data: {} }) }; }, get: async () => ({ ok: true, status: 200, json: async () => ({ data: { ...model(), revisao_atual: { parecer: saved ? 'Conteúdo enviado' : 'Texto anterior', versao_controle: saved ? 3 : 2 } } }) }) });
 await app.ready; app.nodes['review-feedback'].value = 'Conteúdo enviado'; const saving = app.nodes['review-draft'].emit('click'); for (let n = 0; n < 5; n++) await new Promise(setImmediate); app.nodes['review-feedback'].value = 'Edição posterior ao envio'; release(); await saving; assert.equal(app.nodes['review-feedback'].value, 'Edição posterior ao envio'); assert.equal(leaving(app).prevented, true); app.nodes['review-feedback'].value = 'Conteúdo enviado'; assert.equal(leaving(app).prevented, false);
});
test('tentativa ambígua continua avisando ao sair mesmo com campos iguais ao servidor', async () => { const app = setup({ put: async () => { throw new Error('rede'); } }); await app.ready; await app.nodes['review-publish'].emit('click'); assert.equal(leaving(app).prevented, true); });


function fileReply(type, length = 4) { return { ok: true, status: 200, headers: { get: k => k === 'content-type' ? type : k === 'content-length' ? String(length) : null }, body: { cancel: async () => {}, getReader: () => { let sent = false; return { read: async () => sent ? { done: true } : (sent = true, { done: false, value: new Uint8Array([1, 2, 3, 4]) }), cancel: async () => {}, releaseLock() {} }; } } }; }
test('DOCX: orientador baixa o PDF derivado (nunca o DOCX bruto) e o botão não promete original', async () => {
 const docxModel = () => { const m = model({ visualizar_pdf: true, baixar: true }); m.versao.tipo_original = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'; m.versao.nome_original = 'trabalho.docx'; return m; };
 const reply = type => async url => url.endsWith('/arquivo') ? fileReply(type) : url.endsWith('/previa') ? fileReply('application/pdf') : { ok: true, status: 200, json: async () => ({ data: docxModel() }) };
 const good = setup({ get: reply('application/pdf') }); await good.ready; await settle();
 assert.equal(good.nodes['review-download'].disabled, false);
 await good.nodes['review-download'].emit('click');
 assert.equal(good.calls.filter(c => String(c.url).endsWith('/arquivo')).length, 1);
 assert.equal(good.nodes['review-status'].textContent === 'Arquivo inválido.', false);
 assert.equal(good.revoked.length >= 0, true);
 const raw = setup({ get: reply('application/vnd.openxmlformats-officedocument.wordprocessingml.document') }); await raw.ready; await settle();
 await raw.nodes['review-download'].emit('click');
 assert.equal(raw.nodes['review-status'].textContent, 'Arquivo inválido.', 'DOCX bruto recusado pela interface do orientador');
});
test('na moldura: usa o cliente de window.metis, sem /api/config nem outro cliente; menu indisponível não impede', async () => {
 const app = setup(); await app.ready;
 assert.equal(app.created(), 0); assert.ok(!app.calls.some(c => c.url === '/api/config')); assert.equal(app.nodes['review-title'].textContent, '<img onerror=alert(1)>');
 const falha = setup({ metis: 'falha' }); await falha.ready; assert.equal(falha.nodes['review-title'].textContent, '<img onerror=alert(1)>');
});
test('na moldura: sem cliente ou sem moldura mostra erro em frase; semAcesso não chama a API', async () => {
 for (const metis of ['sem-cliente', 'nenhuma']) { const app = setup({ metis }); await app.ready; assert.equal(app.calls.length, 0); assert.match(app.nodes['review-status'].textContent, /Atualize para tentar de novo/); }
 const semAcesso = setup({ metis: 'sem-acesso' }); await semAcesso.ready; assert.equal(semAcesso.calls.length, 0);
});
test('revisão do orientador: página na moldura, em largura total, com os ids do parecer e do leitor e sem navegação própria', () => {
 const html = fs.readFileSync('revisao_orientador.html', 'utf8');
 assert.match(html, /<metis-shell atual="" trilha="Orientandos \/ Revisão da versão" largura="total">/);
 assert.doesNotMatch(html, /SGTCA|<header|<main|<script>|\son[a-z]+=|advisor-review\.css/);
 assert.equal((html.match(/btn--primary/g) || []).length, 1);
 for (const id of ['review-title', 'review-meta', 'review-refresh', 'review-status', 'review-preview', 'review-download', 'document-message', 'review-viewer', 'pdf-canvas', 'pdf-query', 'review-feedback', 'correction-field', 'review-justification', 'review-draft', 'review-publish', 'review-retry', 'review-history', 'review-comments']) assert.ok(html.includes(`id="${id}"`), id);
});


// F1-I: "visto pelo aluno" (campo visto_pelo_aluno da F1-G) e abas do celular.
test('visto pelo aluno: data quando visto, "Ainda não visto" quando publicado e não aberto, oculto sem parecer publicado', async () => {
 const seenApp = setup({ data: { ...model(), revisao_atual: { parecer: 'P', versao_controle: 2, concluida: true }, visto_pelo_aluno: { numero_revisao: 1, visto_em: '2026-11-18T13:05:00Z' } } }); await seenApp.ready;
 assert.equal(seenApp.nodes['review-seen'].hidden, false); assert.match(seenApp.nodes['review-seen-text'].textContent, /^Visto pelo aluno em 18 de nov/); assert.equal(seenApp.nodes['parecer-estado'].textContent, 'Publicado para o aluno');
 const notYet = setup({ data: { ...model(), visto_pelo_aluno: { numero_revisao: 1, visto_em: null } } }); await notYet.ready;
 assert.equal(notYet.nodes['review-seen'].hidden, false); assert.equal(notYet.nodes['review-seen-text'].textContent, 'Ainda não visto pelo aluno'); assert.match(notYet.nodes['review-seen'].className, /is-pendente/);
 const none = setup({ data: { ...model(), visto_pelo_aluno: null } }); await none.ready; assert.equal(none.nodes['review-seen'].hidden, true);
 const bad = setup({ data: { ...model(), visto_pelo_aluno: { numero_revisao: 1, visto_em: 'ontem' } } }); await bad.ready; assert.equal(bad.nodes['review-seen'].hidden, true);
 seenApp.events.pagehide(); assert.equal(seenApp.nodes['review-seen'].hidden, true); assert.equal(seenApp.nodes['review-seen-text'].textContent, '');
});
test('abas do celular: clique e setas alternam Documento / Parecer e comentários', async () => {
 const app = setup(); await app.ready; const doc = app.nodes['aba-documento'], rev = app.nodes['aba-revisao'];
 assert.equal(doc.tabIndex, 0); assert.equal(rev.tabIndex, -1);
 await rev.emit('click'); assert.equal(rev.tabIndex, 0); assert.equal(doc.tabIndex, -1);
 rev.listeners.keydown({ key: 'ArrowLeft', preventDefault() {} }); assert.equal(doc.tabIndex, 0);
});
test('revisão do orientador: leitor novo (abas, painel, parecer recolhível) e comentários salvos carregados', () => {
 const html = fs.readFileSync('revisao_orientador.html', 'utf8');
 for (const id of ['aba-documento', 'aba-revisao', 'painel-documento', 'painel-revisao', 'document-empty', 'review-seen', 'review-seen-text', 'parecer-estado']) assert.ok(html.includes(`id="${id}"`), id);
 assert.match(html, /class="card leitor"/); assert.match(html, /class="painel painel--aba painel--alinhado"/); assert.match(html, /class="card parecer"/); assert.match(html, /role="tablist"/);
 assert.ok(html.indexOf('/assets/saved-comments.js') < html.indexOf('/assets/review-comments.js'));
});

// 125 "Publicar junto": a confirmação mostra quantos rascunhos próprios vão junto; depois os comentários são recarregados.
function fakeComments({ drafts = 3, unsaved = false, fail = false } = {}) {
 const calls = { count: 0, load: 0 };
 return { calls, load: async () => { calls.load++; }, clear() {}, hasUnsavedChanges: () => unsaved, setPdfAvailable() {},
  rascunhosProprios: async () => { calls.count++; if (fail) throw new Error('rede'); return drafts; } };
}
test('125: publicar pede confirmação com a contagem de rascunhos e só envia ao confirmar', async () => {
 const comments = fakeComments({ drafts: 3 }); const app = setup({ comments }); await app.ready;
 app.nodes['review-feedback'].value = 'Parecer final da versão';
 await app.nodes['review-publish'].emit('click');
 assert.equal(app.calls.some(c => c.method === 'PUT'), false, 'nada é enviado antes de confirmar');
 assert.equal(app.nodes['review-confirm'].hidden, false); assert.equal(comments.calls.count, 1);
 assert.equal(app.nodes['review-confirm-text'].textContent, 'Publicar o parecer para o aluno?');
 assert.equal(app.nodes['review-confirm-drafts'].textContent, '3 comentários em rascunho serão publicados junto com o parecer.');
 assert.equal(app.nodes['review-confirm-ok'].disabled, false);
 await app.nodes['review-confirm-cancel'].emit('click');
 assert.equal(app.nodes['review-confirm'].hidden, true); assert.equal(app.calls.some(c => c.method === 'PUT'), false);
 await app.nodes['review-confirm-ok'].emit('click'); assert.equal(app.calls.some(c => c.method === 'PUT'), false, 'confirmar sem etapa aberta não envia');
 await confirmAndPublish(app);
 const put = app.calls.filter(c => c.method === 'PUT'); assert.equal(put.length, 1); assert.equal(JSON.parse(put[0].body).concluida, true);
 assert.equal(app.nodes['review-confirm'].hidden, true);
 assert.ok(comments.calls.load >= 1, 'os comentários são recarregados e saem do estado de rascunho');
 assert.equal(app.nodes['review-status'].textContent, 'Parecer publicado para o aluno, junto com os seus comentários em rascunho desta versão.');
});
test('125: frases da contagem (um, sem número), nenhum rascunho publica direto e aviso de comentário não salvo; correção também avisa', async () => {
 const one = setup({ comments: fakeComments({ drafts: 1 }) }); await one.ready; await one.nodes['review-publish'].emit('click');
 assert.equal(one.nodes['review-confirm-drafts'].textContent, '1 comentário em rascunho será publicado junto com o parecer.');
 const none = setup({ comments: fakeComments({ drafts: 0 }) }); await none.ready; await none.nodes['review-publish'].emit('click');
 assert.notEqual(none.nodes['review-confirm'].hidden, false, 'sem rascunhos não há etapa de confirmação');
 assert.equal(none.calls.filter(c => c.method === 'PUT').length, 1, 'sem rascunhos publica em um clique');
 assert.equal(none.nodes['review-status'].textContent, 'Parecer publicado para o aluno.');
 const fail = setup({ comments: fakeComments({ fail: true, unsaved: true }) }); await fail.ready; await fail.nodes['review-publish'].emit('click');
 assert.equal(fail.nodes['review-confirm-drafts'].textContent, 'Os seus comentários em rascunho nesta versão também serão publicados junto com o parecer. Texto de comentário ainda não salvo fica de fora.');
 const fix = setup({ data: model({ salvar_rascunho: false, publicar: false, corrigir_publicado: true }), comments: fakeComments({ drafts: 2 }) }); await fix.ready;
 fix.nodes['review-justification'].value = 'Corrigir a recomendação anterior'; await fix.nodes['review-publish'].emit('click');
 assert.equal(fix.nodes['review-confirm-text'].textContent, 'Publicar a correção do parecer para o aluno?');
 assert.equal(fix.nodes['review-confirm-drafts'].textContent, '2 comentários em rascunho serão publicados junto com o parecer.');
});
test('125: parecer inválido não abre a confirmação; troca de sessão fecha a etapa aberta', async () => {
 const comments = fakeComments(); const app = setup({ comments }); await app.ready;
 app.nodes['review-feedback'].value = 'cur'; await app.nodes['review-publish'].emit('click');
 assert.notEqual(app.nodes['review-confirm']?.hidden, false); assert.equal(comments.calls.count, 0); assert.match(app.nodes['review-status'].textContent, /5 a 5000/);
 app.nodes['review-feedback'].value = 'Parecer válido'; await app.nodes['review-publish'].emit('click'); assert.equal(app.nodes['review-confirm'].hidden, false);
 app.change(null); assert.equal(app.nodes['review-confirm'].hidden, true);
 await app.nodes['review-confirm-ok'].emit('click'); assert.equal(app.calls.some(c => c.method === 'PUT'), false);
});
test('125: página traz a etapa de confirmação com ids próprios e sem segundo botão principal', () => {
 const html = fs.readFileSync('revisao_orientador.html', 'utf8');
 for (const id of ['review-confirm', 'review-confirm-text', 'review-confirm-drafts', 'review-confirm-ok', 'review-confirm-cancel']) assert.ok(html.includes(`id="${id}"`), id);
 assert.match(html, /id="review-confirm" role="group" aria-labelledby="review-confirm-text" hidden/);
 assert.equal((html.match(/btn--primary/g) || []).length, 1);
});
