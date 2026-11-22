'use strict';
// F2-G (088): lembrete a quem não se inscreveu e comunicado da coordenação. Toda autorização está nas funções SQL
// (ator do token via gateway.withActor; "campanhas.gerenciar" no alcance; limites por conta; idempotência; auditoria).
// Aqui só validamos a entrada antes do banco, conferimos o formato do que volta e traduzimos os erros em frases.
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const TEXT_MAX = 280, PHRASE_MAX = 160, DAYS_MAX = 60;
const PUBLICS = ['alunos', 'orientadores', 'todos'];
const SCOPES = ['geral', 'campanha', 'turma'];
const CONTROL = /[\u0000-\u001f\u007f]/;
const uuid = v => typeof v === 'string' && UUID_PATTERN.test(v);
const date = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
const unavailable = () => new HttpError(503, 'NOTICES_UNAVAILABLE', 'Os avisos da coordenação estão indisponíveis agora. Tente de novo em instantes.');
const bad = message => new HttpError(400, 'INVALID_FIELD', message);
const DENIED = 'Só a coordenação responsável pode fazer isso.';
const ERRORS = {
    SGTCA_ACESSO_NEGADO: [403, DENIED], SGTCA_ATOR_AUSENTE: [403, DENIED], SGTCA_ATOR_INVALIDO: [403, DENIED],
    SGTCA_ATOR_NAO_AUTORIZADO: [403, DENIED], SGTCA_PERMISSAO_NEGADA: [403, DENIED],
    SGTCA_TROCA_SENHA_PENDENTE: [403, 'Troque a sua senha antes de continuar.'], SGTCA_MFA_OBRIGATORIO: [403, 'Confirme a verificação em duas etapas antes de continuar.'],
    SGTCA_CAMPANHA_INVALIDA: [400, 'Campanha inválida.'], SGTCA_CAMPANHA_NAO_ENCONTRADA: [404, 'Esta campanha não existe mais. Atualize a página.'],
    LEMBRETE_FRASE_INVALIDA: [400, 'O recado pode ter no máximo uma frase, com até 160 caracteres.'],
    LEMBRETE_CAMPANHA_FECHADA: [409, 'As inscrições desta campanha não estão abertas. O lembrete só pode sair com a campanha aberta.'],
    LEMBRETE_SEM_DESTINATARIOS: [409, 'Todos os alunos elegíveis já se inscreveram. Não há a quem lembrar.'],
    AVISOS_COORDENACAO_LIMITE: [429, 'Sua conta já fez 10 envios deste tipo hoje. Tente de novo amanhã.'],
    COMUNICADO_INVALIDO: [400, 'Escolha para quem é o comunicado e onde ele aparece.'],
    COMUNICADO_TEXTO_INVALIDO: [400, `Escreva o comunicado com 1 a ${TEXT_MAX} caracteres.`],
    COMUNICADO_VALIDADE_INVALIDA: [400, `Escolha até quando mostrar: de hoje a ${DAYS_MAX} dias.`],
    COMUNICADO_TURMA_NAO_ENCONTRADA: [404, 'Esta turma não está ativa. Escolha outra.'],
    COMUNICADO_CHAVE_REUTILIZADA: [409, 'Este envio já foi usado para outro comunicado. Atualize a página e envie de novo.'],
    COMUNICADO_NAO_ENCONTRADO: [404, 'Este comunicado não existe ou não está ao seu alcance. Atualize a lista.'],
};

