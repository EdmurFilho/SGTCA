'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createPermissionsService } = require('../src/services/permissions-service');
const { createAccessAdminMemory, managerId } = require('./helpers/access-admin-memory.cjs');
const personId = '123e4567-e89b-42d3-a456-426614174000';
const entryId = '123e4567-e89b-42d3-a456-426614174001';
const person = { id: personId, nome: 'Pessoa <sintética>', ativo: true };
const model = { acoes: ['pesquisar_pessoas','consultar_acessos'], funcoes: [{ codigo: 'gestor_acessos', nome: 'Gestão de acessos', ativa: true }], permissoes: [{ codigo: 'permissoes.gerenciar', ativa: true }], tipos_escopo: ['global','ciclo','turma','campanha','projeto','banca'] };
const entry = { id: entryId, tipo: 'funcao', funcao: 'gestor_acessos', escopo_tipo: 'global', escopo_id: null, escopo_rotulo: 'Escola inteira', inicia_em: '2026-10-01T00:00:00Z', termina_em: null, revogada_em: null, situacao: 'vigente' };
function serviceFor(data, calls = []) {
    return createPermissionsService({ gateway: { async withActor(actor, callback) { calls.push(actor); return callback({ async query(sql, values) { calls.push({ sql, values }); return { rows: [{ resultado: structuredClone(data) }] }; } }); } } });
}
const actor = { userId: managerId, requestId: 'access.test' };
test('F04 modelos e páginas usam gateway contextual e projetam apenas campos mínimos', async () => {
    const calls = [], service = serviceFor({ ...model, motivo: 'privado' }, calls);
    assert.deepEqual(await service.getAdminModel(actor), model); assert.deepEqual(calls[0], actor); assert.match(calls[1].sql, /modelo_painel_acessos\(\) AS resultado/);
    const search = serviceFor({ pessoas: [{ ...person, email: 'privado', cpf: 'privado' }], proximo_cursor: null }, calls);
    assert.deepEqual(await search.searchPeople({ ...actor, search: '%_', limit: 20, cursor: null }), { pessoas: [person], proximo_cursor: null }); assert.deepEqual(calls.at(-1).values, ['%_',20,null]);
    const detail = serviceFor({ pessoa: { ...person, email: 'privado' }, atribuicoes: [{ ...entry, motivo: 'privado', autor: 'privado' }], bloqueios: [], proximo_cursor_funcao: null, proximo_cursor_bloqueio: null }, calls);
    const result = await detail.getPersonAccess({ ...actor, personId, limit: 20, functionCursor: null, blockCursor: null });
    assert.deepEqual(result.atribuicoes, [entry]); assert.deepEqual(result.pessoa, person); assert.deepEqual(calls.at(-1).values, [personId,20,null,null]);
});
test('F04 datas legadas null e infinitas mantêm situação autoritativa sem inventar data', async () => {
    for (const value of [null, 'infinity', '-infinity', '2026-10-01T00:00:00+00:00']) {
        const data = { pessoa: person, atribuicoes: [{ ...entry, inicia_em: value, termina_em: value, revogada_em: value, situacao: 'expirada' }], bloqueios: [], proximo_cursor_funcao: null, proximo_cursor_bloqueio: null };
        const result = await serviceFor(data).getPersonAccess({ ...actor, personId, limit: 20, functionCursor: null, blockCursor: null }); assert.equal(result.atribuicoes[0].inicia_em, value); assert.equal(result.atribuicoes[0].situacao, 'expirada');
    }
});
test('F04 respostas malformadas falham fechadas sem vazar conteúdo ou ampliar ações', async () => {
    for (const data of [{ ...model, acoes: [...model.acoes,'atribuir_funcao'] }, { ...model, funcoes: [{ ...model.funcoes[0], ativa: null }] }, { ...model, tipos_escopo: [...model.tipos_escopo,'escola'] }]) await assert.rejects(serviceFor(data).getAdminModel(actor), { status: 503 });
    for (const data of [{ pessoas: [{ ...person, ativo: null }], proximo_cursor: null }, { pessoas: Array.from({ length: 21 }, () => person), proximo_cursor: null }, { pessoas: [person,person], proximo_cursor: null }, { pessoas: [], proximo_cursor: personId }, { pessoas: [person], proximo_cursor: entryId }]) await assert.rejects(serviceFor(data).searchPeople({ ...actor, search: '', limit: 20, cursor: null }), { status: 503 });
    for (const bad of [{ ...entry, situacao: 'permitida' }, { ...entry, escopo_id: personId }, { ...entry, escopo_rotulo: null }, { ...entry, inicia_em: '2026-02-30T00:00:00Z' }, { ...entry, revogada_em: undefined }, { ...entry, tipo: 'bloqueio' }]) await assert.rejects(serviceFor({ pessoa: person, atribuicoes: [bad], bloqueios: [], proximo_cursor_funcao: null, proximo_cursor_bloqueio: null }).getPersonAccess({ ...actor, personId, limit: 20, functionCursor: null, blockCursor: null }), { status: 503 });
    await assert.rejects(serviceFor({ pessoa: { ...person,id:entryId }, atribuicoes: [], bloqueios: [], proximo_cursor_funcao: null, proximo_cursor_bloqueio: null }).getPersonAccess({ ...actor, personId, limit: 20, functionCursor: null, blockCursor: null }), { status: 503 });
});
test('F04 marcadores SQL são sanitizados sem fallback permissivo', async () => {
    for (const [marker, status] of [['SGTCA_ACESSO_NEGADO',403],['SGTCA_ATOR_INVALIDO',403],['ACESSOS_CURSOR_INVALIDO',400],['ACESSOS_BUSCA_INVALIDA',400],['ACESSOS_LIMITE_INVALIDO',400],['ACESSOS_PESSOA_NAO_ENCONTRADA',404],['unknown password=secret',503]]) {
        let count = 0; const service = createPermissionsService({ gateway: { async withActor() { count++; throw Object.assign(new Error(marker), { code: 'P0001' }); } } });
        await assert.rejects(service.getAdminModel(actor), error => error.status === status && !/password|secret/.test(error.message)); assert.equal(count,1);
    }
});
async function withServer(permissionsService, callback, serveStatic = false) {
    const service = { async authenticate(token) { return { userId: token === 'manager' ? managerId : personId }; }, async getMyNavigation() { return { itens: [] }; } };
    const app = createApp({ config: { serveStatic, corsOrigins: [], supabaseUrl: 'https://example.test', supabaseAnonKey: 'public', nodeEnv: 'test' }, service, permissionsService, logger: { log() {}, error() {} } });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    try { await callback(`http://127.0.0.1:${server.address().port}`); } finally { await new Promise(resolve => server.close(resolve)); }
}
test('F04 HTTP rejeita entradas antes do gateway e encaminha identidade e request ID middleware', async () => {
    const calls = [], service = serviceFor({ pessoas: [person], proximo_cursor: null }, calls);
    await withServer(service, async base => {
        const headers = { authorization: 'Bearer manager', 'x-request-id': 'access.http' };
        for (const query of ['search=a&limit=0','search=a&limit=51','search=a&limit=1.5','search=a&limit=2&limit=3','search=a&cursor=null','search=a&cursor=','search=a&userId=x','search=a&search=b',`search=${'a'.repeat(121)}`,'search=%00']) assert.equal((await fetch(`${base}/api/access-admin/people?${query}`, { headers })).status,400);
        for (const query of ['limit=51','function_cursor=wrong','block_cursor=null','userId=other']) assert.equal((await fetch(`${base}/api/access-admin/people/${personId}/access?${query}`, { headers })).status,400);
        assert.equal(calls.length,0);
        const response = await fetch(`${base}/api/access-admin/people?search=%25_&limit=20`, { headers }); assert.equal(response.status,200); assert.equal(response.headers.get('cache-control'),'no-store');
        assert.deepEqual(calls[0], { userId: managerId, requestId: 'access.http' }); assert.deepEqual(calls[1].values,['%_',20,null]);
    });
});
test('F04 HTTP catálogo e navegação exigem concessão explícita, ausente gateway nega e arquivos têm CSP', async () => {
    const memory = createAccessAdminMemory([{ id: managerId,nome:'Gestora',ativo:true },person]);
    await withServer(memory.service, async base => {
        for (const token of ['manager','legacy-admin']) {
            const headers = { authorization: `Bearer ${token}` };
            assert.equal((await fetch(`${base}/api/access-admin/model`, { headers })).status,token === 'manager' ? 200 : 403);
            const nav = await (await fetch(`${base}/api/navigation`, { headers })).json(); assert.equal(nav.data.itens.some(item => item.href === '/access-admin'),token === 'manager');
        }
        const page = await fetch(`${base}/access-admin`); assert.equal(page.status,200); assert.match(page.headers.get('content-security-policy'),/script-src 'self'/);
        assert.equal((await fetch(`${base}/assets/access-admin.js`)).status,200); assert.equal((await fetch(`${base}/src/services/permissions-service.js`)).status,404);
    }, true);
    await withServer(null, async base => {
        assert.equal((await fetch(`${base}/api/access-admin/model`)).status,401);
        assert.equal((await fetch(`${base}/api/access-admin/model`, { headers:{authorization:'Bearer manager'} })).status,503);
    });
});
test('F04 HTTP preserva cursores separados no gateway e aceita busca Unicode limitada por pontos', async () => {
    const calls = [];
    const data = { pessoa: person, atribuicoes: [], bloqueios: [], proximo_cursor_funcao: null, proximo_cursor_bloqueio: null };
    await withServer(serviceFor(data,calls), async base => {
        const headers = { authorization: 'Bearer manager', 'x-request-id': 'access.detail' };
        const response = await fetch(`${base}/api/access-admin/people/${personId}/access?limit=50&function_cursor=${entryId}&block_cursor=${personId}`, { headers });
        assert.equal(response.status,200);assert.deepEqual(calls[0],{userId:managerId,requestId:'access.detail'});assert.deepEqual(calls[1].values,[personId,50,entryId,personId]);
    });
    await withServer(serviceFor({pessoas:[],proximo_cursor:null},calls), async base => {
        const headers={authorization:'Bearer manager'};
        assert.equal((await fetch(`${base}/api/access-admin/people?search=${encodeURIComponent('😀'.repeat(120))}`,{headers})).status,200);
        assert.equal((await fetch(`${base}/api/access-admin/people?search=${encodeURIComponent('😀'.repeat(121))}`,{headers})).status,400);
        assert.equal((await fetch(`${base}/api/access-admin/people?search=`,{headers})).status,200);
    });
});
