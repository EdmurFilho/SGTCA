'use strict';
// B2 (068): consulta e exportação da auditoria. Filtros validados aqui e de novo no banco.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { csvCell } = require('./deadlines');
const xlsx = require('../../public/xlsx-writer');

const KEYS = ['de', 'ate', 'acao', 'recurso', 'idRecurso', 'email', 'requestId', 'limit', 'cursorEm', 'cursorId'];
function invalid(message = 'Filtros inválidos.') { return new HttpError(400, 'AUDIT_INPUT_INVALID', message); }
function single(query, key) {
    const value = query[key];
    if (value === undefined || value === '') return null;
    if (typeof value !== 'string' || value.length > 254) throw invalid();
    return value.trim();
}
function isoDate(value, label) {
    if (value === null) throw invalid(`${label} é obrigatório.`);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw invalid(`${label} inválido.`);
    return new Date(Date.parse(value)).toISOString();
}
function filters(query, exporting) {
    if (Object.keys(query).some(key => !KEYS.includes(key))) throw invalid();
    const f = { de: isoDate(single(query, 'de'), 'Início'), ate: isoDate(single(query, 'ate'), 'Fim'),
        acao: single(query, 'acao'), recurso: single(query, 'recurso'), idRecurso: single(query, 'idRecurso'),
        email: single(query, 'email'), requestId: single(query, 'requestId'), limite: 50, cursorEm: null, cursorId: null };
    if (f.acao !== null && !/^[a-z_]{2,40}(\.[a-z_]{1,60})*\.?$/.test(f.acao)) throw invalid('Ação inválida.');
    if (f.recurso !== null && !/^[a-z_]{2,80}$/.test(f.recurso)) throw invalid('Recurso inválido.');
    if (f.idRecurso !== null) { if (!UUID_PATTERN.test(f.idRecurso)) throw invalid('Identificador inválido.'); f.idRecurso = f.idRecurso.toLowerCase(); }
    if (f.email !== null && (f.email.length < 3 || !f.email.includes('@'))) throw invalid('E-mail inválido.');
    if (f.requestId !== null && f.requestId.length > 100) throw invalid('Requisição inválida.');
    if (exporting) { if (single(query, 'limit') || single(query, 'cursorEm') || single(query, 'cursorId')) throw invalid(); return f; }
    const limit = single(query, 'limit');
    if (limit !== null) { if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) throw invalid('Limite inválido.'); f.limite = Number(limit); }
    const em = single(query, 'cursorEm'), id = single(query, 'cursorId');
    if ((em === null) !== (id === null)) throw invalid('Cursor inválido.');
    // O cursor volta como veio do banco (microssegundos): arredondar para milissegundos pularia eventos.
    if (em !== null) {
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(em) || !Number.isFinite(Date.parse(em))) throw invalid('Cursor inválido.');
        if (!UUID_PATTERN.test(id)) throw invalid('Cursor inválido.');
        f.cursorEm = em; f.cursorId = id.toLowerCase();
    }
    return f;
}

function auditRouter({ auditService, authenticate }) {
    const router = express.Router();
    // Limite por conta, depois da autenticação (a escola pode estar atrás de um único IP).
    const limiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas consultas em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' } });
    const who = req => ({ userId: req.auth.userId, requestId: req.requestId });
    const ensure = () => { if (!auditService) throw new HttpError(503, 'AUDIT_UNAVAILABLE', 'A auditoria está temporariamente indisponível.'); };
    router.get('/audit/events', authenticate, limiter, async (req, res, next) => {
        try { ensure(); res.set('Cache-Control', 'no-store').json({ data: await auditService.query(who(req), filters(req.query, false)) }); }
        catch (error) { next(error); }
    });
    const brDate = v => v ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(v)) : '';
    for (const format of ['csv', 'xlsx']) {
        router.get(`/audit/events.${format}`, authenticate, limiter, async (req, res, next) => {
            try {
                ensure();
                const rows = (await auditService.exportRows(who(req), filters(req.query, true)))
                    .map(r => [format === 'xlsx' ? brDate(r.ocorrido_em) : r.ocorrido_em, r.acao, r.recurso, r.id_recurso, r.ator, r.ator_email, r.request_id, JSON.stringify(r.metadados)]);
                const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
                if (format === 'xlsx') {
                    return res.status(200).set({ ...headers, 'Content-Type': xlsx.MIME, 'Content-Disposition': 'attachment; filename="auditoria.xlsx"' })
                        .send(Buffer.from(xlsx.build({ sheet: 'Auditoria', rows,
                            headers: ['Quando (Brasília)', 'Ação', 'Recurso', 'Registro', 'Quem', 'E-mail', 'Requisição', 'Detalhes'] })));
                }
                const lines = ['ocorrido_em;acao;recurso;id_recurso;ator;ator_email;request_id;metadados', ...rows.map(r => r.map(csvCell).join(';'))];
                return res.status(200).set({ ...headers, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="auditoria.csv"' })
                    .send('\uFEFF' + lines.join('\r\n') + '\r\n');
            } catch (error) { return next(error); }
        });
    }
    return router;
}

module.exports = { auditRouter };
