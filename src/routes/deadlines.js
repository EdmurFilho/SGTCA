'use strict';
// B1 (067): prazos e prorrogações. Coordenação gerencia por campanha; aluno e orientador consultam os próprios.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const xlsx = require('../../public/xlsx-writer');

const TYPES = ['entrega_versao', 'versao_final', 'informativo'];
const MAX_DATE = Date.parse('2100-01-01T00:00:00Z');
const MIN_DATE = Date.parse('2000-01-01T00:00:00Z');

function invalid(message = 'Os dados enviados são inválidos.') { return new HttpError(400, 'DEADLINES_INPUT_INVALID', message); }
function plainObject(body, keys) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
    if (Object.keys(body).some(key => !keys.includes(key))) throw invalid();
    return body;
}
function text(value, min, max, label) {
    if (typeof value !== 'string') throw invalid(`${label} é obrigatório.`);
    const trimmed = value.trim(), length = Array.from(trimmed).length;
    if (length < min || length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) throw invalid(`${label} deve ter de ${min} a ${max} caracteres.`);
    return trimmed;
}
function uuid(value, label = 'Identificador') {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw invalid(`${label} inválido.`);
    return value.toLowerCase();
}
// Datas ISO 8601 com fuso explícito (o navegador envia toISOString()).
function date(value, label, optional = false) {
    if (optional && (value === null || value === undefined || value === '')) return null;
    if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) throw invalid(`${label} inválida.`);
    const [, y, mo, d, h, mi] = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/).map(Number);
    const calendar = new Date(Date.UTC(y, mo - 1, d));   // recusa 30/02, 24:00 etc. (Date.parse normalizaria)
    if (h > 23 || mi > 59 || calendar.getUTCFullYear() !== y || calendar.getUTCMonth() !== mo - 1 || calendar.getUTCDate() !== d) throw invalid(`${label} inválida.`);
    const time = Date.parse(value);
    if (!Number.isFinite(time) || time < MIN_DATE || time > MAX_DATE) throw invalid(`${label} inválida.`);
    return new Date(time).toISOString();
}
function revision(value) {
    if (!Number.isSafeInteger(value) || value < 1) throw invalid('Revisão inválida.');
    return value;
}
function csvCell(value) {
    const v = value == null ? '' : String(value);
    const safe = /^\s*[=+\-@]|^[\t\r\n]/.test(v) ? `'${v}` : v;
    return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
function brDate(value) {
    if (!value) return '';
    return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}

function deadlinesRouter({ deadlinesService, authenticate }) {
    const router = express.Router();
    // F1-R2: por conta, depois de authenticate (uma turma consulta prazos ao mesmo tempo atrás de um endereço só).
    const limiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas operações em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' } });
    const actor = req => ({ userId: req.auth.userId, requestId: req.requestId });
    const action = (handler, status = 200) => [authenticate, limiter, async (req, res, next) => {
        try {
            if (!deadlinesService) throw new HttpError(503, 'DEADLINES_UNAVAILABLE', 'Os prazos estão temporariamente indisponíveis.');
            const data = await handler(req, actor(req), res);
            if (data !== undefined) res.status(status).set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    }];

    router.get('/deadlines/mine', ...action((req, who) => deadlinesService.mine(who)));
    router.get('/deadlines/campaigns', ...action((req, who) => deadlinesService.campaigns(who)));
    router.get('/deadlines/campaigns/:campaignId', ...action((req, who) => deadlinesService.list(who, uuid(req.params.campaignId, 'Campanha'))));
    router.post('/deadlines/campaigns/:campaignId', ...action((req, who) => {
        const body = plainObject(req.body, ['tipo', 'titulo', 'abreEm', 'venceEm']);
        if (!TYPES.includes(body.tipo)) throw invalid('Tipo de prazo inválido.');
        return deadlinesService.create(who, uuid(req.params.campaignId, 'Campanha'), {
            tipo: body.tipo, titulo: text(body.titulo, 3, 120, 'O título'), abreEm: date(body.abreEm, 'Data de abertura', true), venceEm: date(body.venceEm, 'Data de vencimento') });
    }, 201));
    router.patch('/deadlines/:id', ...action((req, who) => {
        const body = plainObject(req.body, ['revisao', 'titulo', 'abreEm', 'venceEm', 'motivo']);
        return deadlinesService.update(who, uuid(req.params.id, 'Prazo'), { revisao: revision(body.revisao), titulo: text(body.titulo, 3, 120, 'O título'),
            abreEm: date(body.abreEm, 'Data de abertura', true), venceEm: date(body.venceEm, 'Data de vencimento'), motivo: text(body.motivo, 8, 1000, 'A justificativa') });
    }));
    router.post('/deadlines/:id/cancel', ...action((req, who) => {
        const body = plainObject(req.body, ['revisao', 'motivo']);
        return deadlinesService.cancel(who, uuid(req.params.id, 'Prazo'), { revisao: revision(body.revisao), motivo: text(body.motivo, 8, 1000, 'A justificativa') });
    }));
    router.get('/deadlines/:id/overview', ...action((req, who) => deadlinesService.overview(who, uuid(req.params.id, 'Prazo'))));
    router.get('/deadlines/:id/history', ...action((req, who) => deadlinesService.history(who, uuid(req.params.id, 'Prazo'))));
    router.post('/deadlines/:id/extensions', ...action((req, who) => {
        const body = plainObject(req.body, ['projetos', 'novaData', 'motivo']);
        if (!Array.isArray(body.projetos) || body.projetos.length < 1 || body.projetos.length > 300) throw invalid('Escolha de 1 a 300 projetos.');
        const projetos = body.projetos.map(item => uuid(item, 'Projeto'));
        if (new Set(projetos).size !== projetos.length) throw invalid('Há projetos repetidos.');
        return deadlinesService.extend(who, uuid(req.params.id, 'Prazo'), { projetos, novaData: date(body.novaData, 'Nova data'), motivo: text(body.motivo, 8, 1000, 'A justificativa') });
    }, 201));
    router.post('/deadlines/extensions/:id/revoke', ...action((req, who) => {
        const body = plainObject(req.body, ['motivo']);
        return deadlinesService.revoke(who, uuid(req.params.id, 'Prorrogação'), text(body.motivo, 8, 1000, 'A justificativa'));
    }));
    // Relação de prorrogações vigentes (CSV ou Excel; contém justificativas: só para quem gerencia prazos).
    const HEAD = ['Prazo', 'Prazo geral', 'Nova data', 'Aluno', 'Orientador', 'Justificativa', 'Concedida por', 'Última alteração'];
    for (const format of ['csv', 'xlsx']) {
        router.get(`/deadlines/campaigns/:campaignId/extensions.${format}`, ...action(async (req, who, res) => {
            const rows = (await deadlinesService.extensionsReport(who, uuid(req.params.campaignId, 'Campanha')))
                .map(r => [r.prazo, brDate(r.vence_geral), brDate(r.nova_data), r.aluno, r.orientador, r.motivo, r.concedida_por, brDate(r.concedida_em)]);
            const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
            if (format === 'xlsx') {
                res.status(200).set({ ...headers, 'Content-Type': xlsx.MIME, 'Content-Disposition': 'attachment; filename="prorrogacoes.xlsx"' })
                    .send(Buffer.from(xlsx.build({ sheet: 'Prorrogações', headers: HEAD, rows })));
                return undefined;
            }
            const lines = [`# Relação de prorrogações vigentes — gerada em ${brDate(new Date().toISOString())} (horário de Brasília)`,
                ['prazo', 'prazo_geral', 'nova_data', 'aluno', 'orientador', 'justificativa', 'concedida_por', 'concedida_em'].join(';'),
                ...rows.map(r => r.map(csvCell).join(';'))];
            res.status(200).set({ ...headers, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="prorrogacoes.csv"' })
                .send('\uFEFF' + lines.join('\r\n') + '\r\n');
            return undefined;
        }));
    }
    return router;
}

module.exports = { deadlinesRouter, csvCell };
