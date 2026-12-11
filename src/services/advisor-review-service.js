'use strict';
const { HttpError } = require('../errors');
const { UUID_PATTERN, validateVersionReview } = require('../validation');
const { randomUUID } = require('node:crypto');
const { documentosDto } = require('./document-delivery-contract');
const { followupModel } = require('./review-followup-service');
const VERSION_FIELDS = ['id','id_projeto','numero_versao','nome_original','tipo_original','tamanho_original','estado','inspecao_estado','congelada_banca','criado_em'];
const REVIEW_FIELDS = ['id','id_versao','id_professor','parecer','concluida','numero_revisao','versao_controle','publicada_em','corrigida_em','criado_em','atualizado_em','justificativa_correcao','id_revisao_anterior'];
const ACTIONS = ['visualizar_pdf','baixar','salvar_rascunho','publicar','corrigir_publicado'];
const unavailable = () => new HttpError(503,'ADVISOR_REVIEW_UNAVAILABLE','A revisão está temporariamente indisponível.');
const uuid = value => typeof value === 'string' && UUID_PATTERN.test(value) && value === value.toLowerCase();
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const positive = value => Number.isSafeInteger(value) && value > 0;
const pick = (row, fields) => Object.fromEntries(fields.map(key => [key,row[key]]));
function reviewModel(model, { professorId, projectId, versionId }) {
    const fail = () => { throw unavailable(); };
    if (!model || model.projeto?.id !== projectId || !(model.projeto.tema === null || typeof model.projeto.tema === 'string')) fail();
    const v = model.versao;
    if (!v || v.id !== versionId || v.id_projeto !== projectId || !positive(v.numero_versao)
        || typeof v.nome_original !== 'string' || !v.nome_original.length || v.nome_original.length > 180
        || !['application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(v.tipo_original)
        || !positive(v.tamanho_original) || v.tamanho_original > 15728640 || typeof v.congelada_banca !== 'boolean' || !date(v.criado_em)
        || !['quarentena','pronto','aguardando_conversao','processando','falha_conversao','rejeitado'].includes(v.estado)
        || !['pendente','aprovado','rejeitado'].includes(v.inspecao_estado)) fail();
    if (!Array.isArray(model.revisoes)) fail();
    let previous = 0; const seen = new Set();
    const revisoes = model.revisoes.map(r => {
        if (!r || !uuid(r.id) || seen.has(r.id) || r.id_versao !== versionId || !uuid(r.id_professor)
            || typeof r.parecer !== 'string' || r.parecer.length < 5 || r.parecer.length > 5000
            || typeof r.concluida !== 'boolean' || (!r.concluida && r.id_professor !== professorId)
            || !positive(r.numero_revisao) || r.numero_revisao <= previous || !positive(r.versao_controle)
            || !date(r.criado_em) || !date(r.atualizado_em)
            || (r.concluida ? (!date(r.publicada_em) || !date(r.corrigida_em)) : (r.publicada_em !== null || r.corrigida_em !== null))
            || !(r.justificativa_correcao === null || typeof r.justificativa_correcao === 'string')
            || !(r.id_revisao_anterior === null || uuid(r.id_revisao_anterior))) fail();
        seen.add(r.id); previous = r.numero_revisao;
        return pick(r, REVIEW_FIELDS);
    });
    const current = revisoes.at(-1) || null;
    if (JSON.stringify(model.revisao_atual && pick(model.revisao_atual, REVIEW_FIELDS)) !== JSON.stringify(current)) fail();
    if (!model.acoes || ACTIONS.some(key => typeof model.acoes[key] !== 'boolean')
        || ![null,'DOCUMENTO_NAO_DISPONIVEL','REVISAO_BLOQUEADA'].includes(model.motivo_indisponibilidade)) fail();
    if ((v.estado !== 'pronto' || v.inspecao_estado !== 'aprovado') && ACTIONS.some(key => model.acoes[key])) fail();
    // previa_pdf vem do banco (NULL | {paginas}); a prévia do DOCX é sempre o PDF derivado aprovado, nunca o original.
    let documentos;
    // Sem o campo (banco anterior à 052) só o PDF original mantém a prévia; DOCX falha fechado.
    const derived = v.previa_pdf === undefined ? (v.tipo_original === 'application/pdf' ? { paginas: null } : null) : v.previa_pdf;
    if (derived !== null && (typeof derived !== 'object' || Array.isArray(derived) || Object.keys(derived).join() !== 'paginas'
        || !(derived.paginas === null || Number.isInteger(derived.paginas)))) fail();
    const ready = v.estado === 'pronto' && v.inspecao_estado === 'aprovado';
    const hasPreview = ready && !!derived;
    if (model.acoes.visualizar_pdf && !hasPreview) fail();
    if (v.tipo_original !== 'application/pdf' && model.acoes.baixar && !hasPreview) fail();
    try {
        documentos = documentosDto({ tipo: v.tipo_original, nome: v.nome_original, tamanho: v.tamanho_original,
            originalDisponivel: model.acoes.baixar, previa: hasPreview ? { tipo: 'application/pdf', paginas: derived.paginas } : null });
    } catch { fail(); }
    if (v.congelada_banca && ['salvar_rascunho','publicar','corrigir_publicado'].some(key => model.acoes[key])) fail();
    if (model.acoes.salvar_rascunho !== model.acoes.publicar
        || (model.acoes.corrigir_publicado && (current?.concluida !== true || model.acoes.publicar))
        || (current?.concluida === true && model.acoes.salvar_rascunho)) fail();
    return { projeto: { id: projectId, tema: model.projeto.tema }, versao: { ...pick(v,VERSION_FIELDS), documentos }, revisoes,
        revisao_atual: current, acoes: pick(model.acoes,ACTIONS), motivo_indisponibilidade: model.motivo_indisponibilidade };
}
function createAdvisorReviewService({ gateway }) {
    return { async save(input) {
        const { professorId, projectId, versionId, requestId } = input;
        if (![professorId,projectId,versionId].every(uuid)) throw new HttpError(400,'INVALID_FIELD','Informe identificadores válidos.');
        const values = validateVersionReview({ parecer:input.feedback, concluida:input.completed, versao_esperada:input.expectedRevision,
            requisicao_cliente:input.clientRequestId, justificativa_correcao:input.correctionJustification });
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try {
            return await gateway.withActor({ userId:professorId, requestId }, async ({query}) => {
                const result = await query('SELECT * FROM sgtca.salvar_parecer_orientador_contextual($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::boolean,$7::bigint,$8::text)',
                    [projectId,versionId,randomUUID(),values.clientRequestId,values.feedback,values.completed,values.expectedRevision,values.correctionJustification]);
                const source = result.rows?.[0];
                const row = source && {...source};
                if (row && typeof row.versao_controle === 'string' && /^[1-9][0-9]*$/.test(row.versao_controle)) row.versao_controle=Number(row.versao_controle);
                if (result.rows?.length !== 1 || !row || row.id_versao !== versionId || !uuid(row.id)
                    || row.id_professor !== professorId || row.parecer !== values.feedback || row.concluida !== values.completed
                    || !positive(row.numero_revisao) || !positive(row.versao_controle)) throw unavailable();
                return pick(row,REVIEW_FIELDS);
            });
        } catch(error) {
            if (error instanceof HttpError) throw error;
            const errors = {
                SGTCA_ACESSO_NEGADO:[403,'REVIEW_FORBIDDEN'], SGTCA_ATOR_NAO_AUTORIZADO:[403,'REVIEW_FORBIDDEN'],
                PERFIL_NAO_AUTORIZADO:[403,'REVIEW_FORBIDDEN'], REVISAO_NAO_AUTORIZADA:[403,'REVIEW_FORBIDDEN'],
                VERSAO_NAO_INSPECIONADA:[409,'DOCUMENT_NOT_AVAILABLE'], REVISAO_BLOQUEADA:[409,'REVIEW_BLOCKED'],
                REVISAO_DESATUALIZADA:[409,'REVIEW_STALE'], REVISAO_PUBLICADA_IMUTAVEL:[409,'REVIEW_PUBLISHED'],
                JUSTIFICATIVA_OBRIGATORIA:[400,'CORRECTION_REASON_REQUIRED'], JUSTIFICATIVA_INDEVIDA:[400,'CORRECTION_REASON_NOT_ALLOWED'],
                REQUISICAO_REVISAO_REUTILIZADA:[409,'REVIEW_REQUEST_REUSED'], REVISAO_ENTRADA_INVALIDA:[400,'INVALID_FIELD'],
                // 125: ao publicar, os rascunhos de comentário do autor vão junto; o contexto de comentário (044) recusa assim.
                COMENTARIO_ACESSO_NEGADO:[403,'REVIEW_FORBIDDEN'],
            };
            const translated = error?.code === 'P0001' && Object.hasOwn(errors,error.message) && errors[error.message];
            if (translated) {
                const messages = {
                    REVIEW_FORBIDDEN:'Você não pode revisar esta versão.',
                    DOCUMENT_NOT_AVAILABLE:'Este documento ainda não está liberado para revisão.',
                    REVIEW_BLOCKED:'Esta versão está bloqueada para revisão.',
                    REVIEW_STALE:'O parecer foi alterado em outra aba. Recarregue os arquivos antes de tentar novamente.',
                    REVIEW_PUBLISHED:'Um parecer publicado só pode ser corrigido por uma nova revisão concluída.',
                    CORRECTION_REASON_REQUIRED:'Informe uma justificativa de 10 a 1000 caracteres para corrigir o parecer publicado.',
                    CORRECTION_REASON_NOT_ALLOWED:'A justificativa é usada somente ao corrigir um parecer já publicado.',
                    REVIEW_REQUEST_REUSED:'Esta identificação de alteração já foi usada para outro conteúdo. Recarregue a página.',
                    INVALID_FIELD:'Os dados do parecer são inválidos.',
                };
                throw new HttpError(...translated,messages[translated[1]]);
            }
            throw unavailable();
        }
    }, async get(input) {
        const { professorId, projectId, versionId, requestId } = input;
        if (![professorId,projectId,versionId].every(uuid)) throw new HttpError(400,'INVALID_FIELD','Informe identificadores válidos.');
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try {
            return await gateway.withActor({ userId: professorId, requestId }, async ({ query }) => {
                const result = await query('SELECT sgtca.modelo_revisao_orientador($1::uuid,$2::uuid) AS modelo',[projectId,versionId]);
                if (!Array.isArray(result.rows) || result.rows.length !== 1) throw unavailable();
                const model = reviewModel(result.rows[0]?.modelo,input);
                // F1-G (076): "visto pelo aluno" do parecer atual, lido pela mesma função que autoriza o orientador do projeto.
                // null = sem parecer publicado; { numero_revisao, visto_em: null } = publicado e ainda não aberto pelo aluno.
                const followup = await query('SELECT sgtca.acompanhamento_correcoes_versao($1::uuid,$2::uuid) AS modelo',[projectId,versionId]);
                if (!Array.isArray(followup.rows) || followup.rows.length !== 1) throw unavailable();
                const seen = followupModel(followup.rows[0]?.modelo,{ projectId, versionId });
                if (seen.papel !== 'orientador') throw unavailable();
                return { ...model, visto_pelo_aluno: seen.parecer };
            });
        } catch (error) {
            if (error instanceof HttpError) throw error;
            if (error?.code === 'P0001' && ['SGTCA_ACESSO_NEGADO','SGTCA_ATOR_NAO_AUTORIZADO','PERFIL_NAO_AUTORIZADO','REVISAO_NAO_AUTORIZADA','ACOMPANHAMENTO_ACESSO_NEGADO'].includes(error.message))
                throw new HttpError(403,'ADVISOR_REVIEW_FORBIDDEN','Esta revisão não está disponível para esta conta.');
            throw unavailable();
        }
    } };
}
module.exports = { createAdvisorReviewService };
