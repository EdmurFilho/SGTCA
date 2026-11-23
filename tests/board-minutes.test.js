'use strict';
// F4-C (103): ata da banca sob demanda em Relatórios. Serviço, rotas, tela e página.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createApp } = require('../src/app');
const { createReportsService } = require('../src/services/reports-service');
const { createPickerSearchService } = require('../src/services/picker-search-service');
const silent = { log() {}, error() {} };
const userId = '11111111-1111-4111-8111-111111111111', campaign = '22222222-2222-4222-8222-222222222222', project = '33333333-3333-4333-8333-333333333333';
const config = { nodeEnv: 'test', serveStatic: true, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://example.test', supabaseAnonKey: 'anon' };

const ready = (extra = {}) => ({ pronta: true, gerado_em: '2026-11-22T13:05:00Z', campanha: { nome: 'Campanha 2026', codigo: 'C-2026' },
  aluno: 'Ana Júlia Conceição', tema: 'Água e cidade: o rio que passa pela escola', orientador: 'Profa. Ângela', etapa: 'Etapa 3',
  agenda: { inicio: '2026-11-20T17:00:00Z', fim: '2026-11-20T18:00:00Z', local: 'Sala 3', formato: 'presencial' },
  membros: [{ posicao: 'orientador', nome: 'Profa. Ângela', estado: 'confirmada', nota: 7 }, { posicao: 'especialista', nome: 'Dra. Bia', estado: 'confirmada', nota: 9 },
    { posicao: 'terceiro', nome: 'Prof. Caio', estado: 'impedido', nota: null }],
  nota_final: 8, nota_maxima: 10, casas_decimais: 1, situacao: 'nao_registrada', ...extra });
const gw = (answer, calls = []) => ({ async withActor(who, fn) { calls.push(who); return fn({ async query(sql, values) { calls.push({ sql, values }); return { rows: [{ resultado: answer, r: answer }] }; } }); } });

test('serviço (103): chama gerar_ata_banca, devolve só os campos da ata e recusa formato estranho', async () => {
  const calls = [];
  const out = await createReportsService({ gateway: gw({ ...ready(), parecer: 'SEGREDO', membros: ready().membros.map(m => ({ ...m, notas: [{ ordem: 1, comentario: 'SEGREDO' }] })) }, calls) })
    .boardMinutes({ userId, campaignId: campaign, projectId: project });
  assert.deepEqual(calls[1], { sql: 'SELECT sgtca.gerar_ata_banca($1::uuid,$2::uuid) AS resultado', values: [campaign, project] });
  assert.doesNotMatch(JSON.stringify(out), /SEGREDO|parecer|notas/);
  assert.deepEqual(out.membros.map(m => [m.posicao, m.nota]), [['orientador', 7], ['especialista', 9], ['terceiro', null]]);
  const pending = await createReportsService({ gateway: gw({ pronta: false, falta: 'avaliacoes_pendentes', presentes: 3, confirmadas: 1, aluno: 'X' }) }).boardMinutes({ userId, campaignId: campaign, projectId: project });
  assert.deepEqual(pending, { pronta: false, falta: 'avaliacoes_pendentes', presentes: 3, confirmadas: 1 });
  // F4-R2 (M-3): ata de trabalho sem tema sai normalmente (tema null), sem 503.
  const semTema = await createReportsService({ gateway: gw(ready({ tema: null })) }).boardMinutes({ userId, campaignId: campaign, projectId: project });
  assert.equal(semTema.pronta, true); assert.equal(semTema.tema, null);
  for (const bad of [null, { pronta: false, falta: 'outra' }, ready({ tema: 5 }), ready({ situacao: 'talvez' }), ready({ nota_final: null }), ready({ membros: [{ posicao: 'chefe', nome: 'X' }] }),
    ready({ membros: [1, 2, 3, 4] }), ready({ aluno: 5 })]) {
    await assert.rejects(createReportsService({ gateway: gw(bad) }).boardMinutes({ userId, campaignId: campaign, projectId: project }), e => e.status === 503);
  }
  for (const [m, st] of [['ATA_PROJETO_NAO_ENCONTRADO', 404], ['ATA_ENTRADA_INVALIDA', 400], ['SGTCA_ACESSO_NEGADO', 403], ['SGTCA_CAMPANHA_NAO_ENCONTRADA', 404], ['outra', 503]]) {
    const failing = { async withActor() { throw Object.assign(new Error(m), { code: 'P0001' }); } };
    await assert.rejects(createReportsService({ gateway: failing }).boardMinutes({ userId, campaignId: campaign, projectId: project }), e => e.status === st && !/P0001|SGTCA_|ATA_/.test(e.message));
  }
});

test('busca do seletor (103): buscar_atas_banca com campanha e texto; só id, rótulo e detalhe saem', async () => {
  const calls = [];
  const out = await createPickerSearchService({ gateway: gw({ itens: [{ id: project, rotulo: 'Ana', detalhe: 'Tema · ata disponível', extra: 'x' }], mais: false }, calls) })
    .boardMinutesProjects({ userId }, { campaignId: campaign, q: 'ana' });
  assert.equal(calls[1].sql, 'SELECT sgtca.buscar_atas_banca($1::uuid,$2::text) AS r');
  assert.deepEqual(calls[1].values, [campaign, 'ana']);
  assert.deepEqual(out, { itens: [{ id: project, rotulo: 'Ana', detalhe: 'Tema · ata disponível' }], mais: false });
});

async function server(deps) {
  const service = { async authenticate() { return { userId }; }, async getMyNavigation() { return { perfil: { id: userId }, itens: [] }; } };
  const app = createApp({ config, service, logger: silent, ...deps });
  const s = await new Promise(r => { const v = app.listen(0, '127.0.0.1', () => r(v)); });
  return { base: `http://127.0.0.1:${s.address().port}`, close: () => new Promise(r => s.close(r)) };
}
test('HTTP (103): ata exige sessão, campanha e aluno válidos, responde sem cache; busca do seletor pela campanha', async () => {
  const calls = [];
  const reportsService = { async boardMinutes(i) { calls.push(['ata', i]); return ready(); } };
  const pickerSearchService = { async boardMinutesProjects(actor, i) { calls.push(['busca', i]); return { itens: [], mais: false }; } };
  const { base, close } = await server({ reportsService, pickerSearchService });
  const auth = { Authorization: 'Bearer x' };
  try {
    assert.equal((await fetch(`${base}/api/reports/campaigns/${campaign}/board-minutes/${project}`)).status, 401);
    assert.equal(calls.length, 0);
    assert.equal((await fetch(`${base}/api/reports/campaigns/x/board-minutes/${project}`, { headers: auth })).status, 400);
    assert.equal((await fetch(`${base}/api/reports/campaigns/${campaign}/board-minutes/nada`, { headers: auth })).status, 400);
    assert.equal(calls.length, 0);
    const r = await fetch(`${base}/api/reports/campaigns/${campaign.toUpperCase()}/board-minutes/${project.toUpperCase()}`, { headers: auth });
    assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal((await r.json()).data.aluno, 'Ana Júlia Conceição');
    assert.deepEqual(calls.at(-1), ['ata', { userId, requestId: calls.at(-1)[1].requestId, campaignId: campaign, projectId: project }]);
    assert.equal((await fetch(`${base}/api/busca/atas-banca?campanha=${campaign}&q=an`, { headers: auth })).status, 200);
    assert.deepEqual(calls.at(-1), ['busca', { campaignId: campaign, q: 'an' }]);
    assert.equal((await fetch(`${base}/api/busca/atas-banca?campanha=${campaign}&q=a`, { headers: auth })).status, 400);
    assert.equal((await fetch(`${base}/api/busca/atas-banca?q=ana`, { headers: auth })).status, 400);
  } finally { await close(); }
  const off = await server({});
  try { assert.equal((await fetch(`${off.base}/api/reports/campaigns/${campaign}/board-minutes/${project}`, { headers: auth })).status, 503); } finally { await off.close(); }
});

// ---------- tela ----------
const script = fs.readFileSync('public/reports.js', 'utf8');
const html = fs.readFileSync('relatorios.html', 'utf8');
class El { constructor(t = 'div') { this.tagName = t; this.children = []; this.listeners = {}; this.textContent = ''; this.hidden = false; this.value = ''; this.disabled = false; this.attrs = {}; }
  append(...x) { this.children.push(...x); } replaceChildren(...x) { this.children = x; } addEventListener(n, f) { this.listeners[n] = f; } focus() {}
  setAttribute(k, v) { this.attrs[k] = v; } click() { this.clicked = true; } remove() {} all() { return this.children.flatMap(c => [c, ...c.all()]); } }
const texts = n => [n.textContent, ...n.children.flatMap(texts)];
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(setImmediate); };
const campaigns = { campanhas: [{ id: campaign, nome: 'Campanha 2026', codigo: 'C-2026', acoes: { gerenciar: true } }] };
const ataPath = `/api/reports/campaigns/${campaign}/board-minutes/${project}`;
function ui(routes) {
  const nodes = {}; const get = k => (nodes[k] ||= new El());
  const calls = [], classes = new Set(), printed = [];
  const body = new El('body'); body.classList = { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) };
  const ctx = vm.createContext({ setTimeout,
    window: { metis: { pronto: Promise.resolve({ perfil: { nome: 'U' }, menu: [], itens: [] }), cliente: { auth: { async getSession() { return { data: { session: { access_token: 't', user: { id: 'u' } } } }; }, onAuthStateChange() {} } } },
      addEventListener() {}, print() { printed.push(1); }, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} } },
    document: { getElementById: get, createElement: t => new El(t), body },
    fetch: async url => {
      calls.push(url);
      const r = routes[url]; const data = typeof r === 'function' ? r() : r;
      return { ok: data !== undefined, status: data !== undefined ? 200 : 403, json: async () => (data !== undefined ? { data } : { error: 'Sua conta não tem acesso a este relatório.' }) };
    } });
  vm.runInContext(script, ctx);
  return { get, calls, classes, printed, ready: ctx.window.sgtcaReportsReady };
}
async function openMinutes(routes) {
  const app = ui({ '/api/campaigns': campaigns, ...routes });
  await app.ready;
  app.get('rep-campaign').value = campaign;
  app.get('rep-tab-minutes').listeners.click();
  return app;
}

