'use strict';
// 066: contas (secretaria), troca de senha (todos) e concessão/revogação de funções (gestor de permissões).
const crypto = require('node:crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { readSpreadsheet, checkRows, lookupKeys, applyLookup, createConfirmation, ImportFileError, formatBytes } = require('../services/accounts-import');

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
    const input = plainObject(body, ['nome', 'email', 'tipo', 'idTurma']);
    const tipo = input.tipo;
    if (!TYPES.includes(tipo)) throw invalid('Tipo de conta inválido.');
    if (tipo === 'aluno' && !input.idTurma) throw new HttpError(400, 'CONTA_TURMA_OBRIGATORIA', 'Selecione a turma do aluno.');
    if (tipo !== 'aluno' && input.idTurma != null) throw invalid('Só contas de aluno ficam numa turma.');
    const idTurma = tipo === 'aluno' ? uuid(input.idTurma, 'Turma') : null;
    return { nome: text(input.nome, 2, 200, 'O nome'), email: text(input.email, 6, 254, 'O e-mail').toLowerCase(), tipo, idTurma };
}

const LIST_TYPES = ['aluno', 'professor', 'avaliador', 'admin'];
const LIST_SITUATIONS = ['ativa', 'pendente', 'desativada'];
function integer(value, fallback, min, max) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d{1,6}$/.test(value) || Number(value) < min || Number(value) > max) throw invalid('Filtros inválidos. Atualize a página.');
    return Number(value);
}
// F3-A: filtros da tela de Contas (chaves conhecidas, tipo e situação de listas fixas, página e limite inteiros).
function parseListFilters(query) {
    const keys = ['search', 'tipo', 'situacao', 'pagina', 'limite'];
    if (!query || typeof query !== 'object' || Object.keys(query).some(key => !keys.includes(key))) throw invalid('Filtros inválidos. Atualize a página.');
    for (const key of keys) if (query[key] !== undefined && typeof query[key] !== 'string') throw invalid('Filtros inválidos. Atualize a página.');
    const search = (query.search || '').trim();
    if (Array.from(search).length > 120 || /[\u0000-\u001f\u007f]/.test(search)) throw invalid('Busca inválida.');
    const tipo = query.tipo || null, situacao = query.situacao || null;
    if (tipo !== null && !LIST_TYPES.includes(tipo)) throw invalid('Tipo de conta inválido.');
    if (situacao !== null && !LIST_SITUATIONS.includes(situacao)) throw invalid('Situação inválida.');
    return { search, tipo, situacao, pagina: integer(query.pagina, 1, 1, 100000), limite: integer(query.limite, 20, 1, 50) };
}

// F3-B: caminhos da importação. O corpo leva o arquivo em base64 e tem limite próprio (calculado de
// ACCOUNTS_IMPORT_MAX_KB), por isso o app não aplica a eles o leitor JSON geral de 32 KB.
const IMPORT_PATHS = ['/accounts/import/check', '/accounts/import'];
const importBodyLimit = maxBytes => Math.ceil(maxBytes / 3) * 4 + 8192;
function importFile(body) {
    const arquivo = body.arquivo;
    if (!arquivo || typeof arquivo !== 'object' || Array.isArray(arquivo) || Object.keys(arquivo).some(key => !['nome', 'conteudo'].includes(key))) throw invalid('Envie o arquivo da planilha.');
    const nome = typeof arquivo.nome === 'string' ? arquivo.nome.slice(0, 255) : '';
    if (typeof arquivo.conteudo !== 'string' || !arquivo.conteudo || !/^[A-Za-z0-9+/]*={0,2}$/.test(arquivo.conteudo) || arquivo.conteudo.length % 4 !== 0) throw invalid('Não consegui receber o arquivo. Selecione a planilha de novo.');
    return { nome, buffer: Buffer.from(arquivo.conteudo, 'base64') };
}

