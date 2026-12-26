'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createApp } = require('../src/app');
const { createReportsService } = require('../src/services/reports-service');
const silent = { log() {}, error() {} };
const userId = '11111111-1111-4111-8111-111111111111', campaign = '22222222-2222-4222-8222-222222222222';
const config = { nodeEnv: 'test', serveStatic: true, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://example.test', supabaseAnonKey: 'anon' };

const enrollments = { resumo: { elegiveis: 3 }, ofertas: [], etapas: [], sem_inscricao: [] };
test('serviço (065): chama a RPC certa, confere o formato e mapeia erros', async () => {
  const calls = [];
  const gw = answer => ({ async withActor(who, fn) { calls.push(who); return fn({ async query(sql, values) { calls.push({ sql, values }); return { rows: [{ resultado: answer }] }; } }); } });
  assert.equal((await createReportsService({ gateway: gw(enrollments) }).enrollments({ userId, campaignId: campaign })).resumo.elegiveis, 3);
  assert.deepEqual(calls[1], { sql: 'SELECT sgtca.relatorio_inscricoes_campanha($1::uuid) AS resultado', values: [campaign] });
  await createReportsService({ gateway: gw({ resumo: {}, projetos: [] }) }).boards({ userId, campaignId: campaign });
  assert.equal(calls.at(-1).sql, 'SELECT sgtca.relatorio_bancas_campanha($1::uuid) AS resultado');
  await createReportsService({ gateway: gw({ por_estado: [], publicados_por_ano: [], tcas_aprovados: {}, retiradas_pendentes: [] }) }).archive({ userId, year: 2025 });
  assert.deepEqual(calls.at(-1).values, [2025]);
  await createReportsService({ gateway: gw({ por_estado: [], publicados_por_ano: [], tcas_aprovados: {}, retiradas_pendentes: [] }) }).archive({ userId });
  assert.deepEqual(calls.at(-1).values, [null]);
  await assert.rejects(createReportsService({ gateway: gw({ resumo: {} }) }).enrollments({ userId, campaignId: campaign }), e => e.status === 503);
  await assert.rejects(createReportsService({}).archive({ userId }), e => e.status === 503);
  for (const [m, st] of [['SGTCA_ACESSO_NEGADO', 403], ['SGTCA_CAMPANHA_NAO_ENCONTRADA', 404], ['SGTCA_FILTRO_INVALIDO', 400], ['outra coisa', 503]]) {
    const failing = { async withActor() { const e = new Error(m); e.code = 'P0001'; throw e; } };
    await assert.rejects(createReportsService({ gateway: failing }).boards({ userId, campaignId: campaign }), e => e.status === st);
  }
});

async function server(reportsService, nav = {}) {
  const service = { async authenticate() { return { userId }; }, async getMyNavigation() { return { perfil: { id: userId }, itens: [] }; } };
  const app = createApp({ config, service, reportsService, logger: silent, ...nav });
  const s = await new Promise(r => { const v = app.listen(0, '127.0.0.1', () => r(v)); });
  return { base: `http://127.0.0.1:${s.address().port}`, close: () => new Promise(r => s.close(r)) };
}
test('HTTP (065): autentica, valida campanha e ano, sem cache; página e script servidos', async () => {
  const calls = [];
  const svc = { async enrollments(i) { calls.push(['e', i]); return enrollments; }, async boards(i) { calls.push(['b', i]); return { resumo: {}, projetos: [] }; },
    async archive(i) { calls.push(['a', i]); return { ok: 1 }; } };
  const { base, close } = await server(svc);
  const auth = { Authorization: 'Bearer x' };
  try {
    const anon = await fetch(`${base}/api/reports/archive`);
    assert.equal(anon.status, 401);
    assert.equal(calls.length, 0);
    assert.equal((await fetch(`${base}/api/reports/campaigns/x/enrollments`, { headers: auth })).status, 400);
    const r = await fetch(`${base}/api/reports/campaigns/${campaign.toUpperCase()}/enrollments`, { headers: auth });
    assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(calls.at(-1)[1].campaignId, campaign);
    assert.equal((await fetch(`${base}/api/reports/campaigns/${campaign}/boards`, { headers: auth })).status, 200);
    for (const bad of ['20', '1800', 'abcd', '2026.5']) assert.equal((await fetch(`${base}/api/reports/archive?year=${bad}`, { headers: auth })).status, 400, bad);
    assert.equal((await fetch(`${base}/api/reports/archive?year=2025`, { headers: auth })).status, 200);
    assert.equal(calls.at(-1)[1].year, 2025);
    assert.equal((await fetch(`${base}/reports`)).status, 200);
    assert.equal((await fetch(`${base}/assets/reports.js`)).status, 200);
  } finally { await close(); }
});
test('navegação (065): "Relatórios" só para quem gerencia campanhas ou o acervo', async () => {
  for (const [nav, expected] of [
    [{ campaignsService: { async list() { return { campanhas: [{ id: campaign, estado: 'aberta', acoes: { gerenciar: true } }] }; } } }, true],
    [{ archiveService: { async listAdministration() { return { items: [] }; } } }, true],
    [{ campaignsService: { async list() { return { campanhas: [{ id: campaign, estado: 'aberta', acoes: { gerenciar: false, consultar: true } }] }; } } }, false],
    [{}, false]]) {
    const { base, close } = await server(null, nav);
    try {
      const d = await (await fetch(`${base}/api/navigation`, { headers: { Authorization: 'Bearer x' } })).json();
      assert.equal(d.data.itens.some(i => i.href === '/reports'), expected);
    } finally { await close(); }
  }
});

// ---------- tela ----------
const script = fs.readFileSync('public/reports.js', 'utf8');
const html = fs.readFileSync('relatorios.html', 'utf8');
class El { constructor(t = 'div') { this.tagName = t; this.children = []; this.listeners = {}; this.textContent = ''; this.hidden = false; this.value = ''; this.disabled = false; this.attrs = {}; }
  append(...x) { this.children.push(...x); } replaceChildren(...x) { this.children = x; } addEventListener(n, f) { this.listeners[n] = f; } focus() {}
  setAttribute(k, v) { this.attrs[k] = v; } click() { this.clicked = true; } remove() {} all() { return this.children.flatMap(c => [c, ...c.all()]); } }
const texts = n => [n.textContent, ...n.children.flatMap(texts)];
function ui(routes, opts = {}) {
  const nodes = {}; const get = k => (nodes[k] ||= new El());
  const calls = [], blobs = [];
  const ctx = vm.createContext({ setTimeout, Blob: class { constructor(parts) { blobs.push(parts.join('')); } },
    window: { metis: opts.semMetis ? undefined : { pronto: Promise.resolve({ perfil: { nome: 'U' }, menu: [], itens: [], semAcesso: opts.semAcesso === true }), cliente: opts.semCliente ? null : { auth: { async getSession() { return { data: { session: { access_token: 't', user: { id: 'u' } } } }; }, onAuthStateChange() {} } } },
      addEventListener() {}, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} } },
    document: { getElementById: get, createElement: t => new El(t), body: new El('body') },
    fetch: async url => {
      if (url === '/api/config') return { ok: true, json: async () => ({ supabaseUrl: 'x', supabaseAnon: 'y' }) };
      calls.push(url);
      const r = routes[url]; const body = typeof r === 'function' ? r() : r;
      return { ok: body !== undefined, status: body !== undefined ? 200 : 403, json: async () => (body !== undefined ? { data: body } : { error: 'Sua conta não tem acesso a este relatório.' }) };
    } });
  vm.runInContext(script, ctx);
  return { get, calls, blobs, ctx, ready: ctx.window.sgtcaReportsReady };
}
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(setImmediate); };
const campaigns = { campanhas: [{ id: campaign, nome: 'Campanha 2026', codigo: 'C-2026', acoes: { gerenciar: true } }, { id: 'outra', nome: 'Alheia', codigo: 'X', acoes: { gerenciar: false } }] };

