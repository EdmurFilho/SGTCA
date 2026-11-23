'use strict';
// F2-E: GET /api/coordination/projects. Lista paginada dos projetos de uma campanha, com a etapa da Trilha. Leitura.
// Filtros estritos aqui (chaves conhecidas, UUID, inteiros, tamanho do texto) e de novo no banco, que também decide a permissão.
// Limite por conta, configurável: PROJECT_LIST_PER_MINUTE (padrão 120).
// F4-R2 (I-1, migração 109): `projeto=<uuid>` filtra um trabalho pelo id (a paleta abre a tela assim), para o nome do
// aluno não ir para o endereço nem para o registro de acesso.
// F2-R2 (I-4): POST /api/coordination/projects/export devolve as linhas do CSV e o banco registra a exportação.
// Quantos projetos por arquivo: PROJECT_EXPORT_MAX_ROWS (padrão 1000). O corpo tem limite próprio, calculado disso
// (o leitor geral de JSON, de 32 KB, não lê esta rota: ver src/app.js).
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { ETAPAS } = require('../services/project-list-service');

const DEFAULT_PER_MINUTE = 120;
const DEFAULT_EXPORT_MAX_ROWS = 1000;
const EXPORT_PATH = '/coordination/projects/export';
// Cada id ocupa até 39 bytes no JSON (aspas e vírgula); mais 256 para a campanha e as chaves.
const exportBodyLimit = maxRows => 256 + maxRows * 40;
const KEYS = ['campanha', 'q', 'etapa', 'turma', 'orientador', 'projeto', 'pagina', 'limite'];

function invalid(message = 'Os filtros enviados são inválidos. Atualize a página.') { return new HttpError(400, 'PROJECTS_INPUT_INVALID', message); }
function uuid(value) { if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw invalid(); return value.toLowerCase(); }
function integer(value, fallback, min, max) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d{1,6}$/.test(value)) throw invalid();
    const n = Number(value);
    if (n < min || n > max) throw invalid();
    return n;
}

function parseFilters(query) {
    if (!query || typeof query !== 'object' || Object.keys(query).some(key => !KEYS.includes(key))) throw invalid();
    for (const key of KEYS) if (query[key] !== undefined && typeof query[key] !== 'string') throw invalid();
    const q = query.q === undefined ? '' : query.q.trim();
    if (q.length > 80 || /[\u0000-\u001f\u007f]/.test(q)) throw invalid('Use até 80 caracteres na busca.');
    let etapa = null;
    if (query.etapa !== undefined && query.etapa !== '') { if (!ETAPAS.includes(query.etapa)) throw invalid(); etapa = query.etapa; }
    return { campanha: query.campanha ? uuid(query.campanha) : null, q, etapa, turma: query.turma ? uuid(query.turma) : null,
        orientador: query.orientador ? uuid(query.orientador) : null, projeto: query.projeto ? uuid(query.projeto) : null, pagina: integer(query.pagina, 1, 1, 100000), limite: integer(query.limite, 20, 1, 50) };
}

function parseExport(body, maxRows) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'campanha' && key !== 'ids')) throw invalid('Os dados da exportação são inválidos. Atualize a página.');
    const campanha = uuid(body.campanha);
    if (!Array.isArray(body.ids) || body.ids.length < 1) throw invalid('Selecione ao menos um projeto para baixar.');
    const ids = [...new Set(body.ids.map(uuid))];
    if (ids.length > maxRows) throw new HttpError(400, 'PROJECTS_EXPORT_TOO_MANY', `Selecione até ${maxRows} projetos por arquivo.`);
    return { campanha, ids };
}

function projectListRouter({ projectListService, authenticate, perMinute = DEFAULT_PER_MINUTE, exportMaxRows = DEFAULT_EXPORT_MAX_ROWS }) {
    const router = express.Router();
    const limiter = rateLimit({ windowMs: 60_000, limit: perMinute, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `projetos:${req.auth.userId}`,
        message: { error: 'Muitas consultas em pouco tempo. Aguarde um instante e tente de novo.', code: 'RATE_LIMITED' } });
    router.get('/coordination/projects', authenticate, limiter, async (req, res, next) => {
        try {
            if (!projectListService) throw new HttpError(503, 'PROJECTS_UNAVAILABLE', 'A lista de projetos está indisponível agora. Tente de novo em instantes.');
            const data = await projectListService.list({ userId: req.auth.userId, requestId: req.requestId }, parseFilters(req.query));
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    // Mesma conta no mesmo limite da lista: exportar é uma consulta a mais.
    router.post(EXPORT_PATH, authenticate, limiter, express.json({ limit: exportBodyLimit(exportMaxRows), strict: true }), async (req, res, next) => {
        try {
            if (typeof projectListService?.exportRows !== 'function') throw new HttpError(503, 'PROJECTS_UNAVAILABLE', 'A lista de projetos está indisponível agora. Tente de novo em instantes.');
            const data = await projectListService.exportRows({ userId: req.auth.userId, requestId: req.requestId }, parseExport(req.body, exportMaxRows));
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    return router;
}

module.exports = { projectListRouter, parseFilters, parseExport, EXPORT_PATH: '/api' + EXPORT_PATH };