// listPerMinute: consultas da tela (lista e detalhe) por conta, por minuto. bulkMax: contas por ação em massa (a tela
// repete a ação de uma conta, uma a uma, até esse número). Os dois vêm da configuração (ACCOUNTS_LIST_PER_MINUTE, ACCOUNTS_BULK_MAX).
// F3-B: importação por planilha (ACCOUNTS_IMPORT_MAX_ROWS, ACCOUNTS_IMPORT_MAX_KB, ACCOUNTS_IMPORT_BATCH): conferir
// (ensaio, sem gravar) e importar (só o arquivo conferido, sem mudanças, em partes de até importBatch linhas).
function accountsRouter({ accountsService, authenticate, logger = null, passwordLimiter, passwordIpLimiter, listPerMinute = 120, bulkMax = 50,
    importMaxRows = 500, importMaxBytes = 1024 * 1024, importBatch = 25, confirmation = createConfirmation() }) {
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
    const listLimiter = rateLimit({ windowMs: 60_000, limit: listPerMinute, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `contas-lista:${req.auth.userId}`, message: { error: 'Muitas consultas em pouco tempo. Aguarde um instante e tente de novo.', code: 'RATE_LIMITED' } });
    router.get('/accounts/list', ...action(async (req, who) => ({ ...await accountsService.listPage(who, parseListFilters(req.query)), limiteLote: bulkMax,
        limiteImportacao: { linhas: importMaxRows, kb: Math.floor(importMaxBytes / 1024) } }), 200, listLimiter));
    router.get('/accounts/:accountId/detail', ...action((req, who) => {
        if (Object.keys(req.query).length) throw invalid();
        return accountsService.detail(who, uuid(req.params.accountId, 'Conta'));
    }, 200, listLimiter));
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
    router.get('/accounts/turmas', ...action((req, who) => {
        plainObject({ ...req.query }, []);
        return accountsService.listEnrollmentClasses(who);
    }, 200, listLimiter));
    // F3-B: importação por planilha. Conferir lê o arquivo, confere cada linha (forma, repetidos, e-mail já cadastrado,
    // tipo, turma) e não grava nada; devolve o resultado de cada linha e um código de confirmação amarrado a quem
    // conferiu e ao hash do arquivo. Importar exige esse código e o MESMO arquivo, confere tudo de novo (o banco pode ter
    // mudado) e cria só as linhas pedidas que continuam válidas, no máximo importBatch por pedido (cada pedido termina
    // bem antes do tempo limite do proxy); cada parte fica na auditoria. Senhas temporárias só na resposta, nunca em log.
    const readImportBody = express.json({ limit: importBodyLimit(importMaxBytes), strict: true });
    const parseImportBody = (req, res, next) => readImportBody(req, res, error => next(error?.type === 'entity.too.large'
        ? new HttpError(413, 'ACCOUNTS_IMPORT_TOO_LARGE', `O arquivo é grande demais (máximo de ${formatBytes(importMaxBytes)}). Divida em arquivos menores.`) : error));
    // F3-R2 (B-1): a permissão vem ANTES de ler o arquivo. Quem não pode importar recebe 403 sem que a planilha seja
    // aberta (o leitor roda no laço de eventos; ver accounts-import.js).
    async function autorizar(who) {
        if (typeof accountsService.authorizeImport !== 'function') throw new HttpError(503, 'ACCOUNTS_UNAVAILABLE', 'A gestão de contas está temporariamente indisponível.');
        await accountsService.authorizeImport(who);
    }
    async function conferir(who, arquivo) {
        let sheet;
        try { sheet = readSpreadsheet(arquivo.buffer, arquivo.nome, { maxRows: importMaxRows, maxBytes: importMaxBytes }); }
        catch (error) { if (error instanceof ImportFileError) throw invalid(error.message); throw error; }
        const rows = checkRows(sheet.linhas);
        const lookup = await accountsService.checkImport(who, lookupKeys(rows)); // autoriza (403) antes de qualquer resposta por linha
        return { sheet, linhas: applyLookup(rows, lookup) };
    }
    const publicRow = row => ({ linha: row.linha, nome: row.nome, email: row.email, tipo: row.tipo, turma: row.turma || null, turmaRotulo: row.turmaRotulo, ok: row.ok, erros: row.erros });
    router.post('/accounts/import/check', ...action(async (req, who) => {
        const body = plainObject(req.body, ['arquivo']);
        await autorizar(who);
        const { sheet, linhas } = await conferir(who, importFile(body));
        const validas = linhas.filter(row => row.ok).length;
        return { formato: sheet.formato, hash: sheet.hash, temTurma: sheet.temTurma, total: linhas.length, validas, comErro: linhas.length - validas,
            limitePorPedido: importBatch, confirmacao: validas ? confirmation.issue(who.userId, sheet.hash) : null, linhas: linhas.map(publicRow) };
    }, 200, listLimiter, parseImportBody));
    router.post('/accounts/import', ...action(async (req, who) => {
        const body = plainObject(req.body, ['arquivo', 'confirmacao', 'linhas']);
        await autorizar(who);
        const arquivo = importFile(body);
        if (!Array.isArray(body.linhas) || body.linhas.length < 1 || body.linhas.length > importBatch
            || body.linhas.some(n => !Number.isSafeInteger(n) || n < 1) || new Set(body.linhas).size !== body.linhas.length) {
            throw invalid(`Envie de 1 a ${importBatch} linhas por pedido.`);
        }
        const hash = crypto.createHash('sha256').update(arquivo.buffer).digest('hex');
        const verdict = confirmation.verify(body.confirmacao, who.userId, hash);
        if (verdict === 'expirado') throw new HttpError(409, 'ACCOUNTS_IMPORT_EXPIRED', 'A conferência da planilha expirou. Confira de novo antes de importar.');
        if (verdict !== 'ok') throw new HttpError(409, 'ACCOUNTS_IMPORT_CHANGED', 'A planilha não é a mesma que foi conferida. Confira de novo antes de importar.');
        const { sheet, linhas } = await conferir(who, arquivo);
        const byLine = new Map(linhas.map(row => [row.linha, row]));
        if (body.linhas.some(n => !byLine.has(n))) throw invalid('Uma das linhas pedidas não existe na planilha. Confira de novo.');
        const pedidas = body.linhas.map(n => byLine.get(n));
        const validas = pedidas.filter(row => row.ok);
        const criadas = validas.length ? await accountsService.importRows(who, validas.map(row => ({ linha: row.linha, nome: row.nome, email: row.email, tipo: row.tipo, idTurma: row.idTurma })))
            : { resultados: [], criadas: 0, interrompida: false };
        const porLinha = new Map(criadas.resultados.map(item => [item.linha, item]));
        const resultados = pedidas.map(row => {
            if (!row.ok) return { linha: row.linha, ok: false, erro: row.erros.join(' '), codigo: 'LINHA_INVALIDA' };
            return porLinha.get(row.linha);
        });
        const vinculadas = resultados.filter(item => item.ok && item.turma?.ok).length;
        let auditada = true;
        try {
            await accountsService.recordImport(who, { hash: sheet.hash, formato: sheet.formato, linhas: resultados.length,
                criadas: criadas.criadas, recusadas: resultados.length - criadas.criadas, vinculadas });
        } catch (error) {
            // cada conta criada já tem o próprio evento conta.criada; as senhas não se perdem. F3-R2 (M-6): o log leva só o
            // código do erro (nada da planilha), e a tela avisa que o resumo do lote não entrou na Auditoria.
            auditada = false;
            try { logger?.warn?.(JSON.stringify({ level: 'warn', event: 'contas_importacao_auditoria_falhou', code: typeof error?.code === 'string' ? error.code.slice(0, 40) : null })); } catch { /* sem detalhes */ }
        }
        return { resultados, criadas: criadas.criadas, interrompida: criadas.interrompida, auditada };
    }, 200, listLimiter, parseImportBody));
    router.patch('/accounts/:accountId', ...action((req, who) => {
        const body = plainObject(req.body, ['nome', 'email']);
        return accountsService.update(who, uuid(req.params.accountId, 'Conta'),
            { nome: text(body.nome, 2, 200, 'O nome'), email: text(body.email, 6, 254, 'O e-mail') });
    }));
    router.get('/accounts/:accountId/turma', ...action((req, who) => {
        plainObject({ ...req.query }, []);
        return accountsService.enrollmentModel(who, uuid(req.params.accountId, 'Conta'));
    }, 200, listLimiter));
    router.patch('/accounts/:accountId/turma', ...action((req, who) => {
        const body = plainObject(req.body, ['idTurma', 'idVinculo']);
        const expected = body.idVinculo === null ? null : uuid(body.idVinculo, 'Matrícula');
        return accountsService.updateEnrollment(who, uuid(req.params.accountId, 'Conta'), uuid(body.idTurma, 'Turma'), expected);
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

module.exports = { accountsRouter, parseListFilters, IMPORT_PATHS: IMPORT_PATHS.map(path => '/api' + path), importBodyLimit };
