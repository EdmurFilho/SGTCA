'use strict';
// F2-G (088): serviço e rotas do comunicado da coordenação e do lembrete a quem não se inscreveu.
// A autorização real está nas funções SQL (database/tests/coordination-notices-local.cjs: coordenação com
// campanhas.gerenciar no alcance; aluno, orientador, secretaria, coordenação de outra campanha e sem ator negados;
// idempotência, concorrência, limites por conta, auditoria e LGPD). Aqui: identidade só do token, entrada validada
// antes do banco, formato conferido, erros em frase sem detalhe do banco, chave de envio obrigatória e limite por conta.
const test = require('node:test'); const assert = require('node:assert/strict'); const { randomUUID } = require('node:crypto');
const { createCoordinationNoticesService } = require('../src/services/coordination-notices-service');
const { coordinationNoticesRouter } = require('../src/routes/coordination-notices');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { HttpError } = require('../src/errors');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');

const userId = randomUUID(), noticeId = randomUUID(), campaignId = randomUUID(), turmaId = randomUUID(), key = randomUUID();
const input = { userId, requestId: 'synthetic-f2g' };
const when = '2026-11-18T10:00:00+00:00', until = '2026-11-26T03:00:00+00:00';
const row = (over = {}) => ({ id: noticeId, texto: 'Reunião de orientadores na sexta.', publico: 'orientadores', recorte: 'geral', campanha: null, turma: null,
    exibir_ate: until, criado_em: when, escrito_por_voce: true, situacao: 'em_exibicao', encerrado_em: null, motivo_encerramento: null, ...over });
function fixture(value, error) {
    const calls = [];
    const gateway = { async withActor(actor, op) { calls.push(actor); return op({ async query(sql, params) {
        calls.push({ sql, params }); if (error) throw error; return { rows: [{ modelo: typeof value === 'function' ? value(sql, params) : value }] }; } }); } };
    return { calls, service: createCoordinationNoticesService({ gateway }) };
}
const sqlError = marker => Object.assign(new Error(marker), { code: 'P0001' });
const publishBody = (over = {}) => ({ texto: 'Reunião de orientadores na sexta.', publico: 'orientadores', recorte: 'geral', ate: '2026-11-25', ...over });

test('comunicado: publicar normaliza o texto, manda a chave e o alcance; entrada inválida não chega ao banco', async () => {
    const f = fixture((sql, p) => ({ ...row({ texto: p[1], publico: p[2], recorte: p[3], campanha: p[4] ? { id: p[4], nome: 'Campanha Ágora', codigo: 'AGO-26' } : null }), ja_existia: false }));
    const r = await f.service.publish({ ...input, idempotencyKey: key.toUpperCase(), body: publishBody({ texto: '  Reunião\r\n de   orientadores na sexta. ' }) });
    assert.equal(r.texto, 'Reunião de orientadores na sexta.'); assert.equal(r.ja_existia, false);
    assert.deepEqual(f.calls[0], { userId, requestId: 'synthetic-f2g' });
    assert.match(f.calls[1].sql, /sgtca\.publicar_comunicado\(\$1::uuid,\$2::text,\$3::text,\$4::text,\$5::uuid,\$6::uuid,\$7::date\)/);
    assert.deepEqual(f.calls[1].params, [key, 'Reunião de orientadores na sexta.', 'orientadores', 'geral', null, null, '2026-11-25']);
    const c = await f.service.publish({ ...input, idempotencyKey: key, body: publishBody({ recorte: 'campanha', campanha: campaignId, publico: 'todos' }) });
    assert.equal(c.campanha.nome, 'Campanha Ágora'); assert.equal(f.calls.at(-1).params[4], campaignId);
    const g = fixture({});
    for (const b of [publishBody({ texto: '' }), publishBody({ texto: '  ' }), publishBody({ texto: 'x'.repeat(281) }), publishBody({ texto: 'a\u0007b' }),
        publishBody({ publico: 'pais' }), publishBody({ recorte: 'escola' }), publishBody({ recorte: 'campanha' }), publishBody({ recorte: 'turma', turma: 'x' }),
        publishBody({ recorte: 'geral', turma: turmaId }), publishBody({ recorte: 'campanha', campanha: campaignId, turma: turmaId }),
        publishBody({ ate: '25/11/2026' }), publishBody({ ate: null }), publishBody({ autor: randomUUID() }), [], null])
        await assert.rejects(g.service.publish({ ...input, idempotencyKey: key, body: b }), { status: 400 });
    for (const k of [undefined, '', 'abc', 42]) await assert.rejects(g.service.publish({ ...input, idempotencyKey: k, body: publishBody() }), { status: 400 });
    assert.equal(g.calls.length, 0);
    // resposta do banco com outro texto ou formato estranho: falha fechada
    await assert.rejects(fixture({ ...row({ texto: 'Outro' }), ja_existia: false }).service.publish({ ...input, idempotencyKey: key, body: publishBody() }), { status: 503 });
    await assert.rejects(fixture({ ...row({ situacao: 'x' }), ja_existia: false }).service.publish({ ...input, idempotencyKey: key, body: publishBody() }), { status: 503 });
});

