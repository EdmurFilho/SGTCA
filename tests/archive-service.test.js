'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createArchiveService } = require('../src/services/archive-service');

const userId = '123e4567-e89b-42d3-a456-426614174000';

test('consulta SQL do acervo usa contexto do ator, parâmetros e ordem do contrato', async () => {
    const calls = [];
    const gateway = { async withActor(actor, work) {
        calls.push(['actor', actor]);
        return work({ async query(sql, values) {
            calls.push(['query', sql, values]);
            return { rows: [{ resultado: { items: [], page: 2, totalPages: 2, total: 21 } }] };
        } });
    } };
    const archive = createArchiveService({ gateway });
    const result = await archive.list({ userId, requestId: 'archive-1', query: 'água', page: 2, area: 'Natureza', year: 2024 });
    assert.equal(result.total, 21);
    assert.deepEqual(calls[0][1], { userId, requestId: 'archive-1' });
    assert.match(calls[1][1], /sgtca\.pesquisar_acervo\(\$1::text,\$2::integer,\$3::text,\$4::integer\)/);
    assert.deepEqual(calls[1][2], ['água', 2, 'Natureza', 2024]);
});

test('item oculto ou retirado recebe resposta indistinguível de inexistente', async () => {
    const gateway = { async withActor() { throw Object.assign(new Error('SGTCA_ACERVO_NAO_ENCONTRADO'), { code: 'P0001' }); } };
    const archive = createArchiveService({ gateway });
    await assert.rejects(() => archive.get({ userId, id: userId }), error => {
        assert.equal(error.status, 404);
        assert.equal(error.code, 'ARCHIVE_ITEM_NOT_FOUND');
        return true;
    });
});

test('catalogação chama apenas funções SQL fixas com JSON parametrizado', async () => {
    const calls = [];
    const gateway = { async withActor(actor, work) {
        assert.equal(actor.userId, userId);
        return work({ async query(sql, values) { calls.push({ sql, values }); return { rows: [{ resultado: { id: userId, state: 'rascunho' } }] }; } });
    } };
    const archive = createArchiveService({ gateway });
    await archive.createDraft({ userId, record: { origin: 'historico', title: 'Teste' } });
    await archive.updateDraft({ userId, id: userId, record: { origin: 'historico', title: 'Novo' } });
    await archive.listAdministration({ userId, query: 'memória', page: 2, area: 'Humanas', year: 2020 });
    assert.match(calls[0].sql, /sgtca\.criar_rascunho_acervo\(\$1::jsonb\)/);
    assert.deepEqual(JSON.parse(calls[0].values[0]), { origin: 'historico', title: 'Teste' });
    assert.match(calls[1].sql, /sgtca\.atualizar_rascunho_acervo\(\$1::uuid,\$2::jsonb\)/);
    assert.deepEqual(calls[1].values, [userId, JSON.stringify({ origin: 'historico', title: 'Novo' })]);
    assert.match(calls[2].sql, /sgtca\.pesquisar_itens_gestao_acervo\(\$1::text,\$2::integer,\$3::text,\$4::integer,\$5::text,\$6::text\)/);
    assert.deepEqual(calls[2].values, ['memória', 2, 'Humanas', 2020, null, null]);
    await archive.publish({ userId, id: userId, showAuthors: true, showAdvisor: false, reason: 'Autorização arquivada' });
    await archive.withdraw({ userId, id: userId, reason: 'Pedido do autor' });
    await archive.remove({ userId, id: userId, reason: 'Duplicado no acervo', confirmation: 'EXCLUIR' });
    assert.match(calls[3].sql, /sgtca\.publicar_item_acervo\(\$1::uuid,\$2::boolean,\$3::boolean,\$4::boolean,\$5::text\)/);
    assert.deepEqual(calls[3].values, [userId, true, false, false, 'Autorização arquivada']);
    assert.match(calls[4].sql, /sgtca\.retirar_item_acervo\(\$1::uuid,\$2::text\)/);
    assert.match(calls[5].sql, /sgtca\.excluir_item_acervo\(\$1::uuid,\$2::text,\$3::text\)/);
    assert.deepEqual(calls[5].values, [userId, 'Duplicado no acervo', 'EXCLUIR']);
});

test('resposta privada da catalogação usa referência do formulário sem expor campos internos', async () => {
    const gateway = { async withActor(_actor, work) {
        return work({ async query() { return { rows: [{ resultado: { items: [{ id: userId, originRef: 'caixa-1', state: 'rascunho', authors: ['Autora registrada'] }], page: 1, totalPages: 1, total: 1 } }] }; } });
    } };
    const archive = createArchiveService({ gateway });
    const page = await archive.listAdministration({ userId, page: 1 });
    assert.equal(page.items[0].sourceReference, 'caixa-1');
    assert.equal(Object.hasOwn(page.items[0], 'originRef'), false);
    assert.deepEqual(page.items[0].authors, ['Autora registrada']);
});

