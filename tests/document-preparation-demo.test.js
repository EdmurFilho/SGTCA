'use strict';
// UX fixture verification only: this never proves real inspection or database permissions.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createDemoApp } = require('./helpers/site-preview.cjs');
const { samplePdf } = require('./helpers/advisor-review-preview.cjs');
const { ids } = require('./helpers/active-accounts-admin.cjs');

test('demo preparation accepts only fixed sample and confirmation preserves separate version reviews', async () => {
    const { service, memory } = createDemoApp({ reviewDemo: true });
    const bytes = samplePdf();
    const input = { studentId: ids.student, projectId: ids.project, idempotencyKey: randomUUID(),
        file: { buffer: bytes, size: bytes.length, mimeType: 'application/pdf', fileName: 'Exemplo.pdf' } };
    await assert.rejects(service.prepareStudentDocument({ ...input, file: { ...input.file, buffer: Buffer.from('%PDF-1.4\nother') } }), { code: 'DEMO_SYNTHETIC_FILE_ONLY' });
    const prepared = await service.prepareStudentDocument(input);
    assert.equal(prepared.estado, 'quarentena');
    assert.equal(memory.tables.versoes_projeto.length, 1);
    const action = { ...input, attemptId: prepared.id, expectedVersion: prepared.versao_controle };
    await assert.rejects(service.createStudentPreparationPreview(action), { code: 'TENTATIVA_BLOQUEADA' });
    await assert.rejects(service.listStudentDocumentPreparations({ ...input, studentId: ids.professor }), { status: 403 });
    await new Promise(resolve => setTimeout(resolve, 550));
    const ready = (await service.listStudentDocumentPreparations(input)).itens[0];
    assert.equal(ready.estado, 'pronta_previa');
    assert.equal(memory.tables.versoes_projeto.length, 1);
    assert.deepEqual(Buffer.from(await (await service.createStudentPreparationPreview(action)).blob.arrayBuffer()), bytes);
    const confirm = { ...action, expectedVersion: ready.versao_controle, idempotencyKey: randomUUID() };
    const confirmed = await service.confirmStudentDocumentPreparation(confirm);
    assert.equal(confirmed.tentativa.versao_confirmada.numero_versao, 2);
    assert.equal((await service.confirmStudentDocumentPreparation(confirm)).replay, true);
    assert.equal(memory.tables.versoes_projeto.length, 2);
    await assert.rejects(service.createStudentPreparationPreview(action), { code: 'TENTATIVA_BLOQUEADA' });
    const context = { professorId: ids.professor, projectId: ids.project, versionId: prepared.id };
    await service.saveProfessorVersionReview({ ...context, feedback: 'Parecer exclusivo da nova versão sintética', completed: true,
        expectedRevision: 0, clientRequestId: randomUUID() });
    assert.equal((await service.getProfessorVersionReview(context)).revisoes.length, 1);
    assert.equal((await service.getProfessorVersionReview({ ...context, versionId: ids.version })).revisoes.length, 0);
    const comment = await service.saveVersionComment({ userId: ids.professor, projectId: ids.project, versionId: prepared.id,
        body: { id_comentario: null, acao: 'publicar', requisicao_cliente: randomUUID(), versao_esperada: 0,
            texto: 'Comentário da nova versão sintética', ancora: { pagina: null, regiao: null, trecho: null } } });
    assert.ok(comment.id_comentario);
    const comments = { userId: ids.student, projectId: ids.project, versionId: prepared.id };
    assert.equal((await service.listVersionComments(comments)).itens.length, 1);
    assert.equal((await service.listVersionComments({ ...comments, versionId: ids.version })).itens.length, 0);
    const another = await service.prepareStudentDocument({ ...input, idempotencyKey: randomUUID() });
    await service.discardStudentDocumentPreparation({ ...action, attemptId: another.id,
        expectedVersion: another.versao_controle, idempotencyKey: randomUUID() });
    assert.equal(memory.tables.versoes_projeto.length, 2);
});