test('tela (065): só campanhas gerenciadas, inscrições com resumo/tabelas como texto e CSV seguro', async () => {
  assert.doesNotMatch(html, /<script(?![^>]*src=)/);
  const data = { gerado_em: '2026-11-08T23:00:00Z', resumo: { elegiveis: 4, inscritos: 2, sem_inscricao: 2, cancelados: 1, vagas: 5, vagas_livres: 3 },
    etapas: [{ etapa: 'Etapa 1', ofertas: 2, capacidade: 5, inscritos: 2, livres: 3 }],
    ofertas: [{ professor: '=HYPERLINK("x")', etapa: 'Etapa 1', capacidade: 3, inscritos: 1, livres: 2, ativa: true, area: '<b>IA</b>' }],
    sem_inscricao: [{ aluno: 'Bruna "B"', turma: 'T1' }], sem_inscricao_truncado: false };
  const app = ui({ '/api/campaigns': campaigns, [`/api/reports/campaigns/${campaign}/enrollments`]: data });
  await app.ready;
  assert.deepEqual(app.get('rep-campaign').children.map(o => o.value), [campaign]);
  app.get('rep-campaign').value = campaign;
  await app.get('rep-load').listeners.click(); await settle();
  const t = texts(app.get('rep-output'));
  assert.ok(t.includes('Elegíveis') && t.includes('4') && t.includes('<b>IA</b>'));
  assert.match(app.get('rep-generated').textContent, /08\/11\/2026/);
  const exportBtn = app.get('rep-output').all().filter(e => e.tagName === 'button' && e.textContent === 'Exportar CSV')[1];
  exportBtn.listeners.click();
  const csv = app.blobs.at(-1);
  assert.ok(csv.startsWith('﻿"Orientador";"Etapa"'));
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/, 'fórmula neutralizada e aspas escapadas');
  assert.match(csv, /\r\n/);
});
test('tela (065): bancas e notas formata nota e datas; acervo com ano; erro do servidor vira mensagem', async () => {
  const boards = { gerado_em: '2026-11-08T23:00:00Z', resumo: { projetos: 1, nota_media: 7.5, nota_minima: 7.5, nota_maxima_obtida: 7.5 },
    projetos: [{ aluno: 'Ana', orientador: 'Prof', etapa: 'E1', estado_projeto: 'ajustes_requeridos', banca: 'enviada', data_banca: '2026-11-08T13:00:00Z',
      local: 'Sala 1', avaliacoes_confirmadas: 2, ausencias: 1, membros: 3, nota_final: 7.5, nota_maxima: 10, casas_decimais: 1, liberada: true, situacao: null,
      aprovacao_registrada_em: '2026-11-08T20:00:00Z', versao_final_confirmada_em: null },
      { aluno: 'Bia', orientador: 'Prof', etapa: 'E1', estado_projeto: 'enviado_banca', restrito: true, banca: null, nota_final: null, liberada: null, avaliacoes_confirmadas: null }] };
  const archive = { gerado_em: '2026-11-08T23:00:00Z', ano: 2026, por_estado: [{ origem: 'sgtca', estado: 'publicado', total: 2 }], publicados_por_ano: [],
    publicados_por_area: [], tcas_aprovados: { total: 3, autoriza: 2, nao_autoriza: 1, revoga: 0, pendente: 0, prontos_sem_item: 1, publicados: 1 }, retiradas_pendentes: [] };
  const app = ui({ '/api/campaigns': campaigns, [`/api/reports/campaigns/${campaign}/boards`]: boards, '/api/reports/archive?year=2026': archive });
  await app.ready;
  app.get('rep-campaign').value = campaign;
  app.get('rep-tab-boards').listeners.click();
  assert.equal(app.get('rep-title').textContent, 'Bancas e notas');
  await app.get('rep-load').listeners.click(); await settle();
  const t = texts(app.get('rep-output'));
  assert.ok(t.includes('7,5') && t.includes('10,0') && t.includes('ajustes pós-banca') && t.includes('08/11/2026, 10:00'));
  assert.ok(t.includes('sem acesso') && !t.includes('null') && !t.includes('undefined'));
  app.get('rep-tab-archive').listeners.click();
  assert.equal(app.get('rep-campaign-label').hidden, true); assert.equal(app.get('rep-year-label').hidden, false);
  app.get('rep-year').value = '26';
  await app.get('rep-load').listeners.click(); await settle();
  assert.match(app.get('rep-error').textContent, /quatro dígitos/);
  app.get('rep-year').value = '2026';
  await app.get('rep-load').listeners.click(); await settle();
  assert.ok(texts(app.get('rep-output')).includes('do sistema'));
  app.get('rep-tab-enrollments').listeners.click();
  await app.get('rep-load').listeners.click(); await settle();
  assert.match(app.get('rep-error').textContent, /não tem acesso/);
});
test('tela (065): sem campanha gerenciada, abre direto no acervo e desativa as abas de campanha', async () => {
  const app = ui({ '/api/campaigns': { campanhas: [] } });
  await app.ready;
  assert.equal(app.get('rep-title').textContent, 'Acervo');
  assert.equal(app.get('rep-tab-enrollments').disabled, true); assert.equal(app.get('rep-tab-boards').disabled, true);
});
test('tela (065) na moldura: usa o cliente da moldura, sem /api/config nem createClient', async () => {
  const app = ui({ '/api/campaigns': campaigns }); await app.ready;
  assert.ok(!app.calls.includes('/api/config')); assert.ok(app.calls.includes('/api/campaigns'));
  assert.equal(app.get('rep-tab-enrollments').attrs['aria-selected'], 'true'); assert.equal(app.get('rep-tab-boards').attrs['aria-selected'], 'false');
  app.get('rep-tab-boards').listeners.click();
  assert.equal(app.get('rep-tab-enrollments').attrs['aria-selected'], 'false'); assert.equal(app.get('rep-tab-boards').attrs['aria-selected'], 'true');
});
test('tela (065): sem a moldura ou sem cliente mostra erro em frase e não chama a API', async () => {
  for (const opts of [{ semMetis: true }, { semCliente: true }]) { const app = ui({ '/api/campaigns': campaigns }, opts); await app.ready; assert.match(app.get('rep-error').textContent, /Não foi possível iniciar a página/); assert.equal(app.calls.length, 0); }
});
test('tela (065): com semAcesso a página não chama a API', async () => { const app = ui({ '/api/campaigns': campaigns }, { semAcesso: true }); await app.ready; assert.equal(app.calls.length, 0); assert.equal(app.get('rep-error').textContent, ''); });
test('tela (065): documento na moldura, abas em .tabs, sem tema antigo nem SGTCA', () => {
  assert.match(html, /<metis-shell atual="relatorios" trilha="Acompanhar \/ Relatórios">/); assert.match(html, /class="tabs tabs--solta" role="tablist"/);
  assert.doesNotMatch(html, /campaign-admin\.css|Voltar ao início|SGTCA/);
  assert.ok(html.indexOf('/assets/xlsx-writer.js') < html.indexOf('/assets/reports.js'));
});
// ---------- F1-D (073): inscrições uma a uma ----------
const registrations = (extra = {}) => ({ campanha: { id: campaign, codigo: 'C-2026', nome: 'Campanha 2026' }, gerado_em: '2026-11-17T02:45:10Z', gerado_em_local: '16/11/2026 23:45:10',
  fuso: 'America/Sao_Paulo', resumo: { total: 5, confirmadas: 3, canceladas: 2 }, teto: 1000, truncado: false,
  inscricoes: [
    { ordem: 1, confirmada_em: '2026-11-10T11:00:01.25Z', confirmada_em_local: '10/11/2026 08:00:01', aluno: 'Ana Júlia Conceição', turma: '3º A', orientador: 'Profa. Ângela', etapa: 'Etapa 1', estado: 'confirmada', cancelada_em: null, cancelada_em_local: null, motivo_cancelamento: null, motivo_restrito: false, substitui_ordem: null, reativada_em_local: '15/11/2026 09:00:00' },
    { ordem: 2, confirmada_em: '2026-11-10T11:00:01.75Z', confirmada_em_local: '10/11/2026 08:00:01', aluno: 'Bruno Ávila', turma: '3º A', orientador: 'Profa. Ângela', etapa: 'Etapa 1', estado: 'cancelada', cancelada_em: '2026-11-14T13:00:00Z', cancelada_em_local: '14/11/2026 10:00:00', motivo_cancelamento: '=SOMA(A1:A9) desistência', motivo_restrito: false, substitui_ordem: null, reativada_em_local: null },
    { ordem: 3, confirmada_em: '2026-11-13T02:30:00Z', confirmada_em_local: '12/11/2026 23:30:00', aluno: 'Caio "C" <b>Müller</b>', turma: null, orientador: 'Prof. Bento', etapa: 'Etapa 1', estado: 'cancelada', cancelada_em: '2026-11-14T13:00:00Z', cancelada_em_local: '14/11/2026 10:00:00', motivo_cancelamento: '+ trocou de turma', motivo_restrito: false, substitui_ordem: null, reativada_em_local: null },
    { ordem: 4, confirmada_em: '2026-11-14T13:00:05Z', confirmada_em_local: '14/11/2026 10:00:05', aluno: 'Bruno Ávila', turma: '3º A', orientador: 'Prof. Bento', etapa: 'Etapa 1', estado: 'confirmada', cancelada_em: null, cancelada_em_local: null, motivo_cancelamento: null, motivo_restrito: false, substitui_ordem: 2, reativada_em_local: null },
    { ordem: 5, confirmada_em: '2026-11-14T13:00:06Z', confirmada_em_local: '14/11/2026 10:00:06', aluno: 'Débora', turma: '3º A', orientador: 'Prof. Bento', etapa: 'Etapa 1', estado: 'confirmada', cancelada_em: null, cancelada_em_local: null, motivo_cancelamento: '@x -y', motivo_restrito: false, substitui_ordem: null, reativada_em_local: null }],
  ...extra });
