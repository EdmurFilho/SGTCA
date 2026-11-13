'use strict';
// 066: contas (secretaria), troca de senha (todos) e concessão/revogação de funções (gestor de permissões).
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const TYPES = ['aluno', 'professor', 'avaliador', 'admin'];
const SCOPES = ['global', 'ciclo', 'turma', 'campanha'];

function invalid(message = 'Os dados enviados são inválidos.') { return new HttpError(400, 'ACCOUNTS_INPUT_INVALID', message); }
function plainObject(body, keys) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
    if (Object.keys(body).some(key => !keys.includes(key))) throw invalid();
    return body;
}
function text(value, min, max, label) {
    if (typeof value !== 'string') throw invalid(`${label} é obrigatório.`);
    const trimmed = value.trim();
    if (Array.from(trimmed).length < min || Array.from(trimmed).length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) {
        throw invalid(`${label} deve ter de ${min} a ${max} caracteres.`);
    }
    return trimmed;
}
function uuid(value, label = 'Identificador') {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw invalid(`${label} inválido.`);
    return value.toLowerCase();
}
function accountInput(body) {
    const input = plainObject(body, ['nome', 'email', 'tipo']);
    const tipo = input.tipo;
    if (!TYPES.includes(tipo)) throw invalid('Tipo de conta inválido.');
    return { nome: text(input.nome, 2, 200, 'O nome'), email: text(input.email, 6, 254, 'O e-mail').toLowerCase(), tipo };
}

function accountsRouter({ accountsService, authenticate, passwordLimiter, passwordIpLimiter }) {
    const router = express.Router();
    const tooMany = { error: 'Muitas tentativas de troca de senha. Aguarde alguns minutos.', code: 'RATE_LIMITED' };
    // Por conta (depois da autenticação): 10 tentativas/15 min. Por IP (antes): folgado, para a escola atrás de um
    // único NAT conseguir fazer o primeiro acesso de uma turma inteira.
    const limiter = passwordLimiter || rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`, message: tooMany });
    const ipLimiter = passwordIpLimiter || rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false, message: tooMany });
    function actor(req) { return { userId: req.auth.userId, requestId: req.requestId, email: req.auth.email }; }
    function action(handler, status = 200, ...afterAuth) {
        return [authenticate, ...afterAuth, async (req, res, next) => {
            try {
                if (!accountsService) throw new HttpError(503, 'ACCOUNTS_UNAVAILABLE', 'A gestão de contas está temporariamente indisponível.');
                const data = await handler(req, actor(req));
                res.status(status).set('Cache-Control', 'no-store').json({ data });
            } catch (error) { next(error); }
        }];
    }

    // Conta própria
    router.get('/account/state', ...action((req, who) => accountsService.state(who)));
    router.post('/account/password', ipLimiter, ...action((req, who) => {
        const body = plainObject(req.body, ['senhaAtual', 'novaSenha']);
        return accountsService.changePassword(who, { senhaAtual: body.senhaAtual, novaSenha: body.novaSenha });
    }, 200, limiter));

    // Secretaria
    router.get('/accounts', ...action((req, who) => {
        const query = plainObject({ ...req.query }, ['search', 'limit', 'cursor']);
        const search = query.search === undefined ? '' : String(query.search);
        if (Array.from(search).length > 120 || /[\u0000-\u001f\u007f]/.test(search)) throw invalid('Busca inválida.');
        const limit = query.limit === undefined ? 20 : Number(query.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw invalid('Limite inválido.');
        const cursor = query.cursor === undefined ? null : uuid(String(query.cursor), 'Cursor');
        return accountsService.list(who, { search, limit, cursor });
    }));
    router.post('/accounts', ...action((req, who) => accountsService.create(who, accountInput(req.body)), 201));
    router.post('/accounts/import', ...action((req, who) => {
        const body = plainObject(req.body, ['linhas']);
        if (!Array.isArray(body.linhas) || body.linhas.length < 1 || body.linhas.length > 50) throw invalid('Envie de 1 a 50 linhas por vez.');
        const linhas = body.linhas.map((linha, index) => {
            try { return accountInput(linha); } catch (error) { throw invalid(`Linha ${index + 1}: ${error.message}`); }
        });
        const emails = new Set(linhas.map(item => item.email));
        if (emails.size !== linhas.length) throw invalid('Há e-mails repetidos no arquivo.');
        return accountsService.importRows(who, linhas);
    }));
    router.patch('/accounts/:accountId', ...action((req, who) => {
        const body = plainObject(req.body, ['nome', 'email']);
        return accountsService.update(who, uuid(req.params.accountId, 'Conta'),
            { nome: text(body.nome, 2, 200, 'O nome'), email: text(body.email, 6, 254, 'O e-mail') });
    }));
    for (const [path, ativo] of [['deactivate', false], ['reactivate', true]]) {
        router.post(`/accounts/:accountId/${path}`, ...action((req, who) => {
            const body = plainObject(req.body, ['motivo']);
            return accountsService.setActive(who, uuid(req.params.accountId, 'Conta'), ativo, text(body.motivo, 8, 500, 'A justificativa'));
        }));
    }
    router.post('/accounts/:accountId/reset-access', ...action((req, who) => {
        plainObject(req.body || {}, []);
        return accountsService.resetAccess(who, uuid(req.params.accountId, 'Conta'));
    }));
    // 070: redefinir a verificação em duas etapas (perda do celular).
    router.post('/accounts/:accountId/reset-mfa', ...action((req, who) => {
        plainObject(req.body || {}, []);
        return accountsService.resetMfa(who, uuid(req.params.accountId, 'Conta'));
    }));

    // Gestor de permissões
    router.get('/access-admin/grant-model', ...action((req, who) => {
        if (Object.keys(req.query).length) throw invalid();
        return accountsService.grantModel(who);
    }));
    router.post('/access-admin/people/:personId/grants', ...action((req, who) => {
        const body = plainObject(req.body, ['funcao', 'escopoTipo', 'escopoId', 'terminaEm', 'motivo']);
        if (typeof body.funcao !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(body.funcao)) throw invalid('Função inválida.');
        if (!SCOPES.includes(body.escopoTipo)) throw invalid('Escopo inválido.');
        const escopoId = body.escopoTipo === 'global' ? null : uuid(body.escopoId, 'Escopo');
        if (body.escopoTipo === 'global' && body.escopoId != null) throw invalid('Escopo global não tem item.');
        let terminaEm = null;
        if (body.terminaEm != null) {
            if (typeof body.terminaEm !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(body.terminaEm)
                || !Number.isFinite(Date.parse(body.terminaEm)) || Date.parse(body.terminaEm) <= Date.now()) throw invalid('Data de término inválida.');
            terminaEm = new Date(body.terminaEm).toISOString();
        }
        return accountsService.grant(who, uuid(req.params.personId, 'Pessoa'),
            { funcao: body.funcao, escopoTipo: body.escopoTipo, escopoId, terminaEm, motivo: text(body.motivo, 8, 1000, 'A justificativa') });
    }, 201));
    router.post('/access-admin/grants/:grantId/revoke', ...action((req, who) => {
        const body = plainObject(req.body, ['motivo']);
        return accountsService.revoke(who, uuid(req.params.grantId, 'Concessão'), text(body.motivo, 8, 1000, 'A justificativa'));
    }));

    return router;
}

module.exports = { accountsRouter };
