'use strict';

const express = require('express');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { validateArchiveRecord, validateArchiveBatch } = require('../archive-validation');
const rateLimit = require('express-rate-limit');
const { ARCHIVE_API_MAX_BYTES } = require('../services/archive-file-service');
const { sendPrivateDocument } = require('./private-document');

function archiveState(value) {
    if (value === undefined || value === '') return null;
    if (typeof value !== 'string' || !['rascunho', 'publicado', 'retirado', 'excluido'].includes(value)) throw new HttpError(400, 'ARCHIVE_FILTER_INVALID', 'Estado inválido.');
    return value;
}

function archiveOrigin(value) {
    if (value === undefined || value === '') return null;
    if (typeof value !== 'string' || !['historico', 'sgtca'].includes(value)) throw new HttpError(400, 'ARCHIVE_FILTER_INVALID', 'Origem inválida.');
    return value;
}

function archiveRouter({ archiveService, archiveFileService = null, authenticate }) {
    const router = express.Router();
    router.use(authenticate);
    router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

    function service() {
        if (!archiveService) throw new HttpError(503, 'ARCHIVE_NOT_CONFIGURED', 'O acervo ainda não está configurado.');
        return archiveService;
    }
    const action = handler => async (req, res, next) => {
        try { res.json({ data: await handler(req, service()) }); }
        catch (error) { next(error); }
    };
    const single = (value, field, max = 120) => {
        if (value === undefined) return '';
        if (typeof value !== 'string' || value.trim().length > max || /[\u0000-\u001f]/.test(value)) {
            throw new HttpError(400, 'ARCHIVE_QUERY_INVALID', `${field} inválido.`);
        }
        return value.trim();
    };
    const integer = (value, field, min, max, fallback) => {
        if (value === undefined) return fallback;
        if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new HttpError(400, 'ARCHIVE_QUERY_INVALID', `${field} inválido.`);
        const parsed = Number(value);
        if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new HttpError(400, 'ARCHIVE_QUERY_INVALID', `${field} inválido.`);
        return parsed;
    };

    router.get('/', action((req, api) => api.list({
        userId: req.auth.userId, requestId: req.requestId,
        query: single(req.query.q, 'Pesquisa'),
        year: integer(req.query.year, 'Ano', 1900, 2100, null),
        area: single(req.query.area, 'Área', 80),
        page: integer(req.query.page, 'Página', 1, 1000, 1),
    })));
    // F3-E: filtros múltiplos (`area` e `year` podem repetir), orientação e ordem; a resposta traz a contagem de cada opção.
    const many = (value, field, max, count, convert) => {
        if (value === undefined) return [];
        const list = Array.isArray(value) ? value : [value];
        if (list.length > count) throw new HttpError(400, 'ARCHIVE_QUERY_INVALID', `${field} inválido.`);
        return [...new Set(list.map(item => convert(item, field, max)))];
    };
    router.get('/search', action((req, api) => {
        const order = req.query.order === undefined ? 'ano' : req.query.order;
        if (!['ano', 'titulo'].includes(order)) throw new HttpError(400, 'ARCHIVE_QUERY_INVALID', 'Ordem inválida.');
        return api.search({
            userId: req.auth.userId, requestId: req.requestId,
            query: single(req.query.q, 'Pesquisa'),
            years: many(req.query.year, 'Ano', 0, 40, (v, f) => integer(v, f, 1900, 2100)),
            areas: many(req.query.area, 'Área', 120, 20, (v, f, m) => { const r = single(v, f, m); if (r.length < 2) throw new HttpError(400, 'ARCHIVE_QUERY_INVALID', `${f} inválido.`); return r; }),
            advisor: single(req.query.advisor, 'Orientação', 180),
            order, page: integer(req.query.page, 'Página', 1, 1000, 1),
        });
    }));
    router.get('/administration', action((req, api) => api.listAdministration({
        userId: req.auth.userId, requestId: req.requestId,
        query: single(req.query.q, 'Pesquisa'),
        year: integer(req.query.year, 'Ano', 1900, 2100, null),
        area: single(req.query.area, 'Área', 120),
        page: integer(req.query.page, 'Página', 1, 1000, 1),
        state: archiveState(req.query.state),
        origin: archiveOrigin(req.query.origin),
    })));
    // Prontos para o acervo (062): projetos aprovados com autorização vigente, ainda sem item.
    router.get('/administration/ready', action((req, api) => api.listReady({
        userId: req.auth.userId, requestId: req.requestId, page: integer(req.query.page, 'Página', 1, 1000, 1),
    })));
    router.post('/administration/ready/:projectId/prepare', action((req, api) => {
        if (typeof req.params.projectId !== 'string' || !UUID_PATTERN.test(req.params.projectId)) throw new HttpError(400, 'ARCHIVE_ID_INVALID', 'Projeto inválido.');
        return api.prepare({ userId: req.auth.userId, requestId: req.requestId, projectId: req.params.projectId.toLowerCase() });
    }));
    router.post('/administration', action((req, api) => api.createDraft({
        userId: req.auth.userId, requestId: req.requestId,
        record: validateArchiveRecord(req.body),
    })));
    router.post('/administration/batch', action((req, api) => api.createDraftBatch({
        userId: req.auth.userId, requestId: req.requestId,
        records: validateArchiveBatch(req.body),
    })));
    router.patch('/administration/:id', action((req, api) => {
        if (typeof req.params.id !== 'string' || !UUID_PATTERN.test(req.params.id)) {
            throw new HttpError(400, 'ARCHIVE_ID_INVALID', 'Identificador de trabalho inválido.');
        }
        return api.updateDraft({
            userId: req.auth.userId, requestId: req.requestId, id: req.params.id,
            record: validateArchiveRecord(req.body, { allowSystem: true }),
        });
    }));
    // Gestão pela coordenação (060): publicar/republicar, retirar e excluir de vez. Corpo estrito.
    const body = (req, keys) => {
        const b = req.body;
        if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !keys.includes(k))) throw new HttpError(400, 'ARCHIVE_RECORD_INVALID', 'Os dados da ação são inválidos.');
        return b;
    };
    const reason = value => {
        if (typeof value !== 'string' || value.trim().length < 10 || value.length > 1000) throw new HttpError(400, 'ARCHIVE_REASON_REQUIRED', 'Informe o motivo com 10 a 1000 caracteres.');
        return value.trim();
    };
    const adminId = req => {
        if (typeof req.params.id !== 'string' || !UUID_PATTERN.test(req.params.id)) throw new HttpError(400, 'ARCHIVE_ID_INVALID', 'Identificador de trabalho inválido.');
        return req.params.id.toLowerCase();
    };
    router.post('/administration/:id/publish', action((req, api) => {
        const b = body(req, ['showAuthors', 'showAdvisor', 'showEvaluation', 'reason']);
        if (typeof b.showAuthors !== 'boolean' || typeof b.showAdvisor !== 'boolean' || (b.showEvaluation !== undefined && typeof b.showEvaluation !== 'boolean')) {
            throw new HttpError(400, 'ARCHIVE_RECORD_INVALID', 'Indique se a autoria, a orientação e a avaliação aparecem ao público.');
        }
        return api.publish({ userId: req.auth.userId, requestId: req.requestId, id: adminId(req), showAuthors: b.showAuthors, showAdvisor: b.showAdvisor,
            showEvaluation: b.showEvaluation === true, reason: reason(b.reason) });
    }));
    router.post('/administration/:id/withdraw', action((req, api) => {
        const b = body(req, ['reason']);
        return api.withdraw({ userId: req.auth.userId, requestId: req.requestId, id: adminId(req), reason: reason(b.reason) });
    }));
    router.post('/administration/:id/delete', action((req, api) => {
        const b = body(req, ['reason', 'confirmation']);
        if (b.confirmation !== 'EXCLUIR') throw new HttpError(400, 'ARCHIVE_DELETE_CONFIRMATION', 'Para excluir de vez, digite EXCLUIR no campo de confirmação.');
        return api.remove({ userId: req.auth.userId, requestId: req.requestId, id: adminId(req), reason: reason(b.reason), confirmation: 'EXCLUIR' });
    }));
    // J04/A1: arquivos privados do item (catalogação). O banco confere a permissão repositorio.catalogo.gerenciar.
    function files() {
        if (!archiveFileService) throw new HttpError(503, 'ARCHIVE_FILES_NOT_CONFIGURED', 'O envio de arquivos do acervo ainda não está configurado.');
        return archiveFileService;
    }
    const itemId = req => {
        if (typeof req.params.id !== 'string' || !UUID_PATTERN.test(req.params.id)) throw new HttpError(400, 'ARCHIVE_ID_INVALID', 'Identificador de trabalho inválido.');
        return req.params.id.toLowerCase();
    };
    const uploadLimiter = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false,
        message: { error: 'Muitos envios em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' } });
    const rawPdf = express.raw({ type: () => true, limit: ARCHIVE_API_MAX_BYTES });
    router.get('/administration/:id/files', async (req, res, next) => {
        try { res.json({ data: await files().list({ userId: req.auth.userId, requestId: req.requestId, itemId: itemId(req) }) }); }
        catch (error) { next(error); }
    });
    router.post('/administration/:id/files', uploadLimiter, (req, res, next) => {
        try { files(); itemId(req); next(); } catch (error) { next(error); }
    }, rawPdf, async (req, res, next) => {
        try {
            const data = await files().upload({ userId: req.auth.userId, requestId: req.requestId, itemId: itemId(req),
                idempotencyKey: req.get('idempotency-key'),
                file: { buffer: req.body, mimeType: req.get('content-type'), encodedFileName: req.get('x-file-name') } });
            res.status(201).json({ data });
        } catch (error) { next(error); }
    });
    // 062: copia a versão final do projeto (item do sistema) para o acervo pelo fluxo normal de envio e inspeção.
    router.post('/administration/:id/files/copy-final', uploadLimiter, async (req, res, next) => {
        try {
            const b = req.body;
            if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => k !== 'id_requisicao')) {
                throw new HttpError(400, 'INVALID_FIELD', 'Informe somente o identificador da requisição.');
            }
            const data = await files().copyFinalVersion({ userId: req.auth.userId, requestId: req.requestId, itemId: itemId(req),
                idempotencyKey: b.id_requisicao });
            res.status(201).json({ data });
        } catch (error) { next(error); }
    });
    router.post('/administration/:id/files/:fileId/discard', async (req, res, next) => {
        try {
            const body = req.body;
            if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'motivo')) {
                throw new HttpError(400, 'INVALID_FIELD', 'Informe somente o motivo.');
            }
            res.json({ data: await files().discard({ userId: req.auth.userId, requestId: req.requestId, itemId: itemId(req),
                fileId: req.params.fileId, reason: body.motivo }) });
        } catch (error) { next(error); }
    });
    // J04/A3: leitura do arquivo publicado (prévia para qualquer registrado; download para professores e coordenação).
    // F1-R2: por conta (o router já passou por authenticate) e um teto por endereço para a leitura do arquivo,
    // que sai do Storage: 300/min = turma de 40 abrindo uns 7 trabalhos por minuto cada.
    const readerLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas aberturas de arquivo em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' } });
    const readerIpCeiling = rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false,
        message: { error: 'Muitas aberturas de arquivo a partir desta rede. Aguarde um minuto.', code: 'RATE_LIMITED' } });
    router.get('/:id/file-access', async (req, res, next) => {
        try { res.json({ data: await files().readerAccess({ userId: req.auth.userId, requestId: req.requestId, itemId: itemId(req) }) }); }
        catch (error) { next(error); }
    });
    router.get('/:id/file', readerLimiter, readerIpCeiling, async (req, res, next) => {
        try {
            const use = req.query.uso;
            if (Object.keys(req.query).some(k => k !== 'uso') || !['previa', 'download'].includes(use)) {
                throw new HttpError(400, 'INVALID_FIELD', 'Informe uso=previa ou uso=download.');
            }
            const document = await files().openForReader({ userId: req.auth.userId, requestId: req.requestId, itemId: itemId(req), use });
            await sendPrivateDocument(res, document);
        } catch (error) { if (res.headersSent) res.destroy(error); else next(error); }
    });
    router.get('/:id', action((req, api) => {
        if (typeof req.params.id !== 'string' || !UUID_PATTERN.test(req.params.id)) {
            throw new HttpError(400, 'ARCHIVE_ID_INVALID', 'Identificador de trabalho inválido.');
        }
        return api.get({ userId: req.auth.userId, requestId: req.requestId, id: req.params.id });
    }));
    return router;
}

module.exports = { archiveRouter };
