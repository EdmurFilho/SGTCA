'use strict';
// F2-B (085): assistente de nova campanha. Quem pode decide o banco (campanhas.gerenciar; prazos.gerenciar para copiar
// prazos). Este serviço só chama as RPCs, traduz os códigos para frases e confere o formato do que sai para o navegador.
const { HttpError } = require('../errors');
const { mapDatabaseError } = require('./campaigns-service');

const MESSAGES = Object.freeze({
    ASSISTENTE_DADOS_INVALIDOS: [400, 'Algum campo está vazio, curto ou longo demais. Confira e tente de novo.'],
    ASSISTENTE_CODIGO_INVALIDO: [400, 'O código aceita de 3 a 40 letras sem acento, números, ponto, hífen ou sublinhado.'],
    ASSISTENTE_VAGAS_INVALIDAS: [400, 'As vagas de cada orientador em cada etapa vão de 1 a 100.'],
    ASSISTENTE_ORIENTADOR_SEM_VAGAS: [409, 'Cada orientador da lista precisa ter vagas em pelo menos uma etapa das turmas escolhidas. Informe as vagas ou tire-o da lista.'],
    ASSISTENTE_DATAS_INVALIDAS: [400, 'Defina a abertura e o encerramento das inscrições, com o encerramento depois da abertura e ainda por vir.'],
    ASSISTENTE_CODIGO_EM_USO: [409, 'Já existe uma campanha com este código neste ano letivo. Troque o código.'],
    ASSISTENTE_TURMA_EM_USO: [409, 'Já existe uma turma com este código neste ano letivo. Escolha a turma na lista ou troque o código.'],
    ASSISTENTE_ORIENTADOR_REPETIDO: [409, 'Este orientador já está na lista.'],
    ASSISTENTE_ORIGEM_INVALIDA: [403, 'Sua conta não pode copiar desta campanha. Escolha outra ou comece do zero.'],
    ASSISTENTE_SEM_ORIGEM: [409, 'Este rascunho começou do zero, sem campanha de referência para copiar.'],
    ASSISTENTE_NAO_E_RASCUNHO: [404, 'Este rascunho não foi encontrado. Volte e comece uma nova campanha.'],
    ASSISTENTE_JA_ABERTA: [409, 'Esta campanha já foi aberta. As mudanças agora são feitas em Campanhas.'],
    ASSISTENTE_COM_INSCRICOES: [409, 'Esta campanha já tem inscrições. As mudanças agora são feitas em Campanhas.'],
    ASSISTENTE_SEM_TURMAS: [409, 'Escolha pelo menos uma turma antes de abrir.'],
    ASSISTENTE_SEM_ORIENTADORES: [409, 'Adicione pelo menos um orientador antes de abrir.'],
    ASSISTENTE_VAGAS_INSUFICIENTES: [409, 'Ainda faltam vagas para todos os alunos de uma etapa. Cada etapa precisa de vagas para os próprios alunos: adicione orientadores nela ou aumente as vagas.'],
    // F4-P (111): data da inscrição antecipada no passo 4.
    ASSISTENTE_ANTECIPADA_INVALIDA: [409, 'A inscrição antecipada precisa ser antes da abertura das inscrições. Ajuste uma das duas datas no passo 4.'],
    ANTECIPADA_OBRIGATORIA: [409, 'Há alunos com vaga garantida nesta campanha: a data da inscrição antecipada é obrigatória.'],
    SGTCA_TURMA_INCOMPATIVEL: [409, 'Uma das turmas não é deste ano letivo ou foi desativada. Atualize a página.'],
    SGTCA_PROFESSOR_NAO_AUTORIZADO: [409, 'Um dos orientadores não está ativo ou não tem perfil de orientação. Remova-o da lista ou peça à secretaria.'],
    SGTCA_ETAPA_NAO_ENCONTRADA: [404, 'A etapa escolhida não existe mais. Atualize a página.'],
    PRAZO_ENTRADA_INVALIDA: [409, 'Um dos prazos da campanha de referência não pôde ser copiado. Crie-o em Prazos.'],
});

