'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { validateCommentBody, commentPage } = require('../services/review-comments-service');
function reviewCommentsRouter({service,authenticate}) {
    const router = express.Router();
    // F1-R2: por conta (já vinha depois de authenticate).
    const limiter = rateLimit({windowMs:60000,limit:30,standardHeaders:'draft-7',legacyHeaders:false,keyGenerator:req=>`conta:${req.auth.userId}`,message:{error:'Aguarde antes de enviar mais comentários.',code:'RATE_LIMITED'}});
    const base = '/projects/:projectId/versions/:versionId';
    const handle = kind => async (req,res,next) => { try {
        const method = {list:'listVersionComments',get:'getVersionComment',save:'saveVersionComment'}[kind];
        const ids = [req.params.projectId,req.params.versionId,...(kind === 'get' ? [req.params.commentId] : [])];
        if (!ids.every(v => typeof v === 'string' && UUID_PATTERN.test(v))) throw new HttpError(400,'INVALID_FIELD','Identificadores inválidos.');
        if (kind === 'save') {
            if (Object.keys(req.query).length) throw new HttpError(400,'INVALID_QUERY','Consulta inválida.');
            validateCommentBody(req.body);
        } else commentPage(req.query,kind === 'list');
        if (typeof service[method] !== 'function') throw new HttpError(503,'COMMENTS_UNAVAILABLE','Comentários indisponíveis.');
        const data = await service[method]({userId:req.auth.userId,requestId:req.requestId,projectId:req.params.projectId.toLowerCase(),versionId:req.params.versionId.toLowerCase(),
            ...(kind === 'save' ? {body:req.body} : {query:req.query}),...(kind === 'get' ? {commentId:req.params.commentId.toLowerCase()} : {})});
        res.set('Cache-Control','no-store').json({data});
    } catch (e) {next(e);} };
    router.get(base,authenticate,handle('list'));
    router.get(`${base}/:commentId`,authenticate,handle('get'));
    router.post(base,authenticate,limiter,handle('save'));
    return router;
}
module.exports = {reviewCommentsRouter};
