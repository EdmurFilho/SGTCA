'use strict';
// Synthetic isolated integration of the DOCX worker coordinator: real PostgreSQL (all migrations, docx_habilitado
// turned on ONLY in this throwaway database), real Docker with the SYNTHETIC converter/inspector images, in-memory
// Storage and synthetic Auth. No dotenv, no remote service, no real document.
// Usage: node database/tests/docx-worker-local.cjs [converter-image-id inspector-image-id]
// Without arguments the IDs of sgtca-converter:synthetic-test-only / sgtca-inspector:synthetic-test-only are resolved.
// The synthetic images use an UNSIGNED single-marker ClamAV database and a fabricated --version line: this run is
// NOT antimalware evidence and does not homologate the official images.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { crc32 } = require('node:zlib');
const { Client, Pool } = require('pg');
const { createLocalTestClient } = require('./local-test-client.cjs');
const { configuration, PASSFILE, ROLE_SETUP, IDENTITY_SQL } = require('./pg-client-helper.cjs');
const { createRuntime } = require('../../src/document-worker-runtime');
const { processOneDocument } = require('../../src/document-worker');
const { createDocumentWorkerPostgresQueue } = require('../../src/infra/document-worker-postgres');
const { StorageApiError } = require(require.resolve('@supabase/storage-js', { paths: [require.resolve('@supabase/supabase-js')] }));
const { main: cleanupMain } = require('../../scripts/cleanup-docx-derivatives.cjs');

const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const { raw } = createLocalTestClient({ database });
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF = 'application/pdf';
// Linux (cloud rehearsal) uses /usr/bin/docker; on the Windows workstation set SGTCA_DOCKER_PATH or rely on the documented per-user path.
const DOCKER = process.env.SGTCA_DOCKER_PATH || (process.platform === 'win32'
    ? 'C:/Users/marci/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe' : '/usr/bin/docker');