test('lote usa uma transação do ator e para na primeira falha sem repetir', async () => {
    const calls = [];
    const gateway = { async withActor(actor, work) {
        calls.push(['transaction', actor]);
        return work({ async query(sql, values) {
            calls.push(['query', sql, values]);
            if (calls.filter(call => call[0] === 'query').length === 2) throw Object.assign(new Error('unique'), { code: '23505' });
            return { rows: [{ resultado: { id: userId, originRef: 'caixa-1', state: 'rascunho' } }] };
        } });
    } };
    const archive = createArchiveService({ gateway });
    await assert.rejects(() => archive.createDraftBatch({ userId, requestId: 'batch-1', records: [{ originRef: 'caixa-1' }, { originRef: 'caixa-2' }, { originRef: 'caixa-3' }] }), error => {
        assert.equal(error.status, 409);
        assert.equal(error.code, 'ARCHIVE_REFERENCE_EXISTS');
        return true;
    });
    assert.equal(calls.filter(call => call[0] === 'transaction').length, 1);
    assert.equal(calls.filter(call => call[0] === 'query').length, 2);
    assert.ok(calls.filter(call => call[0] === 'query').every(call => call[1] === 'SELECT sgtca.criar_rascunho_acervo($1::jsonb) AS resultado'));
});

test('prontos para o acervo (062): lista filtrada e preparar por projeto', async () => {
    const calls = [];
    const answers = [{ items: [{ projectId: 'p', title: 'T', student: 'A', advisor: 'O', year: 2026, finalVersion: 2, extra: 'não expor' }], page: 1, totalPages: 1, total: 1 },
        { id: 'i', origin: 'sgtca', originRef: 'SGTCA-i', projectId: 'p' }];
    const gateway = { async withActor(_a, work) { return work({ async query(sql, values) { calls.push({ sql, values }); return { rows: [{ resultado: answers.shift() }] }; } }); } };
    const archive = createArchiveService({ gateway });
    const page = await archive.listReady({ userId, page: 1 });
    assert.equal(calls[0].sql, 'SELECT sgtca.listar_prontos_acervo($1::integer) AS resultado');
    assert.ok(!JSON.stringify(page).includes('não expor')); assert.equal(page.items[0].finalVersion, 2);
    const item = await archive.prepare({ userId, projectId: 'p' });
    assert.equal(calls[1].sql, 'SELECT sgtca.preparar_item_acervo_projeto($1::uuid) AS resultado');
    assert.equal(item.sourceReference, 'SGTCA-i');
    for (const [marker, status] of [['SGTCA_ACERVO_PROJETO_NAO_PRONTO', 409], ['SGTCA_ACERVO_PROJETO_JA_PREPARADO', 409], ['SGTCA_ACERVO_SEM_AUTORIZACAO', 409]]) {
        const failing = { async withActor() { const e = new Error(marker); e.code = 'P0001'; throw e; } };
        await assert.rejects(createArchiveService({ gateway: failing }).prepare({ userId, projectId: 'p' }), e => e.status === status);
    }
});

test('pesquisa com filtros (F3-E): usa a função facetada, passa listas e devolve só campos conhecidos', async () => {
    const calls = [];
    const gateway = { async withActor(actor, work) {
        return work({ async query(sql, values) {
            calls.push([sql, values]);
            return { rows: [{ resultado: { items: [{ id: 'x' }], page: 1, totalPages: 1, total: 1, segredo: 'não sai',
                facets: { years: [{ value: 2025, count: '3' }, { value: null, count: 1 }], areas: [{ value: 'Linguagens', count: 2 }], advisors: [] },
                overall: { total: 9, firstYear: 2019, lastYear: 2025 } } }] };
        } });
    } };
    const archive = createArchiveService({ gateway });
    const result = await archive.search({ userId, requestId: 'r', query: 'rio', page: 1, areas: ['Linguagens'], years: [2025], advisor: 'Ana', order: 'titulo' });
    assert.match(calls[0][0], /sgtca\.pesquisar_acervo_facetado\(\$1::text,\$2::integer,\$3::text\[\],\$4::integer\[\],\$5::text,\$6::text\)/);
    assert.deepEqual(calls[0][1], ['rio', 1, ['Linguagens'], [2025], 'Ana', 'titulo']);
    assert.deepEqual(result.facets.years, [{ value: 2025, count: 3 }]);
    assert.equal(result.segredo, undefined);
    assert.deepEqual(result.overall, { total: 9, firstYear: 2019, lastYear: 2025 });
});

test('pesquisa com filtros (F3-E): filtro inválido vira 400 e função ausente vira 503', async () => {
    const fail = (code, message) => createArchiveService({ gateway: { async withActor() { throw Object.assign(new Error(message || ''), { code }); } } });
    await assert.rejects(() => fail('P0001', 'SGTCA_FILTRO_INVALIDO').search({ userId, page: 1 }), e => e.status === 400);
    await assert.rejects(() => fail('42883').search({ userId, page: 1 }), e => e.status === 503);
});
