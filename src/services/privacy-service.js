'use strict';
// B3 (069): exportação dos próprios dados (LGPD) e política de retenção configurável. O banco decide quem pode.
const { HttpError } = require('../errors');

const MESSAGES = new Map([
    ['SGTCA_ACESSO_NEGADO', [403, 'Sua conta não pode alterar a política de retenção.']],
    ['SGTCA_PERMISSAO_NEGADA', [403, 'Sua conta não pode alterar a política de retenção.']],
    ['SGTCA_ATOR_NAO_AUTORIZADO', [403, 'Sua conta não tem acesso.']],
    ['RETENCAO_ENTRADA_INVALIDA', [400, 'Prazo inválido: use de 30 a 3650 dias (ou deixe indefinido) e escreva a justificativa (8 a 1000 caracteres).']],
    ['RETENCAO_VERSAO_DESATUALIZADA', [409, 'A política foi alterada por outra pessoa. Recarregue a página.']],
]);
function unavailable() { return new HttpError(503, 'PRIVACY_UNAVAILABLE', 'O serviço está temporariamente indisponível.'); }
function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = typeof error?.message === 'string' ? error.message : '';
    if (error?.code === 'P0001' || error?.code === '42501') {
        for (const [marker, [status, message]] of MESSAGES) if (text.includes(marker)) return new HttpError(status, marker, message);
    }
    return unavailable();
}

function createPrivacyService({ gateway }) {
    async function one(actor, sql, values, check) {
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        let data;
        try {
            data = await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                const r = await tx.query(sql, values);
                if (r.rows?.length !== 1) throw new Error('resposta');
                return r.rows[0].r;
            });
        } catch (error) { throw mapError(error); }
        if (!check(data)) throw unavailable();
        return data;
    }
    return Object.freeze({
        exportMine: actor => one(actor, 'SELECT sgtca.exportar_meus_dados() AS r', [], d => d && typeof d === 'object' && d.conta && Array.isArray(d.projetos)),
        retention: actor => one(actor, 'SELECT sgtca.consultar_politica_retencao() AS r', [], Array.isArray),
        setRetention: (actor, categoria, { dias, versao, motivo }) => one(actor, 'SELECT sgtca.definir_retencao($1::text,$2::integer,$3::integer,$4::text) AS r',
            [categoria, dias, versao, motivo], d => d && typeof d.versao === 'number'),
    });
}

module.exports = { createPrivacyService };
