'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPostgresGateway } = require('../src/infra/postgres-gateway');
const userId = '123e4567-e89b-42d3-a456-426614174000';
const otherId = '123e4567-e89b-42d3-a456-426614174001';
function fixture(overrides = {}) {
    const calls = [], releases = [];
    const state = { actor: null, ...overrides };
    const role = { rolcanlogin:true, rolsuper:false, rolcreatedb:false, rolcreaterole:false, rolreplication:false, rolbypassrls:false,
        original_role:true, api_member:true, owner_member:false, unexpected_role_member:false, public_create:false, database_create:false };
    const pool = { async connect() {
        return { async query(sql, values) {
            calls.push({ sql, values });
            if (state.fail?.(sql)) throw new Error('Falha sintética de banco');
            if (sql.includes('FROM pg_catalog.pg_roles')) return { rows:[{ ...role, ...state.role }] };
            if (sql.includes("set_config('sgtca.actor_id'")) state.actor = values[0];
            if (sql === 'COMMIT' || sql === 'ROLLBACK') state.actor = null;
            if (sql.includes('sgtca.exigir_ator')) return { rows:[{ id:state.returnActor || state.actor }] };
            return { rows:[] };
        }, release(destroy) { releases.push(destroy); } };
    } };
    return { gateway:createPostgresGateway({ pool }), calls, releases, state };
}

test('gateway vincula ator e request ID por parâmetros na mesma transação e limpa antes do próximo uso', async () => {
    const f = fixture();
    const value = await f.gateway.withActor({ userId, requestId:'request-1' }, async tx => {
        assert.equal(f.state.actor, userId);
        await tx.query('SELECT $1::int', [7]); return 7;
    });
    assert.equal(value, 7); assert.equal(f.state.actor, null); assert.deepEqual(f.releases, [false]);
    await f.gateway.withActor({ userId:otherId }, async () => assert.equal(f.state.actor, otherId));
    const contextCalls = f.calls.filter(call => call.sql.includes("set_config('sgtca.actor_id'"));
    assert.deepEqual(contextCalls.map(call => call.values), [[userId,'request-1','','','',''],[otherId,'','','','','']]);
    assert.ok(f.calls.some(call => call.sql === 'SET LOCAL ROLE sgtca_api'));
    assert.equal(f.state.actor, null);
});

test('gateway aceita ponto no request ID já validado pelo middleware HTTP', async () => {
    const f = fixture();
    await f.gateway.withActor({ userId, requestId:'request.test-1' }, async () => {});
    const contextCall = f.calls.find(call => call.sql.includes("set_config('sgtca.actor_id'"));
    assert.deepEqual(contextCall.values, [userId, 'request.test-1', '', '', '', '']);
});

test('gateway recusa credencial administrativa, herdada do dono ou com CREATE e nunca chama domínio', async () => {
    for (const role of [{ rolsuper:true }, { rolbypassrls:true }, { rolcreaterole:true }, { rolcreatedb:true }, { rolreplication:true },
        { owner_member:true }, { unexpected_role_member:true }, { public_create:true }, { database_create:true }, { api_member:false },
        { original_role:false }, { rolcanlogin:false }, { rolsuper:null }, { unexpected_role_member:null }]) {
        const f = fixture({ role }); let invoked = false;
        await assert.rejects(f.gateway.withActor({ userId }, async () => { invoked = true; }), error => error.code === 'DATABASE_PRINCIPAL_UNSAFE');
        assert.equal(invoked, false); assert.deepEqual(f.releases, [true]);
        assert.ok(!f.calls.some(call => call.sql === 'BEGIN'));
    }
});

test('gateway faz rollback e devolve conexão em erro de domínio; nunca repete escrita', async () => {
    const f = fixture(); let invoked = 0;
    await assert.rejects(f.gateway.withActor({ userId }, async () => { invoked++; throw new Error('Conflito esperado'); }), /Conflito esperado/);
    assert.equal(invoked, 1); assert.equal(f.state.actor, null);
    assert.equal(f.calls.at(-1).sql, 'ROLLBACK'); assert.deepEqual(f.releases, [false]);
});

test('gateway descarta conexão quando rollback ou confirmação de commit falham', async () => {
    for (const failure of ['ROLLBACK','COMMIT']) {
        const f = fixture({ fail:sql => sql === failure }); let invoked = 0;
        await assert.rejects(f.gateway.withActor({ userId }, async () => {
            invoked++; if (failure === 'ROLLBACK') throw new Error('Erro original'); return 'resultado';
        }), failure === 'ROLLBACK' ? /Erro original/ : /Falha sintética/);
        assert.deepEqual(f.releases, [true]); assert.equal(invoked, 1);
    }
});

test('gateway recusa identidade inválida antes de conectar e divergência do ator antes da operação', async () => {
    const f = fixture();
    for (const value of [null, undefined, '', `${userId}'; SELECT 1`, ['id']]) {
        await assert.rejects(f.gateway.withActor({ userId:value }, async () => {}), error => error.status === 401);
    }
    await assert.rejects(f.gateway.withActor({ userId, requestId:'x\npassword=private' }, async () => {}), /requisição inválido/);
    assert.equal(f.calls.length, 0);
    f.state.returnActor = otherId;
    await assert.rejects(f.gateway.withActor({ userId }, async () => assert.fail('Não executar')), error => error.status === 403);
    assert.equal(f.calls.at(-1).sql, 'ROLLBACK');
});

test('gateway sanitiza falha sem código ao adquirir conexão e preserva a causa internamente', async () => {
    const cause = new Error('timeout exceeded host=db password=segredo');
    const gateway = createPostgresGateway({
        pool: { async connect() { throw cause; } },
    });
    let invoked = false;
    await assert.rejects(
        gateway.withActor({ userId }, async () => { invoked = true; }),
        (error) => error.status === 503
            && error.code === 'ACCESS_CONTEXT_UNAVAILABLE'
            && error.cause === cause
            && !/host|password|segredo|timeout exceeded/.test(error.message),
    );
    assert.equal(invoked, false);
});