// Uma linha: espaços e quebras viram um espaço; pontas fora; sem caractere de controle; tamanho por ponto de código.
function line(value, max, message) {
    if (typeof value !== 'string' || value.length > 8 * max) throw bad(message);
    const t = value.replace(/\s+/g, ' ').trim();
    if (!t || [...t].length > max || CONTROL.test(t)) throw bad(message);
    return t;
}
function phrase(value) {
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return null;
    const t = line(value, PHRASE_MAX, ERRORS.LEMBRETE_FRASE_INVALIDA[1]);
    if (/[.!?…]\s+\S/.test(t)) throw bad(ERRORS.LEMBRETE_FRASE_INVALIDA[1]);
    return t;
}
function body(b, allowed) {
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !allowed.includes(k))) throw bad('Dados inválidos. Atualize a página.');
    return b;
}
function ref(x, keys = ['id', 'nome', 'codigo']) {
    if (x === null) return null;
    if (!x || typeof x !== 'object' || !uuid(x.id) || typeof x.nome !== 'string') throw unavailable();
    return Object.fromEntries(keys.map(k => [k, x[k] ?? null]));
}
function notice(x) {
    if (!x || typeof x !== 'object' || !uuid(x.id) || typeof x.texto !== 'string' || [...x.texto].length > TEXT_MAX
        || !PUBLICS.includes(x.publico) || !SCOPES.includes(x.recorte) || !date(x.exibir_ate) || !date(x.criado_em)
        || !['em_exibicao', 'expirado', 'encerrado'].includes(x.situacao) || typeof x.escrito_por_voce !== 'boolean') throw unavailable();
    return { id: x.id, texto: x.texto, publico: x.publico, recorte: x.recorte, campanha: ref(x.campanha ?? null), turma: ref(x.turma ?? null),
        exibir_ate: x.exibir_ate, criado_em: x.criado_em, situacao: x.situacao, escrito_por_voce: x.escrito_por_voce,
        encerrado_em: x.encerrado_em ?? null, motivo_encerramento: x.motivo_encerramento ?? null };
}
const count = v => Number.isSafeInteger(v) && v >= 0;

