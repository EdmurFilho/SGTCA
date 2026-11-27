'use strict';

const express = require('express');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const series = ['8', '9', '1EM', '2EM', '3EM'];
const outcomes = ['avanco', 'repetencia', 'saida', 'conclusao'];
const batchLimit = 500;
const rolloverPath = /^\/api\/turmas\/[^/]+\/passagem\/?$/i;

function invalid() {
    return new HttpError(400, 'TURMAS_ENTRADA_INVALIDA', 'Revise os dados da turma e tente novamente.');
}

function fields(value, keys) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some(key => !keys.includes(key))) throw invalid();
    return value;
}

function uuid(value) {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw invalid();
    return value.toLowerCase();
}

function seriesCode(value) {
    if (!series.includes(value)) throw invalid();
    return value;
}

function parseRollover(value) {
    const { id_ciclo, alunos } = fields(value, ['id_ciclo', 'alunos']);
    if (!Array.isArray(alunos) || !alunos.length || alunos.length > batchLimit) throw invalid();
    const students = alunos.map(item => {
        const { id_aluno, resultado, id_turma_destino } = fields(item, ['id_aluno', 'resultado', 'id_turma_destino']);
        if (!outcomes.includes(resultado)) throw invalid();
        const needsDestination = resultado === 'avanco' || resultado === 'repetencia';
        if (!needsDestination && id_turma_destino != null) throw invalid();
        return { id_aluno: uuid(id_aluno), resultado, id_turma_destino: needsDestination ? uuid(id_turma_destino) : null };
    });
    if (new Set(students.map(item => item.id_aluno)).size !== students.length) throw invalid();
    return { cycle: uuid(id_ciclo), students };
}

function turmasRouter({ turmasService, authenticate }) {
    const router = express.Router();
    const readRollover = express.json({ limit: '96kb', strict: true });
    function action(handler, status = 200, ...middleware) {
        return [authenticate, ...middleware, async (req, res, next) => {
            try {
                if (!turmasService) throw new HttpError(503, 'TURMAS_UNAVAILABLE', 'O catálogo de turmas está temporariamente indisponível.');
                fields(req.query, []);
                const actor = { userId: req.auth.userId, requestId: req.requestId };
                const data = await handler(req, actor, turmasService);
                res.status(status).set('Cache-Control', 'no-store').json({ data });
            } catch (error) { next(error); }
        }];
    }
    router.get('/turmas', ...action((req, actor, service) => service.list(actor)));
    router.get('/turmas/:id', ...action((req, actor, service) => service.detail(actor, uuid(req.params.id))));
    router.post('/turmas/ciclos', ...action((req, actor, service) => {
        const { ano } = fields(req.body, ['ano']);
        if (!Number.isInteger(ano) || ano < 2000 || ano > 2100) throw invalid();
        return service.createCycle(actor, ano);
    }, 201));
    router.post('/turmas', ...action((req, actor, service) => {
        const { id_ciclo, id_etapa, serie_codigo } = fields(req.body, ['id_ciclo', 'id_etapa', 'serie_codigo']);
        return service.create(actor, uuid(id_ciclo), uuid(id_etapa), seriesCode(serie_codigo));
    }, 201));
    router.patch('/turmas/series/ordem', ...action((req, actor, service) => {
        const body = fields(req.body, ['series']);
        if (!Array.isArray(body.series) || body.series.length !== series.length ||
            new Set(body.series).size !== series.length) throw invalid();
        return service.order(actor, body.series.map(seriesCode));
    }));
    router.patch('/turmas/:id', ...action((req, actor, service) => {
        const { serie_codigo } = fields(req.body, ['serie_codigo']);
        return service.classify(actor, uuid(req.params.id), seriesCode(serie_codigo));
    }));
    router.delete('/turmas/:id', ...action((req, actor, service) => {
        fields(req.body ?? {}, []);
        return service.archive(actor, uuid(req.params.id));
    }));
    router.post('/turmas/:id/matricular', ...action((req, actor, service) => {
        const { id_aluno } = fields(req.body, ['id_aluno']);
        return service.enroll(actor, uuid(req.params.id), uuid(id_aluno));
    }, 201));
    router.post('/turmas/:id/trocar', ...action((req, actor, service) => {
        const { id_aluno, id_turma_destino } = fields(req.body, ['id_aluno', 'id_turma_destino']);
        return service.move(actor, uuid(req.params.id), uuid(id_aluno), uuid(id_turma_destino));
    }));
    router.post('/turmas/:id/passagem', ...action((req, actor, service) => {
        const { cycle, students } = parseRollover(req.body);
        return service.rollover(actor, uuid(req.params.id), cycle, students);
    }, 200, readRollover));
    return router;
}

module.exports = { turmasRouter, rolloverPath };