const regPath = `/api/reports/campaigns/${campaign}/registrations`;

test('serviço (073): inscrições uma a uma chama a RPC nova, confere o formato e mapeia a negação', async () => {
  const calls = [];
  const gw = answer => ({ async withActor(who, fn) { calls.push(who); return fn({ async query(sql, values) { calls.push({ sql, values }); return { rows: [{ resultado: answer }] }; } }); } });
  const d = await createReportsService({ gateway: gw(registrations()) }).registrations({ userId, requestId: 'r1', campaignId: campaign });
  assert.equal(d.inscricoes.length, 5);
  assert.deepEqual(calls[0], { userId, requestId: 'r1' }, 'identidade só do token');
  assert.deepEqual(calls[1], { sql: 'SELECT sgtca.relatorio_inscricoes_lista_campanha($1::uuid) AS resultado', values: [campaign] });
  for (const bad of [{ resumo: {} }, { inscricoes: [] }, null]) await assert.rejects(createReportsService({ gateway: gw(bad) }).registrations({ userId, campaignId: campaign }), e => e.status === 503);
  for (const [m, st] of [['SGTCA_ACESSO_NEGADO', 403], ['SGTCA_ATOR_NAO_AUTORIZADO', 403], ['SGTCA_CAMPANHA_NAO_ENCONTRADA', 404], ['SGTCA_CAMPANHA_INVALIDA', 400], ['erro interno com nome', 503]]) {
    const failing = { async withActor() { const e = new Error(m); e.code = 'P0001'; throw e; } };
    await assert.rejects(createReportsService({ gateway: failing }).registrations({ userId, campaignId: campaign }), e => e.status === st && !/P0001|SGTCA_/.test(e.message));
  }
});

test('HTTP (073): mesma rota de relatórios — sem token 401, campanha inválida 400, sem permissão 403, ok sem cache', async () => {
  const seen = [];
  let deny = false;
  const gateway = { async withActor(who, fn) { seen.push(who); if (deny) { const e = new Error('SGTCA_ACESSO_NEGADO'); e.code = 'P0001'; throw e; }
    return fn({ async query() { return { rows: [{ resultado: registrations() }] }; } }); } };
  const { base, close } = await server(createReportsService({ gateway }));
  const auth = { Authorization: 'Bearer x' };
  try {
    assert.equal((await fetch(`${base}${regPath}`)).status, 401);
    assert.equal(seen.length, 0, 'sem token não chega ao banco');
    assert.equal((await fetch(`${base}/api/reports/campaigns/nao-e-uuid/registrations`, { headers: auth })).status, 400);
    const ok = await fetch(`${base}${regPath.toUpperCase().replace('/API/REPORTS/CAMPAIGNS/', '/api/reports/campaigns/').replace('/REGISTRATIONS', '/registrations')}`, { headers: auth });
    assert.equal(ok.status, 200); assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal((await ok.json()).data.inscricoes[2].confirmada_em_local, '12/11/2026 23:30:00');
    assert.equal(seen.at(-1).userId, userId);
    deny = true;
    const no = await fetch(`${base}${regPath}`, { headers: auth });
    assert.equal(no.status, 403); assert.equal((await no.json()).error, 'Sua conta não tem acesso a este relatório.');
  } finally { await close(); }
});

test('HTTP (073): divide o mesmo limite de requisições dos relatórios (20 por minuto)', async () => {
  const svc = { async enrollments() { return {}; }, async registrations() { return registrations(); } };
  const { base, close } = await server(svc);
  const auth = { Authorization: 'Bearer x' };
  try {
    for (let i = 0; i < 20; i++) assert.equal((await fetch(`${base}/api/reports/campaigns/${campaign}/enrollments`, { headers: auth })).status, 200);
    const r = await fetch(`${base}${regPath}`, { headers: auth });
    assert.equal(r.status, 429); assert.equal((await r.json()).code, 'RATE_LIMITED');
  } finally { await close(); }
});