test('tela (103): aba "Ata da banca" mostra o seletor e "Gerar ata"; sem aluno escolhido não chama o servidor', async () => {
  const app = await openMinutes({});
  assert.equal(app.get('rep-title').textContent, 'Ata da banca');
  assert.equal(app.get('rep-minutes-field').hidden, false); assert.equal(app.get('rep-minutes-intro').hidden, false);
  assert.equal(app.get('rep-campaign-label').hidden, false);
  assert.equal(app.get('rep-load').textContent, 'Gerar ata');
  const before = app.calls.length;
  await app.get('rep-load').listeners.click(); await settle();
  assert.match(app.get('rep-error').textContent, /Escolha o aluno/);
  assert.equal(app.calls.length, before);
  app.get('rep-tab-boards').listeners.click();
  assert.equal(app.get('rep-minutes-field').hidden, true); assert.equal(app.get('rep-load').textContent, 'Gerar relatório');
});

test('tela (103): ata pronta — agenda, aluno, tema, orientador, três membros com nota e assinatura, nota final e situação; imprimir', async () => {
  const app = await openMinutes({ [ataPath]: ready() });
  app.get('rep-minutes-project').value = project;
  await app.get('rep-load').listeners.click(); await settle();
  const out = app.get('rep-output'), t = texts(out);
  const sheet = out.all().find(e => e.className === 'ata');
  assert.ok(sheet, 'folha da ata');
  for (const x of ['Ata da banca de avaliação', 'Ana Júlia Conceição', 'Água e cidade: o rio que passa pela escola', 'Profa. Ângela', '20 de novembro de 2026', '14h00 às 15h00',
    'Sala 3 · apresentação presencial', 'Dra. Bia', 'Prof. Caio', '7,0', '9,0', 'Impedido(a)', '8,0 de 10,0', 'Ainda não registrada no METIS', 'Campanha 2026 (C-2026)']) assert.ok(t.includes(x), x);
  assert.equal(sheet.all().filter(e => e.className === 'ata__assina').length, 3);
  assert.equal(sheet.all().find(e => e.tagName === 'img').src, '/assets/brand/metis-horizontal-claro.svg');
  assert.ok(!t.some(x => /undefined|null|NaN/.test(x)));
  assert.ok(app.classes.has('imprime-ata'));
  out.all().find(e => e.id === 'rep-minutes-print').listeners.click();
  assert.equal(app.printed.length, 1);
  assert.match(app.get('rep-generated').textContent, /22\/11\/2026/);
  app.get('rep-tab-boards').listeners.click();
  assert.equal(app.classes.has('imprime-ata'), false);
  assert.equal(app.get('rep-output').children.length, 0);
});