function createCoordinationNoticesService({ gateway }) {
    async function run(input, sql, params, shape) {
        if (!uuid(input?.userId)) throw bad('Identificadores inválidos.');
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try {
            return await gateway.withActor({ userId: input.userId, requestId: input.requestId }, async ({ query }) => {
                const result = await query(sql, params);
                if (!Array.isArray(result?.rows) || result.rows.length !== 1) throw unavailable();
                return shape(result.rows[0].modelo);
            });
        } catch (error) {
            if (error instanceof HttpError) throw error;
            const known = error?.code === 'P0001' && Object.hasOwn(ERRORS, error.message) && ERRORS[error.message];
            if (known) throw new HttpError(known[0], error.message, known[1]);
            throw unavailable();
        }
    }
    const campaign = id => { if (!uuid(id)) throw bad('Campanha inválida.'); return id.toLowerCase(); };
    return {
        // Início de qualquer pessoa: até 3 comunicados em exibição.
        async mine(input) {
            return run(input, 'SELECT sgtca.meus_comunicados() AS modelo', [], m => {
                if (!m || !Array.isArray(m.itens) || m.itens.length > 3) throw unavailable();
                return { itens: m.itens.map(x => {
                    if (!x || !uuid(x.id) || typeof x.texto !== 'string' || !date(x.publicado_em) || !date(x.exibir_ate)) throw unavailable();
                    return { id: x.id, texto: x.texto, publicado_em: x.publicado_em, exibir_ate: x.exibir_ate };
                }) };
            });
        },
        async list(input) {
            return run(input, 'SELECT sgtca.listar_comunicados_coordenacao() AS modelo', [], m => {
                if (!m || typeof m.pode_geral !== 'boolean' || !Array.isArray(m.itens) || m.itens.length > 100 || !count(m.publicados_pela_conta_hoje)) throw unavailable();
                return { pode_geral: m.pode_geral, limite_texto: TEXT_MAX, validade_maxima_dias: DAYS_MAX, limite_conta_dia: m.limite_conta_dia,
                    publicados_pela_conta_hoje: m.publicados_pela_conta_hoje, itens: m.itens.map(notice) };
            });
        },
        async publish(input) {
            if (!uuid(input?.idempotencyKey)) throw bad('Envio sem identificação. Atualize a página e tente de novo.');
            const b = body(input.body, ['texto', 'publico', 'recorte', 'campanha', 'turma', 'ate']);
            const texto = line(b.texto, TEXT_MAX, ERRORS.COMUNICADO_TEXTO_INVALIDO[1]);
            if (!PUBLICS.includes(b.publico) || !SCOPES.includes(b.recorte)) throw bad(ERRORS.COMUNICADO_INVALIDO[1]);
            const camp = b.campanha ?? null, turma = b.turma ?? null;
            if ((b.recorte === 'campanha') !== (camp !== null) || (b.recorte === 'turma') !== (turma !== null)
                || (camp !== null && !uuid(camp)) || (turma !== null && !uuid(turma))) throw bad(b.recorte === 'turma' ? 'Escolha a turma na lista.' : b.recorte === 'campanha' ? 'Escolha a campanha.' : ERRORS.COMUNICADO_INVALIDO[1]);
            if (typeof b.ate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.ate) || !date(`${b.ate}T12:00:00Z`)) throw bad(ERRORS.COMUNICADO_VALIDADE_INVALIDA[1]);
            return run(input, 'SELECT sgtca.publicar_comunicado($1::uuid,$2::text,$3::text,$4::text,$5::uuid,$6::uuid,$7::date) AS modelo',
                [input.idempotencyKey.toLowerCase(), texto, b.publico, b.recorte, camp && camp.toLowerCase(), turma && turma.toLowerCase(), b.ate], m => {
                    const value = notice(m);
                    if (typeof m.ja_existia !== 'boolean' || value.texto !== texto) throw unavailable();
                    return { ...value, ja_existia: m.ja_existia };
                });
        },
        async close(input) {
            if (!uuid(input?.noticeId)) throw bad('Comunicado inválido.');
            return run(input, 'SELECT sgtca.encerrar_comunicado($1::uuid) AS modelo', [input.noticeId.toLowerCase()], m => {
                const value = notice(m);
                if (typeof m.ja_encerrado !== 'boolean' || value.id !== input.noticeId.toLowerCase()) throw unavailable();
                return { ...value, ja_encerrado: m.ja_encerrado };
            });
        },
        async reminderStatus(input) {
            const id = campaign(input?.campaignId);
            return run(input, 'SELECT sgtca.situacao_lembrete_inscricao($1::uuid) AS modelo', [id], m => {
                if (!m || typeof m.aberta !== 'boolean' || !count(m.sem_inscricao) || m.campanha?.id !== id || !count(m.enviados_pela_conta_hoje)) throw unavailable();
                const sent = m.enviado_hoje;
                if (sent !== null && (!sent || !date(sent.enviado_em) || !count(sent.destinatarios))) throw unavailable();
                return { campanha: { id, nome: String(m.campanha.nome), codigo: m.campanha.codigo ?? null, estado: m.campanha.estado ?? null, encerra_em: m.campanha.encerra_em ?? null },
                    aberta: m.aberta, sem_inscricao: m.sem_inscricao, limite_conta_dia: m.limite_conta_dia, enviados_pela_conta_hoje: m.enviados_pela_conta_hoje,
                    enviado_hoje: sent && { enviado_em: sent.enviado_em, destinatarios: sent.destinatarios, frase: sent.frase ?? null, por_voce: sent.por_voce === true },
                    ultimo_envio: m.ultimo_envio && date(m.ultimo_envio.enviado_em) ? { enviado_em: m.ultimo_envio.enviado_em, destinatarios: m.ultimo_envio.destinatarios } : null };
            });
        },
        async sendReminder(input) {
            const id = campaign(input?.campaignId);
            const frase = phrase(body(input.body ?? {}, ['frase']).frase);
            return run(input, 'SELECT sgtca.enviar_lembrete_inscricao($1::uuid,$2::text) AS modelo', [id, frase], m => {
                if (!m || !uuid(m.id) || typeof m.ja_enviado !== 'boolean' || !count(m.destinatarios) || !date(m.enviado_em)) throw unavailable();
                return { id: m.id, ja_enviado: m.ja_enviado, destinatarios: m.destinatarios, enviado_em: m.enviado_em, por_voce: m.por_voce === true };
            });
        },
    };
}

module.exports = { createCoordinationNoticesService, NOTICE_TEXT_MAX: TEXT_MAX, REMINDER_PHRASE_MAX: PHRASE_MAX };
