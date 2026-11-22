'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCampaignsService, mapDatabaseError } = require('../src/services/campaigns-service');

const actor = '123e4567-e89b-42d3-a456-426614174000';
const campaign = '123e4567-e89b-42d3-a456-426614174001';
const offer = '123e4567-e89b-42d3-a456-426614174002';
const request = '123e4567-e89b-42d3-a456-426614174003';
const project = '123e4567-e89b-42d3-a456-426614174004';
const confirmation = { id_inscricao:request, id_oferta:offer, id_projeto:project,
    confirmada_em:'2026-10-25T12:00:00Z', agora_servidor:'2026-10-25T12:00:00Z', replay:false };

test('marcadores da transição usam status seguro e não expõem detalhes SQL', () => {
    for (const [code, status] of [['SGTCA_INSCRICAO_EM_TRANSICAO', 503], ['SGTCA_WORKSPACE_INDISPONIVEL', 409]]) {
        const mapped = mapDatabaseError(Object.assign(new Error(`${code} tabela privada`), { code: 'P0001', detail: 'segredo', hint: 'token privado' }));
        assert.equal(mapped.status, status);
        assert.equal(mapped.code, code);
        assert.doesNotMatch(JSON.stringify(mapped) + mapped.message, /tabela privada|segredo|token privado/);
    }
    for (const message of ['SGTCA_INSCRICAO_EM_TRANSICAO_DESCONHECIDA segredo', 'ERRO_DESCONHECIDO segredo']) {
        const mapped = mapDatabaseError(Object.assign(new Error(message), { code: 'P0001' }));
        assert.equal(mapped.status, 500);
        assert.equal(mapped.code, 'CAMPAIGN_OPERATION_FAILED');
        assert.doesNotMatch(mapped.message, /segredo/);
    }
    assert.equal(mapDatabaseError(Object.assign(new Error('SGTCA_INSCRICAO_EM_TRANSICAO'), { code: 'XX000' })).status, 500);
});

function fixture(value = { ok: true }) {
    const calls = [];
    const gateway = { async withActor(context, operation) {
        calls.push(['actor', context]);
        return operation({ async query(sql, values) { calls.push(['query', sql, values]); return { rows: [{ resultado: value }] }; } });
    } };
    return { calls, service: createCampaignsService({ gateway }) };
}

test('serviço usa ator validado no gateway e bindings na inscrição', async () => {
    const f = fixture(confirmation);
    await f.service.enroll({ userId: actor, requestId: 'request-safe', campaignId: campaign, offerId: offer, clientRequestId: request, actorId: offer });
    assert.deepEqual(f.calls[0], ['actor', { userId: actor, requestId: 'request-safe' }]);
    assert.match(f.calls[1][1], /\$1::uuid,\$2::uuid,\$3::uuid/);
    assert.deepEqual(f.calls[1][2], [campaign, offer, request]);
    assert.doesNotMatch(f.calls[1][1], new RegExp(campaign));
});

test('confirmação exige projeto explícito e descarta campos privados em sucesso e replay', async () => {
    for (const replay of [false,true]) {
        const result = await fixture({ ...confirmation, replay, segredo:'não retornar' }).service.enroll({userId:actor,campaignId:campaign,offerId:offer,clientRequestId:request});
        assert.deepEqual(result,{...confirmation,replay});
    }
    for (const change of [{id_projeto:null},{id_projeto:'https://outside.test'}, {id_oferta:actor}, {replay:null}, {confirmada_em:null}, {agora_servidor:'inválida'}]) {
        await assert.rejects(fixture({...confirmation,...change}).service.enroll({userId:actor,campaignId:campaign,offerId:offer,clientRequestId:request}),{status:503,code:'CAMPAIGN_CONFIRMATION_UNAVAILABLE'});
    }
});

test('consulta só permite reabrir projeto confirmado com UUID e não exige projeto de inscrição cancelada', async () => {
    await assert.rejects(fixture({inscricao:{estado:'confirmada',id_projeto:null}}).service.get({userId:actor,campaignId:campaign}),{status:503});
    const value={inscricao:{estado:'confirmada',id_projeto:project}};
    assert.deepEqual(await fixture(value).service.get({userId:actor,campaignId:campaign}),value);
    assert.deepEqual(await fixture({inscricao:{estado:'cancelada',id_projeto:null}}).service.get({userId:actor,campaignId:campaign}),{inscricao:{estado:'cancelada',id_projeto:null}});
});

test('serviço usa RPCs fixas para leitura e administração', async () => {
    const f = fixture({ campanhas: [] });
    await f.service.list({ userId: actor });
    await f.service.getAdministration({ userId: actor, campaignId: campaign });
    assert.equal(f.calls[1][1], 'SELECT sgtca.listar_campanhas() AS resultado');
    assert.equal(f.calls[3][1], 'SELECT sgtca.consultar_administracao_campanha($1::uuid) AS resultado');
});

test('erros de domínio, concorrência, conexão e migração ausente são sanitizados', () => {
    assert.equal(mapDatabaseError(Object.assign(new Error('SGTCA_VAGAS_ESGOTADAS segredo'), { code: 'P0001' })).status, 409);
    assert.equal(mapDatabaseError(Object.assign(new Error('interno'), { code: '40001' })).status, 409);
    assert.equal(mapDatabaseError(Object.assign(new Error('lock'), { code: '55P03' })).status, 409);
    assert.equal(mapDatabaseError(Object.assign(new Error('statement timeout'), { code: '57014' })).status, 503);
    assert.equal(mapDatabaseError(Object.assign(new Error('SGTCA_AUTORIZACAO_OCUPADA'), { code: 'P0001' })).status, 409);
    // F2-R2 (I-6): campanha com inscrição não volta ao rascunho; frase própria, sem detalhe interno.
    const comInscricoes = mapDatabaseError(Object.assign(new Error('SGTCA_CAMPANHA_COM_INSCRICOES detalhe interno'), { code: 'P0001' }));
    assert.equal(comInscricoes.status, 409); assert.equal(comInscricoes.code, 'SGTCA_CAMPANHA_COM_INSCRICOES');
    assert.match(comInscricoes.message, /já tem alunos inscritos e não pode voltar para rascunho/); assert.doesNotMatch(comInscricoes.message, /detalhe interno/);
    const invalidDestination = mapDatabaseError(Object.assign(new Error('SGTCA_DESTINO_INVALIDO detalhe interno'), { code: 'P0001' }));
    assert.equal(invalidDestination.status, 409);
    assert.equal(invalidDestination.code, 'SGTCA_DESTINO_INVALIDO');
    assert.doesNotMatch(invalidDestination.message, /detalhe interno/);
    assert.equal(mapDatabaseError(Object.assign(new Error('password=segredo'), { code: 'ECONNRESET' })).status, 503);
    assert.equal(mapDatabaseError(Object.assign(new Error('function missing'), { code: '42883' })).code, 'CAMPAIGNS_NOT_CONFIGURED');
    assert.equal(mapDatabaseError(Object.assign(new Error('SGTCA_ACESSO_NEGADO tabela=x'), { code: 'P0001' })).status, 403);
    const revoked=mapDatabaseError(Object.assign(new Error('PROJETO_NAO_AUTORIZADO'),{code:'P0001',detail:'privado'}));
    assert.equal(revoked.status,403);
    assert.equal(revoked.code,'PROJETO_NAO_AUTORIZADO');
    assert.doesNotMatch(revoked.message,/privado/);
});
