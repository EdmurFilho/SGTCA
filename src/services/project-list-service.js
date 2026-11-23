'use strict';
// F2-E (086): lista de projetos da coordenação, com a etapa da Trilha de cada trabalho. Somente leitura.
// Uma chamada ao banco devolve a página inteira (consulta agregada e paginada); nada é consultado por linha.
// Quem pode ver decide o banco ("campanhas.gerenciar" na campanha). A resposta é conferida aqui: só saem os campos conhecidos.
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const ETAPAS = Object.freeze(['inscricao', 'tema', 'producao', 'banca', 'resultado', 'acervo', 'concluido']);
const ESTADOS = Object.freeze(['inscrito', 'em_producao', 'enviado_banca', 'aprovado', 'ajustes_requeridos']);
const FORBIDDEN = ['SGTCA_ACESSO_NEGADO', 'SGTCA_PERMISSAO_NEGADA', 'SGTCA_ATOR_AUSENTE', 'SGTCA_ATOR_INVALIDO', 'SGTCA_ATOR_NAO_AUTORIZADO'];

function unavailable() { return new HttpError(503, 'PROJECTS_UNAVAILABLE', 'A lista de projetos está indisponível agora. Tente de novo em instantes.'); }
function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = typeof error?.message === 'string' ? error.message : '';
    const has = marker => new RegExp(`(^|[^A-Z0-9_])${marker}($|[^A-Z0-9_])`).test(text);
    if (error?.code === 'P0001' || error?.code === '42501') {
        if (has('PROJETOS_ENTRADA_INVALIDA')) return new HttpError(400, 'PROJECTS_INPUT_INVALID', 'Os filtros enviados são inválidos. Atualize a página.');
        if (FORBIDDEN.some(has)) return new HttpError(403, 'PROJECTS_FORBIDDEN', 'Sua conta não pode ver os projetos desta campanha.');
        if (has('SGTCA_CAMPANHA_NAO_ENCONTRADA')) return new HttpError(404, 'PROJECTS_CAMPAIGN_NOT_FOUND', 'A campanha não foi encontrada. Atualize a página.');
    }
    return unavailable();
}

const isUuid = value => typeof value === 'string' && UUID_PATTERN.test(value);
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : null);
function campaign(value) {
    if (!value || !isUuid(value.id) || typeof value.nome !== 'string') throw unavailable();
    return { id: value.id.toLowerCase(), codigo: text(value.codigo, 60), nome: value.nome.slice(0, 200), estado: text(value.estado, 30), id_ciclo: isUuid(value.id_ciclo) ? value.id_ciclo.toLowerCase() : null };
}
function row(value) {
    if (!value || !isUuid(value.id_projeto) || typeof value.aluno !== 'string' || !ETAPAS.includes(value.etapa) || !ESTADOS.includes(value.estado_projeto)) throw unavailable();
    const sent = value.ultimo_envio == null ? null : new Date(value.ultimo_envio);
    if (sent && !Number.isFinite(sent.getTime())) throw unavailable();
    return { id_projeto: value.id_projeto.toLowerCase(), aluno: value.aluno.slice(0, 200), orientador: text(value.orientador, 200), turma: text(value.turma, 200),
        tema: text(value.tema, 300), estado_projeto: value.estado_projeto, etapa: value.etapa,
        versoes: Number.isSafeInteger(value.versoes) && value.versoes >= 0 ? value.versoes : 0, ultimo_envio: sent ? sent.toISOString() : null };
}
function result(data) {
    if (!data || !Array.isArray(data.campanhas) || !Array.isArray(data.itens) || !Number.isSafeInteger(data.total) || !Number.isSafeInteger(data.pagina)
        || !data.contagens || typeof data.contagens !== 'object') throw unavailable();
    const agora = new Date(data.agora);
    const contagens = {};
    for (const key of ['todas', ...ETAPAS]) contagens[key] = Number.isSafeInteger(data.contagens[key]) ? data.contagens[key] : 0;
    return { campanhas: data.campanhas.map(campaign), campanha: campaign(data.campanha), pagina: data.pagina, limite: data.limite, total: data.total,
        agora: Number.isFinite(agora.getTime()) ? agora.toISOString() : null, contagens, itens: data.itens.map(row) };
}

function createProjectListService({ gateway }) {
    return Object.freeze({
        async list(actor, f) {
            if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
            let data;
            // F4-R2 (I-1): com `projeto`, a versão da 109 (8 parâmetros) filtra pelo id; sem ele, a chamada de sempre.
            const values = [f.campanha ?? null, f.q ?? '', f.etapa ?? null, f.turma ?? null, f.orientador ?? null, f.pagina, f.limite];
            const sql = f.projeto
                ? 'SELECT sgtca.listar_projetos_coordenacao($1::uuid,$2::text,$3::text,$4::uuid,$5::uuid,$6::integer,$7::integer,$8::uuid) AS r'
                : 'SELECT sgtca.listar_projetos_coordenacao($1::uuid,$2::text,$3::text,$4::uuid,$5::uuid,$6::integer,$7::integer) AS r';
            if (f.projeto) values.push(f.projeto);
            try {
                data = await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                    const r = await tx.query(sql, values);
                    if (r.rows?.length !== 1) throw new Error('resposta');
                    return r.rows[0].r;
                });
            } catch (error) { throw mapError(error); }
            return result(data);
        },
        // F2-R2 (090, I-4): linhas do CSV vêm do servidor, que registra a exportação (projetos.exportados) na mesma
        // transação. O arquivo só é montado com esta resposta; sem ela, nada é baixado.
        async exportRows(actor, input) {
            if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
            let data;
            try {
                data = await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                    const r = await tx.query('SELECT sgtca.exportar_projetos_coordenacao($1::uuid,$2::uuid[]) AS r', [input.campanha, input.ids]);
                    if (r.rows?.length !== 1) throw new Error('resposta');
                    return r.rows[0].r;
                });
            } catch (error) { throw mapError(error); }
            if (!data || !Array.isArray(data.itens)) throw unavailable();
            const agora = new Date(data.agora);
            return { campanha: campaign(data.campanha), agora: Number.isFinite(agora.getTime()) ? agora.toISOString() : null, itens: data.itens.map(row) };
        },
    });
}

module.exports = { createProjectListService, mapError, ETAPAS };