test('tela (103): situação registrada e agenda sem data deixam linhas para preencher à mão', async () => {
  const app = await openMinutes({ [ataPath]: ready({ situacao: 'aprovado', agenda: { inicio: null, fim: null, local: null, formato: null } }) });
  app.get('rep-minutes-project').value = project;
  await app.get('rep-load').listeners.click(); await settle();
  const t = texts(app.get('rep-output'));
  assert.ok(t.includes('Aprovado') && t.includes('____/____/________') && t.includes('____h____'));
});

test('tela (103): sem resultado, diz em frase o que falta e não monta a ata', async () => {
  for (const [falta, re] of [['avaliacoes_pendentes', /faltam notas confirmadas \(1 de 3 membros presentes confirmaram\)/], ['sem_banca', /não tem banca composta/],
    ['banca_nao_enviada', /ainda não foi enviado à banca/], ['sem_modelo', /modelo de avaliação/], ['calculo_invalido', /não pôde ser calculada/]]) {
    const app = await openMinutes({ [ataPath]: { pronta: false, falta, presentes: falta === 'avaliacoes_pendentes' ? 3 : null, confirmadas: falta === 'avaliacoes_pendentes' ? 1 : null } });
    app.get('rep-minutes-project').value = project;
    await app.get('rep-load').listeners.click(); await settle();
    const out = app.get('rep-output');
    assert.ok(texts(out).some(x => re.test(x)), falta);
    assert.equal(out.all().some(e => e.className === 'ata'), false);
    assert.equal(app.classes.has('imprime-ata'), false);
    assert.equal(app.get('rep-generated').textContent, '');
  }
  const denied = await openMinutes({});
  denied.get('rep-minutes-project').value = project;
  await denied.get('rep-load').listeners.click(); await settle();
  assert.match(denied.get('rep-error').textContent, /não tem acesso/);
});

