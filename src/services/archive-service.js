'use strict';

const { HttpError } = require('../errors');

function mapArchiveError(error) {
    if (error instanceof HttpError) return error;
    if (error?.code === 'P0001' && /SGTCA_ACERVO_NAO_ENCONTRADO/.test(error.message || '')) {
        return new HttpError(404, 'ARCHIVE_ITEM_NOT_FOUND', 'Trabalho não encontrado no acervo.');
    }
    if (error?.code === 'P0001' && /SGTCA_(ATOR|ACESSO|PERMISSAO)/.test(error.message || '')) {
        return new HttpError(403, 'ARCHIVE_FORBIDDEN', 'Sua conta não possui acesso ativo ao acervo.');
    }
    if (error?.code === '23505' || (error?.code === 'P0001' && /SGTCA_ACERVO_REFERENCIA_IMUTAVEL/.test(error.message || ''))) {
        return new HttpError(409, 'ARCHIVE_REFERENCE_EXISTS', 'A referência de origem já está catalogada ou não pode ser alterada.');
    }
    if (error?.code === 'P0001' && /SGTCA_ACERVO_ESTADO_INVALIDO/.test(error.message || '')) {
        return new HttpError(409, 'ARCHIVE_STATE_CHANGED', 'Esta ação não vale para o estado atual do trabalho. Atualize a lista e tente novamente (para editar um item publicado, retire-o antes).');
    }
    if (error?.code === 'P0001' && /SGTCA_ACERVO_PROJETO_NAO_PRONTO/.test(error.message || '')) {
        return new HttpError(409, 'ARCHIVE_PROJECT_NOT_READY', 'O projeto não está pronto para o acervo: precisa estar aprovado, com versão final confirmada e com a autorização do aluno vigente.');
    }
    if (error?.code === 'P0001' && /SGTCA_ACERVO_PROJETO_JA_PREPARADO/.test(error.message || '')) {
        return new HttpError(409, 'ARCHIVE_PROJECT_ALREADY_PREPARED', 'Este projeto já tem um item no acervo. Atualize a lista.');
    }
    if (error?.code === 'P0001' && /SGTCA_ACERVO_SEM_AVALIACAO/.test(error.message || '')) {
        return new HttpError(409, 'ARCHIVE_NO_EVALUATION', 'A avaliação só pode ser exibida quando pelo menos duas pessoas da banca confirmaram as notas e há nota final. Desmarque a opção de exibir a avaliação para publicar.');
    }
    if (error?.code === 'P0001' && /SGTCA_ACERVO_RETIRADA_PENDENTE/.test(error.message || '')) {
        return new HttpError(409, 'ARCHIVE_WITHDRAWAL_PENDING', 'O autor pediu a retirada deste TCA. Enquanto o pedido estiver pendente, não é possível preparar, publicar ou excluir itens dele.');
    }
    if (error?.code === 'P0001' && /SGTCA_ACERVO_ARQUIVO_DIVERGENTE/.test(error.message || '')) {
        return new HttpError(409, 'ARCHIVE_FILE_NOT_FINAL', 'O PDF deste item não é a versão final confirmada do projeto. Use "Copiar versão final".');
    }
    if (error?.code === 'P0001' && /SGTCA_ACERVO_SEM_AUTORIZACAO/.test(error.message || '')) {
        return new HttpError(409, 'ARCHIVE_CONSENT_REQUIRED', 'O aluno não autoriza a publicação no momento. O item não pode ser publicado.');
    }
    if (error?.code === 'P0001' && /SGTCA_ACERVO_SEM_ARQUIVO/.test(error.message || '')) {
        return new HttpError(409, 'ARCHIVE_FILE_REQUIRED', 'Envie o PDF e aguarde a inspeção aprová-lo antes de publicar.');
    }
    if (error?.code === 'P0001' && /SGTCA_ACERVO_CONFIRMACAO_EXCLUSAO/.test(error.message || '')) {
        return new HttpError(400, 'ARCHIVE_DELETE_CONFIRMATION', 'Para excluir de vez, digite EXCLUIR no campo de confirmação.');
    }
    if (error?.code === 'P0001' && /SGTCA_(ACERVO_DADOS_INVALIDOS|ACERVO_CAMPO_PROIBIDO|FILTRO_INVALIDO)/.test(error.message || '')) {
        return new HttpError(400, 'ARCHIVE_RECORD_INVALID', 'Os dados do catálogo não são válidos.');
    }
    if (['42883', '42P01', '3F000'].includes(error?.code)) {
        return new HttpError(503, 'ARCHIVE_NOT_CONFIGURED', 'O acervo ainda não está configurado.');
    }
    if (typeof error?.code === 'string' && (/^(08|53)/.test(error.code) || ['57014', '57P01', '57P02', '57P03'].includes(error.code))) {
        return new HttpError(503, 'ARCHIVE_UNAVAILABLE', 'O acervo está temporariamente indisponível.');
    }
    return new HttpError(500, 'ARCHIVE_QUERY_FAILED', 'Não foi possível consultar o acervo.');
}

