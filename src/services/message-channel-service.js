'use strict';
const { HttpError } = require('../errors');
const { UUID_PATTERN, validateMessage } = require('../validation');
const { createMessageHistoryService } = require('./message-history-service');
const uuid = value => typeof value === 'string' && UUID_PATTERN.test(value);
const unavailable = () => new HttpError(503, 'MESSAGE_CHANNEL_UNAVAILABLE', 'O canal seguro de mensagens está temporariamente indisponível.');
function projectId(value, optional = false) {
    if (optional && (value === undefined || value === null)) return null;
    if (!uuid(value)) throw new HttpError(400, 'INVALID_PROJECT_ID', 'Selecione um projeto válido.');
    return value.toLowerCase();
}
const PROJECT_STATES = ['inscrito', 'em_producao', 'enviado_banca', 'aprovado', 'ajustes_requeridos'];
// Data de verdade (o PostgreSQL recusa 2026-02-30 e o ano 0000, que Date.parse aceita): ida e volta do dia e faixa de hora.
function realDate(value) {
    const [, y, mo, d, h, mi, sec] = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(value) || [];
    if (!y || Number(y) < 1 || Number(h) > 23 || Number(mi) > 59 || Number(sec) > 59) return false;
    const day = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
    return day.getUTCFullYear() === Number(y) && day.getUTCMonth() === Number(mo) - 1 && day.getUTCDate() === Number(d);
}
const cursorTime = value => typeof value === 'string' && value.length <= 40 && (value === '-infinity' || (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/.test(value) && Number.isFinite(Date.parse(value)) && realDate(value)));
const shortText = (value, max) => value === null || (typeof value === 'string' && value.length <= max);
// Cursor da lista de conversas: hora da última mensagem (texto do banco, sem perder microssegundos) e id do projeto.
function encodeChannelCursor({ em, id }) { return Buffer.from(`${em}|${id}`, 'utf8').toString('base64url'); }
function decodeChannelCursor(value) {
    const invalid = () => new HttpError(400, 'INVALID_CHANNEL_PAGE', 'A página de conversas é inválida. Atualize a lista.');
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(value)) throw invalid();
    const [em, id, extra] = Buffer.from(value, 'base64url').toString('utf8').split('|');
    if (extra !== undefined || !cursorTime(em) || !uuid(id)) throw invalid();
    return { em, id: id.toLowerCase() };
}
function channelItem(item, expected) {
    const last = item?.ultima_mensagem;
    if (!uuid(item?.projeto?.id) || (expected && item.projeto.id !== expected) || !shortText(item.projeto.tema ?? null, 300) || !PROJECT_STATES.includes(item.projeto.estado)
        || !shortText(item.contraparte?.nome ?? null, 200) || !Number.isSafeInteger(item.nao_lidas) || item.nao_lidas < 0 || item.estado_canal !== 'aberto'
        || (last !== null && (typeof last?.trecho !== 'string' || last.trecho.length > 80 || typeof last.em !== 'string' || !Number.isFinite(Date.parse(last.em)) || typeof last.minha !== 'boolean'))) {
        throw unavailable();
    }
    return {
        projeto: { id: item.projeto.id, tema: item.projeto.tema ?? null, estado: item.projeto.estado },
        contraparte: { nome: item.contraparte.nome ?? null },
        ultima_mensagem: last === null ? null : { trecho: last.trecho, em: last.em, minha: last.minha },
        nao_lidas: item.nao_lidas,
        estado_canal: 'aberto',
    };
}
function createMessageChannelService({ gateway }) {
    const history = createMessageHistoryService({ gateway });
    async function run({ userId, requestId = '' }, operation) {
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try { return await gateway.withActor({ userId, requestId }, operation); } catch (error) {
            if (error instanceof HttpError) throw error;
            if (error?.code === 'P0001') {
                if (['SGTCA_ATOR_AUSENTE', 'SGTCA_ATOR_INVALIDO'].includes(error.message)) throw new HttpError(401, 'AUTH_REQUIRED', 'Entre novamente para acessar o canal.');
                if (['CANAL_NAO_AUTORIZADO', 'PROJETO_NAO_AUTORIZADO', 'PERFIL_NAO_AUTORIZADO', 'SGTCA_ATOR_NAO_AUTORIZADO', 'SGTCA_ACESSO_NEGADO'].includes(error.message)) throw new HttpError(403, 'CHANNEL_FORBIDDEN', 'Você não participa deste canal.');
                if (error.message === 'CANAL_PROJETO_AMBIGUO') throw new HttpError(409, 'PROJECT_SELECTION_REQUIRED', 'Selecione um projeto para acessar o canal.');
                if (error.message === 'CANAL_PROJETO_OBRIGATORIO') throw new HttpError(400, 'PROJECT_REQUIRED', 'Selecione um projeto para acessar o canal.');
                if (error.message === 'REQUISICAO_REUTILIZADA') throw new HttpError(409, 'REQUEST_ID_REUSED', 'O identificador desta mensagem já foi utilizado.');
                if (error.message === 'VERSAO_INVALIDA') throw new HttpError(400, 'INVALID_MESSAGE_VERSION', 'A versão informada não pertence ao projeto.');
                if (['CANAL_CONTEUDO_INVALIDO', 'CANAL_REQUISICAO_INVALIDA'].includes(error.message)) throw new HttpError(400, 'INVALID_MESSAGE', 'A mensagem informada é inválida.');
                if (['CANAL_LIMITE_INVALIDO', 'CANAL_CURSOR_INVALIDO'].includes(error.message)) throw new HttpError(400, 'INVALID_CHANNEL_PAGE', 'A página de conversas é inválida. Atualize a lista.');
            }
            throw unavailable();
        }
    }
    return {
        async model({ userId, requestId, projectId: input }) {
            const id = projectId(input, true);
            return run({ userId, requestId }, async tx => {
                const result = await tx.query('SELECT sgtca.modelo_canal_mensagens($1::uuid) AS resultado', [id]);
                const row = result.rows?.[0]?.resultado;
                if (result.rows?.length !== 1 || !uuid(row?.projeto?.id) || (id && row.projeto.id !== id)
                    || !Array.isArray(row.acoes) || row.acoes.length !== 3 || new Set(row.acoes).size !== 3
                    || ['listar_mensagens', 'confirmar_leitura', 'enviar_mensagem'].some(key => !row.acoes.includes(key))
                    || !row.retorno || !['/teacher', `/project?project=${row.projeto.id}`].includes(row.retorno.href)
                    || typeof row.retorno.rotulo !== 'string' || !row.retorno.rotulo.trim() || row.retorno.rotulo.length > 100
                    || row.limites?.pagina !== 30 || row.limites.confirmacao !== 50 || row.limites.conteudo !== 2000) throw unavailable();
                return { projeto: { id: row.projeto.id }, acoes: ['listar_mensagens', 'confirmar_leitura', 'enviar_mensagem'], retorno: { href: row.retorno.href, rotulo: row.retorno.rotulo }, limites: { pagina: 30, confirmacao: 50, conteudo: 2000 } };
            });
        },
        // UI-MENSAGENS-2 (migração 124): conversas que o ator consegue abrir, com a mesma regra do canal. Só leitura:
        // não grava recibo nem confirma leitura. DTO mínimo e conferido; o cursor é opaco para o navegador.
        async channels({ userId, requestId, limit = 30, cursor = null, projectId: input = null }) {
            const id = projectId(input, true);
            if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || (cursor !== null && id !== null)) throw new HttpError(400, 'INVALID_CHANNEL_PAGE', 'A página de conversas é inválida. Atualize a lista.');
            const boundary = cursor === null ? null : decodeChannelCursor(cursor);
            return run({ userId, requestId }, async tx => {
                const result = await tx.query('SELECT sgtca.listar_canais_mensagens($1::integer,$2::timestamptz,$3::uuid,$4::uuid) AS resultado', [limit, boundary?.em ?? null, boundary?.id ?? null, id]);
                const row = result.rows?.[0]?.resultado;
                if (result.rows?.length !== 1 || !row || !Array.isArray(row.canais) || row.canais.length > (id ? 1 : limit)) throw unavailable();
                const canais = row.canais.map(item => channelItem(item, id));
                if (new Set(canais.map(item => item.projeto.id)).size !== canais.length) throw unavailable();
                const next = row.proximo_cursor;
                if (next !== null && next !== undefined && (id || canais.length !== limit || !cursorTime(next.em) || next.id !== canais.at(-1).projeto.id)) throw unavailable();
                return { canais, proximo_cursor: next ? encodeChannelCursor(next) : null };
            });
        },
        async list(input) {
            const id = projectId(input.projectId);
            return { projeto: { id }, ...await history.list({ ...input, projectId: id }) };
        },
        async mark(input) { return history.mark({ ...input, projectId: projectId(input.projectId) }); },
        async send({ userId, requestId, projectId: input, versionId = null, clientRequestId, content }) {
            const id = projectId(input);
            const validated = validateMessage({ client_request_id: clientRequestId, id_versao: versionId, conteudo: content });
            return run({ userId, requestId }, async tx => {
                const result = await tx.query('SELECT sgtca.enviar_mensagem_canal($1::uuid,$2::uuid,$3::uuid,$4::text) AS resultado', [id, validated.versionId, validated.clientRequestId, validated.content]);
                const row = result.rows?.[0]?.resultado;
                if (result.rows?.length !== 1 || !uuid(row?.id) || row.id_projeto !== id || row.enviado_por !== userId
                    || row.id_versao !== validated.versionId || row.conteudo !== validated.content || typeof row.criado_em !== 'string' || !Number.isFinite(Date.parse(row.criado_em))
                    || typeof row.ordem_canal !== 'string' || !/^[1-9][0-9]{0,18}$/.test(row.ordem_canal) || BigInt(row.ordem_canal) > 9223372036854775807n
                    || row.autor?.id !== userId || typeof row.autor.nome !== 'string' || !['admin', 'aluno', 'professor', 'avaliador'].includes(row.autor.funcao)) throw unavailable();
                return { id: row.id, id_projeto: id, id_versao: row.id_versao, enviado_por: row.enviado_por, conteudo: row.conteudo, criado_em: row.criado_em, ordem_canal: row.ordem_canal, autor: { id: row.autor.id, nome: row.autor.nome, funcao: row.autor.funcao } };
            });
        },
    };
}
module.exports = { createMessageChannelService };
