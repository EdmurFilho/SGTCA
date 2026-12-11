'use strict';
// Fixture de UX opcional. Não executa inspeção nem aprova arquivos enviados.
const { randomUUID } = require('node:crypto');
const { HttpError } = require('../../src/errors');
function samplePdf() {
    const stream = 'BT /F1 20 Tf 50 760 Td (SGTCA - documento sintetico de revisao) Tj 0 -40 Td /F1 12 Tf (Exemplo ficticio. Nenhum trabalho de aluno foi utilizado.) Tj ET';
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
    let text = '%PDF-1.4\n'; const offsets = [0];
    objects.forEach((object, i) => { offsets.push(Buffer.byteLength(text)); text += `${i + 1} 0 obj\n${object}\nendobj\n`; });
    const xref = Buffer.byteLength(text);
    text += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(value => `${String(value).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(text);
}
function configureReviewDemo({ memory, service, ids, now, compareDemo = false }) {
    const bytes = samplePdf(), attempts = new Map();
    const version = { id: ids.version || '123e4567-e89b-42d3-a456-426614174003', id_projeto: ids.project,
        numero_versao: 1, nome_original: 'Exemplo sintético de revisão.pdf', tipo_original: 'application/pdf',
        tamanho_original: bytes.length, estado: 'pronto', inspecao_estado: 'aprovado', congelada_banca: false,
        criado_em: new Date(now()).toISOString() };
    memory.tables.versoes_projeto.push(version);
    function authorize(userId, projectId, versionId, teacher) {
        const actor = memory.tables.usuarios.find(row => row.id === userId);
        const project = memory.tables.projetos_tca.find(row => row.id === projectId);
        const selectedVersion = memory.tables.versoes_projeto.find(row => row.id === versionId);
        if (!actor || actor.ativo !== true || !project || !selectedVersion || project.id !== selectedVersion.id_projeto
            || memory.state?.deniedProjectIds?.includes(projectId)
            || (teacher ? project.id_professor !== userId || actor.funcao !== 'professor' : project.id_aluno !== userId || actor.funcao !== 'aluno')) {
            throw new HttpError(403, 'REVIEW_FORBIDDEN', 'Revisão indisponível para esta conta.');
        }
        return project;
    }
    service.getProfessorVersionReview = async ({ professorId, projectId, versionId }) => {
        const project = authorize(professorId, projectId, versionId, true);
        const selectedVersion = memory.tables.versoes_projeto.find(row => row.id === versionId);
        const reviews = memory.tables.revisoes_versao.filter(row => row.id_versao === versionId);
        return { projeto: { id: project.id, tema: project.tema_proposto }, versao: { ...selectedVersion }, revisoes: structuredClone(reviews),
            revisao_atual: structuredClone(reviews.at(-1) || null),
            acoes: { visualizar_pdf: true, baixar: true, salvar_rascunho: !reviews.at(-1)?.concluida,
                publicar: !reviews.at(-1)?.concluida, corrigir_publicado: reviews.at(-1)?.concluida === true }, motivo_indisponibilidade: null };
    };
    service.saveProfessorVersionReview = async input => {
        authorize(input.professorId, input.projectId, input.versionId, true);
        const signature = JSON.stringify([input.projectId, input.versionId, input.feedback, input.completed, input.expectedRevision, input.correctionJustification]);
        const key = `${input.professorId}:${input.clientRequestId}`;
        if (attempts.has(key)) {
            const previous = attempts.get(key);
            if (previous.signature !== signature) throw new HttpError(409, 'REVIEW_REQUEST_REUSED', 'Identificação já utilizada.');
            return structuredClone(previous.value);
        }
        const reviews = memory.tables.revisoes_versao.filter(row => row.id_versao === input.versionId);
        const current = reviews.at(-1);
        if ((current?.versao_controle || 0) !== input.expectedRevision) throw new HttpError(409, 'REVIEW_STALE', 'Parecer alterado. Atualize a revisão.');
        if (current?.concluida && (!input.completed || !input.correctionJustification || input.correctionJustification.length < 10)) throw new HttpError(409, 'REVIEW_PUBLISHED', 'A correção exige publicação e justificativa.');
        const timestamp = new Date(now()).toISOString();
        const value = { id: current && !current.concluida ? current.id : randomUUID(), id_versao: input.versionId, id_professor: input.professorId,
            parecer: input.feedback, concluida: input.completed, numero_revisao: (current?.numero_revisao || 1) + (current?.concluida ? 1 : 0),
            versao_controle: (current?.versao_controle || 0) + 1, publicada_em: input.completed ? timestamp : null,
            justificativa_correcao: input.correctionJustification || null, criado_em: timestamp, atualizado_em: timestamp };
        if (current && !current.concluida) Object.assign(current, value); else memory.tables.revisoes_versao.push(value);
        // 125 "Publicar junto": como no banco, publicar (ou corrigir) o parecer publica os rascunhos do autor nesta versão.
        if (input.completed) for (const row of [...commentDemo.comments.values()].sort((a, b) => a.criado_em.localeCompare(b.criado_em) || a.id.localeCompare(b.id))) {
            if (row.id_versao !== input.versionId || row.id_autor !== input.professorId || row.publicado_em !== null) continue;
            row.publicado_em = timestamp; row.versao_controle++; row.atualizado_em = timestamp;
            commentDemo.events.set(row.id, [...(commentDemo.events.get(row.id) || []), { id: randomUUID(), id_autor: input.professorId, tipo: 'publicacao', texto: null, estado_anterior: row.estado, estado_novo: row.estado, criado_em: timestamp }]);
        }
        attempts.set(key, { signature, value: structuredClone(value) });
        return value;
    };
    function document(input, teacher) {
        authorize(input[teacher ? 'professorId' : 'studentId'], input.projectId || ids.project, input.versionId, teacher);
        const selectedVersion = memory.tables.versoes_projeto.find(row => row.id === input.versionId);
        return { blob: new Blob([bytes], { type: 'application/pdf' }), mimeType: 'application/pdf', fileName: selectedVersion.nome_original, size: bytes.length };
    }
    service.createProfessorVersionPreview = async input => document(input, true);
    service.createProfessorVersionDownload = async input => document(input, true);
    service.createStudentVersionPreview = async input => document(input, false);
    service.createStudentVersionDownload = async input => document(input, false);
    const commentDemo = require('./review-comments-preview.cjs').configureCommentDemo({ memory, service, version, authorize, now });
    require('./review-followup-preview.cjs').configureFollowupDemo({ memory, service, commentDemo, now }); // F1-G
    require('./saved-comments-preview.cjs').configureSavedCommentsDemo({ memory, service, ids, now }); // F1-I
    require('./document-preparation-preview.cjs').configurePreparationDemo({ memory, service, version, bytes, authorize, now });
    // F4-B: versão 2 fictícia e textos para a página Comparar versões (opcional: não muda as demais demonstrações).
    if (compareDemo) require('./version-compare-preview.cjs').configureCompareDemo({ memory, service, version, authorize, now });
}
module.exports = { configureReviewDemo, samplePdf };
