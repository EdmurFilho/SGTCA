'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDemoApp } = require('./helpers/site-preview.cjs');
const { ids } = require('./helpers/active-accounts-admin.cjs');
test('demonstração opcional de revisão mantém rascunho privado e preserva publicação/replay', async () => {
    const { service } = createDemoApp({ reviewDemo: true });
    const context = { professorId: ids.professor, projectId: ids.project, versionId: ids.version };
    const first = await service.getProfessorVersionReview(context);
    assert.equal(first.acoes.salvar_rascunho, true);
    const input = { ...context, feedback: 'Parecer sintético privado', completed: false, expectedRevision: 0, clientRequestId: crypto.randomUUID() };
    const draft = await service.saveProfessorVersionReview(input);
    const student = { studentId: ids.student, projectId: ids.project, versionId: ids.version };
    assert.equal((await service.getStudentVersionReview(student)).versao.revisoes.length, 0);
    assert.deepEqual(await service.saveProfessorVersionReview(input), draft);
    await assert.rejects(service.saveProfessorVersionReview({ ...input, feedback: 'Conteúdo alterado' }), error => error.code === 'REVIEW_REQUEST_REUSED');
    const published = await service.saveProfessorVersionReview({ ...input, completed: true, expectedRevision: draft.versao_controle, clientRequestId: crypto.randomUUID() });
    assert.equal((await service.getStudentVersionReview(student)).versao.revisoes[0].parecer, input.feedback);
    const corrected = await service.saveProfessorVersionReview({ ...input, feedback: 'Parecer sintético corrigido', completed: true,
        correctionJustification: 'Correção sintética justificada', expectedRevision: published.versao_controle, clientRequestId: crypto.randomUUID() });
    assert.equal(corrected.numero_revisao, 2);
    assert.equal((await service.getStudentVersionReview(student)).versao.revisoes.length, 2);
    await assert.rejects(service.getProfessorVersionReview({ ...context, professorId: ids.otherProfessor }), error => error.status === 403);
    await assert.rejects(service.createStudentVersionPreview({ ...student, studentId: ids.otherStudent }), error => error.status === 403);
    assert.equal((await service.createStudentVersionPreview(student)).mimeType, 'application/pdf');
});
test('125: na demonstração, publicar o parecer publica junto os rascunhos de comentário do orientador', async () => {
    const { service } = createDemoApp({ reviewDemo: true });
    const context = { professorId: ids.professor, projectId: ids.project, versionId: ids.version };
    const comment = (userId, body) => service.saveVersionComment({ userId, projectId: ids.project, versionId: ids.version,
        body: { id_comentario: null, acao: 'rascunho', requisicao_cliente: crypto.randomUUID(), versao_esperada: 0, texto: 'Comentário sintético', ancora: { pagina: null, regiao: null, trecho: null }, ...body } });
    const list = userId => service.listVersionComments({ userId, projectId: ids.project, versionId: ids.version, query: {} });
    const a = await comment(ids.professor), b = await comment(ids.professor);
    assert.equal((await list(ids.student)).itens.length, 0);
    const draft = await service.saveProfessorVersionReview({ ...context, feedback: 'Parecer sintético', completed: false, expectedRevision: 0, clientRequestId: crypto.randomUUID() });
    assert.equal((await list(ids.student)).itens.length, 0, 'rascunho do parecer não publica comentário');
    await service.saveProfessorVersionReview({ ...context, feedback: 'Parecer sintético', completed: true, expectedRevision: draft.versao_controle, clientRequestId: crypto.randomUUID() });
    const seen = (await list(ids.student)).itens;
    assert.deepEqual(seen.map(i => i.id).sort(), [a.id_comentario, b.id_comentario].sort());
    assert.ok(seen.every(i => i.publicado_em && i.versao_controle === 2));
});