test('página (103): seletor com a marcação do componente, script do seletor antes de reports.js, impressão A4 só da folha', () => {
  assert.match(html, /<button id="rep-tab-minutes" class="tab" type="button" role="tab" aria-selected="false">Ata da banca<\/button>/);
  assert.match(html, /<div class="picker" id="rep-minutes-picker">[\s\S]*role="combobox"[\s\S]*<div class="picker__list" hidden><\/div><input type="hidden" id="rep-minutes-project"/);
  assert.ok(html.indexOf('/assets/metis-picker.js') > 0 && html.indexOf('/assets/metis-picker.js') < html.indexOf('/assets/reports.js'));
  assert.match(html, /@page ata \{ size: A4; margin: 0; \}/);
  assert.match(html, /@media print \{[\s\S]*body\.imprime-ata \.rep-chrome[\s\S]*page: ata/);
  assert.doesNotMatch(html, /<script(?![^>]*src=)|\son[a-z]+=|SGTCA/);
});

test('migração 103: só leitura de resultado sem detalhes, evento sem nomes e frase na auditoria', () => {
  const sql = fs.readFileSync('database/migrations/202611220103_board_minutes.sql', 'utf8');
  assert.match(sql, /_resultado_banca\(r\.id_banca,false\)/);
  assert.doesNotMatch(sql, /_resultado_banca\([^)]*true\)|historico_avaliacao_banca|notas_avaliacao_banca|\.parecer/);
  assert.match(sql, /_registrar_evento\(v_ator,'relatorio\.ata_banca_gerada','banca',r\.id_banca,'\{\}'::jsonb\)/);
  assert.match(sql, /_exigir_gestao_campanha_065\(p_id_campanha,true\)/);
  assert.match(sql, /'banca\.gerenciar',ARRAY\['ciclo','campanha','projeto','banca'\]/);
  assert.doesNotMatch(sql, /_possui_permissao\s*\(\s*p_ator|CREATE (OR REPLACE )?FUNCTION sgtca\._possui_permissao/);
  const { frase } = require('../public/audit-phrases.js');
  assert.equal(typeof frase, 'function');
  assert.match(fs.readFileSync('public/audit-phrases.js', 'utf8'), /'relatorio\.ata_banca_gerada': \(\) => 'gerou a ata de uma banca'/);
});
