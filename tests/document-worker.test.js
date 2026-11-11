'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { processOneDocument } = require('../src/document-worker');
const { MAX_FILE_BYTES } = require('../src/document-inspection');

const task = {
    id_tarefa: '11111111-1111-4111-8111-111111111111',
    id_versao: '22222222-2222-4222-8222-222222222222',
    posse: '33333333-3333-4333-8333-333333333333',
    chave_original: '44444444-4444-4444-8444-444444444444/22222222-2222-4222-8222-222222222222/original.pdf',
    tipo_original: 'application/pdf', sha256_original: 'a'.repeat(64)
};
const tools = { pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', version: '1.0' };

async function fixture(options, callback) {
    const tempRoot = await mkdtemp(path.join(tmpdir(), 'sgtca-worker-test-'));
    const finishes = [];
    const opens = [];
    const queue = {
        claim: async () => options?.claim === undefined ? { ...task } : options.claim,
        finish: async (value) => { finishes.push(value); if (options?.finishError) throw new Error('finish failed'); }
    };
    const storage = {
        openReadStream: async (key) => {
            opens.push(key);
            if (options?.storageError) throw new Error('storage failed');
            return options?.stream || (async function* () { yield Buffer.from('%PDF-1.7\n'); })();
        }
    };
    try {
        return await callback({ tempRoot, queue, storage, finishes, opens });
    } finally {
        await rm(tempRoot, { recursive: true, force: true });
    }
}

test('clean PDF completes with exact possession, checked hash, evidence, and removed private file', async () => {
    await fixture({}, async ({ tempRoot, queue, storage, finishes, opens }) => {
        const result = await processOneDocument({ queue, storage, tempRoot, inspectionTools: tools,
            inspector: async ({ filePath, expectedSha256 }) => {
                assert.match(filePath, /sgtca-inspection-/);
                assert.equal(expectedSha256, task.sha256_original);
                return { outcome: 'clean', sha256: expectedSha256 };
            } });
        assert.equal(result.status, 'limpo');
        assert.deepEqual(opens, [task.chave_original]);
        assert.equal(finishes[0].id_tarefa, task.id_tarefa);
        assert.equal(finishes[0].posse, task.posse);
        assert.deepEqual(finishes[0].evidencia, { estrutura_pdf: true, antimalware: 'limpo' });
        assert.deepEqual(await readdir(tempRoot), []);
    });
});

test('rejection and scanner failure use only permitted evidence', async () => {
    await fixture({}, async ({ tempRoot, queue, storage, finishes }) => {
        await processOneDocument({ queue, storage, tempRoot, inspectionTools: tools,
            inspector: async () => ({ outcome: 'rejected', reason: 'malware', sha256: task.sha256_original }) });
        assert.equal(finishes[0].resultado, 'rejeitado');
        assert.deepEqual(finishes[0].evidencia, { motivo: 'malware' });
    });
    await fixture({}, async ({ tempRoot, queue, storage, finishes }) => {
        await processOneDocument({ queue, storage, tempRoot, inspectionTools: tools,
            inspector: async () => ({ outcome: 'transient', reason: 'antivirus_failure' }) });
        assert.equal(finishes[0].resultado, 'falha_transitoria');
        assert.deepEqual(finishes[0].evidencia, { motivo: 'scanner_indisponivel' });
    });
});

test('oversize and failed storage never call inspector and leave no temporary file', async () => {
    await fixture({ stream: (async function* () { yield Buffer.alloc(MAX_FILE_BYTES); yield Buffer.from('x'); })() },
        async ({ tempRoot, queue, storage, finishes }) => {
            await processOneDocument({ queue, storage, tempRoot, inspectionTools: tools,
                inspector: async () => { throw new Error('must not inspect'); } });
            assert.equal(finishes[0].resultado, 'falha_transitoria');
            assert.deepEqual(await readdir(tempRoot), []);
        });
    await fixture({ storageError: true }, async ({ tempRoot, queue, storage, finishes }) => {
        await processOneDocument({ queue, storage, tempRoot, inspectionTools: tools,
            inspector: async () => { throw new Error('must not inspect'); } });
        assert.equal(finishes[0].resultado, 'falha_transitoria');
        assert.deepEqual(await readdir(tempRoot), []);
    });
});

test('malformed claim is rejected before storage or completion; idle does nothing', async () => {
    await fixture({ claim: { ...task, chave_original: '../../private.pdf' } },
        async ({ tempRoot, queue, storage, finishes, opens }) => {
            await assert.rejects(processOneDocument({ queue, storage, tempRoot, inspectionTools: tools }), /invalid_document_claim/);
            assert.deepEqual(finishes, []);
            assert.deepEqual(opens, []);
        });
    await fixture({ claim: null }, async ({ tempRoot, queue, storage, finishes }) => {
        assert.deepEqual(await processOneDocument({ queue, storage, tempRoot }), { status: 'idle' });
        assert.deepEqual(finishes, []);
    });
});

test('unavailable scanner and inconsistent clean response remain blocked', async () => {
    for (const [claim, inspectionTools, inspector] of [
        [task, {}, async () => { throw new Error('missing tools must not inspect'); }],
        [task, tools, async () => ({ outcome: 'clean', sha256: 'b'.repeat(64) })]
    ]) {
        await fixture({ claim }, async ({ tempRoot, queue, storage, finishes, opens }) => {
            await processOneDocument({ queue, storage, tempRoot, inspectionTools, inspector });
            assert.equal(finishes[0].resultado, 'falha_transitoria');
            assert.deepEqual(await readdir(tempRoot), []);
            if (!inspectionTools.pdfCheckerPath) assert.deepEqual(opens, []);
        });
    }
});

test('legacy versioned DOCX is never read, converted or approved: transient through the PDF RPC', async () => {
    const claim = { ...task,
        tipo_original: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        chave_original: task.chave_original.replace('.pdf', '.docx') };
    await fixture({ claim }, async ({ tempRoot, queue, storage, finishes, opens }) => {
        const outcome = await processOneDocument({ queue, storage, tempRoot, inspectionTools: tools });
        assert.equal(outcome.status, 'falha_transitoria');
        assert.deepEqual(opens, []);
        assert.equal(finishes[0].ferramenta, 'sgtca-docx-preflight');
        assert.deepEqual(finishes[0].evidencia, { motivo: 'scanner_indisponivel' });
        assert.deepEqual(await readdir(tempRoot), []);
    });
});

test('completion failure propagates after file cleanup, without a second finish attempt', async () => {
    await fixture({ finishError: true }, async ({ tempRoot, queue, storage, finishes }) => {
        await assert.rejects(processOneDocument({ queue, storage, tempRoot, inspectionTools: tools,
            inspector: async () => ({ outcome: 'clean', sha256: task.sha256_original }) }), /finish failed/);
        assert.equal(finishes.length, 1);
        assert.deepEqual(await readdir(tempRoot), []);
    });
});

test('worker v2 accepts preparation XOR target and refuses double target, target swap and type/key mismatch', async () => {
 const attemptTask={...task,id_versao:null,id_tentativa:task.id_versao};
 await fixture({claim:attemptTask},async ({tempRoot,queue,storage,finishes})=>{
  const result=await processOneDocument({queue,storage,tempRoot,inspectionTools:tools,inspector:async()=>({outcome:'clean',sha256:task.sha256_original})});
  assert.equal(result.status,'limpo');assert.equal(finishes.length,1);
  assert.equal('id_tentativa'in finishes[0],false);assert.equal('id_versao'in finishes[0],false);
 });
 for(const claim of [{...task,id_tentativa:task.id_versao},{...task,id_versao:null,id_tentativa:null},{...attemptTask,id_tentativa:task.posse},{...attemptTask,tipo_original:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},{...attemptTask,tipo_original:'application/pdf',chave_original:task.chave_original.replace('.pdf','.docx')}])await fixture({claim},async({tempRoot,queue,storage,opens,finishes})=>{await assert.rejects(processOneDocument({queue,storage,tempRoot}),/invalid_document_claim/);assert.equal(opens.length,0);assert.equal(finishes.length,0);});
});
