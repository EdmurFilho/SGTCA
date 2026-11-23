'use strict';
// F2-B (085): assistente de nova campanha. Toda rota exige sessão; a permissão é conferida no banco (campanhas.gerenciar).
// Aqui só a forma do pedido: chaves conhecidas, tipos e tamanhos. O banco confere de novo.
const express = require('express');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const PARTS = Object.freeze(['turmas', 'orientadores', 'prazos', 'inscricoes']);
// F4-P (111): inscricao_antecipada_em = abertura da janela antecipada (só para alunos com vaga garantida).
const SAVE_KEYS = Object.freeze(['nome', 'descricao', 'passo', 'turmas', 'orientadores', 'abre_em', 'encerra_em', 'inscricao_antecipada_em']);

function invalid(message = 'Os dados enviados estão incompletos. Atualize a página e tente de novo.') {
    return new HttpError(400, 'WIZARD_INPUT_INVALID', message);
}
function object(body, allowed) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k))) throw invalid();
    return body;
}
function uuid(value) {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw invalid();
    return value.toLowerCase();
}
function text(value, max, { optional = false } = {}) {
    if (optional && (value === undefined || value === null)) return null;
    if (typeof value !== 'string' || value.length > max) throw invalid();
    return value;
}
function instant(value) {
    if (value === null) return null;
    if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value))) throw invalid('Data inválida. Escolha a data e a hora de novo.');
    return new Date(value).toISOString();
}

function validateCreate(body) {
    const b = object(body, ['nome', 'codigo', 'ano', 'descricao', 'origem']);
    if (!Number.isSafeInteger(b.ano) || b.ano < 2000 || b.ano > 2100) throw invalid('Informe o ano letivo com 4 dígitos.');
    return { nome: text(b.nome, 160), codigo: text(b.codigo, 40), ano: b.ano, descricao: text(b.descricao, 500, { optional: true }),
        origem: b.origem === undefined || b.origem === null ? null : uuid(b.origem) };
}

// F4-V (110): vagas por etapa educacional, {<id_etapa>: n} (1 a 100 cada, pelo menos uma etapa). Um número só é a forma
// antiga (085): n vagas em cada etapa das turmas escolhidas; continua aceito para uma tela aberta antes da atualização.
const MAX_STAGES = 20;
function seats(value) {
    const bad = () => new HttpError(400, 'ASSISTENTE_VAGAS_INVALIDAS', 'As vagas de cada orientador em cada etapa vão de 1 a 100.');
    const one = n => { if (!Number.isSafeInteger(n) || n < 1 || n > 100) throw bad(); return n; };
    if (typeof value === 'number') return one(value);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
    const entries = Object.entries(value);
    if (!entries.length) throw new HttpError(400, 'ASSISTENTE_ORIENTADOR_SEM_VAGAS', 'Informe as vagas do orientador em pelo menos uma etapa, ou tire-o da lista.');
    if (entries.length > MAX_STAGES) throw invalid();
    const out = {};
    for (const [stage, n] of entries) {
        const key = uuid(stage);
        if (key in out || typeof n !== 'number') throw invalid();
        out[key] = one(n);
    }
    return out;
}

function validateSave(body) {
    const b = object(body, SAVE_KEYS);
    if (!Object.keys(b).length) throw invalid();
    const out = {};
    if ('nome' in b) out.nome = text(b.nome, 160);
    if ('descricao' in b) out.descricao = text(b.descricao, 500, { optional: true });
    if ('passo' in b) { if (!Number.isSafeInteger(b.passo) || b.passo < 1 || b.passo > 5) throw invalid(); out.passo = b.passo; }
    if ('turmas' in b) {
        if (!Array.isArray(b.turmas) || b.turmas.length > 100) throw invalid();
        out.turmas = b.turmas.map(uuid);
    }
    if ('orientadores' in b) {
        if (!Array.isArray(b.orientadores) || b.orientadores.length > 200) throw invalid();
        out.orientadores = b.orientadores.map(o => {
            const v = object(o, ['id_professor', 'vagas', 'area']);
            return { id_professor: uuid(v.id_professor), vagas: seats(v.vagas), area: text(v.area, 500, { optional: true }) };
        });
    }
    if ('abre_em' in b) out.abre_em = instant(b.abre_em);
    if ('encerra_em' in b) out.encerra_em = instant(b.encerra_em);
    if ('inscricao_antecipada_em' in b) out.inscricao_antecipada_em = instant(b.inscricao_antecipada_em);
    return out;
}

function validateClass(body) {
    const b = object(body, ['etapa', 'codigo', 'nome']);
    return { etapa: uuid(b.etapa), codigo: text(b.codigo, 40), nome: text(b.nome, 120) };
}

function validateCopy(body) {
    const b = object(body, ['partes']);
    if (!Array.isArray(b.partes) || !b.partes.length || b.partes.length > PARTS.length
        || b.partes.some(p => !PARTS.includes(p)) || new Set(b.partes).size !== b.partes.length) throw invalid();
    return b.partes;
}

function campaignWizardRouter({ campaignWizardService, authenticate }) {
    const router = express.Router();
    router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    const who = req => ({ userId: req.auth.userId, requestId: req.requestId });
    const service = () => {
        if (!campaignWizardService) throw new HttpError(503, 'CAMPAIGNS_NOT_CONFIGURED', 'As campanhas ainda não estão configuradas.');
        return campaignWizardService;
    };
    const route = (method, path, handler, status = 200) => router[method](path, async (req, res, next) => {
        try { res.status(status).json({ data: await handler(req, service(), who(req)) }); } catch (error) { next(error); }
    });
    const id = req => uuid(req.params.id);

    route('get', '/', (req, api, actor) => api.home(actor));
    route('post', '/', (req, api, actor) => api.create(actor, validateCreate(req.body)), 201);
    route('get', '/:id', (req, api, actor) => api.get(actor, id(req)));
    route('put', '/:id', (req, api, actor) => api.save(actor, id(req), validateSave(req.body)));
    route('post', '/:id/turmas', (req, api, actor) => api.createClass(actor, id(req), validateClass(req.body)), 201);
    route('post', '/:id/copiar', (req, api, actor) => api.copy(actor, id(req), validateCopy(req.body)));
    route('post', '/:id/abrir', (req, api, actor) => {
        if (req.body && (typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length)) throw invalid();
        return api.open(actor, id(req));
    });
    return router;
}

module.exports = { campaignWizardRouter, validateCreate, validateSave, validateCopy, validateClass };