function captureDownloads(app) {
  const files = [];
  app.ctx.Blob = class { constructor(parts, o) { files.push({ parts, type: o?.type }); } };
  return files;
}
const anchors = app => app.ctx.document.body.children.filter(c => c.tagName === 'a');
const cellsOf = el => el.all().filter(e => e.tagName === 'td');

test('tela (073): aba nova lista em ordem de chegada, horário com segundos, cancelada/reinscrição e números alinhados', async () => {
  const app = ui({ '/api/campaigns': campaigns, [regPath]: registrations() });
  await app.ready;
  app.get('rep-campaign').value = campaign;
  app.get('rep-tab-registrations').listeners.click();
  assert.equal(app.get('rep-title').textContent, 'Inscrições (uma a uma)');
  assert.equal(app.get('rep-tab-registrations').attrs['aria-selected'], 'true'); assert.equal(app.get('rep-campaign-label').hidden, false);
  await app.get('rep-load').listeners.click(); await settle();
  assert.equal(app.calls.at(-1), regPath);
  const out = app.get('rep-output'), t = texts(out);
  assert.ok(t.includes('Inscrições') && t.includes('Confirmadas') && t.includes('Canceladas'));
  const tbl = out.all().find(e => e.tagName === 'table'); // a primeira tabela é a da lista; o gráfico (F3-G) vem depois
  const ths = tbl.all().filter(e => e.tagName === 'th').map(e => e.textContent);
  assert.deepEqual(ths, ['Ordem', 'Confirmada em (Brasília)', 'Aluno', 'Turma', 'Orientador', 'Etapa', 'Situação', 'Cancelada em (Brasília)', 'Motivo do cancelamento', 'Observação']);
  const rows = tbl.all().filter(e => e.tagName === 'tr').slice(1).map(r => r.children.map(c => c.textContent));
  assert.deepEqual(rows.map(r => r[0]), ['1', '2', '3', '4', '5']);
  assert.deepEqual(rows[2].slice(1, 4), ['12/11/2026 23:30:00', 'Caio "C" <b>Müller</b>', ''], 'fuso de Brasília, texto literal, turma vazia');
  assert.deepEqual(rows[1].slice(6, 9), ['cancelada', '14/11/2026 10:00:00', '=SOMA(A1:A9) desistência']);
  assert.equal(rows[3][9], 'Reinscrição pela coordenação (substitui a nº 2)');
  assert.equal(rows[0][9], 'Reativada pela coordenação em 15/11/2026 09:00:00');
  const first = tbl.all().filter(e => e.tagName === 'tr')[1].children;
  assert.equal(first[0].className, 't-right num'); assert.equal(first[1].className, 'num'); assert.equal(first[2].className ?? '', '', 'texto sem alinhamento especial');
  assert.equal(tbl.all().find(e => e.tagName === 'th').className, 't-right num');
  assert.ok(!t.includes('null') && !t.includes('undefined'));
  assert.equal(out.all().some(e => e.tagName === 'p' && /primeiras/.test(e.textContent)), false);
});

test('tela (073): exportação CSV e Excel — cabeçalhos, acentos, nada vira fórmula (= + - @), nome com campanha e data', async () => {
  const xlsx = require('../public/xlsx-writer');
  const app = ui({ '/api/campaigns': campaigns, [regPath]: registrations() });
  await app.ready;
  app.ctx.window.sgtcaXlsx = xlsx;
  const files = captureDownloads(app);
  app.get('rep-campaign').value = campaign;
  app.get('rep-tab-registrations').listeners.click();
  await app.get('rep-load').listeners.click(); await settle();
  const buttons = app.get('rep-output').all().filter(e => e.tagName === 'button');
  buttons.find(b => b.textContent === 'Exportar CSV').listeners.click();
  buttons.find(b => b.textContent === 'Exportar Excel').listeners.click();
  const [csvFile, xlsxFile] = files;
  const [csvName, xlsxName] = anchors(app).map(a => a.download);
  assert.equal(csvName, 'inscricoes-C-2026-2026-11-16.csv', 'data da geração em Brasília (UTC já era 17/11)');
  assert.equal(xlsxName, 'inscricoes-C-2026-2026-11-16.xlsx');
  const csv = csvFile.parts.join('');
  assert.equal(csvFile.type, 'text/csv;charset=utf-8');
  assert.ok(csv.startsWith('﻿"Ordem";"Confirmada em (Brasília)";"Aluno";"Turma";"Orientador";"Etapa";"Situação";"Cancelada em (Brasília)";"Motivo do cancelamento";"Observação"\r\n'));
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines.length, 6);
  assert.match(csv, /"'=SOMA\(A1:A9\) desistência"/); assert.match(csv, /"'\+ trocou de turma"/); assert.match(csv, /"'@x -y"/);
  assert.match(csv, /"Caio ""C"" <b>Müller<\/b>"/, 'aspas escapadas, acento preservado');
  for (const cell of csv.slice(1).split(/;|\r\n/)) assert.doesNotMatch(cell.replace(/^"|"$/g, ''), /^[=+\-@]/, cell);
  assert.match(lines[3], /^"3";"12\/11\/2026 23:30:00";/);
  // .xlsx: textos como inlineStr (nunca <f>), ordem numérica, acentos em UTF-8
  const zip = Buffer.from(xlsxFile.parts[0]);
  const sheet = zip.toString('utf8');
  assert.equal(xlsxFile.type, xlsx.MIME);
  assert.doesNotMatch(sheet, /<f>/);
  assert.match(sheet, /<c r="A2"><v>1<\/v><\/c>/);
  assert.match(sheet, /<t xml:space="preserve">=SOMA\(A1:A9\) desistência<\/t>/);
  for (const v of ['+ trocou de turma', '@x -y']) assert.ok(sheet.includes(`t="inlineStr"><is><t xml:space="preserve">${v}</t>`), v);
  assert.ok(sheet.includes('Caio &quot;C&quot; &lt;b&gt;Müller&lt;/b&gt;'));
  assert.ok(sheet.includes('sheet name="inscricoes-C-2026-2026-11-16"'));
});

test('tela (073): campanha sem inscrições, motivo restrito, teto atingido e horário sem texto local', async () => {
  const empty = registrations({ resumo: { total: 0, confirmadas: 0, canceladas: 0 }, inscricoes: [] });
  const app = ui({ '/api/campaigns': campaigns, [regPath]: () => current });
  let current = empty;
  await app.ready;
  app.get('rep-campaign').value = campaign;
  app.get('rep-tab-registrations').listeners.click();
  await app.get('rep-load').listeners.click(); await settle();
  let t = texts(app.get('rep-output'));
  assert.ok(t.includes('Nenhuma inscrição nesta campanha.'));
  assert.equal(app.get('rep-output').all().filter(e => e.tagName === 'button').length, 0, 'sem linhas, sem exportar');
  const base = registrations();
  current = registrations({ truncado: true, resumo: { total: 1500, confirmadas: 1500, canceladas: 0 },
    inscricoes: [{ ...base.inscricoes[1], motivo_cancelamento: null, motivo_restrito: true }, { ...base.inscricoes[2], confirmada_em_local: undefined, cancelada_em_local: undefined }] });
  await app.get('rep-load').listeners.click(); await settle();
  t = texts(app.get('rep-output'));
  assert.ok(t.includes('Mostrando as primeiras 2 de 1500 inscrições (limite por consulta). A exportação também traz só estas linhas.'));
  const rows = app.get('rep-output').all().filter(e => e.tagName === 'tr').slice(1).map(r => r.children.map(c => c.textContent));
  assert.equal(rows[0][8], 'sem acesso');
  assert.equal(rows[1][1], '12/11/2026 23:30:00', 'sem o texto do banco, formata em Brasília (02:30 UTC → 23:30 do dia anterior)');
  assert.equal(rows[1][7], '14/11/2026 10:00:00');
});

