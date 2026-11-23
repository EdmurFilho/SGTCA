'use strict';
// F2-A (082): rotas de leitura do seletor (.picker). Toda rota exige sessão; a permissão é conferida no banco com a
// mesma regra da ação de destino. Filtros estritos aqui (chaves conhecidas, UUID, tamanho do texto) e de novo no banco.
// Limite por conta (a escola pode estar atrás de um único endereço), configurável: PICKER_SEARCH_PER_MINUTE.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { normalize } = require('../services/picker-search-service');

const DEFAULT_PER_MINUTE = 120;

function invalid(message = 'A busca está incompleta. Atualize a página.') { return new HttpError(400, 'SEARCH_INPUT_INVALID', message); }

// Lê só as chaves esperadas; repetidas, desconhecidas ou longas demais são recusadas antes do banco.
function read(query, keys) {
    if (Object.keys(query).some(key => !keys.includes(key))) throw invalid();
    const out = {};
    for (const key of keys) {
        const value = query[key];
        if (value !== undefined && (typeof value !== 'string' || value.length > 200)) throw invalid();
        out[key] = value;
    }
    return out;
}
function uuid(value) {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw invalid();
    return value.toLowerCase();
}
function text(value, minimum) {
    const q = value === undefined ? '' : value;
    const length = normalize(q).length;
    if (length < minimum || length > 80) throw new HttpError(400, 'SEARCH_TEXT_INVALID', 'Digite pelo menos 2 letras do nome (até 80).');
    return q;
}

function pickerSearchRouter({ pickerSearchService, authenticate, perMinute = DEFAULT_PER_MINUTE }) {
    const router = express.Router();
    const limiter = rateLimit({ windowMs: 60_000, limit: perMinute, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `busca:${req.auth.userId}`,
        message: { error: 'Muitas buscas em pouco tempo. Aguarde um instante e tente de novo.', code: 'RATE_LIMITED' } });
    router.use(authenticate, limiter, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    const who = req => ({ userId: req.auth.userId, requestId: req.requestId });
    const service = () => { if (!pickerSearchService) throw new HttpError(503, 'SEARCH_UNAVAILABLE', 'A busca está indisponível agora. Tente de novo em instantes.'); return pickerSearchService; };
    const route = (path, handler) => router.get(path, async (req, res, next) => {
        try { res.json({ data: await handler(req, service(), who(req)) }); } catch (error) { next(error); }
    });

    // Professor para a oferta de orientação da campanha.
    route('/professores', (req, api, actor) => { const v = read(req.query, ['campanha', 'q']); return api.professors(actor, { campaignId: uuid(v.campanha), q: text(v.q, 2) }); });
    // Aluno para o vínculo com uma turma do ciclo.
    route('/alunos', (req, api, actor) => { const v = read(req.query, ['ciclo', 'q']); return api.students(actor, { cycleId: uuid(v.ciclo), q: text(v.q, 2) }); });
    // Projeto (pelo nome do aluno) para a exceção individual de início da produção.
    route('/projetos-excecao', (req, api, actor) => { const v = read(req.query, ['campanha', 'q']); return api.exceptionProjects(actor, { campaignId: uuid(v.campanha), q: text(v.q, 2) }); });
    // Ciclo para a criação de campanha (poucos: aceita texto vazio).
    route('/ciclos', (req, api, actor) => { const v = read(req.query, ['q']); return api.cycles(actor, { q: text(v.q, 0) }); });
    // Unidade, etapa ou turma do catálogo do ciclo (o que a tela já lê): aceita texto vazio.
    route('/catalogo/:tipo', (req, api, actor) => {
        if (!['unidades', 'etapas', 'turmas'].includes(req.params.tipo)) throw new HttpError(404, 'ROUTE_NOT_FOUND', 'Busca não encontrada.');
        const v = read(req.query, ['ciclo', 'q']);
        return api.catalog(actor, { cycleId: uuid(v.ciclo), kind: req.params.tipo, q: text(v.q, 0) });
    });
    // Registro (conta, projeto ou campanha) para o filtro da auditoria.
    route('/registros-auditoria', (req, api, actor) => { const v = read(req.query, ['q']); return api.auditRecords(actor, { q: text(v.q, 2) }); });
    // Aluno (projeto) da campanha para a ata da banca em Relatórios (F4-C, 103): pelo nome do aluno ou pelo tema.
    route('/atas-banca', (req, api, actor) => { const v = read(req.query, ['campanha', 'q']); return api.boardMinutesProjects(actor, { campaignId: uuid(v.campanha), q: text(v.q, 2) }); });
    // Aluno da campanha para marcar a vaga garantida (F4-P, 111): só elegíveis ainda sem a marca.
    // F4-R4 (revisão F4-R3, I-2): POST, com a campanha e o texto no corpo e nada no endereço, como a paleta (F4-A). O
    // registro de acesso do proxy guarda o endereço inteiro, e aqui um nome ficaria ligado à finalidade "vaga garantida".
    // Mesmo limite por conta das outras buscas do seletor (router.use acima). Não existe GET nesta rota.
    router.post('/alunos-vaga-garantida', async (req, res, next) => {
        try {
            const body = req.body;
            if (Object.keys(req.query).length || !body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
            const v = read(body, ['campanha', 'q']);
            res.json({ data: await service().guaranteedSeatStudents(who(req), { campaignId: uuid(v.campanha), q: text(v.q, 2) }) });
        } catch (error) { next(error); }
    });
    // Membro da banca (especialista ou terceiro) para a composição de um projeto.
    route('/candidatos-banca', (req, api, actor) => { const v = read(req.query, ['projeto', 'q']); return api.boardCandidates(actor, { projectId: uuid(v.projeto), q: text(v.q, 2) }); });
    return router;
}

module.exports = { pickerSearchRouter, DEFAULT_PER_MINUTE };