test('comunicado: Início, lista e encerrar conferem o formato; erros do banco viram frase sem detalhe', async () => {
    const mine = fixture({ itens: [{ id: noticeId, texto: 'Oi', publicado_em: when, exibir_ate: until }] });
    assert.deepEqual(await mine.service.mine(input), { itens: [{ id: noticeId, texto: 'Oi', publicado_em: when, exibir_ate: until }] });
    assert.match(mine.calls[1].sql, /sgtca\.meus_comunicados\(\)/);
    await assert.rejects(fixture({ itens: [1, 2, 3, 4] }).service.mine(input), { status: 503 });
    const list = fixture({ pode_geral: false, limite_conta_dia: 10, publicados_pela_conta_hoje: 2, itens: [row()] });
    const l = await list.service.list(input); assert.equal(l.itens.length, 1); assert.equal(l.publicados_pela_conta_hoje, 2);
    const close = fixture({ ...row({ situacao: 'encerrado', encerrado_em: when, motivo_encerramento: 'coordenacao' }), ja_encerrado: false });
    assert.equal((await close.service.close({ ...input, noticeId: noticeId.toUpperCase() })).situacao, 'encerrado');
    assert.deepEqual(close.calls[1].params, [noticeId]);
    await assert.rejects(fixture({}).service.close({ ...input, noticeId: 'x' }), { status: 400 });
    for (const [marker, status] of [['SGTCA_ACESSO_NEGADO', 403], ['SGTCA_ATOR_NAO_AUTORIZADO', 403], ['SGTCA_MFA_OBRIGATORIO', 403],
        ['COMUNICADO_NAO_ENCONTRADO', 404], ['COMUNICADO_CHAVE_REUTILIZADA', 409], ['AVISOS_COORDENACAO_LIMITE', 429], ['COMUNICADO_VALIDADE_INVALIDA', 400]]) {
        await assert.rejects(fixture(null, sqlError(marker)).service.publish({ ...input, idempotencyKey: key, body: publishBody() }),
            e => e.status === status && !/SELECT|sgtca\./.test(e.message));
        await assert.rejects(fixture(null, sqlError(marker)).service.close({ ...input, noticeId }), { status });
    }
    await assert.rejects(fixture(null, Object.assign(new Error('detalhe privado'), { code: 'XX000' })).service.list(input), e => e.status === 503 && !/privado/.test(e.message));
    await assert.rejects(fixture(null, sqlError('MARCADOR_DESCONHECIDO')).service.list(input), { status: 503 });
    await assert.rejects(createCoordinationNoticesService({}).list(input), { status: 503 });
});

test('lembrete: situação e envio pela campanha; recado de no máximo uma frase; erros em frase', async () => {
    const st = fixture({ campanha: { id: campaignId, nome: 'Campanha Ágora', codigo: 'AGO-26', estado: 'aberta', encerra_em: until }, aberta: true, sem_inscricao: 12,
        enviado_hoje: null, ultimo_envio: null, limite_conta_dia: 10, enviados_pela_conta_hoje: 0 });
    const s = await st.service.reminderStatus({ ...input, campaignId });
    assert.equal(s.sem_inscricao, 12); assert.equal(s.aberta, true); assert.deepEqual(st.calls[1].params, [campaignId]);
    await assert.rejects(fixture({ campanha: { id: randomUUID() }, aberta: true, sem_inscricao: 1, enviados_pela_conta_hoje: 0 }).service.reminderStatus({ ...input, campaignId }), { status: 503 });
    const send = fixture((sql, p) => ({ id: randomUUID(), ja_enviado: false, destinatarios: 12, enviado_em: when, por_voce: true }));
    assert.equal((await send.service.sendReminder({ ...input, campaignId, body: { frase: '  Procurem a secretaria se tiverem dúvida! ' } })).destinatarios, 12);
    assert.match(send.calls[1].sql, /sgtca\.enviar_lembrete_inscricao\(\$1::uuid,\$2::text\)/);
    assert.deepEqual(send.calls[1].params, [campaignId, 'Procurem a secretaria se tiverem dúvida!']);
    await send.service.sendReminder({ ...input, campaignId, body: {} }); assert.deepEqual(send.calls.at(-1).params, [campaignId, null]);
    await send.service.sendReminder({ ...input, campaignId, body: { frase: '   ' } }); assert.deepEqual(send.calls.at(-1).params, [campaignId, null]);
    const g = fixture({});
    for (const b of [{ frase: 'Uma frase. Outra frase.' }, { frase: 'x'.repeat(161) }, { frase: 3 }, { frase: 'ok', campanha: randomUUID() }])
        await assert.rejects(g.service.sendReminder({ ...input, campaignId, body: b }), { status: 400 });
    await assert.rejects(g.service.sendReminder({ ...input, campaignId: 'x', body: {} }), { status: 400 });
    assert.equal(g.calls.length, 0);
    for (const [marker, status, text] of [['LEMBRETE_CAMPANHA_FECHADA', 409, /não estão abertas/], ['LEMBRETE_SEM_DESTINATARIOS', 409, /já se inscreveram/],
        ['AVISOS_COORDENACAO_LIMITE', 429, /10 envios/], ['SGTCA_ACESSO_NEGADO', 403, /coordenação/], ['SGTCA_CAMPANHA_NAO_ENCONTRADA', 404, /não existe/]])
        await assert.rejects(fixture(null, sqlError(marker)).service.sendReminder({ ...input, campaignId, body: {} }), e => e.status === status && text.test(e.message));
});