test('tela (073): sem campanha gerenciada, a aba nova também fica desativada', async () => {
  const app = ui({ '/api/campaigns': { campanhas: [] } });
  await app.ready;
  assert.equal(app.get('rep-tab-registrations').disabled, true);
  assert.match(html, /<button id="rep-tab-registrations" class="tab" type="button" role="tab" aria-selected="false">Inscrições \(uma a uma\)<\/button>/);
});

// ---------- F2-I: fechamento da campanha ----------
const enrPath = `/api/reports/campaigns/${campaign}/enrollments`, boardsPath = `/api/reports/campaigns/${campaign}/boards`;
const closingEnr = { gerado_em: '2026-11-17T02:45:10Z', resumo: { elegiveis: 6, inscritos: 3, sem_inscricao: 3, cancelados: 2, vagas: 8, vagas_livres: 5 },
  etapas: [{ etapa: 'Etapa 1', ofertas: 2, capacidade: 8, inscritos: 3, livres: 5 }],
  ofertas: [{ professor: '=HYPERLINK("http://x")', etapa: 'Etapa 1', capacidade: 4, inscritos: 2, livres: 2, ativa: true, area: '@área' },
    { professor: 'Prof. Bento', etapa: 'Etapa 1', capacidade: 4, inscritos: 1, livres: 3, ativa: false, area: null }],
  sem_inscricao: [{ aluno: '-Eva Lima', turma: '3º B' }, { aluno: '+Fábio', turma: '3º B' }], sem_inscricao_truncado: false };
const closingBoards = { gerado_em: '2026-11-17T02:45:10Z', resumo: { projetos: 1, com_banca: 1, com_nota_final: 1, nota_media: 8.25, restritos: 0 },
  projetos: [{ aluno: '=Ana', orientador: 'Prof', etapa: 'E1', estado_projeto: 'enviado_banca', banca: 'enviada', data_banca: '2026-11-08T13:00:00Z', local: '@Sala 1', avaliacoes_confirmadas: 2,
    ausencias: 0, membros: 3, nota_final: 8.25, nota_maxima: 10, casas_decimais: 2, liberada: true, situacao: null, aprovacao_registrada_em: null, versao_final_confirmada_em: null }] };
