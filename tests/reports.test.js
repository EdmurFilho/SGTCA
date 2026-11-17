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
  assert.match(html, /<metis-shell atual="relatorios" trilha="Acompanhar \/ Relatórios">/); assert.match(html, /class="tabs" role="tablist"/);
  assert.doesNotMatch(html, /campaign-admin\.css|Voltar ao início|SGTCA/);
  assert.ok(html.indexOf('/assets/xlsx-writer.js') < html.indexOf('/assets/reports.js'));
});