test('composição no serviço principal: métodos expostos usam o gateway com o ator', async () => {
    const calls = [];
    const gateway = { async withActor(actor, op) { calls.push(actor); return op({ async query() { return { rows: [{ modelo: { itens: [] } }] }; } }); } };
    const service = createSgtcaService({ postgresGateway: gateway, supabaseAdmin: { from() { assert.fail('admin'); } } });
    assert.deepEqual(await service.listMyNotices(input), { itens: [] });
    assert.deepEqual(calls[0], { userId, requestId: 'synthetic-f2g' });
    for (const m of ['listCoordinationNotices', 'publishCoordinationNotice', 'closeCoordinationNotice', 'getEnrollmentReminder', 'sendEnrollmentReminder'])
        assert.equal(typeof service[m], 'function', m);
});

test('configuração: COORDINATION_NOTICES_PER_HOUR padrão 30, aceita 1 a 1000 e recusa o resto ao subir', () => {
    const base = { NODE_ENV: 'test', SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_ANON_KEY: 'synthetic-anon', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service' };
    assert.equal(loadConfig(base).coordinationNoticesPerHour, 30);
    assert.equal(loadConfig({ ...base, COORDINATION_NOTICES_PER_HOUR: '1000' }).coordinationNoticesPerHour, 1000);
    for (const v of ['0', '1001', 'abc', '-1', '2.5']) assert.throws(() => loadConfig({ ...base, COORDINATION_NOTICES_PER_HOUR: v }), /COORDINATION_NOTICES_PER_HOUR/);
});

function httpService(received) {
    const coord = userId, other = randomUUID();
    return {
        async authenticate(token) {
            if (token === 'coord') return { userId: coord };
            if (token === 'aluno') return { userId: other };
            throw new HttpError(401, 'AUTH_REQUIRED', 'Sessão inválida.');
        },
        async listMyNotices(v) { received.push(['mine', v]); return { itens: [] }; },
        async listCoordinationNotices(v) { received.push(['list', v]); if (v.userId !== coord) throw new HttpError(403, 'SGTCA_ACESSO_NEGADO', 'Só a coordenação responsável pode fazer isso.'); return { itens: [] }; },
        async publishCoordinationNotice(v) { received.push(['publish', v]); return createCoordinationNoticesService({ gateway: { async withActor(a, op) { return op({ async query(sql, p) { return { rows: [{ modelo: { ...row({ texto: p[1] }), ja_existia: false } }] }; } }); } } }).publish(v); },
        async closeCoordinationNotice(v) { received.push(['close', v]); return { ...row({ situacao: 'encerrado' }), ja_encerrado: false }; },
        async getEnrollmentReminder(v) { received.push(['status', v]); return { aberta: true }; },
        async sendEnrollmentReminder(v) { received.push(['send', v]); return { ja_enviado: false, destinatarios: 3 }; },
    };
}
async function serve(t, service, config = {}) {
    const app = createApp({ service, logger: { log() {}, error() {} }, config: { serveStatic: false, corsOrigins: [], supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', ...config } });
    const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); t.after(() => new Promise(r => server.close(r)));
    return `http://127.0.0.1:${server.address().port}/api`;
}

test('HTTP: sem token 401; identidade só do token; chave de envio obrigatória; ids forjados 400; perfil sem permissão 403; sem cache', async t => {
    const received = [];
    const base = await serve(t, httpService(received));
    const auth = { Authorization: 'Bearer coord' }, json = { ...auth, 'Content-Type': 'application/json' };
    for (const [path, method] of [['/comunicados', 'GET'], ['/coordenacao/comunicados', 'GET'], ['/coordenacao/comunicados', 'POST'],
        [`/coordenacao/comunicados/${noticeId}/encerrar`, 'POST'], [`/coordenacao/lembretes/${campaignId}`, 'GET'], [`/coordenacao/lembretes/${campaignId}`, 'POST']])
        assert.equal((await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined })).status, 401, path);
    assert.equal(received.length, 0);
    let r = await fetch(`${base}/comunicados`, { headers: auth }); assert.equal(r.status, 200); assert.equal(r.headers.get('Cache-Control'), 'no-store');
    assert.equal(received[0][1].userId, userId); assert.ok(received[0][1].requestId);
    r = await fetch(`${base}/coordenacao/comunicados`, { headers: { Authorization: 'Bearer aluno' } }); assert.equal(r.status, 403);
    assert.doesNotMatch(await r.text(), /sgtca\.|SELECT/);
    r = await fetch(`${base}/comunicados?usuario=${randomUUID()}`, { headers: auth }); assert.equal(r.status, 400);
    // Publicar: sem Idempotency-Key, 400 antes do serviço; com chave, o texto chega normalizado e o autor é o do token.
    const before = received.length;
    r = await fetch(`${base}/coordenacao/comunicados`, { method: 'POST', headers: json, body: JSON.stringify(publishBody()) }); assert.equal(r.status, 400);
    r = await fetch(`${base}/coordenacao/comunicados`, { method: 'POST', headers: { ...json, 'Idempotency-Key': 'nao-e-uuid' }, body: JSON.stringify(publishBody()) }); assert.equal(r.status, 400);
    assert.equal(received.length, before);
    r = await fetch(`${base}/coordenacao/comunicados`, { method: 'POST', headers: { ...json, 'Idempotency-Key': key }, body: JSON.stringify(publishBody()) });
    assert.equal(r.status, 200); assert.equal((await r.json()).data.ja_existia, false);
    assert.equal(received.at(-1)[1].userId, userId); assert.equal(received.at(-1)[1].idempotencyKey, key);
    r = await fetch(`${base}/coordenacao/comunicados`, { method: 'POST', headers: { ...json, 'Idempotency-Key': key }, body: JSON.stringify(publishBody({ autor: randomUUID() })) });
    assert.equal(r.status, 400);
    r = await fetch(`${base}/coordenacao/comunicados/nao-e-id/encerrar`, { method: 'POST', headers: auth }); assert.equal(r.status, 400);
    r = await fetch(`${base}/coordenacao/comunicados/${noticeId}/encerrar`, { method: 'POST', headers: json, body: JSON.stringify({ autor: randomUUID() }) }); assert.equal(r.status, 400);
    r = await fetch(`${base}/coordenacao/comunicados/${noticeId.toUpperCase()}/encerrar`, { method: 'POST', headers: auth }); assert.equal(r.status, 200);
    assert.equal(received.at(-1)[1].noticeId, noticeId);
    r = await fetch(`${base}/coordenacao/lembretes/${campaignId}'--`, { headers: auth }); assert.equal(r.status, 400);
    r = await fetch(`${base}/coordenacao/lembretes/${campaignId}`, { headers: auth }); assert.equal(r.status, 200); assert.equal(received.at(-1)[1].campaignId, campaignId);
    r = await fetch(`${base}/coordenacao/lembretes/${campaignId}`, { method: 'POST', headers: json, body: JSON.stringify({ frase: 'Até sexta!' }) });
    assert.equal(r.status, 200); assert.deepEqual(received.at(-1)[1].body, { frase: 'Até sexta!' });
});

test('HTTP: limite de envios por conta (configurável); leitura não conta; outra conta não é afetada', async t => {
    const received = [];
    const base = await serve(t, httpService(received), { coordinationNoticesPerHour: 2 });
    const send = token => fetch(`${base}/coordenacao/lembretes/${campaignId}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal((await send('coord')).status, 200); assert.equal((await send('coord')).status, 200);
    const limited = await send('coord'); assert.equal(limited.status, 429); assert.equal((await limited.json()).code, 'RATE_LIMITED');
    assert.equal((await fetch(`${base}/comunicados`, { headers: { Authorization: 'Bearer coord' } })).status, 200);
    assert.equal((await send('aluno')).status, 200);
    assert.equal(typeof coordinationNoticesRouter, 'function');
});
