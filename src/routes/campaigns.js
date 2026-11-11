'use strict';

const express = require('express');
const { HttpError } = require('../errors');
const {
    uuid, validateEnrollment, validateConfiguration, validateEligibility, validateOffer,
    validateCancellation, validateReassignment, validateReenrollment, validateCatalog, validateProductionStart, validateProductionException,
} = require('../campaigns-validation');

function campaignsRouter({ campaignsService, authenticate }) {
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

    router.get('/:campaignId', action((req, api, auth) => api.get({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
    router.post('/:campaignId/enroll', action((req, api, auth) => api.enroll({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha'), ...validateEnrollment(req.body) }), 201));
    router.get('/:campaignId/administration', action((req, api, auth) => api.getAdministration({ ...auth, campaignId: uuid(req.params.campaignId, 'Campanha') })));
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
