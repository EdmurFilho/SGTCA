'use strict';

const express = require('express');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const series = ['8', '9', '1EM', '2EM', '3EM'];
const outcomes = ['avanco', 'repetencia', 'saida', 'conclusao'];
const batchLimit = 5000;
const rolloverPath = /^\/api\/turmas\/passagem\/(prever|confirmar)\/?$/i;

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

function classes(turmas) {
    if (!Array.isArray(turmas) || !turmas.length || turmas.length > series.length) throw invalid();
    const ids = turmas.map(uuid);
    if (new Set(ids).size !== ids.length) throw invalid();
    return ids;
}

function parseRollover(value) {
    const { turmas, alunos, versao } = fields(value, ['turmas', 'alunos', 'versao']);
    if (typeof versao !== 'string' || !/^[a-f0-9]{64}$/.test(versao)) throw invalid();
    if (!Array.isArray(alunos) || !alunos.length || alunos.length > batchLimit) throw invalid();
    const students = alunos.map(item => {
        const { id_vinculo, resultado } = fields(item, ['id_vinculo', 'resultado']);
        if (!outcomes.includes(resultado)) throw invalid();
        return { id_vinculo: uuid(id_vinculo), resultado };
    });
    if (new Set(students.map(item => item.id_vinculo)).size !== students.length) throw invalid();
    return { ids: classes(turmas), students, versao };
}

function turmasRouter({ turmasService, authenticate }) {
    const router = express.Router();
    const readRollover = express.json({ limit: '512kb', strict: true });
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
    router.get('/turmas/passagens', ...action((req, actor, service) => service.rollovers(actor)));
    router.post('/turmas/passagens/:id/desfazer', ...action((req, actor, service) => {
        fields(req.body ?? {}, []);
        return service.undoRollover(actor, uuid(req.params.id));
    }));
    router.get('/turmas/:id', ...action((req, actor, service) => service.detail(actor, uuid(req.params.id))));
    router.post('/turmas', ...action((req, actor, service) => {
        const { id_etapa, serie_codigo } = fields(req.body, ['id_etapa', 'serie_codigo']);
        return service.create(actor, uuid(id_etapa), seriesCode(serie_codigo));
    }, 201));
    router.patch('/turmas/series/ordem', ...action((req, actor, service) => {
        const body = fields(req.body, ['series']);
        if (!Array.isArray(body.series) || body.series.length !== series.length ||
            new Set(body.series).size !== series.length) throw invalid();
        return service.order(actor, body.series.map(seriesCode));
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
    router.post('/turmas/passagem/prever', ...action((req, actor, service) => {
        const { turmas } = fields(req.body, ['turmas']);
        return service.previewRollover(actor, classes(turmas));
    }, 200, readRollover));
    router.post('/turmas/passagem/confirmar', ...action((req, actor, service) => {
        const { ids, students, versao } = parseRollover(req.body);
        return service.rollover(actor, ids, students, versao);
    }, 200, readRollover));
    return router;
}

module.exports = { turmasRouter, rolloverPath };
