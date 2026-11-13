'use strict';
// B2 (068): consulta da trilha de auditoria. Somente leitura; o banco confere a permissão global e audita a consulta.
const { HttpError } = require('../errors');

const MESSAGES = new Map([
    ['SGTCA_ACESSO_NEGADO', [403, 'Sua conta não pode consultar a auditoria.']],
    ['SGTCA_PERMISSAO_NEGADA', [403, 'Sua conta não pode consultar a auditoria.']],
    ['SGTCA_ATOR_NAO_AUTORIZADO', [403, 'Sua conta não tem acesso.']],
    ['AUDITORIA_FILTRO_INVALIDO', [400, 'Filtros inválidos. O período pode ter no máximo 366 dias.']],
]);
function unavailable() { return new HttpError(503, 'AUDIT_UNAVAILABLE', 'A auditoria está temporariamente indisponível.'); }
function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = typeof error?.message === 'string' ? error.message : '';
    if (error?.code === 'P0001' || error?.code === '42501') {
        for (const [marker, [status, message]] of MESSAGES) if (text.includes(marker)) return new HttpError(status, marker, message);
    }
    return unavailable();
}

function createAuditService({ gateway }) {
    async function one(actor, sql, values) {
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try {
            return await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                const r = await tx.query(sql, values);
                if (r.rows?.length !== 1) throw new Error('resposta');
                return r.rows[0].r;
            });
        } catch (error) { throw mapError(error); }
    }
    async function query(actor, f, exportacao = false) {
        const data = await one(actor, 'SELECT sgtca.consultar_auditoria($1::timestamptz,$2::timestamptz,$3::text,$4::text,$5::uuid,$6::text,$7::text,$8::integer,$9::timestamptz,$10::uuid,$11::boolean) AS r',
            [f.de, f.ate, f.acao, f.recurso, f.idRecurso, f.email, f.requestId, f.limite, f.cursorEm, f.cursorId, exportacao]);
        if (!data || !Array.isArray(data.eventos)) throw unavailable();
        return data;
    }
    return Object.freeze({
        canQuery: async actor => (await one(actor, 'SELECT sgtca.pode_consultar_auditoria() AS r', [])) === true,
        query: (actor, filters) => query(actor, filters, false),
        exportRows: async (actor, filters) => (await query(actor, { ...filters, limite: 1000, cursorEm: null, cursorId: null }, true)).eventos,
    });
}

module.exports = { createAuditService };
