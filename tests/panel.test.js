'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const express = require('express');
const { panelRouter } = require('../src/routes/panel');
const { createPanelService } = require('../src/services/panel-service');
const { recentMfa } = require('../src/infra/auth-context');

const ACTOR = '123e4567-e89b-42d3-a456-426614174000', ID = '123e4567-e89b-42d3-a456-426614174001';
const SESSION = 'A'.repeat(43);

test('071 rotas do painel: sessão do navegador obrigatória, lista fechada de ações, confirmação, sha do deploy', async () => {
    const seen = [];
    const service = new Proxy({}, { get: (t, name) => async (...args) => { seen.push([name, ...args.slice(1)]); return { ok: true }; } });
    const app = express(); app.use(express.json());
    app.use((req, res, next) => { req.requestId = 'r'; next(); });
    app.use('/api', panelRouter({ panelService: service, authenticate: (req, res, next) => { req.auth = { userId: ACTOR }; next(); } }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ code: error.code }));
    const srv = http.createServer(app); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}/api/panel`;
    const post = (p, body, session = SESSION) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(session ? { 'x-sgtca-painel': session } : {}) }, body: JSON.stringify(body) });
    try {
        assert.equal((await fetch(`${base}/state`)).status, 403, 'sem sessão do painel');
        assert.equal((await fetch(`${base}/state`, { headers: { 'x-sgtca-painel': 'curta' } })).status, 403);
        assert.equal((await fetch(`${base}/state`, { headers: { 'x-sgtca-painel': SESSION } })).status, 200);
        assert.equal((await post('/requests', { acao: 'apagar_tudo', confirmacao: 'apagar_tudo' })).status, 400);
        assert.equal((await post('/requests', { acao: 'aprovar_deploy', confirmacao: 'aprovar_deploy' })).status, 400, 'deploy sem sha');
        assert.equal((await post('/requests', { acao: 'aprovar_deploy', parametro: 'abc; rm -rf /', confirmacao: 'aprovar_deploy' })).status, 400);
        assert.equal((await post('/requests', { acao: 'backup_agora', parametro: 'a'.repeat(40), confirmacao: 'backup_agora' })).status, 400);
        assert.equal((await post('/requests', { acao: 'aprovar_deploy', parametro: 'a'.repeat(40), confirmacao: 'aprovar_deploy' })).status, 200);
        assert.deepEqual(seen.at(-1), ['request', SESSION, { acao: 'aprovar_deploy', parametro: 'a'.repeat(40), confirmacao: 'aprovar_deploy' }]);
        assert.equal((await post(`/accounts/${ID}/delete`, { confirmacao: 'sim' })).status, 400);
        assert.equal((await post(`/accounts/${ID}/delete`, { confirmacao: 'excluir_conta' })).status, 200);
        assert.equal((await post('/activate', { codigo: 'ABCD' })).status, 400);
        assert.equal((await post('/activate', { codigo: 'ABCD-EFGH-JKLM' })).status, 200);
    } finally { await new Promise(r => srv.close(r)); }
});

test('071 serviço: excluir conta anonimiza no banco ANTES de apagar o login; erros traduzidos', async () => {
    const order = [];
    const gateway = { async withActor(who, fn) { return fn({ async query(sql) { order.push(sql.match(/sgtca\.(\w+)/)[1]); return { rows: [{ r: { id: ID, excluida: true } }] }; } }); } };
    const service = createPanelService({ gateway, authAdmin: { deleteUser: async id => order.push('auth:' + id) }, logger: { warn() {} } });
    assert.deepEqual(await service.deleteAccount({ userId: ACTOR }, SESSION, ID, 'excluir_conta'), { id: ID, excluida: true, loginRemovido: true });
    assert.deepEqual(order, ['painel_excluir_conta', 'auth:' + ID]);
    const banned = [];
    const failing = createPanelService({ gateway, authAdmin: { deleteUser: async () => { throw new Error('auth fora'); }, setBanned: async (id, b) => banned.push([id, b]) }, logger: { warn() {} } });
    assert.equal((await failing.deleteAccount({ userId: ACTOR }, SESSION, ID, 'excluir_conta')).loginRemovido, false);
    assert.deepEqual(banned, [[ID, true]], 'sem apagar, o login fica bloqueado');
    const denied = createPanelService({ gateway: { async withActor() { throw Object.assign(new Error('PAINEL_RISCO_INATIVO'), { code: 'P0001' }); } }, authAdmin: {} });
    await assert.rejects(denied.request({ userId: ACTOR }, SESSION, { acao: 'reiniciar_api' }), e => e.status === 403 && e.code === 'PAINEL_RISCO_INATIVO');
});

test('071 verificação recente: só carimbo TOTP de até 5 minutos', () => {
    const jwt = p => `x.${Buffer.from(JSON.stringify(p)).toString('base64url')}.y`;
    const now = 1_800_000_000;
    assert.equal(recentMfa(jwt({ amr: [{ method: 'totp', timestamp: now - 60 }] }), now), true);
    assert.equal(recentMfa(jwt({ amr: [{ method: 'totp', timestamp: now - 400 }] }), now), false);
    assert.equal(recentMfa(jwt({ amr: [{ method: 'password', timestamp: now }] }), now), false);
    assert.equal(recentMfa('lixo', now), false);
});

test('071 scripts root do painel: código só no terminal do root, segredos por variável, agente com lista fechada', () => {
    const cli = fs.readFileSync('deploy/sbin/sgtca-painel', 'utf8'), agent = fs.readFileSync('deploy/sbin/sgtca-painel-agente', 'utf8');
    for (const s of [cli, agent]) { assert.match(s, /set -Eeuo pipefail/); assert.match(s, /\[\[ \$EUID -eq 0 \]\]|systemctl/); assert.doesNotMatch(s, /source |cat .*\.env/); }
    assert.match(cli, /sha256sum/); assert.match(cli, /unset codigo/);
    assert.match(agent, /paused_reason/); assert.match(agent, /migracao-nova/);
    assert.match(agent, /\[\[ \$param =~ \^\[0-9a-f\]\{40\}\$ \]\]/);
    const cases = agent.slice(agent.indexOf('case $acao in\n  backup_agora'));
    for (const cmd of cases.match(/roda \d+ [^\n;]+/g).map(c => c.trim())) assert.match(cmd, /^roda \d+ systemctl (start|restart) sgtca-[a-z-]+\.service$/, cmd);
    // Aprovar deploy só pelo modo restrito do sgtca-deploy, e conferindo a release publicada depois.
    assert.match(agent, /executa 3600 \/usr\/local\/sbin\/sgtca-deploy --approve-migration "\$param"/);
    assert.doesNotMatch(agent, /sgtca-deploy --approve "/);
    assert.match(agent, /state deployed\)" == "\$param"/);
    // A senha do banco não é exportada para os comandos dos pedidos; uma execução por vez; limpeza da fila.
    assert.doesNotMatch(agent, /export PGPASSWORD/); assert.match(agent, /env -u PGPASSWORD/);
    assert.match(agent, /flock -n 9/); assert.match(agent, /interval '70 minutes'/);
    assert.match(agent, /l\.id_usuario = x\.id_usuario/); assert.match(agent, /sessoes_validas_desde >= x\.criado_em/);
});