function createArchiveService({ gateway }) {
    if (!gateway || typeof gateway.withActor !== 'function') throw new TypeError('Gateway PostgreSQL é obrigatório.');

    async function run(input, sql, values) {
        try {
            return await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async tx => {
                const result = await tx.query(sql, values);
                const data = result.rows[0]?.resultado;
                if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Resposta inválida do acervo.');
                return data;
            });
        } catch (error) { throw mapArchiveError(error); }
    }

    const administrativeItem = item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        const { originRef, ...rest } = item;
        return { ...rest, sourceReference: originRef };
    };
    const administrativePage = data => ({ ...data, items: Array.isArray(data.items) ? data.items.map(administrativeItem) : [] });

    return Object.freeze({
        list: input => run(input, 'SELECT sgtca.pesquisar_acervo($1::text,$2::integer,$3::text,$4::integer) AS resultado',
            [input.query, input.page, input.area, input.year]),
        // F3-E: pesquisa com filtros múltiplos e a contagem de cada opção (migração 095); o banco aplica a visibilidade.
        search: async input => {
            const data = await run(input, 'SELECT sgtca.pesquisar_acervo_facetado($1::text,$2::integer,$3::text[],$4::integer[],$5::text,$6::text) AS resultado',
                [input.query || '', input.page, input.areas || [], input.years || [], input.advisor || '', input.order || 'ano']);
            const facet = list => (Array.isArray(list) ? list : []).filter(o => o && o.value !== null && o.value !== undefined)
                .map(o => ({ value: o.value, count: Number(o.count) || 0 }));
            const facets = data.facets && typeof data.facets === 'object' ? data.facets : {};
            if (!Array.isArray(data.items)) throw mapArchiveError(new Error('Resposta inválida do acervo.'));
            return { items: data.items, page: data.page, totalPages: data.totalPages, total: data.total,
                facets: { years: facet(facets.years), areas: facet(facets.areas), advisors: facet(facets.advisors) },
                overall: { total: Number(data.overall?.total) || 0, firstYear: data.overall?.firstYear ?? null, lastYear: data.overall?.lastYear ?? null } };
        },
        get: input => run(input, 'SELECT sgtca.consultar_item_acervo($1::uuid) AS resultado', [input.id]),
        listAdministration: async input => administrativePage(await run(input,
            'SELECT sgtca.pesquisar_itens_gestao_acervo($1::text,$2::integer,$3::text,$4::integer,$5::text,$6::text) AS resultado',
            [input.query || '', input.page, input.area || '', input.year ?? null, input.state || null, input.origin || null])),
        async listReady(input) {
            const data = await run(input, 'SELECT sgtca.listar_prontos_acervo($1::integer) AS resultado', [input.page]);
            if (!Array.isArray(data.items)) throw mapArchiveError(new Error('Resposta inválida do acervo.'));
            return { page: data.page, totalPages: data.totalPages, total: data.total, items: data.items.map(i => ({ projectId: i.projectId,
                title: i.title ?? null, student: i.student ?? null, advisor: i.advisor ?? null, year: i.year ?? null,
                finalVersion: i.finalVersion ?? null, approvedAt: i.approvedAt ?? null, finalConfirmedAt: i.finalConfirmedAt ?? null })) };
        },
        prepare: async input => administrativeItem(await run(input, 'SELECT sgtca.preparar_item_acervo_projeto($1::uuid) AS resultado', [input.projectId])),
        publish: async input => administrativeItem(await run(input, 'SELECT sgtca.publicar_item_acervo($1::uuid,$2::boolean,$3::boolean,$4::boolean,$5::text) AS resultado',
            [input.id, input.showAuthors, input.showAdvisor, input.showEvaluation === true, input.reason])),
        withdraw: async input => administrativeItem(await run(input, 'SELECT sgtca.retirar_item_acervo($1::uuid,$2::text) AS resultado', [input.id, input.reason])),
        remove: async input => administrativeItem(await run(input, 'SELECT sgtca.excluir_item_acervo($1::uuid,$2::text,$3::text) AS resultado', [input.id, input.reason, input.confirmation])),
        createDraft: async input => administrativeItem(await run(input, 'SELECT sgtca.criar_rascunho_acervo($1::jsonb) AS resultado', [JSON.stringify(input.record)])),
        async createDraftBatch(input) {
            try {
                return await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async tx => {
                    const created = [];
                    for (const record of input.records) {
                        const result = await tx.query('SELECT sgtca.criar_rascunho_acervo($1::jsonb) AS resultado', [JSON.stringify(record)]);
                        const item = result.rows[0]?.resultado;
                        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Resposta inválida do catálogo.');
                        created.push(administrativeItem(item));
                    }
                    return { created, count: created.length };
                });
            } catch (error) { throw mapArchiveError(error); }
        },
        updateDraft: async input => administrativeItem(await run(input, 'SELECT sgtca.atualizar_rascunho_acervo($1::uuid,$2::jsonb) AS resultado', [input.id, JSON.stringify(input.record)])),
    });
}

module.exports = { createArchiveService, mapArchiveError };
