'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const {
    uuid, validateEnrollment, validateConfiguration, validateEligibility, validateOffer,
    validateCancellation, validateReassignment, validateReenrollment, validateCatalog, validateProductionStart, validateProductionException,
    validateGuaranteedSeat, validateEarlyEnrollment,
} = require('../campaigns-validation');

// F2-R2 (M-1): a abertura ao vivo tem limite por conta configurável por CAMPAIGN_OPENING_PER_MINUTE (padrão 20).
function campaignsRouter({ campaignsService, authenticate, openingPerMinute = 20 }) {
    const router = express.Router();
    router.use(authenticate);
    router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

    function service() {
        if (!campaignsService) throw new HttpError(503, 'CAMPAIGNS_NOT_CONFIGURED', 'As campanhas ainda não estão configuradas.');
        return campaignsService;
    }
    const actor = req => ({ userId: req.auth.userId, requestId: req.requestId });
    const action = (handler, status = 200) => async (req, res, next) => {
        try {
            const data = await handler(req, service(), actor(req));
            res.status(status).json(status === 201 ? { success: true, data } : { data });
        } catch (error) { next(error); }
    };

    router.get('/', action((req, api, auth) => api.list(auth)));
    router.get('/catalog/:cycleId', action((req, api, auth) => api.getCatalog({ ...auth, cycleId: uuid(req.params.cycleId, 'Ciclo') })));

    const catalogMethods = Object.freeze({
        cycles: 'createCycle', units: 'createUnit', stages: 'createStage', classes: 'createClass',
        memberships: 'createMembership', campaigns: 'createCampaign',
    });
    router.post('/catalog/:kind', action((req, api, auth) => {
        const method = catalogMethods[req.params.kind];
        if (!method) throw new HttpError(404, 'ROUTE_NOT_FOUND', 'Ação de catálogo não encontrada.');
        return api[method]({ ...auth, ...validateCatalog(req.params.kind, req.body) });
    }, 201));

    router.post('/projects/:projectId/production-exception', action((req, api, auth) => api.startProjectException({ ...auth, projectId: uuid(req.params.projectId, 'Projeto'), ...validateProductionException(req.body) })));
    router.get('/projects/:projectId/archived-messages', action((req, api, auth) => {
        const limit = req.query.limit === undefined ? 30 : Number(req.query.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new HttpError(400, 'INVALID_PAGE', 'O tamanho da página é inválido.');
        let before = null;
        if (req.query.before !== undefined) {
            if (typeof req.query.before !== 'string' || !/^[1-9][0-9]{0,15}$/.test(req.query.before)) throw new HttpError(400, 'INVALID_CURSOR', 'O cursor é inválido.');
            before = req.query.before;
        }
        return api.getArchivedMessages({ ...auth, projectId: uuid(req.params.projectId, 'Projeto'), limit, before });
    }));
    router.get('/:campaignId/advisor-changes', action((req, api, auth) => api.listAdvisorChanges({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
    router.get('/:campaignId/production', action((req, api, auth) => api.getProductionPreview({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
    router.post('/:campaignId/production', action((req, api, auth) => api.startProduction({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateProductionStart(req.body) })));

    // F1-J (075): lista de conferência antes do envio da versão. Quem pode gerenciar decide o banco (campanhas.gerenciar).
    const checklistText = body => {
        if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).some(k => k !== 'texto')
            || typeof body.texto !== 'string' || body.texto.length > 500) throw new HttpError(400, 'INVALID_CHECKLIST_ITEM', 'Escreva o item da lista de conferência (até 120 caracteres).');
        return body.texto;
    };
    router.get('/:campaignId/checklist', action((req, api, auth) => api.getChecklist({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
    router.post('/:campaignId/checklist', action((req, api, auth) => api.createChecklistItem({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), text: checklistText(req.body) }), 201));
    router.put('/:campaignId/checklist/order', action((req, api, auth) => {
        const b = req.body;
        if (!b || Array.isArray(b) || Object.keys(b).some(k => k !== 'itens') || !Array.isArray(b.itens) || b.itens.length > 8)
            throw new HttpError(400, 'INVALID_CHECKLIST_ORDER', 'A nova ordem da lista de conferência é inválida.');
        return api.orderChecklist({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), itemIds: b.itens.map(v => uuid(v, 'Item')) });
    }));
    router.patch('/:campaignId/checklist/:itemId', action((req, api, auth) => api.updateChecklistItem({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), itemId: uuid(req.params.itemId, 'Item'), text: checklistText(req.body) })));
    router.post('/:campaignId/checklist/:itemId/remove', action((req, api, auth) => {
        if (req.body && (Array.isArray(req.body) || Object.keys(req.body).length)) throw new HttpError(400, 'INVALID_FIELD', 'Requisição inválida.');
        return api.removeChecklistItem({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), itemId: uuid(req.params.itemId, 'Item') });
    }));

    // F1-C: leitura leve das vagas para a atualização periódica da inscrição (10 a 20 s por aluno). Limite por conta,
    // além do geral: uma aba com defeito não martela o banco; 20/min cobre a consulta periódica e o "Atualizar".
    const vacanciesLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas consultas de vagas. Aguarde um pouco.', code: 'RATE_LIMITED' } });
    router.get('/:campaignId/vagas', vacanciesLimiter, action((req, api, auth) => api.getVacancies({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
    // F2-H (089): abertura ao vivo, só coordenação (o banco nega quem não gerencia a campanha). A tela consulta a cada
    // 5 a 10 s; 20/min por conta cobre a consulta e o "Atualizar" e impede uma aba com defeito de martelar o banco.
    const openingLimiter = rateLimit({ windowMs: 60_000, limit: openingPerMinute, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas consultas da abertura. Aguarde um pouco.', code: 'RATE_LIMITED' } });
    router.get('/:campaignId/abertura', openingLimiter, action((req, api, auth) => api.getOpeningLive({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
    router.get('/:campaignId', action((req, api, auth) => api.get({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
    router.post('/:campaignId/enroll', action((req, api, auth) => api.enroll({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateEnrollment(req.body) }), 201));
    router.get('/:campaignId/administration', action((req, api, auth) => api.getAdministration({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
    // F4-P (111): vagas garantidas e data da inscrição antecipada. Só a coordenação (campanhas.gerenciar, conferido no banco).
    router.get('/:campaignId/vagas-garantidas', action((req, api, auth) => api.listGuaranteedSeats({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
    router.post('/:campaignId/vagas-garantidas', action((req, api, auth) => api.setGuaranteedSeat({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateGuaranteedSeat(req.body) })));
    router.post('/:campaignId/inscricao-antecipada', action((req, api, auth) => api.setEarlyEnrollment({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateEarlyEnrollment(req.body) })));
    router.post('/:campaignId/configure', action((req, api, auth) => api.configure({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateConfiguration(req.body) })));
    router.post('/:campaignId/eligibility', action((req, api, auth) => api.defineEligibility({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateEligibility(req.body) }), 201));
    router.post('/:campaignId/offers', action((req, api, auth) => api.saveOffer({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateOffer(req.body) }), 201));
    router.post('/:campaignId/cancel', action((req, api, auth) => api.cancel({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateCancellation(req.body) })));
    router.post('/:campaignId/reenroll', action((req, api, auth) => api.reenroll({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateReenrollment(req.body) })));
    router.get('/:campaignId/archives', action((req, api, auth) => api.listArchives({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
    router.get('/projects/:projectId/archived', action((req, api, auth) => api.getArchivedProject({ ...auth, projectId: uuid(req.params.projectId, 'Projeto') })));
    router.post('/:campaignId/reassign', action((req, api, auth) => api.reassign({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateReassignment(req.body) })));

    return router;
}

module.exports = { campaignsRouter };
