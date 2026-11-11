'use strict';

const express = require('express');
const { HttpError } = require('../errors');
const { identifier, searchPage, accessPage } = require('../access-admin-validation');

function permissionsRouter({ permissionsService, authenticate }) {
    const router = express.Router();
    function admin(method, argumentsFromRequest) {
        return async (req, res, next) => {
            try {
                const args = argumentsFromRequest(req);
                if (typeof permissionsService?.[method] !== 'function') {
                    throw new HttpError(503, 'ACCESS_ADMIN_UNAVAILABLE', 'A consulta de acessos está temporariamente indisponível.');
                }
                const data = await permissionsService[method]({ ...args, userId: req.auth.userId, requestId: req.requestId });
                res.set('Cache-Control', 'no-store').json({ data });
            } catch (error) { next(error); }
        };
    }
    router.get('/access-admin/model', authenticate, admin('getAdminModel', req => {
        if (Object.keys(req.query).length) throw new HttpError(400, 'ACCESS_ADMIN_INPUT_INVALID', 'Os parâmetros da consulta são inválidos.');
        return {};
    }));
    router.get('/access-admin/people', authenticate, admin('searchPeople', req => searchPage(req.query)));
    router.get('/access-admin/people/:personId/access', authenticate, admin('getPersonAccess', req => ({
        ...accessPage(req.query), personId: identifier(req.params.personId),
    })));

    router.get('/access-context', authenticate, async (req, res, next) => {
        try {
            if (!permissionsService) {
                throw new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'O contexto de acesso ainda não está configurado.');
            }
            const context = await permissionsService.getAccessContext({
                userId: req.auth.userId,
                requestId: req.requestId,
            });
            res.set('Cache-Control', 'no-store').json({ data: context });
        } catch (error) {
            next(error);
        }
    });

    return router;
}

module.exports = { permissionsRouter };
