'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { sendPrivateDocument } = require('./private-document');

// F2-R2 (M-1): a lista de bancas da coordenação tem balde próprio, configurável por BOARD_COORDINATION_PER_MINUTE (padrão 60).
// F3-C: a nota ao vivo do avaliador tem balde próprio, configurável por BOARD_EVALUATION_CALC_PER_MINUTE (padrão 120).
function boardRouter({ boardService, documentService, authenticate, coordinationPerMinute = 60, evaluationCalcPerMinute = 120 }) {
    const router = express.Router();
    // F1-R2: os dois limites contam por conta, depois de authenticate (alunos e avaliadores de uma sala
    // consultam a agenda e avaliam ao mesmo tempo atrás de um endereço só). Mesmos números por pessoa.
    const limiter = rateLimit({
        windowMs: 60_000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas operações em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' },
    });
    // Avaliação tem rascunho frequente; limite próprio e mais folgado, ainda por conta.
    const evaluationLimiter = rateLimit({
        windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas operações em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' },
    });
    // Lista da coordenação (Agenda): balde próprio, para a consulta da lista não gastar o limite das ações de avaliação.
    const coordinationLimiter = rateLimit({
        windowMs: 60_000, limit: coordinationPerMinute, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `bancas-coordenacao:${req.auth.userId}`,
        message: { error: 'Muitas consultas em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' },
    });
    // Montar bancas (compor, datar, critérios, liberar): balde próprio de 60 por minuto. Cada banca gasta cerca de quatro ações, e o
    // limite de 15, dividido com a agenda e Minhas bancas, travava a coordenação na quarta banca seguida. Quem pode agir é o banco que decide.
    const compositionLimiter = rateLimit({
        windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `bancas-montagem:${req.auth.userId}`,
        message: { error: 'Muitas operações em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' },
    });
    // Nota ao vivo (F3-C): só calcula, não grava; balde próprio para o cálculo não consumir o limite do rascunho e da confirmação.
    const calculationLimiter = rateLimit({
        windowMs: 60_000, limit: evaluationCalcPerMinute, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `avaliacao-calculo:${req.auth.userId}`,
        message: { error: 'Muitos cálculos em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' },
    });
    function pagination(query) {
        const limit = query.limit === undefined ? 20 : Number(query.limit);
        const cursor = query.cursor === undefined ? null : query.cursor;
        if (!Number.isInteger(limit) || limit < 1 || limit > 50
            || (cursor !== null && (typeof cursor !== 'string' || !UUID_PATTERN.test(cursor)))) {
            throw new HttpError(400, 'INVALID_FIELD', 'Paginação da banca inválida.');
        }
        return { limit, cursor };
    }
    router.get('/calendar', authenticate, limiter, async (req, res, next) => {
        try {
            if (!boardService?.listCalendar) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A agenda está temporariamente indisponível.');
            const result = await boardService.listCalendar({ userId: req.auth.userId,
                requestId: req.requestId, ...pagination(req.query) });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.get('/mine', authenticate, limiter, async (req, res, next) => {
        try {
            if (!boardService?.listMyBoards) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A banca está temporariamente indisponível.');
            const result = await boardService.listMyBoards({ userId: req.auth.userId,
                requestId: req.requestId, ...pagination(req.query) });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    // F2-F (087): Agenda e Resultados da coordenação. Filtro fechado, paginação por posição (quando, id) e teto de 100.
    // Limite mais folgado (60 por minuto por conta, balde próprio desde a F2-R2): a coordenação troca de aba e de recorte com frequência.
    router.get('/coordination', authenticate, coordinationLimiter, async (req, res, next) => {
        try {
            if (!boardService?.listCoordination) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
            const q = req.query || {};
            const bad = () => new HttpError(400, 'INVALID_FIELD', 'Filtro da lista de bancas inválido.');
            if (Object.keys(q).some(key => !['filtro', 'desde', 'limit', 'apos_quando', 'apos_id'].includes(key))
                || Object.values(q).some(value => typeof value !== 'string' || value.length > 64)) throw bad();
            const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
            const civil = value => { const [y, m, d] = value.slice(0, 10).split('-').map(Number); return m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate(); };
            const stamp = value => iso.test(value) && civil(value) && Number.isFinite(Date.parse(value));
            const limit = q.limit === undefined ? 50 : Number(q.limit);
            if (!['agendadas', 'sem_data', 'enviadas'].includes(q.filtro) || !Number.isInteger(limit) || limit < 1 || limit > 100
                || (q.desde !== undefined && (q.filtro !== 'agendadas' || !stamp(q.desde)))
                || ((q.apos_quando === undefined) !== (q.apos_id === undefined))
                || (q.apos_id !== undefined && (!UUID_PATTERN.test(q.apos_id)
                    || !(q.apos_quando === 'infinity' || stamp(q.apos_quando))))) throw bad();
            const result = await boardService.listCoordination({ userId: req.auth.userId, requestId: req.requestId, filter: q.filtro,
                since: q.desde ?? null, limit, after: q.apos_id ? { quando: q.apos_quando, id: q.apos_id.toLowerCase() } : null });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.get('/projects', authenticate, compositionLimiter, async (req, res, next) => {
        try {
            if (!boardService) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
            const result = await boardService.listProjects({ userId: req.auth.userId,
                requestId: req.requestId, ...pagination(req.query) });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.get('/projects/:projectId/candidates', authenticate, compositionLimiter, async (req, res, next) => {
        try {
            if (!boardService) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
            const projectId = req.params.projectId;
            if (!UUID_PATTERN.test(projectId)) throw new HttpError(400, 'INVALID_FIELD', 'Projeto inválido.');
            const result = await boardService.listCandidates({ userId: req.auth.userId,
                requestId: req.requestId, projectId, ...pagination(req.query) });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    function rubricInput(req) {
        const boardId = req.params.boardId;
        const expectedVersion = req.body?.versao_esperada;
        const reason = typeof req.body?.motivo === 'string' ? req.body.motivo.trim() : '';
        if (!UUID_PATTERN.test(boardId) || !Number.isSafeInteger(expectedVersion)
            || expectedVersion < 0 || expectedVersion > 2_147_483_647
            || reason.length < 10 || reason.length > 1000) {
            throw new HttpError(400, 'INVALID_FIELD', 'Banca, versão esperada ou motivo inválido.');
        }
        return { boardId, expectedVersion, reason };
    }
    router.get('/:boardId/schedule', authenticate, compositionLimiter, async (req, res, next) => {
        try {
            if (!boardService?.getSchedule) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A agenda está temporariamente indisponível.');
            const boardId = req.params.boardId;
            if (!UUID_PATTERN.test(boardId)) throw new HttpError(400, 'INVALID_FIELD', 'Banca inválida.');
            const result = await boardService.getSchedule({ userId: req.auth.userId, requestId: req.requestId, boardId });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.post('/:boardId/schedule', authenticate, compositionLimiter, async (req, res, next) => {
        try {
            if (!boardService?.configureSchedule) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A agenda está temporariamente indisponível.');
            const input = rubricInput(req);
            // Exigir fuso explícito e uma data civil válida evita normalizar dias inexistentes.
            const timestamp = value => {
                if (typeof value !== 'string') return null;
                const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
                if (!match) return null;
                const [, year, month, day, hour, minute, second, , offsetHour, offsetMinute] = match;
                const civil = new Date(`${year}-${month}-01T00:00:00Z`);
                civil.setUTCMonth(civil.getUTCMonth() + 1, 0);
                if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > civil.getUTCDate()
                    || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59
                    || Number(offsetHour || 0) > 23 || Number(offsetMinute || 0) > 59
                    || !Number.isFinite(Date.parse(value))) return null;
                return new Date(value).toISOString();
            };
            const startsAt = timestamp(req.body?.inicio), endsAt = timestamp(req.body?.fim);
            const location = typeof req.body?.local === 'string' ? req.body.local.trim() : '';
            const format = req.body?.formato;
            if (!startsAt || !endsAt || Date.parse(startsAt) >= Date.parse(endsAt)
                || location.length < 1 || location.length > 300 || !['presencial', 'remoto', 'hibrido'].includes(format)) {
                throw new HttpError(400, 'INVALID_FIELD', 'Informe horários, local e formato válidos.');
            }
            const result = await boardService.configureSchedule({ userId: req.auth.userId, requestId: req.requestId,
                ...input, startsAt, endsAt, location, format });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.get('/:boardId/rubric', authenticate, compositionLimiter, async (req, res, next) => {
        try {
            if (!boardService?.getRubric) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
            const boardId = req.params.boardId;
            if (!UUID_PATTERN.test(boardId)) throw new HttpError(400, 'INVALID_FIELD', 'Banca inválida.');
            const result = await boardService.getRubric({ userId: req.auth.userId,
                requestId: req.requestId, boardId });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.post('/:boardId/rubric', authenticate, compositionLimiter, async (req, res, next) => {
        try {
            if (!boardService?.configureRubric) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
            const input = rubricInput(req);
            const source = req.body?.criterios;
            if (!Array.isArray(source) || source.length < 1 || source.length > 20) {
                throw new HttpError(400, 'INVALID_FIELD', 'Informe de um a vinte critérios.');
            }
            const criteria = source.map(item => {
                const name = typeof item?.nome === 'string' ? item.nome.trim() : '';
                const description = item?.descricao == null ? null
                    : typeof item.descricao === 'string' ? item.descricao.trim() : undefined;
                if (name.length < 1 || name.length > 160 || description === undefined
                    || (description !== null && description.length > 1000)
                    || !Number.isSafeInteger(item?.ordem) || item.ordem < 1 || item.ordem > 20
                    || typeof item?.peso !== 'number' || !Number.isFinite(item.peso)
                    || item.peso <= 0 || item.peso > 1_000_000) {
                    throw new HttpError(400, 'INVALID_FIELD', 'Critério de avaliação inválido.');
                }
                return { nome: name, descricao: description, ordem: item.ordem, peso: item.peso };
            });
            const result = await boardService.configureRubric({ userId: req.auth.userId,
                requestId: req.requestId, ...input, criteria });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.post('/:boardId/rubric/publish', authenticate, compositionLimiter, async (req, res, next) => {
        try {
            if (!boardService?.publishRubric) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
            const result = await boardService.publishRubric({ userId: req.auth.userId,
                requestId: req.requestId, ...rubricInput(req) });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.post('/projects/:projectId/prepare', authenticate, compositionLimiter, async (req, res, next) => {
        try {
            if (!boardService) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
            const projectId = req.params.projectId;
            const specialistId = req.body?.id_especialista;
            const thirdId = req.body?.id_terceiro;
            if (![projectId, specialistId, thirdId].every(value => typeof value === 'string' && UUID_PATTERN.test(value))) {
                throw new HttpError(400, 'INVALID_FIELD', 'Projeto e membros devem ser UUIDs válidos.');
            }
            const result = await boardService.prepare({
                userId: req.auth.userId, requestId: req.requestId,
                projectId, specialistId, thirdId,
            });
            res.set('Cache-Control', 'no-store').status(201).json({ data: result });
        } catch (error) { next(error); }
    });
    router.post('/:boardId/releases', authenticate, compositionLimiter, async (req, res, next) => {
        try {
            if (!boardService) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
            const boardId = req.params.boardId;
            const body = req.body || {};
            const readingEnabled = body.leitura_liberada;
            const evaluationEnabled = body.avaliacao_liberada;
            const reason = typeof body.motivo === 'string' ? body.motivo.trim() : '';
            const timestamp = value => value === null ? null
                : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
                    && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined;
            const evaluationStartsAt = timestamp(body.avaliacao_inicio);
            const evaluationEndsAt = timestamp(body.avaliacao_fim);
            if (typeof boardId !== 'string' || !UUID_PATTERN.test(boardId)
                || typeof readingEnabled !== 'boolean' || typeof evaluationEnabled !== 'boolean'
                || !Number.isSafeInteger(reason.length) || reason.length < 10 || reason.length > 1000
                || evaluationStartsAt === undefined || evaluationEndsAt === undefined
                || (evaluationStartsAt === null) !== (evaluationEndsAt === null)
                || (evaluationStartsAt !== null && evaluationStartsAt >= evaluationEndsAt)
                || (evaluationEnabled && (!readingEnabled || evaluationStartsAt === null))) {
                throw new HttpError(400, 'INVALID_FIELD', 'Liberações, janela e motivo devem ser válidos.');
            }
            const result = await boardService.configureRelease({
                userId: req.auth.userId, requestId: req.requestId, boardId,
                readingEnabled, evaluationEnabled, evaluationStartsAt, evaluationEndsAt, reason,
            });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    function boardIdOf(req) {
        const boardId = req.params.boardId;
        if (typeof boardId !== 'string' || !UUID_PATTERN.test(boardId)) throw new HttpError(400, 'INVALID_FIELD', 'Banca inválida.');
        return boardId.toLowerCase();
    }
    function evaluationService(method) {
        if (typeof boardService?.[method] !== 'function') {
            throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A avaliação da banca está temporariamente indisponível.');
        }
        return boardService;
    }
    function idempotencyKey(body) {
        const key = body?.id_requisicao;
        if (typeof key !== 'string' || !UUID_PATTERN.test(key)) throw new HttpError(400, 'INVALID_FIELD', 'Informe id_requisicao válido.');
        return key.toLowerCase();
    }
    function expectedVersion(body) {
        const value = body?.versao_esperada;
        if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000) throw new HttpError(400, 'INVALID_FIELD', 'Informe versao_esperada válida.');
        return value;
    }
    function justification(body) {
        const reason = typeof body?.motivo === 'string' ? body.motivo.trim() : '';
        if (reason.length < 10 || reason.length > 1000) throw new HttpError(400, 'INVALID_FIELD', 'Informe um motivo de 10 a 1000 caracteres.');
        return reason;
    }
    router.get('/:boardId/evaluation', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('getMyEvaluation');
            const result = await service.getMyEvaluation({ userId: req.auth.userId, requestId: req.requestId, boardId: boardIdOf(req) });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.put('/:boardId/evaluation', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('saveEvaluation');
            const boardId = boardIdOf(req);
            const body = req.body || {};
            const opinion = body.parecer == null ? null : typeof body.parecer === 'string' ? body.parecer.trim() : undefined;
            const source = body.notas;
            if (opinion === undefined || (opinion !== null && opinion.length > 5000)
                || !Array.isArray(source) || source.length > 20) {
                throw new HttpError(400, 'INVALID_FIELD', 'Parecer ou notas inválidos.');
            }
            const grades = source.map(item => {
                const comment = item?.comentario == null ? null : typeof item.comentario === 'string' ? item.comentario.trim() : undefined;
                if (!Number.isSafeInteger(item?.ordem) || item.ordem < 1 || item.ordem > 20
                    || typeof item?.nota !== 'number' || !Number.isFinite(item.nota) || item.nota < 0 || item.nota > 1000
                    || comment === undefined || (comment !== null && comment.length > 1000)) {
                    throw new HttpError(400, 'INVALID_FIELD', 'Nota inválida.');
                }
                return comment === null ? { ordem: item.ordem, nota: item.nota } : { ordem: item.ordem, nota: item.nota, comentario: comment };
            });
            const result = await service.saveEvaluation({ userId: req.auth.userId, requestId: req.requestId, boardId,
                idempotencyKey: idempotencyKey(body), expectedVersion: expectedVersion(body), opinion, grades });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    // F3-C (093): nota calculada ao vivo com as notas da tela, pelo mesmo cálculo do servidor. Não grava nem audita.
    router.post('/:boardId/evaluation/calculation', authenticate, calculationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('calculateMyGrade');
            const boardId = boardIdOf(req);
            const source = req.body?.notas;
            if (!req.body || typeof req.body !== 'object' || Object.keys(req.body).some(key => key !== 'notas')
                || !Array.isArray(source) || source.length > 20) {
                throw new HttpError(400, 'INVALID_FIELD', 'Notas inválidas.');
            }
            const grades = source.map(item => {
                if (!item || typeof item !== 'object' || Object.keys(item).some(key => key !== 'ordem' && key !== 'nota')
                    || !Number.isSafeInteger(item.ordem) || item.ordem < 1 || item.ordem > 20
                    || typeof item.nota !== 'number' || !Number.isFinite(item.nota) || item.nota < 0 || item.nota > 1000) {
                    throw new HttpError(400, 'INVALID_FIELD', 'Nota inválida.');
                }
                return { ordem: item.ordem, nota: item.nota };
            });
            const result = await service.calculateMyGrade({ userId: req.auth.userId, requestId: req.requestId, boardId, grades });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.post('/:boardId/evaluation/confirm', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('confirmEvaluation');
            const body = req.body || {};
            const result = await service.confirmEvaluation({ userId: req.auth.userId, requestId: req.requestId, boardId: boardIdOf(req),
                idempotencyKey: idempotencyKey(body), expectedVersion: expectedVersion(body) });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    // Modelos de avaliação: definição validada no banco; aqui só formato e tamanho.
    function definitionOf(body) {
        const d = body?.definicao;
        if (!d || typeof d !== 'object' || Array.isArray(d) || JSON.stringify(d).length > 20000) {
            throw new HttpError(400, 'INVALID_FIELD', 'Informe a definição do modelo.');
        }
        return d;
    }
    router.get('/evaluation-models', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('listModels');
            const data = await service.listModels({ userId: req.auth.userId, requestId: req.requestId, history: req.query.historico === '1' });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    router.post('/evaluation-models/test', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('testModel');
            const cases = req.body?.casos ?? [];
            if (!Array.isArray(cases) || cases.length > 10 || JSON.stringify(cases).length > 20000) {
                throw new HttpError(400, 'INVALID_FIELD', 'Informe até 10 casos de teste.');
            }
            const data = await service.testModel({ userId: req.auth.userId, requestId: req.requestId, definition: definitionOf(req.body), cases });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    router.post('/evaluation-models', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('saveModel');
            const body = req.body || {};
            const familyId = body.id_familia ?? null;
            const expectedVersion = body.versao_esperada ?? null;
            if ((familyId === null) !== (expectedVersion === null)
                || (familyId !== null && (typeof familyId !== 'string' || !UUID_PATTERN.test(familyId)))
                || (expectedVersion !== null && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1))) {
                throw new HttpError(400, 'INVALID_FIELD', 'Informe id_familia e versao_esperada juntos para criar uma nova versão.');
            }
            const data = await service.saveModel({ userId: req.auth.userId, requestId: req.requestId, familyId: familyId && familyId.toLowerCase(),
                expectedVersion, definition: definitionOf(body), reason: justification(body) });
            res.status(201).set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    // F3-R2 (I-2): os modelos vigentes que quem gerencia ESTA banca pode aplicar (coordenação global, de ciclo ou de
    // campanha da banca). O catálogo acima (criar, testar, histórico) continua só com a coordenação global.
    router.get('/:boardId/evaluation-models', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('listBoardModels');
            if (Object.keys(req.query).length) throw new HttpError(400, 'INVALID_FIELD', 'Parâmetros inválidos.');
            const data = await service.listBoardModels({ userId: req.auth.userId, requestId: req.requestId, boardId: boardIdOf(req) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    router.post('/:boardId/evaluation-model', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('applyModel');
            const body = req.body || {};
            if (typeof body.id_modelo !== 'string' || !UUID_PATTERN.test(body.id_modelo)
                || !Number.isSafeInteger(body.versao_rubrica_esperada) || body.versao_rubrica_esperada < 0) {
                throw new HttpError(400, 'INVALID_FIELD', 'Informe o modelo e a versão atual da rubrica.');
            }
            const data = await service.applyModel({ userId: req.auth.userId, requestId: req.requestId, boardId: boardIdOf(req),
                modelId: body.id_modelo.toLowerCase(), expectedRubricVersion: body.versao_rubrica_esperada, reason: justification(body) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    // Resultado da banca (decisões 05/11/2026).
    const POSITIONS = ['orientador', 'especialista', 'terceiro'];
    router.get('/:boardId/result', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const data = await evaluationService('getBoardResult').getBoardResult({ userId: req.auth.userId, requestId: req.requestId, boardId: boardIdOf(req) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    router.post('/:boardId/result', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const body = req.body || {};
            if (!['liberar_aluno', 'ocultar_aluno', 'registrar_reprovacao', 'registrar_revogacao', 'cancelar_situacao'].includes(body.acao)) {
                throw new HttpError(400, 'INVALID_FIELD', 'Ação inválida.');
            }
            const data = await evaluationService('manageResult').manageResult({ userId: req.auth.userId, requestId: req.requestId,
                boardId: boardIdOf(req), action: body.acao, reason: justification(body) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    router.post('/:boardId/absence', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const body = req.body || {};
            if (!POSITIONS.includes(body.posicao) || !['registrar', 'cancelar'].includes(body.acao)
                || (body.acao === 'registrar' && !['ausente', 'impedido'].includes(body.tipo))) {
                throw new HttpError(400, 'INVALID_FIELD', 'Informe posição, ação e tipo válidos.');
            }
            const data = await evaluationService('registerAbsence').registerAbsence({ userId: req.auth.userId, requestId: req.requestId,
                boardId: boardIdOf(req), position: body.posicao, action: body.acao, type: body.acao === 'registrar' ? body.tipo : null, reason: justification(body) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    router.post('/:boardId/evaluation-override', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const body = req.body || {};
            const grades = body.notas;
            const opinion = body.parecer == null ? null : typeof body.parecer === 'string' ? body.parecer.trim() : undefined;
            if (!POSITIONS.includes(body.posicao) || !Array.isArray(grades) || grades.length < 1 || grades.length > 20
                || grades.some(g => !Number.isSafeInteger(g?.ordem) || typeof g?.nota !== 'number' || !Number.isFinite(g.nota)
                    || (g.comentario != null && (typeof g.comentario !== 'string' || g.comentario.length > 1000)))
                || opinion === undefined || (opinion !== null && opinion.length > 5000)) {
                throw new HttpError(400, 'INVALID_FIELD', 'Notas ou parecer inválidos.');
            }
            const data = await evaluationService('overrideEvaluation').overrideEvaluation({ userId: req.auth.userId, requestId: req.requestId,
                boardId: boardIdOf(req), position: body.posicao,
                grades: grades.map(g => (g.comentario ? { ordem: g.ordem, nota: g.nota, comentario: g.comentario } : { ordem: g.ordem, nota: g.nota })),
                opinion: opinion || null, reason: justification(body) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    // Pós-banca (061).
    router.post('/:boardId/approval', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const data = await evaluationService('registerApproval').registerApproval({ userId: req.auth.userId, requestId: req.requestId,
                boardId: boardIdOf(req), reason: justification(req.body || {}) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    const projectIdOf = req => {
        const id = req.params.projectId;
        if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw new HttpError(400, 'INVALID_FIELD', 'Projeto inválido.');
        return id.toLowerCase();
    };
    router.get('/projects/:projectId/final-version', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const data = await evaluationService('listFinalCandidates').listFinalCandidates({ userId: req.auth.userId, requestId: req.requestId,
                projectId: projectIdOf(req) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    router.post('/projects/:projectId/final-version', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const projectId = projectIdOf(req);
            const versionId = req.body?.id_versao;
            if (typeof versionId !== 'string' || !UUID_PATTERN.test(versionId)) throw new HttpError(400, 'INVALID_FIELD', 'Versão inválida.');
            const data = await evaluationService('confirmFinalVersion').confirmFinalVersion({ userId: req.auth.userId, requestId: req.requestId,
                projectId, versionId: versionId.toLowerCase() });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    router.get('/my-result/:projectId', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const projectId = req.params.projectId;
            if (typeof projectId !== 'string' || !UUID_PATTERN.test(projectId)) throw new HttpError(400, 'INVALID_FIELD', 'Projeto inválido.');
            const data = await evaluationService('getMyResult').getMyResult({ userId: req.auth.userId, requestId: req.requestId, projectId: projectId.toLowerCase() });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    router.post('/:boardId/evaluation-window', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('controlEvaluationWindow');
            const body = req.body || {};
            if (!['suspender', 'retomar', 'encerrar', 'reabrir'].includes(body.acao)) {
                throw new HttpError(400, 'INVALID_FIELD', 'Ação da janela inválida.');
            }
            const result = await service.controlEvaluationWindow({ userId: req.auth.userId, requestId: req.requestId,
                boardId: boardIdOf(req), action: body.acao, reason: justification(body) });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    router.get('/:boardId/evaluation-progress', authenticate, evaluationLimiter, async (req, res, next) => {
        try {
            const service = evaluationService('getEvaluationProgress');
            const result = await service.getEvaluationProgress({ userId: req.auth.userId, requestId: req.requestId, boardId: boardIdOf(req) });
            res.set('Cache-Control', 'no-store').json({ data: result });
        } catch (error) { next(error); }
    });
    for (const [path, method] of [['file', 'createBoardVersionDownload'], ['preview', 'createBoardVersionPreview']]) {
        router.get('/:boardId/versions/:versionId/' + path, authenticate, async (req, res, next) => {
            try {
                if (!documentService || typeof documentService[method] !== 'function') {
                    throw new HttpError(503, 'DOCUMENT_AUTHORIZATION_UNAVAILABLE', 'A entrega de documentos está temporariamente indisponível.');
                }
                const { boardId, versionId } = req.params;
                if (![boardId, versionId].every(value => typeof value === 'string' && UUID_PATTERN.test(value))) {
                    throw new HttpError(400, 'INVALID_FIELD', 'Banca e versão devem ser UUIDs válidos.');
                }
                const document = await documentService[method]({ memberId: req.auth.userId, requestId: req.requestId,
                    boardId: boardId.toLowerCase(), versionId: versionId.toLowerCase() });
                await sendPrivateDocument(res, document);
            } catch (error) {
                if (res.headersSent) res.destroy(error);
                else next(error);
            }
        });
    }
    return router;
}

module.exports = { boardRouter };