// R6-A (121): "Abrir" informa no DETAIL, em JSON, a etapa sem vagas e quantas faltam: [{etapa, alunos, vagas, faltam}].
// Só nomes de etapa e números; fora desse formato, fica a frase geral.
function missingSeats(detail) {
    let rows;
    try { rows = JSON.parse(typeof detail === 'string' && detail.length <= 8192 ? detail : ''); } catch { return null; }
    const count = value => Number.isInteger(value) && value >= 0 && value <= 1000000;
    if (!Array.isArray(rows) || !rows.length || rows.length > 20 || !rows.every(r => r && typeof r.etapa === 'string'
        && r.etapa.trim().length >= 1 && r.etapa.length <= 120 && !/[\u0000-\u001f\u007f]/.test(r.etapa)
        && count(r.alunos) && count(r.vagas) && count(r.faltam) && r.faltam > 0)) return null;
    const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
    const parts = rows.map(r => `${plural(r.faltam, 'vaga', 'vagas')} em ${r.etapa.trim()} (${plural(r.alunos, 'aluno', 'alunos')} e ${plural(r.vagas, 'vaga', 'vagas')})`);
    const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}`;
    const verb = rows.length === 1 && rows[0].faltam === 1 ? 'Falta' : 'Faltam';
    return `${verb} ${list}. Cada etapa precisa de vagas para os próprios alunos: adicione orientadores nela ou aumente as vagas.`;
}

function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = error?.code === 'P0001' && typeof error.message === 'string' ? error.message : '';
    const code = Object.keys(MESSAGES).find(marker => new RegExp(`(^|[^A-Z0-9_])${marker}($|[^A-Z0-9_])`).test(text));
    if (code === 'ASSISTENTE_VAGAS_INSUFICIENTES') {
        const message = missingSeats(error.detail);
        if (message) return new HttpError(MESSAGES[code][0], code, message);
    }
    if (code) return new HttpError(MESSAGES[code][0], code, MESSAGES[code][1]);
    return mapDatabaseError(error);
}

function unavailable() { return new HttpError(503, 'CAMPAIGNS_UNAVAILABLE', 'As campanhas estão temporariamente indisponíveis.'); }

// O que o banco devolve é conferido aqui (forma mínima); nada fora disso é inventado no navegador.
function wizard(value) {
    if (!value || typeof value !== 'object' || typeof value.id !== 'string' || value.estado !== 'rascunho'
        || !Array.isArray(value.turmas) || !Array.isArray(value.orientadores) || !Array.isArray(value.pendencias)
        || !value.totais || typeof value.totais !== 'object' || !value.inscricoes) throw unavailable();
    return value;
}

function createCampaignWizardService({ gateway }) {
    if (!gateway || typeof gateway.withActor !== 'function') throw new TypeError('Gateway PostgreSQL é obrigatório.');
    async function run(actor, query, values = []) {
        try {
            return await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                const result = await tx.query(query, values);
                const value = result.rows[0]?.resultado;
                if (value === undefined || value === null) throw unavailable();
                return value;
            });
        } catch (error) { throw mapError(error); }
    }
    return Object.freeze({
        home: async actor => {
            const v = await run(actor, 'SELECT sgtca.assistente_campanha_inicio() AS resultado');
            if (!Array.isArray(v?.rascunhos) || !Array.isArray(v?.origens) || typeof v.pode_criar !== 'boolean'
                || (v.criacao !== undefined && (!v.criacao || typeof v.criacao.global !== 'boolean' || !Array.isArray(v.criacao.anos)
                    || !v.criacao.anos.every(y => Number.isInteger(y) && y >= 2000 && y <= 2100)))) throw unavailable();
            return v;
        },
        create: async (actor, i) => wizard(await run(actor, 'SELECT sgtca.assistente_campanha_criar($1::text,$2::text,$3::integer,$4::text,$5::uuid) AS resultado',
            [i.nome, i.codigo, i.ano, i.descricao, i.origem])),
        get: async (actor, id) => wizard(await run(actor, 'SELECT sgtca.assistente_campanha_consultar($1::uuid) AS resultado', [id])),
        save: async (actor, id, data) => wizard(await run(actor, 'SELECT sgtca.assistente_campanha_salvar($1::uuid,$2::jsonb) AS resultado', [id, JSON.stringify(data)])),
        copy: async (actor, id, parts) => {
            const v = await run(actor, 'SELECT sgtca.assistente_campanha_copiar($1::uuid,$2::text[]) AS resultado', [id, parts]);
            if (!v?.copia || typeof v.copia !== 'object') throw unavailable();
            return { copia: v.copia, assistente: wizard(v.assistente) };
        },
        open: async (actor, id) => {
            const v = await run(actor, 'SELECT sgtca.assistente_campanha_abrir($1::uuid) AS resultado', [id]);
            if (!v || v.id !== id || !['agendada', 'aberta'].includes(v.estado)) throw unavailable();
            return v;
        },
    });
}

module.exports = { createCampaignWizardService, mapWizardError: mapError };
