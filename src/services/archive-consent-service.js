'use strict';
// Autorização de publicação no acervo (aluno). O banco valida dono do projeto, versão do termo e transições.
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const MESSAGES = new Map([
    ['ACERVO_AUTORIZACAO_JA_REGISTRADA', [409, 'Sua decisão sobre o acervo já foi registrada.']],
    ['ACERVO_AUTORIZACAO_NAO_VIGENTE', [409, 'Não há autorização vigente para revogar.']],
    ['ACERVO_AUTORIZACAO_JA_VIGENTE', [409, 'A publicação no acervo já está autorizada.']],
    ['ACERVO_AUTORIZACAO_PENDENTE', [409, 'Faça primeiro a escolha inicial sobre o acervo.']],
    ['ACERVO_TERMO_DESATUALIZADO', [409, 'O texto do termo foi atualizado. Leia a versão atual antes de decidir.']],
    ['ACERVO_AUTORIZACAO_NAO_AUTORIZADA', [403, 'Você não pode decidir sobre este projeto.']],
    ['ACERVO_AUTORIZACAO_ENTRADA_INVALIDA', [400, 'Dados da autorização inválidos.']],
    ['ACERVO_REVOGACAO_PELO_ACERVO', [409, 'Seu TCA já está publicado no acervo. Para retirá-lo, use "Meus TCAs no acervo" no menu do perfil.']],
    ['ACERVO_RETIRADA_CONFIRMACAO', [400, 'Confirme que leu o aviso antes de pedir a retirada.']],
    ['ACERVO_RETIRADA_JA_SOLICITADA', [409, 'Já existe um pedido de retirada para este TCA.']],
    ['ACERVO_RETIRADA_JA_EFETIVA', [409, 'O pedido já entrou em vigor e não pode mais ser cancelado.']],
    ['ACERVO_RETIRADA_ESTADO_INVALIDO', [409, 'Este TCA ou pedido mudou. Atualize a página.']],
    ['ACERVO_RETIRADA_NAO_AUTORIZADA', [403, 'Você não pode alterar este TCA.']],
]);
function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = String(error?.message || '');
    const marker = [...MESSAGES.keys()].find(code => text.includes(code));
    if (error?.code === 'P0001' && marker) { const [s, m] = MESSAGES.get(marker); return new HttpError(s, marker, m); }
    if (error?.code === 'P0001' && /SGTCA_(ATOR|ACESSO)/.test(text)) return new HttpError(403, 'ARCHIVE_CONSENT_FORBIDDEN', 'Você não pode decidir sobre este projeto.');
    return new HttpError(503, 'ARCHIVE_CONSENT_UNAVAILABLE', 'A autorização do acervo está temporariamente indisponível.');
}
function dto(r) {
    if (!r || typeof r !== 'object' || !['autorizada', 'nao_autorizada', 'revogada', null, undefined].includes(r.decisao)
        || !r.termo || !Number.isSafeInteger(r.termo.versao) || typeof r.termo.texto !== 'string') {
        throw new HttpError(503, 'ARCHIVE_CONSENT_UNAVAILABLE', 'A autorização do acervo está temporariamente indisponível.');
    }
    return { decisao: r.decisao ?? null, decidido_em: r.decidido_em ?? null, versao_termo_aceito: r.versao_termo_aceito ?? null,
        termo: { versao: r.termo.versao, texto: r.termo.texto, minuta: r.termo.minuta === true },
        publicado_no_acervo: r.publicado_no_acervo === true };
}
function requestDto(p) {
    if (p === null || p === undefined) return null;
    if (typeof p !== 'object' || !UUID_PATTERN.test(p.id || '') || !['pendente', 'cancelado', 'aplicado'].includes(p.estado)) {
        throw new HttpError(503, 'ARCHIVE_CONSENT_UNAVAILABLE', 'A autorização do acervo está temporariamente indisponível.');
    }
    return { id: p.id, estado: p.estado, solicitado_em: p.solicitado_em ?? null, efetivo_em: p.efetivo_em ?? null,
        cancelado_em: p.cancelado_em ?? null, aplicado_em: p.aplicado_em ?? null, pode_cancelar: p.pode_cancelar === true };
}
function createArchiveConsentService({ gateway }) {
    async function call(input, sql, values) {
        if (typeof input.projectId !== 'string' || !UUID_PATTERN.test(input.projectId)) throw new HttpError(400, 'INVALID_FIELD', 'Projeto inválido.');
        if (!gateway || typeof gateway.withActor !== 'function') throw mapError(null);
        try {
            return dto(await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async tx => {
                const r = await tx.query(sql, values);
                if (r.rows?.length !== 1) throw new Error('resposta');
                return r.rows[0].resultado;
            }));
        } catch (error) { throw mapError(error); }
    }
    async function raw(input, sql, values) {
        if (!gateway || typeof gateway.withActor !== 'function') throw mapError(null);
        try {
            return await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async tx => {
                const r = await tx.query(sql, values);
                if (r.rows?.length !== 1) throw new Error('resposta');
                return r.rows[0].resultado;
            });
        } catch (error) { throw mapError(error); }
    }
    const uuid = (value, label) => {
        if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new HttpError(400, 'INVALID_FIELD', `${label} inválido.`);
        return value.toLowerCase();
    };
    return Object.freeze({
        // 063: "Meus TCAs no acervo" e pedido de retirada (vale às 00:00 do dia seguinte; cancelável até lá).
        // 064: "Meus TCAs no acervo" — TCAs concluídos do aluno, autorização vigente, item no acervo e pedido de retirada.
        async myArchive(input) {
            const r = await raw(input, 'SELECT sgtca.listar_meus_tcas_acervo() AS resultado', []);
            if (!r || !Array.isArray(r.tcas) || r.tcas.length > 200 || !r.termo || !Number.isSafeInteger(r.termo.versao)) throw mapError(null);
            const DECISIONS = new Set(['autoriza', 'nao_autoriza', 'revoga', 'pendente']);
            const ITEM_STATES = new Set(['publicado', 'retirado', 'em_preparo']);
            return {
                termo: { versao: r.termo.versao, texto: String(r.termo.texto ?? ''), minuta: r.termo.minuta === true },
                tcas: r.tcas.map(t => {
                    if (!DECISIONS.has(t.autorizacao) || (t.item && !ITEM_STATES.has(t.item.estado))) throw mapError(null);
                    return { id_projeto: uuid(t.id_projeto, 'Projeto'), titulo: String(t.titulo ?? ''), ano: Number.isSafeInteger(t.ano) ? t.ano : null,
                        autorizacao: t.autorizacao,
                        item: t.item ? { id: uuid(t.item.id, 'Item'), estado: t.item.estado, publicado_em: t.item.publicado_em ?? null, retirado_em: t.item.retirado_em ?? null } : null,
                        pedido: requestDto(t.pedido) };
                }),
            };
        },
        async allowPublication(input) {
            if (!Number.isSafeInteger(input.termVersion) || input.termVersion < 1) throw new HttpError(400, 'ACERVO_AUTORIZACAO_ENTRADA_INVALIDA', 'Versão do termo inválida.');
            const r = await raw(input, 'SELECT sgtca.permitir_publicacao_acervo($1::uuid,$2::integer) AS resultado', [uuid(input.projectId, 'Projeto'), input.termVersion]);
            if (r?.autorizacao !== 'autoriza') throw mapError(null);
            return { autorizacao: 'autoriza' };
        },
        async revokeAuthorization(input) {
            const r = await raw(input, 'SELECT sgtca.retirar_autorizacao_acervo_titular($1::uuid) AS resultado', [uuid(input.projectId, 'Projeto')]);
            if (r?.autorizacao !== 'revoga') throw mapError(null);
            return { autorizacao: 'revoga' };
        },
        async requestWithdrawal(input) {
            if (input.confirmation !== 'RETIRAR') throw new HttpError(400, 'ACERVO_RETIRADA_CONFIRMACAO', MESSAGES.get('ACERVO_RETIRADA_CONFIRMACAO')[1]);
            return requestDto(await raw(input, 'SELECT sgtca.solicitar_retirada_acervo($1::uuid,$2::text) AS resultado', [uuid(input.itemId, 'Item'), 'RETIRAR']));
        },
        async cancelWithdrawal(input) {
            return requestDto(await raw(input, 'SELECT sgtca.cancelar_retirada_acervo($1::uuid) AS resultado', [uuid(input.withdrawalId, 'Pedido')]));
        },
        status: input => call(input, 'SELECT sgtca.consultar_autorizacao_acervo($1::uuid) AS resultado', [input.projectId]),
        decide: input => {
            if (typeof input.authorize !== 'boolean' || !Number.isSafeInteger(input.termVersion) || input.termVersion < 1) {
                throw new HttpError(400, 'INVALID_FIELD', 'Escolha "Autorizo" ou "Não autorizo".');
            }
            return call(input, 'SELECT sgtca.registrar_autorizacao_acervo($1::uuid,$2::boolean,$3::integer) AS resultado',
                [input.projectId, input.authorize, input.termVersion]);
        },
        authorizeLater: input => {
            if (!Number.isSafeInteger(input.termVersion) || input.termVersion < 1) throw new HttpError(400, 'INVALID_FIELD', 'Leia o termo antes de autorizar.');
            return call(input, 'SELECT sgtca.autorizar_acervo_depois($1::uuid,$2::integer) AS resultado', [input.projectId, input.termVersion]);
        },
        revoke: input => call(input, 'SELECT sgtca.revogar_autorizacao_acervo($1::uuid) AS resultado', [input.projectId]),
    });
}
module.exports = { createArchiveConsentService };