const DOCKER_HOST_ARGS = process.platform === 'win32' ? ['--host', 'npipe:////./pipe/docker_engine'] : [];
const IMAGES_OFFICIAL = process.env.SGTCA_IMAGES_OFFICIAL === '1';
const ids = Object.fromEntries(['student', 'teacher', 'project', 'offer', 'inscription'].map(k => [k, randomUUID()]));
const workerLogin = 'sgtca_worker_test_' + randomBytes(8).toString('hex');
const cleanupLogin = 'sgtca_cleanup_test_' + randomBytes(8).toString('hex');
const password = randomBytes(32).toString('hex');
const report = { scope: 'synthetic-local-docx-worker-postgresql-docker', database, platform: process.platform, checks: [], timings: {},
    limitations: [
        'SYNTHETIC images only: ClamAV used an UNSIGNED single-marker database and a fabricated --version line. This is NOT antimalware evidence and does not homologate the official converter/inspector images.',
        'Auth and Storage are synthetic (in-memory object map behind the real worker Storage adapter); the SDK/HTTP transport and the Storage fetch wrapper are not exercised here.',
        'docx_habilitado=true only in this throwaway database; the migration default stays false.',
        'OOM, orphan-process escape and Windows (NTFS/ACL, Docker Desktop) were not exercised. Timings are from a cloud Linux container, not the institutional host.']
};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
function query(sql, db) { const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out; }
function value(id, sql) { return query(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(id)},true); ${sql}; COMMIT;`).split(/\r?\n/).at(-1); }
const j = s => JSON.parse(s);
async function check(name, fn) { await fn(); report.checks.push(name); console.log('PASS ' + name); }

// ---- synthetic DOCX fixtures (same construction as scripts/test-docx-converter-local.cjs) ----
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
function zip(parts) {
    const files = [], central = [];
    let offset = 0;
    for (const [name, text] of Object.entries(parts)) {
        const data = Buffer.from(text), nameBytes = Buffer.from(name), crc = crc32(data);
        const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
        local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
        const header = Buffer.alloc(46); header.writeUInt32LE(0x02014b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(20, 6);
        header.writeUInt32LE(crc, 16); header.writeUInt32LE(data.length, 20); header.writeUInt32LE(data.length, 24); header.writeUInt16LE(nameBytes.length, 28); header.writeUInt32LE(offset, 42);
        files.push(local, nameBytes, data); central.push(header, nameBytes);
        offset += 30 + nameBytes.length + data.length;
    }
    const directory = Buffer.concat(central), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
    end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...files, directory, end]);
}
function docx(body, extra = {}) {
    return zip({
        '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
        '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}" Target="word/document.xml"/></Relationships>`,
        'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${WORD}"><w:body>${body}</w:body></w:document>`,
        ...extra
    });
}
const para = text => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
function goodDocx(tag) {
    return docx(Array.from({ length: 40 }, (_, i) => para(`Parágrafo ${i + 1} (${tag}): orientação sintética com acentuação — ação, coração, avaliação.`)).join('')
        + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + para('Segunda página do documento sintético.'));
}
const macroDocx = () => docx(para('Documento com macro'), { 'word/vbaProject.bin': 'x' });
function minimalPdf(tag = 'a') {
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>', '<< /Length 0 >>\nstream\nendstream'];
    let pdf = `%PDF-1.4\n%${tag}\n`; const offsets = [0];
    for (const [index, body] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${body}\nendobj\n`; }
    const xref = Buffer.byteLength(pdf);
    pdf += 'xref\n0 5\n0000000000 65535 f \n' + offsets.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
    return Buffer.from(pdf + `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// ---- synthetic Storage (private bucket as an in-memory map) ----
const objects = new Map();
const mode = {};
const storageLog = [];
function fakeSupabase() {
    return { storage: { from(bucket) {
        assert.equal(bucket, 'documentos-tca');
        return {
            async download(key) { storageLog.push(['download', key]); const b = objects.get(key); return b ? { data: new Blob([b]), error: null } : { data: null, error: { message: 'Object not found' } }; },
            async upload(key, body, options) {
                storageLog.push(['upload', key]);
                assert.equal(options.upsert, false); assert.equal(options.contentType, 'application/pdf');
                if (objects.has(key)) return { data: null, error: { message: 'The resource already exists', statusCode: '409' } };
                objects.set(key, Buffer.from(body));
                if (mode.ambiguousUpload) { mode.ambiguousUpload = false; return { data: null, error: { message: 'Gateway timeout after write' } }; }
                return { data: { path: key }, error: null };
            },
            async remove(keys) { storageLog.push(['remove', ...keys]); for (const k of keys) objects.delete(k); return { data: keys.map(name => ({ name })), error: null }; },
            async exists(key) { // formato real do SDK: ausente => { data:false, error:StorageApiError 404 }
                return objects.has(key) ? { data: true, error: null } : { data: false, error: new StorageApiError('HTTP 404 error', 404, '404') };
            }
        };
    } } };
}

// ---- preparation through the SQL API (student role) ----
function createPreparation(tipo, bytes, { storedBytes = bytes } = {}) {
    const request = randomUUID();
    const name = tipo === DOCX ? 'trabalho.docx' : 'trabalho.pdf';
    const p = j(value(ids.student, `SELECT row_to_json(t) FROM sgtca.reservar_tentativa_documento(${lit(ids.project)},${lit(request)},${lit(name)},${lit(tipo)},${bytes.length},${lit(sha(bytes))}) t`));
    objects.set(p.chave_original, storedBytes);
    value(ids.student, `SELECT sgtca.concluir_recebimento_tentativa(${lit(ids.project)},${lit(p.id)},${lit(p.requisicao_upload)})`);
    return p;
}
const attemptState = id => query(`SELECT estado FROM sgtca.tentativas_documento WHERE id=${lit(id)}`);
const revision = id => query(`SELECT versao_controle FROM sgtca.tentativas_documento WHERE id=${lit(id)}`);
const executions = id => j(query(`SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.criada_em),'[]') FROM sgtca.execucoes_conversao_documento e WHERE e.id_tentativa=${lit(id)}`));
const conclusions = id => j(query(`SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.criada_em),'[]') FROM sgtca.conclusoes_conversao_documento c WHERE c.id_tentativa=${lit(id)}`));
const task = id => j(query(`SELECT row_to_json(t) FROM sgtca.tarefas_inspecao_documento t WHERE t.id_tentativa=${lit(id)}`));
const dockerNames = () => execFileSync(DOCKER, [...DOCKER_HOST_ARGS, 'container', 'ls', '--all', '--filter', 'name=^/sgtca-', '--format', '{{.Names}}'], { encoding: 'utf8' }).trim();

async function main() {
    // ---- images (synthetic only; resolved to immutable IDs) ----
    let [converterId, inspectorId] = process.argv.slice(2);
    const resolveTag = tag => execFileSync(DOCKER, [...DOCKER_HOST_ARGS, 'image', 'inspect', tag, '--format', '{{.Id}}'], { encoding: 'utf8' }).trim();
    converterId ||= resolveTag('sgtca-converter:synthetic-test-only');
    inspectorId ||= resolveTag('sgtca-inspector:synthetic-test-only');
    assert.match(converterId, /^sha256:[a-f0-9]{64}$/); assert.match(inspectorId, /^sha256:[a-f0-9]{64}$/); assert.notEqual(converterId, inspectorId);
    report.images = { converter: { id: converterId, synthetic: !IMAGES_OFFICIAL, antimalware: IMAGES_OFFICIAL }, inspector: { id: inspectorId, synthetic: !IMAGES_OFFICIAL, antimalware: IMAGES_OFFICIAL } };

    // ---- database ----
    assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
    report.postgresql = query('SHOW server_version;', 'postgres');
    query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
    query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
    query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
    query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
    const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
    report.migrations = [];
    for (const file of migrations) {
        report.stage = file;
        if (file.startsWith('202610060038')) {
            query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
              (${lit(ids.student)},'Aluno sintético',${lit(ids.student + '@example.test')},'aluno'),
              (${lit(ids.teacher)},'Orientador sintético',${lit(ids.teacher + '@example.test')},'professor');
              INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(ids.project)},${lit(ids.student)},${lit(ids.teacher)},'Projeto sintético','em_producao');
              INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES
              (${lit(ids.student)},'aluno','global','Fixture sintética local 044'),(${lit(ids.teacher)},'professor_orientador','global','Fixture sintética local 044');`);
            const campaign = query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
            const stage = query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
            query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas)
              VALUES(${lit(ids.offer)},${lit(campaign)},${lit(stage)},${lit(ids.teacher)},'Orientador sintético 044',10,1);
              INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado)
              VALUES(${lit(ids.inscription)},${lit(campaign)},${lit(ids.offer)},${lit(ids.student)},${lit(randomUUID())},${lit(ids.project)});`);
        }
        const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
        query(source); report.migrations.push({ file, sha256: sha(source) });
    }
    assert.ok(migrations.includes('202611020051_docx_conversion_integration.sql'));
    assert.equal(query('SELECT docx_habilitado FROM sgtca.configuracao_preparacao_documento'), 'f', 'default stays off');
    query('UPDATE sgtca.configuracao_preparacao_documento SET capacidade=10, docx_habilitado=true');

    for (const name of Object.keys(process.env)) if (/^PG/i.test(name)) delete process.env[name];
    process.env.PGPASSFILE = PASSFILE;
    const admin = new Client(configuration({ database, testDatabase: database }));
    await admin.connect();
    let roles = false;
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'sgtca-docx-worker-'));
    await fsp.chmod(tempRoot, 0o700);
    await require('../../tests/helpers/document-worker-private-temp').secureTestTempRoot(tempRoot); // no-op outside Windows
    let workerPool, cleanupPool;
    try {
        for (const login of [workerLogin, cleanupLogin]) {
            await admin.query(`CREATE ROLE ${login} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${lit(password)}`);
            await admin.query(`GRANT CONNECT ON DATABASE ${database} TO ${login}`);
        }
        roles = true;
        await admin.query(`GRANT sgtca_document_worker TO ${workerLogin}`);
        await admin.query(`GRANT sgtca_upload_maintenance TO ${cleanupLogin}`);
        await admin.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
        const base = { host: '127.0.0.1', port: 55432, password, database, ssl: false, max: 2 };
        workerPool = new Pool({ ...base, user: workerLogin }); workerPool.on('error', () => {});
        cleanupPool = new Pool({ ...base, user: cleanupLogin }); cleanupPool.on('error', () => {});

        // ---- runtime under test: real runtime, real Docker/containers, real PostgreSQL queue, in-memory Storage ----
        const marks = {};
        const counters = { reserve: 0, finish: 0, query: 0, claimOptions: [] };
        function instrumentedQueue({ pool }) {
            const q = createDocumentWorkerPostgresQueue({ pool });
            return Object.freeze({
                claim: async options => { counters.claimOptions.push(options); const t = await q.claim(options); marks.claimReturned = performance.now(); return t; },
                finish: q.finish,
                reserveConversion: async a => { counters.reserve++; marks.reserve = performance.now(); return q.reserveConversion(a); },
                finishConversion: async c => {
                    counters.finish++; marks.finishStart = performance.now();
                    if (mode.finishUnavailable) throw new Error('synthetic database outage before commit');
                    const r = await q.finishConversion(c);
                    marks.finishEnd = performance.now();
                    if (mode.ambiguousCommit) { mode.ambiguousCommit = false; throw new Error('synthetic connection reset after COMMIT'); }
                    return r;
                },
                queryConversion: async k => { counters.query++; /* a 1a consulta de cada rodada e a checagem de posse antes da escrita: a indisponibilidade simulada vale so depois dela */ if (mode.queryUnavailable && counters.query >= 2) throw new Error('synthetic outage'); return q.queryConversion(k); }
            });
        }
        class WorkerPool extends Pool { constructor() { super({ ...base, user: workerLogin }); } }
        const config = converterImageId => ({ tempRoot, dockerPath: DOCKER, imageId: inspectorId, converterImageId, maxDatabaseAgeHours: 24,
            databaseUrl: 'injected', storageUrl: 'http://127.0.0.1:1', storageKey: 'injected' });
        const runtime = converterImageId => createRuntime({ Pool: WorkerPool, createClient: () => fakeSupabase(),
            loadConfig: async () => config(converterImageId), createQueue: instrumentedQueue,
            processDocument: args => processOneDocument({ ...args, clock: mode.clock }) });
        async function run(converterImageId = converterId) {
            for (const k of Object.keys(marks)) delete marks[k];
            counters.reserve = counters.finish = counters.query = 0; counters.claimOptions = [];
            const started = performance.now();
            const outcome = await runtime(converterImageId).run({});
            const total = performance.now() - started;
            assert.deepEqual(await fsp.readdir(tempRoot), [], 'temporary files and locks removed');
            assert.equal(dockerNames(), '', 'no sgtca container left behind');
            return { outcome, totalMs: Math.round(total), workMs: marks.finishEnd && marks.claimReturned ? Math.round(marks.finishEnd - marks.claimReturned) : null };
        }
        const stable = [];

        await check('role isolation: worker login cannot read tables; maintenance login is not a worker', async () => {
            await assert.rejects(() => workerPool.query('SELECT * FROM sgtca.execucoes_conversao_documento'), e => e.code === '42501');
            await assert.rejects(() => cleanupPool.query('SELECT sgtca.reservar_conversao_documento(NULL,NULL)'), e => e.code === '42501');
        });

        // ---- S1: clean DOCX, end to end ----
        let s1;
        await check('clean DOCX: pronta_previa, derived object at the exact key, evidence stored, preview authorized, confirmation creates the official version', async () => {
            const bytes = goodDocx('s1');
            s1 = createPreparation(DOCX, bytes);
            const r = await run();
            report.timings.cleanDocx = { ...r, note: 'wall-clock of the whole runtime run (inspector preflight, converter preflight, conversion, independent inspection, upload, SQL conclusion); workMs = claim-to-conclusion window counted against the 240s budget' };
            assert.equal(r.outcome.status, 'limpo');
            assert.equal(attemptState(s1.id), 'pronta_previa');
            const [x] = executions(s1.id);
            assert.equal(executions(s1.id).length, 1);
            assert.equal(x.estado, 'aprovada');
            assert.equal(x.chave_pdf, `${ids.project}/${s1.id}/conversoes/${x.id}/documento.pdf`);
            const pdf = objects.get(x.chave_pdf);
            assert.ok(pdf && pdf.subarray(0, 5).toString('latin1') === '%PDF-');
            const result = j(query(`SELECT to_jsonb(r) FROM sgtca.resultados_conversao_documento r WHERE r.id_execucao=${lit(x.id)}`));
            assert.equal(result.sha256_pdf, sha(pdf)); assert.equal(Number(result.tamanho_pdf), pdf.length); assert.equal(result.sha256_original, sha(bytes));
            assert.ok(result.paginas_pdf >= 2);
            assert.equal(result.imagem_sha256, converterId.slice(7));
            assert.deepEqual(Object.keys(result.evidencia).sort(), ['base_em', 'base_versao', 'clamav', 'imagem_sha256', 'libreoffice', 'ooxml_valido', 'original_antimalware', 'pdf_antimalware', 'pdf_estrutura', 'qpdf']);
            report.evidenceSample = { ...result.evidencia, note: 'synthetic image: unsigned test database, not antimalware evidence' };
            assert.equal(task(s1.id).estado, 'concluida');
            const upload = storageLog.filter(([op, key]) => op === 'upload' && key === x.chave_pdf);
            assert.equal(upload.length, 1);
            // preview of the derivative authorized by SQL for the student
            const prev = j(value(ids.student, `SELECT row_to_json(t) FROM sgtca.autorizar_previa_tentativa_v2(${lit(ids.project)},${lit(s1.id)}) t`));
            assert.equal(prev.artefato, 'pdf_derivado'); assert.equal(prev.chave_entrega, x.chave_pdf); assert.equal(prev.sha256_entrega, sha(pdf));
            assert.equal(prev.tipo_entrega, PDF); assert.equal(prev.id_execucao, x.id);
            // explicit confirmation promotes original + derivative without moving objects
            const done = j(value(ids.student, `SELECT sgtca.confirmar_tentativa_documento(${lit(ids.project)},${lit(s1.id)},${lit(randomUUID())},${revision(s1.id)})`));
            assert.equal(done.tentativa.estado, 'confirmada');
            const version = j(query(`SELECT to_jsonb(v) FROM public.versoes_projeto v WHERE v.id_tentativa_origem=${lit(s1.id)}`));
            assert.equal(version.chave_original, s1.chave_original); assert.equal(version.tipo_original, DOCX);
            assert.equal(version.chave_pdf, x.chave_pdf); assert.equal(version.sha256_pdf, sha(pdf)); assert.equal(version.id_conversao_aprovada, x.id);
            assert.equal(Number(version.tamanho_pdf), pdf.length);
            assert.ok(objects.has(version.chave_original) && objects.has(version.chave_pdf));
            report.officialVersion = { tipo_original: version.tipo_original, derivadoNaChaveExata: true, originalPreservado: true };
        });

        // ---- S2: macro ----
        await check('DOCX with macro is rejected by the converter (conteudo_ativo): attempt rejeitada, no derived object, execution abandoned', async () => {
            const p = createPreparation(DOCX, macroDocx());
            const r = await run();
            report.timings.macroDocx = r;
            assert.equal(r.outcome.status, 'rejeitado');
            assert.equal(attemptState(p.id), 'rejeitada');
            const [x] = executions(p.id);
            assert.equal(x.estado, 'abandonada');
            assert.equal(objects.has(x.chave_pdf), false);
            assert.equal(conclusions(p.id).length, 1);
            assert.equal(conclusions(p.id)[0].resultado, 'rejeitado'); assert.equal(conclusions(p.id)[0].motivo, 'conteudo_ativo');
        });

        // ---- S3: ambiguous commit ----
        await check('ambiguous commit: result confirmed by consultar_resultado_conversao; one execution, one conclusion, no second conversion', async () => {
            const p = createPreparation(DOCX, goodDocx('s3'));
            mode.ambiguousCommit = true;
            const r = await run();
            assert.equal(r.outcome.status, 'limpo');
            assert.equal(counters.reserve, 1); assert.equal(counters.finish, 1);
            // 1 consulta de posse antes da escrita + 1 consulta que resolve o commit ambiguo.
            assert.equal(counters.query, 2);
            assert.equal(executions(p.id).length, 1); assert.equal(conclusions(p.id).length, 1);
            assert.equal(attemptState(p.id), 'pronta_previa');
            stable.push(executions(p.id)[0].chave_pdf);
            report.timings.ambiguousCommit = r;
        });

        // ---- S4: ambiguous upload ----
        await check('ambiguous upload (object written, error returned): read-back verifies hash/size before concluding', async () => {
            const p = createPreparation(DOCX, goodDocx('s4'));
            mode.ambiguousUpload = true;
            const before = storageLog.length;
            const r = await run();
            assert.equal(r.outcome.status, 'limpo');
            const [x] = executions(p.id);
            const ops = storageLog.slice(before).filter(([, key]) => key === x.chave_pdf).map(([op]) => op);
            assert.deepEqual(ops, ['upload', 'download']);
            assert.equal(attemptState(p.id), 'pronta_previa');
            stable.push(x.chave_pdf);
        });

        // ---- S5: swapped original ----
        await check('swapped original bytes: rejeitado/hash_divergente, nothing converted, no derived object', async () => {
            const declared = goodDocx('s5-declared');
            const p = createPreparation(DOCX, declared, { storedBytes: goodDocx('s5-swapped') });
            const r = await run();
            assert.equal(r.outcome.status, 'rejeitado');
            assert.equal(attemptState(p.id), 'rejeitada');
            assert.equal(conclusions(p.id)[0].motivo, 'hash_divergente');
            assert.equal(objects.has(executions(p.id)[0].chave_pdf), false);
        });

        // ---- S6: no converter image: DOCX is not claimed, no attempt is spent ----
        await check('without a converter image the queue is asked for PDF only: repeated cycles leave the DOCX task pending with zero attempts; it succeeds once configured', async () => {
            const p = createPreparation(DOCX, goodDocx('s6'));
            for (let cycle = 0; cycle < 4; cycle++) {
                const r = await run(null);
                assert.equal(r.outcome.status, 'idle');
                assert.deepEqual(counters.claimOptions, [{ aceitaDocx: false }]);
            }
            assert.equal(attemptState(p.id), 'quarentena');
            assert.equal(task(p.id).estado, 'pendente'); assert.equal(task(p.id).tentativas, 0);
            assert.equal(executions(p.id).length, 0); assert.equal(conclusions(p.id).length, 0);
            const r2 = await run();
            assert.deepEqual(counters.claimOptions, [{ aceitaDocx: true }]);
            assert.equal(r2.outcome.status, 'limpo');
            assert.equal(task(p.id).tentativas, 1);
            assert.equal(attemptState(p.id), 'pronta_previa');
            stable.push(executions(p.id)[0].chave_pdf);
        });

        // ---- S6b: a failed converter preflight behaves like no converter ----
        await check('converter preflight failure (bogus image ID) keeps DOCX pending and unspent while PDF would still be served', async () => {
            const p = createPreparation(DOCX, goodDocx('s6b'));
            const r = await run(`sha256:${'9'.repeat(64)}`);
            assert.equal(r.outcome.status, 'idle');
            assert.deepEqual(counters.claimOptions, [{ aceitaDocx: false }]);
            assert.equal(task(p.id).estado, 'pendente'); assert.equal(task(p.id).tentativas, 0);
            const pdfAttempt = createPreparation(PDF, minimalPdf('s6b'));
            const served = await run(`sha256:${'9'.repeat(64)}`);
            assert.equal(served.outcome.status, 'limpo');
            assert.equal(attemptState(pdfAttempt.id), 'pronta_previa');
            assert.equal(task(p.id).tentativas, 0);
            const ok = await run();
            assert.equal(ok.outcome.status, 'limpo');
            stable.push(executions(p.id)[0].chave_pdf);
        });

        // ---- S6c: conversion that exhausts its slice ----
        await check('conversion that consumes its whole slice (budget nearly spent) leaves no container, no .pending/.blocked and no derived object; retry succeeds', async () => {
            const p = createPreparation(DOCX, goodDocx('s6c'));
            // Everything after the claim "happens" 118.6s later.
            // Frozen clock: remaining = 240s - 118.6s = 121.4s, so the conversion slice is exactly 11.4s (container deadline 1.4s).
            let start;
            mode.clock = () => { if (start === undefined) { start = performance.now(); return start; } return start + 118600; };
            const r = await run();
            mode.clock = undefined;
            assert.equal(r.outcome.status, 'falha_transitoria');
            assert.equal(conclusions(p.id)[0].motivo, 'timeout');
            assert.equal(task(p.id).estado, 'pendente'); assert.equal(task(p.id).tentativas, 1);
            assert.equal(objects.has(executions(p.id)[0].chave_pdf), false);
            assert.equal(executions(p.id)[0].estado, 'abandonada');
            // run() already asserted: tempRoot empty (no lock, no .sgtca-blocks/.pending) and no sgtca-* container
            query(`UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id_tentativa=${lit(p.id)}`);
            const again = await run();
            assert.equal(again.outcome.status, 'limpo');
            assert.equal(executions(p.id).length, 2);
            stable.push(executions(p.id)[1].chave_pdf);
        });

        // ---- S7: direct PDF unchanged ----
        await check('direct PDF keeps the existing protocol and evidence (no conversion, no derived object)', async () => {
            const bytes = minimalPdf('s7');
            const p = createPreparation(PDF, bytes);
            const before = counters.reserve;
            const r = await run();
            assert.equal(r.outcome.status, 'limpo'); assert.equal(counters.reserve, 0); assert.equal(before >= 0, true);
            assert.equal(attemptState(p.id), 'pronta_previa');
            assert.equal(executions(p.id).length, 0);
            assert.equal(query(`SELECT evidencia::text FROM sgtca.resultados_inspecao_documento WHERE id_tentativa=${lit(p.id)}`).replace(/\s/g, ''), '{"antimalware":"limpo","estrutura_pdf":true}');
            report.timings.directPdf = r;
        });

        // ---- S8: abandoned derivative (conclusion never reaches the database) ----
        let abandoned;
        await check('upload followed by an unresolvable conclusion leaves a reserved execution and a derived object (runtime reports indisponivel)', async () => {
            abandoned = createPreparation(DOCX, goodDocx('s8'));
            mode.finishUnavailable = true; mode.queryUnavailable = true;
            const r = await run();
            mode.finishUnavailable = false; mode.queryUnavailable = false;
            assert.equal(r.outcome.status, 'indisponivel');
            const [x] = executions(abandoned.id);
            assert.equal(x.estado, 'reservada'); assert.ok(objects.has(x.chave_pdf));
            assert.equal(conclusions(abandoned.id).length, 0);
            abandoned.exec = x;
            // The lease ends; the student discards the attempt (cancels the task).
            query(`UPDATE sgtca.tarefas_inspecao_documento SET posse_ate=clock_timestamp()-interval '1 second' WHERE id_tentativa=${lit(abandoned.id)}`);
            value(ids.student, `SELECT sgtca.descartar_tentativa_documento(${lit(ids.project)},${lit(abandoned.id)},${lit(randomUUID())},${revision(abandoned.id)})`);
        });

        // ---- S9: approved derivative of a discarded attempt ----
        let discarded;
        await check('approved derivative of a discarded attempt becomes cleanup-eligible', async () => {
            discarded = createPreparation(DOCX, goodDocx('s9'));
            assert.equal((await run()).outcome.status, 'limpo');
            value(ids.student, `SELECT sgtca.descartar_tentativa_documento(${lit(ids.project)},${lit(discarded.id)},${lit(randomUUID())},${revision(discarded.id)})`);
            assert.equal(attemptState(discarded.id), 'descartada');
            discarded.exec = executions(discarded.id)[0];
            assert.ok(objects.has(discarded.exec.chave_pdf));
        });

        // ---- cleanup script ----
        await check('maintenance script removes abandoned/discarded derivatives by exact key, confirms absence, preserves official and pending-preview objects', async () => {
            const [s1x] = executions(s1.id);
            query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_nao_antes=clock_timestamp()-interval '1 second',limpeza_proxima_em=NULL WHERE estado<>'aprovada' OR id IN (${lit(discarded.exec.id)})`);
            query(`UPDATE sgtca.tentativas_documento SET limpeza_nao_antes=clock_timestamp()-interval '1 second' WHERE id=${lit(discarded.id)}`);
            const expectedRemoved = new Set([abandoned.exec.chave_pdf, discarded.exec.chave_pdf]);
            const lines = [];
            class CleanupPool extends Pool { constructor() { super({ ...base, user: cleanupLogin }); } }
            const before = storageLog.length;
            let guard = 0, removedTotal = 0;
            // The script drains up to its per-run limit; run until it reports no work.
            for (; guard < 5; guard++) {
                const code = await cleanupMain({ env: {}, stdout: { write: l => lines.push(JSON.parse(l)) }, Pool: CleanupPool,
                    createClient: () => fakeSupabase(), loadConfig: async () => ({ databaseUrl: 'x', storageUrl: 'http://127.0.0.1:1', storageKey: 'k' }) });
                assert.equal(code, 0);
                removedTotal += lines.at(-1).removed;
                if (lines.at(-1).removed === 0) break;
            }
            assert.ok(removedTotal >= 2, 'at least the abandoned and the discarded derivative were handled: ' + removedTotal);
            for (const key of expectedRemoved) assert.equal(objects.has(key), false, 'removed: ' + key);
            // only exact derived keys were ever removed
            const removes = storageLog.slice(before).filter(([op]) => op === 'remove');
            assert.ok(removes.every(([, key]) => /\/conversoes\/[0-9a-f-]{36}\/documento\.pdf$/.test(key) && !/original\./.test(key)));
            // official + still-previewable derivatives untouched; originals untouched
            assert.ok(objects.has(s1x.chave_pdf)); for (const key of stable) assert.ok(objects.has(key), 'preserved: ' + key);
            assert.ok(objects.has(s1.chave_original));
            assert.equal(query(`SELECT limpeza_ultima_em IS NULL FROM sgtca.execucoes_conversao_documento WHERE id=${lit(s1x.id)}`), 't');
            assert.equal(query(`SELECT limpeza_ultima_em IS NOT NULL FROM sgtca.execucoes_conversao_documento WHERE id=${lit(abandoned.exec.id)}`), 't');
            assert.equal(query(`SELECT limpeza_ultima_em IS NOT NULL FROM sgtca.execucoes_conversao_documento WHERE id=${lit(discarded.exec.id)}`), 't');
            for (const line of lines) { assert.deepEqual(Object.keys(line).sort(), ['failed', 'removed', 'status']); assert.equal(line.failed, 0); }
            report.cleanup = { runs: lines.length, removedTotal };
            // Absence attested three times (>=1h apart in production; time forced here) is terminal.
            for (let round = 0; round < 3; round++) {
                query(`UPDATE sgtca.execucoes_conversao_documento SET limpeza_proxima_em=clock_timestamp()-interval '1 second' WHERE limpeza_concluida_em IS NULL AND limpeza_confirmacoes>0`);
                const code = await cleanupMain({ env: {}, stdout: { write: l => lines.push(JSON.parse(l)) }, Pool: CleanupPool,
                    createClient: () => fakeSupabase(), loadConfig: async () => ({ databaseUrl: 'x', storageUrl: 'http://127.0.0.1:1', storageKey: 'k' }) });
                assert.equal(code, 0);
            }
            assert.equal(query(`SELECT limpeza_confirmacoes||'|'||(limpeza_concluida_em IS NOT NULL) FROM sgtca.execucoes_conversao_documento WHERE id=${lit(abandoned.exec.id)}`), '3|true');
            assert.equal(query(`SELECT limpeza_concluida_em IS NULL AND limpeza_confirmacoes=0 FROM sgtca.execucoes_conversao_documento WHERE id=${lit(s1x.id)}`), 't');
            const idle = []; await cleanupMain({ env: {}, stdout: { write: l => idle.push(JSON.parse(l)) }, Pool: CleanupPool,
                createClient: () => fakeSupabase(), loadConfig: async () => ({ databaseUrl: 'x', storageUrl: 'http://127.0.0.1:1', storageKey: 'k' }) });
            assert.equal(idle[0].removed, 0, 'terminal executions leave the queue');
        });

        await check('no unresolved processing blocks, containers or temporary files remain', async () => {
            assert.deepEqual(await fsp.readdir(tempRoot), []);
            assert.equal(dockerNames(), '');
            assert.equal(query("SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE estado='em_execucao'"), '0');
        });
        report.ok = true;
    } finally {
        report.stage = 'teardown';
        try { await workerPool?.end(); await cleanupPool?.end(); } catch { /* ignore */ }
        if (roles) for (const login of [workerLogin, cleanupLogin]) {
            await admin.query(`REVOKE CONNECT ON DATABASE ${database} FROM ${login}`).catch(() => {});
            await admin.query(`DROP ROLE ${login}`).catch(e => { report.roleDropFailure = e.code; });
        }
        await admin.end();
        await fsp.rm(tempRoot, { recursive: true, force: true });
    }
}
main().catch(e => { report.ok = false; report.error = String(e.message).slice(0, 600); process.exitCode = 1; console.error(e.stack || e.message); }).finally(() => {
    report.harnessSha256 = sha(fs.readFileSync(__filename));
    report.completedAt = new Date().toISOString();
    fs.mkdirSync(path.join(root, '.local-test-output'), { recursive: true });
    fs.writeFileSync(path.join(root, '.local-test-output', 'docx-worker-sql.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ database, ok: report.ok, checks: report.checks.length, timings: report.timings }));
});