function unzipSheets(buf) {
  const b = Buffer.from(buf), out = {};
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = b.readUInt32LE(end + 16);
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    const size = b.readUInt32LE(at + 24), nl = b.readUInt16LE(at + 28), local = b.readUInt32LE(at + 42);
    const name = b.slice(at + 46, at + 46 + nl).toString('utf8'), dataAt = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    out[name] = b.slice(dataAt, dataAt + size).toString('utf8'); at += 46 + nl + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return out;
}
async function closingUi(routes) {
  const xlsx = require('../public/xlsx-writer');
  const app = ui({ '/api/campaigns': campaigns, ...routes });
  await app.ready;
  app.ctx.window.sgtcaXlsx = xlsx;
  const files = captureDownloads(app);
  app.get('rep-campaign').value = campaign;
  app.get('rep-tab-closing').listeners.click();
  await app.get('rep-load').listeners.click(); await settle();
  return { app, files, xlsx };
}
test('tela (F2-I): fechamento junta os três relatórios, uma aba para cada, e baixa um só .xlsx', async () => {
  const { app, files, xlsx } = await closingUi({ [enrPath]: closingEnr, [regPath]: registrations(), [boardsPath]: closingBoards });
  assert.equal(app.get('rep-title').textContent, 'Fechamento da campanha');
  assert.equal(app.get('rep-tab-closing').attrs['aria-selected'], 'true'); assert.equal(app.get('rep-campaign-label').hidden, false);
  assert.deepEqual(app.calls.filter(c => c.startsWith('/api/reports')), [enrPath, regPath, boardsPath]);
  const out = app.get('rep-output'), t = texts(out);
  assert.ok(t.includes('Vagas livres') && t.includes('Sem inscrição'));
  assert.ok(t.some(x => /6 abas: Resumo, Inscrições, Vagas por orientador, Vagas por etapa, Sem inscrição, Bancas e notas/.test(x)));
  const btn = out.all().find(e => e.tagName === 'button');
  assert.equal(btn.textContent, 'Baixar fechamento (Excel)');
  btn.listeners.click();
  assert.equal(anchors(app)[0].download, 'fechamento-C-2026-2026-11-16.xlsx');
  assert.equal(files[0].type, xlsx.MIME);
  const z = unzipSheets(files[0].parts[0]);
  const names = [...z['xl/workbook.xml'].matchAll(/sheet name="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(names, ['Resumo', 'Inscrições', 'Vagas por orientador', 'Vagas por etapa', 'Sem inscrição', 'Bancas e notas']);
  for (let i = 1; i <= 6; i++) assert.doesNotMatch(z[`xl/worksheets/sheet${i}.xml`], /<f[ >]/, `aba ${i} sem fórmula`);
  const [resumo, insc, vagas, etapas, sem, bancas] = [1, 2, 3, 4, 5, 6].map(i => z[`xl/worksheets/sheet${i}.xml`]);
  assert.ok(resumo.includes('16/11/2026 23:45:10') && resumo.includes('Campanha 2026') && resumo.includes('C-2026'));
  assert.doesNotMatch(resumo, />Aviso</);
  // inscrições com data e hora, ordem numérica; vagas por orientador; quem não se inscreveu; bancas e notas
  assert.ok(insc.includes('Confirmada em (Brasília)') && insc.includes('12/11/2026 23:30:00') && insc.includes('<c r="A2"><v>1</v></c>'));
  assert.ok(vagas.includes('Prof. Bento') && vagas.includes('<c r="C2"><v>4</v></c>') && vagas.includes('>não<'));
  assert.ok(etapas.includes('Etapa 1') && etapas.includes('<c r="D2"><v>3</v></c>'));
  assert.ok(sem.includes('3º B') && bancas.includes('8,25'));
  // nada que comece com = + - @ vira fórmula: sempre texto
  for (const [sheet, v] of [[vagas, '=HYPERLINK(&quot;http://x&quot;)'], [vagas, '@área'], [sem, '-Eva Lima'], [sem, '+Fábio'], [bancas, '=Ana'], [bancas, '@Sala 1'], [insc, '=SOMA(A1:A9) desistência'], [insc, '+ trocou de turma'], [insc, '@x -y']])
    assert.ok(sheet.includes(`t="inlineStr"><is><t xml:space="preserve">${v}</t>`), v);
  assert.equal(app.get('rep-error').textContent, '');
});
test('tela (F2-I): campanha vazia ainda gera o arquivo; teto e restrição aparecem como aviso na tela e na aba Resumo', async () => {
  const emptyEnr = { ...closingEnr, resumo: { elegiveis: 0, inscritos: 0, sem_inscricao: 0, cancelados: 0, vagas: 0, vagas_livres: 0 }, etapas: [], ofertas: [], sem_inscricao: [], sem_inscricao_truncado: true };
  const reg = registrations({ truncado: true, resumo: { total: 1500, confirmadas: 1500, canceladas: 0 } });
  const { app, files } = await closingUi({ [enrPath]: emptyEnr, [regPath]: reg, [boardsPath]: { ...closingBoards, resumo: { ...closingBoards.resumo, restritos: 2 }, projetos: [] } });
  const warns = app.get('rep-output').all().filter(e => e.className === 'callout callout--warn').map(e => e.textContent);
  assert.equal(warns.length, 3);
  assert.ok(warns[0].startsWith('Inscrições: só as primeiras 5 de 1500'));
  app.get('rep-output').all().find(e => e.tagName === 'button').listeners.click();
  const z = unzipSheets(files[0].parts[0]);
  assert.equal([...z['xl/worksheets/sheet1.xml'].matchAll(/>Aviso</g)].length, 3);
  assert.doesNotMatch(z['xl/worksheets/sheet5.xml'], /<c r="A2"/, 'aba sem linhas só com cabeçalho');
  assert.equal(z['xl/workbook.xml'].match(/<sheet /g).length, 6);
});
test('tela (F2-I): sem permissão ou relatório incompleto, não há botão de baixar e nada é gravado', async () => {
  for (const routes of [{ [enrPath]: closingEnr, [regPath]: registrations() }, { [regPath]: registrations(), [boardsPath]: closingBoards }, { [enrPath]: closingEnr, [regPath]: { resumo: {} }, [boardsPath]: closingBoards }]) {
    const { app, files } = await closingUi(routes);
    assert.ok(app.get('rep-error').textContent.length > 0);
    assert.equal(app.get('rep-output').all().filter(e => e.tagName === 'button').length, 0);
    assert.equal(files.length, 0);
  }
});
test('HTTP (F2-I): o fechamento usa só as rotas de relatório da coordenação (401 sem login, 403 sem permissão)', async () => {
  const deny = async () => { throw new (require('../src/errors').HttpError)(403, 'SGTCA_PERMISSAO_NEGADA', 'Sua conta não tem acesso a este relatório.'); };
  const { base, close } = await server({ enrollments: deny, registrations: deny, boards: deny });
  try {
    for (const p of ['enrollments', 'registrations', 'boards']) {
      assert.equal((await fetch(`${base}/api/reports/campaigns/${campaign}/${p}`)).status, 401, p);
      assert.equal((await fetch(`${base}/api/reports/campaigns/${campaign}/${p}`, { headers: { Authorization: 'Bearer x' } })).status, 403, p);
    }
  } finally { await close(); }
});
test('página (F2-I): aba do fechamento no HTML, sem script embutido', () => {
  assert.match(html, /<button id="rep-tab-closing" class="tab" type="button" role="tab" aria-selected="false">Fechamento da campanha<\/button>/);
  assert.doesNotMatch(html, /<script(?![^>]*src=)|\son[a-z]+=/);
});

// ---------- F3-G: gráficos de barras e exportação ----------
const bars = out => out.all().filter(e => e.tagName === 'figure');
const segs = fig => fig.all().filter(e => e.tagName === 'i');
async function chartsUi(tab, routes, year) {
  const xlsx = require('../public/xlsx-writer');
  const app = ui({ '/api/campaigns': campaigns, ...routes });
  await app.ready;
  app.ctx.window.sgtcaXlsx = xlsx;
  const files = captureDownloads(app);
  app.get('rep-campaign').value = campaign;
  if (year) app.get('rep-year').value = year;
  app.get(`rep-tab-${tab}`).listeners.click();
  await app.get('rep-load').listeners.click(); await settle();
  return { app, files, xlsx, out: app.get('rep-output') };
}
test('gráficos (F3-G): vagas por etapa, situação e orientador — barras proporcionais, número escrito e tabela com os mesmos números', async () => {
  const { out } = await chartsUi('enrollments', { [enrPath]: closingEnr });
  const figs = bars(out);
  assert.deepEqual(figs.map(f => f.children[0].children[0].children[0].textContent), ['Vagas por etapa', 'Situação dos alunos elegíveis', 'Vagas por orientador']);
  const [etapa, alunos, prof] = figs;
  // etapa: 3 inscritos + 5 livres, a barra mais cheia ocupa 100% e as partes somam 100%
  assert.deepEqual(segs(etapa).map(i => i['--w']), ['37.50%', '62.50%']);
  assert.deepEqual(segs(etapa).map(i => i.className), ['hbars__seg--advance', 'hbars__seg--muted']);
  assert.ok(texts(etapa).includes('3 de 8 vagas ocupadas'));
  // situação: uma cor por estado (nunca só a cor: o texto diz o número e o nome)
  assert.deepEqual(segs(alunos).map(i => i.className), ['hbars__seg--ok', 'hbars__seg--warn', 'hbars__seg--danger']);
  assert.ok(texts(alunos).includes('Sem inscrição') && texts(alunos).includes('3 de 6 elegíveis'));
  // o nome de orientador entra como texto, mesmo se parecer fórmula ou HTML
  assert.ok(texts(prof).includes('=HYPERLINK("http://x")'));
  // alternativa acessível: lista rotulada, trilha escondida do leitor de tela, e tabela dentro de <details>
  assert.equal(etapa.all().find(e => e.tagName === 'ol').attrs['aria-label'], 'Vagas por etapa');
  assert.ok(etapa.all().filter(e => e.className === 'hbars__track').every(e => e.attrs['aria-hidden'] === 'true'));
  const det = etapa.all().find(e => e.tagName === 'details');
  assert.deepEqual(det.all().filter(e => e.tagName === 'th').map(e => e.textContent), ['Etapa', 'Inscritos', 'Vagas livres', 'Total']);
  assert.deepEqual(det.all().filter(e => e.tagName === 'td').map(e => e.textContent), ['Etapa 1', '3', '5', '8']);
  // sem "Exportar CSV" repetido: os botões dos gráficos têm nome próprio
  assert.equal(out.all().filter(e => e.textContent === 'Exportar CSV').length, 3);
});
test('gráficos (F3-G): exportar os números do gráfico em CSV e Excel, sem fórmulas; exportar a aba inteira em Excel com abas', async () => {
  const { app, out, files, xlsx } = await chartsUi('enrollments', { [enrPath]: closingEnr });
  const prof = bars(out)[2];
  prof.all().find(e => e.textContent === 'Baixar números (CSV)').listeners.click();
  const csv = files.at(-1).parts.join('');
  assert.ok(csv.startsWith('\ufeff"Orientador";"Inscritos";"Vagas livres";"Total"'));
  assert.match(csv, /"'=HYPERLINK\(""http:\/\/x""\)";"2";"2";"4"/);
  prof.all().find(e => e.textContent === 'Baixar números (Excel)').listeners.click();
  assert.equal(anchors(app).at(-1).download, 'grafico-vagas-por-orientador-C-2026.xlsx');
  assert.doesNotMatch(unzipSheets(files.at(-1).parts[0])['xl/worksheets/sheet1.xml'], /<f[ >]/);
  out.all().find(e => e.id === 'rep-book-download').listeners.click();
  assert.equal(anchors(app).at(-1).download, 'relatorio-inscricoes-e-vagas-C-2026.xlsx');
  assert.equal(files.at(-1).type, xlsx.MIME);
  const z = unzipSheets(files.at(-1).parts[0]);
  assert.deepEqual([...z['xl/workbook.xml'].matchAll(/sheet name="([^"]+)"/g)].map(m => m[1]), ['Resumo', 'Vagas por etapa', 'Vagas por orientador', 'Sem inscrição']);
  for (let i = 1; i <= 4; i++) assert.doesNotMatch(z[`xl/worksheets/sheet${i}.xml`], /<f[ >]/);
  assert.ok(z['xl/worksheets/sheet3.xml'].includes('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;http://x&quot;)</t>'));
});
test('gráficos (F3-G): campanha sem vagas e sem alunos mostra frase em vez de barras', async () => {
  const empty = { ...closingEnr, resumo: { elegiveis: 0, inscritos: 0, sem_inscricao: 0, cancelados: 0, vagas: 0, vagas_livres: 0 }, etapas: [], ofertas: [], sem_inscricao: [] };
  const { out } = await chartsUi('enrollments', { [enrPath]: empty });
  const [etapa, , prof] = bars(out);
  assert.equal(segs(etapa).length, 0); assert.ok(texts(etapa).includes('Nenhuma etapa com vagas nesta campanha.') && texts(prof).includes('Nenhuma oferta nesta campanha.'));
  assert.equal(etapa.all().some(e => e.tagName === 'button'), false, 'sem dados, sem exportar');
  assert.ok(!texts(out).includes('NaN') && !texts(out).includes('undefined'));
});
test('gráficos (F3-G): mais de 15 orientadores mostram 15 barras, o aviso e a tabela completa', async () => {
  const many = { ...closingEnr, ofertas: Array.from({ length: 20 }, (_, i) => ({ professor: `Prof ${i + 1}`, etapa: 'Etapa 1', capacidade: 4, inscritos: i % 5, livres: 4 - (i % 5), ativa: true, area: null })) };
  const { out } = await chartsUi('enrollments', { [enrPath]: many });
  const prof = bars(out)[2];
  assert.equal(prof.all().filter(e => e.className === 'hbars__row').length, 15);
  assert.ok(texts(prof).includes('Mostrando 15 de 20. Os números completos estão no quadro abaixo e na exportação.'));
  assert.equal(prof.all().find(e => e.tagName === 'details').all().filter(e => e.tagName === 'tr').length, 21);
});
test('gráficos (F3-G): inscrições por etapa vêm depois da lista e contam só o que foi listado', async () => {
  const { out } = await chartsUi('registrations', { [regPath]: registrations({ truncado: true }) });
  assert.equal(out.children.at(-1).tagName, 'figure');
  const fig = bars(out)[0];
  assert.deepEqual(fig.all().filter(e => e.tagName === 'td').map(e => e.textContent), ['Etapa 1', '3', '2', '5']);
  assert.ok(texts(fig).some(x => /conta só as 5 inscrições listadas/.test(x)));
});
test('gráficos (F3-G): bancas e notas — projetos por situação e notas por faixa em relação à nota máxima', async () => {
  const mk = (aluno, estado, nota, max) => ({ aluno, orientador: 'P', etapa: 'E1', estado_projeto: estado, banca: null, nota_final: nota, nota_maxima: max, casas_decimais: 1 });
  const boards = { gerado_em: '2026-11-08T23:00:00Z', resumo: { projetos: 5 }, projetos: [mk('A', 'enviado_banca', 9.5, 10), mk('B', 'enviado_banca', 7, 10), mk('C', 'aprovado', 4, 10), mk('D', 'aprovado', 50, 100), mk('E', 'inscrito', null, 10)] };
  const { out, files, xlsx } = await chartsUi('boards', { [boardsPath]: boards });
  const [sit, nota] = bars(out);
  assert.deepEqual(sit.all().filter(e => e.tagName === 'td').map(e => e.textContent), ['com a banca', '2', 'aprovado', '2', 'inscrito', '1']);
  assert.deepEqual(nota.all().filter(e => e.tagName === 'td').map(e => e.textContent), ['Menos de 50% da nota máxima', '1', 'De 50% a 69%', '1', 'De 70% a 89%', '1', '90% ou mais', '1']);
  assert.ok(texts(nota).includes('1 de 4 com nota final'));
  out.all().find(e => e.id === 'rep-book-download').listeners.click();
  const names = [...unzipSheets(files.at(-1).parts[0])['xl/workbook.xml'].matchAll(/sheet name="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(names, ['Projetos', 'Gráfico projetos por situação', 'Gráfico notas por faixa']);
});
test('gráficos (F3-G): sem nenhuma nota final, a faixa de notas diz isso e a aba exporta só o que existe', async () => {
  const { out, files } = await chartsUi('boards', { [boardsPath]: { gerado_em: '2026-11-08T23:00:00Z', resumo: { projetos: 1 }, projetos: [{ aluno: 'A', orientador: 'P', etapa: 'E1', estado_projeto: 'inscrito', nota_final: null }] } });
  assert.ok(texts(bars(out)[1]).includes('Nenhum projeto com nota final ainda.'));
  out.all().find(e => e.id === 'rep-book-download').listeners.click();
  const names = [...unzipSheets(files.at(-1).parts[0])['xl/workbook.xml'].matchAll(/sheet name="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(names, ['Projetos', 'Gráfico projetos por situação']);
});
test('gráficos (F3-G): acervo por ano e por área, maiores primeiro', async () => {
  const archive = { gerado_em: '2026-11-08T23:00:00Z', por_estado: [], publicados_por_ano: [{ ano: 2024, total: 3 }, { ano: 2025, total: 6 }], publicados_por_area: [{ area: 'História', total: 1 }, { area: 'Biologia', total: 4 }],
    tcas_aprovados: { total: 0 }, retiradas_pendentes: [] };
  const { out } = await chartsUi('archive', { '/api/reports/archive': archive });
  const [ano, area] = bars(out);
  assert.deepEqual(ano.all().filter(e => e.tagName === 'td').map(e => e.textContent), ['2024', '3', '2025', '6']);
  assert.deepEqual(area.all().filter(e => e.tagName === 'td').map(e => e.textContent), ['Biologia', '4', 'História', '1']);
  assert.deepEqual(segs(area).map(i => i['--w']), ['100.00%', '25.00%']);
});
test('página (F3-G): estilos dos gráficos usam só as cores do tema, sem script embutido nem cor fixa', () => {
  const css = html.slice(html.indexOf('.hbars {'), html.indexOf('.hbars__nums > summary:focus-visible'));
  assert.ok(css.length > 500);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgb\(/);
  for (const t of ['advance', 'ok', 'warn', 'danger', 'muted']) assert.match(css, new RegExp(`hbars__seg--${t}`));
  assert.doesNotMatch(html, /<script(?![^>]*src=)|\son[a-z]+=/);
});

test('tela (111, F4-P): a coordenação vê "Vaga garantida" na observação e o total no resumo; sem a marca, nada muda', async () => {
  const base = registrations();
  const marked = registrations({ vagas_garantidas: 1, inscricoes: base.inscricoes.map(i => ({ ...i, vaga_garantida: i.ordem === 5 })) });
  const app = ui({ '/api/campaigns': campaigns, [regPath]: marked });
  await app.ready;
  app.get('rep-campaign').value = campaign;
  app.get('rep-tab-registrations').listeners.click();
  await app.get('rep-load').listeners.click(); await settle();
  const out = app.get('rep-output'), t = texts(out);
  assert.ok(t.includes('Com vaga garantida'));
  const tbl = out.all().find(e => e.tagName === 'table');
  const rows = tbl.all().filter(e => e.tagName === 'tr').slice(1).map(r => r.children.map(c => c.textContent));
  assert.equal(rows[4][9], 'Vaga garantida');
  assert.equal(rows[0][9], 'Reativada pela coordenação em 15/11/2026 09:00:00');
  assert.ok(!t.some(x => /motivo da vaga|autis/i.test(x)));
  const plain = ui({ '/api/campaigns': campaigns, [regPath]: base });
  await plain.ready;
  plain.get('rep-campaign').value = campaign;
  plain.get('rep-tab-registrations').listeners.click();
  await plain.get('rep-load').listeners.click(); await settle();
  assert.ok(!texts(plain.get('rep-output')).includes('Com vaga garantida'));
});

// ---------- 126: vaga garantida no Resumo e bancas por local ----------
async function tabUi(name, path, data) {
  const app = ui({ '/api/campaigns': campaigns, [path]: data }); await app.ready;
  app.ctx.window.sgtcaXlsx = require('../public/xlsx-writer');
  const files = captureDownloads(app);
  app.get('rep-campaign').value = campaign;
  app.get(`rep-tab-${name}`).listeners.click();
  await app.get('rep-load').listeners.click(); await settle();
  return { app, files, out: app.get('rep-output'), byText: label => app.get('rep-output').all().find(e => e.tagName === 'button' && e.textContent === label) };
}
const sheetNames = z => [...z['xl/workbook.xml'].matchAll(/sheet name="([^"]+)"/g)].map(m => m[1]);

test('126: o Resumo do Excel de Inscrições e vagas traz "Com vaga garantida"; sem o dado, a linha não aparece', async () => {
  for (const [value, inSheet, onScreen] of [[2, true, true], [0, true, false], [undefined, false, false]]) {
    const { files, out, byText } = await tabUi('enrollments', enrPath, { ...closingEnr, resumo: { ...closingEnr.resumo, vagas_garantidas: value } });
    assert.equal(texts(out).includes('Com vaga garantida'), onScreen, String(value));
    byText('Exportar tudo desta aba (Excel)').listeners.click();
    const resumo = unzipSheets(files.at(-1).parts[0])['xl/worksheets/sheet1.xml'];
    assert.equal(resumo.includes('Com vaga garantida'), inSheet, String(value));
    if (inSheet) assert.match(resumo, new RegExp(`Com vaga garantida</t></is></c><c r="B8"><v>${value}</v>`));
  }
});

const placeBoard = (aluno, data_banca, fim_banca, local, extra = {}) => ({ aluno, orientador: 'Prof', etapa: 'E1', estado_projeto: 'enviado_banca', restrito: false, banca: 'enviada', data_banca, fim_banca, local, ...extra });
const placeData = { gerado_em: '2026-12-01T12:00:00Z', resumo: {}, projetos: [
  placeBoard('Carla', '2026-12-08T14:00:00Z', '2026-12-08T14:40:00Z', 'Sala 10'),
  placeBoard('=Bruno', '2026-12-08T13:00:00Z', '2026-12-08T13:40:00Z', 'auditorio  central'),
  placeBoard('Ana', '2026-12-08T12:00:00Z', '2026-12-08T12:40:00Z', 'Auditório Central'),
  placeBoard('Davi', '2026-12-09T01:30:00Z', null, 'Sala 2'),
  placeBoard('Eva', null, null, null, { banca: 'preparada' }),
  placeBoard('Fábio', null, null, null, { banca: 'sem_banca' }),
  placeBoard('Gina', null, null, null, { banca: null, restrito: true }),
] };

test('126: bancas por local separa por lugar, em ordem de horário (Brasília), junta grafias iguais e avisa quem ficou de fora', async () => {
  const { app, out } = await tabUi('places', boardsPath, placeData);
  assert.equal(app.get('rep-title').textContent, 'Bancas por local');
  assert.deepEqual(app.calls.filter(c => c.startsWith('/api/reports')), [boardsPath]);
  const sections = out.children.filter(c => c.tagName === 'section');
  const rowsOf = s => s.all().filter(e => e.tagName === 'tr').slice(1).map(r => r.children.map(c => c.textContent));
  assert.deepEqual(sections.map(s => s.all().find(e => e.tagName === 'h3').textContent), ['auditorio central', 'Sala 2', 'Sala 10', 'Bancas sem data marcada']);
  assert.deepEqual(rowsOf(sections[0]).map(r => r.slice(1)), [['09:00', '09:40', 'Ana'], ['10:00', '10:40', '=Bruno']]);
  assert.match(rowsOf(sections[0])[0][0], /08\/12\/2026/);
  assert.match(rowsOf(sections[1])[0][0], /08\/12\/2026/, 'o dia é o de Brasília'); assert.deepEqual(rowsOf(sections[1])[0].slice(1), ['22:30', '', 'Davi']);
  assert.deepEqual(rowsOf(sections[3]), [['Eva']]);
  const t = texts(out); assert.ok(t.some(x => /1 projeto\(s\) ficaram de fora/.test(x))); assert.ok(!t.includes('Gina') && !t.includes('Fábio'));
});

test('126: bancas por local exporta tudo em CSV e em Excel (uma aba por local), sem fórmula; campanha sem datas explica', async () => {
  const { app, files, byText } = await tabUi('places', boardsPath, placeData);
  byText('Exportar todos os locais (CSV)').listeners.click();
  const csv = files.at(-1).parts.join('');
  assert.equal(anchors(app).at(-1).download, 'bancas-por-local-C-2026.csv');
  assert.match(csv, /"Local";"Data";"Início";"Término";"Aluno"/); assert.match(csv, /"'=Bruno"/); assert.equal(csv.split('\r\n').length, 5);
  byText('Exportar todos os locais (Excel)').listeners.click();
  assert.equal(anchors(app).at(-1).download, 'bancas-por-local-C-2026.xlsx');
  const z = unzipSheets(files.at(-1).parts[0]);
  assert.deepEqual(sheetNames(z), ['Todos os locais', 'auditorio central', 'Sala 2', 'Sala 10', 'Sem data']);
  for (let i = 1; i <= 5; i++) assert.doesNotMatch(z[`xl/worksheets/sheet${i}.xml`], /<f[ >]/);
  const empty = await tabUi('places', boardsPath, { ...placeData, projetos: [placeData.projetos[5]] });
  assert.ok(texts(empty.out).includes('Nenhuma banca desta campanha tem data marcada.')); assert.equal(empty.byText('Exportar todos os locais (CSV)'), undefined);
});
