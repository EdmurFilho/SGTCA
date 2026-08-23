'use strict';

const express = require('express');

function sessionRouter({ service, authenticate }) {
    const router = express.Router();

    router.get('/me', authenticate, async (req, res, next) => {
        try {
            const profile = await service.getMyProfile({ userId: req.auth.userId });
            res.set('Cache-Control', 'no-store').json({ data: { perfil: profile } });
        } catch (error) {
            next(error);
        }
    });

    return router;
}

module.exports = { sessionRouter };
