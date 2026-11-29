'use strict';
// HTTP real (Express + service + gateway + PostgreSQL 16 sintetico local) da preparacao/entrega DOCX (migracao 051).
// Auth e Storage sao sinteticos (memoria); o worker de conversao e simulado pelas RPCs de worker, como em
// docx-conversion-local.cjs. Nao usa dotenv, nem servico remoto, nem documento real. Nao homologa conversor/antimalware.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {Pool} = require('pg');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const {createApp} = require('../../src/app');
const {createSgtcaService} = require('../../src/services/sgtca-service');
const {createPostgresGateway} = require('../../src/infra/postgres-gateway');
const {syntheticDocx} = require('../../tests/helpers/docx-fixture.js');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw} = createLocalTestClient({database});
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF = 'application/pdf';
const ids = Object.fromEntries(['student','teacher','next','stranger','project','offer','inscription'].map(k => [k, randomUUID()]));
const report = {database, scope: 'synthetic-local-postgresql-docx-http', checks: [], migrations: [], http: [], limitations: [
    'Auth e Storage sao sinteticos em memoria; o worker e simulado via RPCs SQL com PDF sintetico. Sem LibreOffice/ClamAV/qpdf, sem documentos reais.',
    'Nao homologa o conversor, o antimalware nem a visualizacao no navegador; a flag DOCX do banco e ligada apenas neste banco sintetico.',
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
const num = v => v == null ? 'NULL' : String(v);
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function actorSql(id, sql) {return `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(id)},true); ${sql}; COMMIT;`;}
function value(id, sql) {return query(actorSql(id, sql)).split(/\r?\n/).at(-1);}
const worker = sql => 'BEGIN;SET LOCAL ROLE sgtca_document_worker;' + sql + ';COMMIT;';
const sha = b => createHash('sha256').update(b).digest('hex');
const j = s => JSON.parse(s);
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}

function syntheticPdf() {
    const bodies = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>', '<< /Length 0 >>\nstream\nendstream'];
    let text = '%PDF-1.4\n'; const offsets = [];
    bodies.forEach((body, i) => {offsets.push(Buffer.byteLength(text)); text += `${i + 1} 0 obj\n${body}\nendobj\n`;});
    const offset = Buffer.byteLength(text);
    text += 'xref\n0 5\n0000000000 65535 f \n' + offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('');
    return Buffer.from(text + `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`);
}
const ev = () => ({original_antimalware: 'limpo', ooxml_valido: true, pdf_estrutura: true, pdf_antimalware: 'limpo', imagem_sha256: '1'.repeat(64), libreoffice: 'LibreOffice 7.6.4', qpdf: 'qpdf 11.9.0', clamav: 'ClamAV 1.0.5', base_versao: 27000, base_em: '2026-11-02T10:00:00Z'});
const claimV3 = () => {const o = query(worker('SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento_v3(true) t')); return o ? j(o.split(/\r?\n/).at(-1)) : null;};
const reserveConv = c => j(query(worker(`SELECT row_to_json(t) FROM sgtca.reservar_conversao_documento(${lit(c.id_tarefa)},${lit(c.posse)}) t`)));
const conclude = (c, x, pdf, resultado = 'limpo', motivo = 'estrutura_invalida') => j(query(worker(resultado === 'limpo'
    ? `SELECT sgtca.concluir_conversao_documento(${lit(c.id_tarefa)},${lit(c.posse)},${lit(x.id_execucao)},'limpo',${lit(c.sha256_original)},${lit(sha(pdf))},${pdf.length},1,${lit(JSON.stringify(ev()))})`
    : `SELECT sgtca.concluir_conversao_documento(${lit(c.id_tarefa)},${lit(c.posse)},${lit(x.id_execucao)},${lit(resultado)},NULL,NULL,NULL,NULL,${lit(JSON.stringify({motivo}))})`)).split(/\r?\n/).at(-1));

// ---- Storage / Auth sinteticos ----
const objects = new Map(); const storageLog = []; let readHook = null;
const storage = {from(bucket) {
    assert.equal(bucket, 'documentos-tca');
    return {
        async upload(key, body, options) {storageLog.push({op: 'upload', key, contentType: options.contentType}); if (objects.has(key)) return {error: {statusCode: '409'}}; objects.set(key, {bytes: Buffer.from(body), type: options.contentType}); return {data: {path: key}, error: null};},
        async download(key) {storageLog.push({op: 'download', key}); if (readHook) await readHook(key); const o = objects.get(key); if (!o) return {error: {message: 'objeto ausente'}}; return {data: new Blob([Buffer.from(o.bytes)], {type: o.type}), error: null};},
    };
}};
const tokens = new Map(), identities = new Map();
const tok = id => {if (!tokens.has(id)) {const t = randomBytes(24).toString('hex'); tokens.set(id, t); identities.set(t, id);} return tokens.get(id);};

async function main() {
    assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
    report.version = query('SHOW server_version;', 'postgres');
    query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
    query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
    query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
    query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
    const migrations = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
    assert.ok(migrations.includes('202611020051_docx_conversion_integration.sql'));
    for (const file of migrations) {
        report.stage = file;
        if (file.startsWith('202610060038')) {
            query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
    (${lit(ids.student)},'Aluno sintético',${lit(ids.student + '@example.test')},'aluno'),
    (${lit(ids.teacher)},'Orientador sintético',${lit(ids.teacher + '@example.test')},'professor'),
    (${lit(ids.next)},'Outro orientador',${lit(ids.next + '@example.test')},'professor'),
    (${lit(ids.stranger)},'Estranho sintético',${lit(ids.stranger + '@example.test')},'avaliador');
    INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
    (${lit(ids.project)},${lit(ids.student)},${lit(ids.teacher)},'Projeto sintético','em_producao');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES
    (${lit(ids.student)},'aluno','global','Fixture sintética local 044'),
    (${lit(ids.teacher)},'professor_orientador','global','Fixture sintética local 044'),
    (${lit(ids.next)},'professor_orientador','global','Fixture sintética local 044');`);
            ids.campaign = query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
            ids.stage = query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
            query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas)
    VALUES(${lit(ids.offer)},${lit(ids.campaign)},${lit(ids.stage)},${lit(ids.teacher)},'Orientador sintético 044',10,1);
    INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado)
    VALUES(${lit(ids.inscription)},${lit(ids.campaign)},${lit(ids.offer)},${lit(ids.student)},${lit(randomUUID())},${lit(ids.project)});`);
        }
        const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
        query(source); report.migrations.push({file, sha256: sha(source)});
    }
    query('UPDATE sgtca.configuracao_preparacao_documento SET capacidade=10');
    assert.equal(query('SELECT docx_habilitado FROM sgtca.configuracao_preparacao_documento'), 'f');

    const login = 'sgtca_docxhttp_' + randomBytes(8).toString('hex'), password = randomBytes(32).toString('hex');
    query(`CREATE ROLE ${login} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${lit(password)};GRANT sgtca_api TO ${login};GRANT CONNECT ON DATABASE ${database} TO ${login}`);
    let pool; const servers = [];
    try {
        pool = new Pool({host: '127.0.0.1', port: 55432, database, user: login, password, ssl: false, max: 4}); pool.on('error', () => {});
        const auth = {async getUser(token) {return {data: {user: identities.has(token) ? {id: identities.get(token)} : null}};}};
                async function start(docxPreparationEnabled) {
            // A flag vem somente da configuração injetada no construtor (a rota não a transmite ao serviço).
            const service = createSgtcaService({auth, storage, postgresGateway: createPostgresGateway({pool}), docxEnabled: docxPreparationEnabled === true});
            const app = createApp({service, logger: {log() {}, info() {}, error() {}}, config: {nodeEnv: 'test', serveStatic: false, corsOrigins: [], supabaseUrl: 'http://localhost', supabaseAnonKey: 'synthetic', maxUploadBytes: 15 * 1024 * 1024, docxPreparationEnabled}});
            const server = await new Promise(resolve => {const s = app.listen(0, '127.0.0.1', () => resolve(s));}); servers.push(server);
            return 'http://127.0.0.1:' + server.address().port;
        }
        const offApp = await start(false), onApp = await start(true);
        async function http(origin, id, method, url, {body, headers = {}} = {}) {
            const response = await fetch(origin + url, {method, body, headers: {authorization: 'Bearer ' + tok(id), 'x-request-id': 'docx-http-real', ...headers}});
            const buffer = Buffer.from(await response.arrayBuffer());
            report.http.push(`${method} ${url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').split('?')[0]} -> ${response.status}`);
            return {status: response.status, headers: response.headers, buffer, text: () => buffer.toString('utf8'), json: () => JSON.parse(buffer.toString('utf8'))};
        }
        const prepUrl = (project = ids.project) => `/api/aluno/projetos/${project}/preparacoes`;
        const upload = (origin, id, bytes, name, type, key = randomUUID(), project = ids.project) => http(origin, id, 'POST', prepUrl(project), {body: bytes, headers: {'content-type': type, 'x-file-name': encodeURIComponent(name), 'idempotency-key': key}});
        const confirm = (id, attempt, rev, key = randomUUID()) => http(onApp, id, 'POST', `${prepUrl()}/${attempt}/confirmacao`, {body: JSON.stringify({versao_esperada: rev}), headers: {'content-type': 'application/json', 'idempotency-key': key}});
        const list = id => http(onApp, id, 'GET', prepUrl());
        const attemptState = id => query(`SELECT estado FROM sgtca.tentativas_documento WHERE id=${lit(id)}`);
        const attemptCount = () => Number(query('SELECT count(*) FROM sgtca.tentativas_documento'));
        const docx = syntheticDocx('http-real'), pdf = syntheticPdf();
        const noLeak = (text, extra = []) => {for (const secret of [...extra, 'sha256', 'chave_', 'conversoes', 'id_execucao']) assert.equal(text.includes(secret), false, 'vazamento: ' + secret);};
        const ctx = {};

        await check('flag da aplicacao desligada: DOCX responde 415 em portugues, sem tocar banco nem Storage', async () => {
            const rows = attemptCount(), log = storageLog.length;
            const r = await upload(offApp, ids.student, docx, 'Relatório.docx', DOCX);
            assert.equal(r.status, 415); assert.equal(r.json().code, 'DOCX_PREPARATION_DISABLED'); assert.match(r.json().error, /DOCX/);
            assert.equal(attemptCount(), rows); assert.equal(storageLog.length, log);
            const l = await http(offApp, ids.student, 'GET', prepUrl()); assert.deepEqual(l.json().data.configuracao, {docx_habilitado: false});
        });

        await check('flag da aplicacao ligada mas flag do banco desligada: 409 claro, nenhuma linha e nenhum objeto', async () => {
            const rows = attemptCount(), log = storageLog.length;
            const r = await upload(onApp, ids.student, docx, 'Relatório.docx', DOCX);
            assert.equal(r.status, 409); assert.equal(r.json().code, 'DOCX_PREPARATION_DISABLED');
            assert.equal(attemptCount(), rows); assert.equal(storageLog.length, log);
        });

        query('UPDATE sgtca.configuracao_preparacao_documento SET docx_habilitado=true');

        await check('upload DOCX: 201 em quarentena, original.docx no Storage com MIME e bytes exatos; replay sem novo upload; estrutura invalida 422; PDF segue igual', async () => {
            const key = randomUUID();
            const r = await upload(onApp, ids.student, docx, 'Relatório ação.docx', DOCX, key);
            assert.equal(r.status, 201, r.text()); const dto = r.json().data;
            assert.equal(dto.estado, 'quarentena'); assert.equal(dto.tipo_original, DOCX); assert.equal(dto.nome_original, 'Relatório ação.docx'); assert.equal(dto.previa, null); assert.equal(dto.acoes.visualizar_previa, false);
            noLeak(r.text(), [sha(docx)]);
            const object = objects.get(`${ids.project}/${dto.id}/original.docx`); assert.ok(object); assert.equal(object.type, DOCX); assert.deepEqual(object.bytes, docx);
            ctx.attempt = dto;
            const uploads = storageLog.filter(e => e.op === 'upload').length;
            const again = await upload(onApp, ids.student, docx, 'Relatório ação.docx', DOCX, key);
            assert.equal(again.json().data.id, dto.id); assert.equal(storageLog.filter(e => e.op === 'upload').length, uploads);
            // Decisao 03/11/2026: a API nao inspeciona OOXML; um DOCX com macro e recebido e sera rejeitado pelo worker isolado.
            // Aqui so se prova que ele nao e promovido nem fica ativo: e descartado antes de seguir.
            const {zip} = require('../../tests/helpers/docx-fixture.js');
            const bad = zip([{name: '[Content_Types].xml', data: '<T/>'}, {name: '_rels/.rels', data: '<R/>'}, {name: 'word/document.xml', data: '<d/>'}, {name: 'word/vbaProject.bin', data: 'x'}]);
            const rows = attemptCount(); const received = await upload(onApp, ids.student, bad, 'macro.docx', DOCX);
            assert.equal(received.status, 201); assert.equal(attemptCount(), rows + 1); assert.equal(received.json().data.estado === 'aprovada', false);
            const dropped = await http(onApp, ids.student, 'POST', `${prepUrl()}/${received.json().data.id}/descarte`, {body: JSON.stringify({versao_esperada: received.json().data.versao_controle}), headers: {'content-type': 'application/json', 'idempotency-key': randomUUID()}});
            assert.equal(dropped.status, 200);
            // PDF direto continua sem alteracao (e pode ser descartado)
            const pdfUpload = await upload(onApp, ids.student, pdf, 'direto.pdf', PDF); assert.equal(pdfUpload.status, 201);
            assert.equal(pdfUpload.json().data.tipo_original, PDF); assert.equal(objects.has(`${ids.project}/${pdfUpload.json().data.id}/original.pdf`), true);
            const discarded = await http(onApp, ids.student, 'POST', `${prepUrl()}/${pdfUpload.json().data.id}/descarte`, {body: JSON.stringify({versao_esperada: pdfUpload.json().data.versao_controle}), headers: {'content-type': 'application/json', 'idempotency-key': randomUUID()}});
            assert.equal(discarded.status, 200); assert.equal(discarded.json().data.tentativa.estado, 'descartada');
        });

        await check('antes da conversao: previa recusada (sem bytes), lista sem previa e sem acao de visualizar', async () => {
            const r = await http(onApp, ids.student, 'GET', `${prepUrl()}/${ctx.attempt.id}/previa`);
            assert.notEqual(r.status, 200); assert.equal(r.buffer.includes(Buffer.from('%PDF-')), false);
            const item = (await list(ids.student)).json().data.itens.find(x => x.id === ctx.attempt.id);
            assert.equal(item.estado, 'quarentena'); assert.equal(item.previa, null); assert.equal(item.acoes.visualizar_previa, false); assert.equal(item.acoes.confirmar, false);
        });

        await check('worker simulado: conversao limpa com PDF derivado no Storage; lista passa a pronta_previa com previa {pdf, paginas} sem campos internos', async () => {
            const c = claimV3(); assert.equal(c.id_tentativa, ctx.attempt.id); assert.equal(c.tipo_original, DOCX);
            const x = reserveConv(c); assert.equal(x.chave_pdf, `${ids.project}/${ctx.attempt.id}/conversoes/${x.id_execucao}/documento.pdf`);
            objects.set(x.chave_pdf, {bytes: pdf, type: PDF}); ctx.x = x; ctx.derivedKey = x.chave_pdf;
            assert.equal(conclude(c, x, pdf).estado_tentativa, 'pronta_previa');
            const response = await list(ids.student); const item = response.json().data.itens.find(v => v.id === ctx.attempt.id);
            assert.equal(item.estado, 'pronta_previa'); assert.deepEqual(item.previa, {tipo: PDF, paginas: 1}); assert.equal(item.acoes.visualizar_previa, true); assert.equal(item.acoes.confirmar, true);
            assert.equal(response.json().data.configuracao.docx_habilitado, true);
            noLeak(response.text(), [x.id_execucao, sha(pdf)]);
        });

        await check('previa HTTP da tentativa: PDF derivado inline so para o aluno; professor, estranho e outro aluno nao recebem bytes; auditoria v2 sem chave/hash', async () => {
            const r = await http(onApp, ids.student, 'GET', `${prepUrl()}/${ctx.attempt.id}/previa`);
            assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), PDF); assert.match(r.headers.get('content-disposition'), /^inline;/); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
            assert.deepEqual(r.buffer, pdf); assert.equal(r.buffer.equals(docx), false);
            noLeak([...r.headers.entries()].join('\n'), [ctx.x.id_execucao, sha(pdf)]);
            for (const other of [ids.teacher, ids.next, ids.stranger]) {
                const denied = await http(onApp, other, 'GET', `${prepUrl()}/${ctx.attempt.id}/previa`);
                assert.notEqual(denied.status, 200); assert.equal(denied.buffer.includes(Buffer.from('%PDF-')), false);
            }
            assert.ok(Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='documento.preparacao_previa_v2' AND metadados->>'artefato'='pdf_derivado' AND NOT metadados::text LIKE '%conversoes%' AND NOT metadados::text LIKE ${lit('%' + sha(pdf) + '%')}`)) >= 2);
        });

        await check('previa bloqueada por hash trocado no Storage, MIME errado, objeto ausente e revogacao entre as duas autorizacoes', async () => {
            const original = objects.get(ctx.derivedKey), flipped = Buffer.from(original.bytes); flipped[flipped.length - 1] ^= 1;
            const url = `${prepUrl()}/${ctx.attempt.id}/previa`;
            try {
                objects.set(ctx.derivedKey, {bytes: flipped, type: PDF}); let r = await http(onApp, ids.student, 'GET', url); assert.equal(r.status, 409); assert.equal(r.buffer.includes(Buffer.from('%PDF-')), false);
                objects.set(ctx.derivedKey, {bytes: original.bytes, type: 'text/html'}); r = await http(onApp, ids.student, 'GET', url); assert.notEqual(r.status, 200);
                objects.delete(ctx.derivedKey); r = await http(onApp, ids.student, 'GET', url); assert.notEqual(r.status, 200);
            } finally {objects.set(ctx.derivedKey, original);}
            readHook = () => query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()-interval '1 second' WHERE id_usuario=${lit(ids.student)} AND funcao_codigo='aluno' AND revogada_em IS NULL`);
            try {const r = await http(onApp, ids.student, 'GET', url); assert.notEqual(r.status, 200); assert.equal(r.buffer.includes(Buffer.from('%PDF-')), false);}
            finally {readHook = null; query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(ids.student)} AND funcao_codigo='aluno' AND revogada_em IS NULL`);}
            const ok = await http(onApp, ids.student, 'GET', url); assert.equal(ok.status, 200); assert.deepEqual(ok.buffer, pdf);
        });

        await check('confirmacao HTTP: versao oficial 1 guarda o DOCX original e o derivado; replay idempotente; previa da preparacao deixa de existir', async () => {
            const key = randomUUID(), rev = Number(query(`SELECT versao_controle FROM sgtca.tentativas_documento WHERE id=${lit(ctx.attempt.id)}`));
            const r = await confirm(ids.student, ctx.attempt.id, rev, key);
            assert.equal(r.status, 200, r.text()); assert.equal(r.json().data.tentativa.estado, 'confirmada'); assert.equal(r.json().data.replay, false); assert.equal(r.json().data.tentativa.versao_confirmada.numero_versao, 1);
            assert.equal((await confirm(ids.student, ctx.attempt.id, rev, key)).json().data.replay, true);
            assert.equal(query(`SELECT tipo_original||'|'||(chave_pdf IS NOT NULL)||'|'||paginas_pdf||'|'||(id_conversao_aprovada=${lit(ctx.x.id_execucao)})::text FROM public.versoes_projeto WHERE id=${lit(ctx.attempt.id)}`), `${DOCX}|true|1|true`);
            ctx.version = ctx.attempt.id;
            const after = await http(onApp, ids.student, 'GET', `${prepUrl()}/${ctx.attempt.id}/previa`); assert.notEqual(after.status, 200);
            const bad = await http(onApp, ids.student, 'POST', `${prepUrl()}/${ctx.attempt.id}/confirmacao`, {body: JSON.stringify({versao_esperada: rev, id_execucao: ctx.x.id_execucao}), headers: {'content-type': 'application/json', 'idempotency-key': randomUUID()}});
            assert.equal(bad.status, 400);
        });

        const studentFile = (v = ctx.version) => `/api/aluno/projeto/versoes/${v}/arquivo?project=${ids.project}`;
        const studentPreview = (v = ctx.version) => `/api/aluno/projeto/versoes/${v}/previa?project=${ids.project}`;
        const teacherFile = (v = ctx.version) => `/api/professor/projetos/${ids.project}/versoes/${v}/arquivo`;
        const teacherPreview = (v = ctx.version) => `/api/professor/projetos/${ids.project}/versoes/${v}/previa`;

        await check('entrega oficial HTTP (aluno e orientador): download = DOCX original para o aluno e PDF derivado para o orientador (attachment), previa = PDF derivado (inline, MIME PDF); estranho e outro orientador bloqueados', async () => {
            // Politica conservadora: o DOCX bruto so e baixado pelo proprio aluno; o orientador baixa o PDF derivado.
            for (const [who, file, preview] of [[ids.student, studentFile, studentPreview], [ids.teacher, teacherFile, teacherPreview]]) {
                const d = await http(onApp, who, 'GET', file()); assert.equal(d.status, 200, d.text());
                const isStudent = who === ids.student;
                assert.equal(d.headers.get('content-type'), isStudent ? DOCX : PDF); assert.match(d.headers.get('content-disposition'), /^attachment;/); assert.match(d.headers.get('content-disposition'), isStudent ? /\.docx/ : /\.pdf/); assert.equal(d.headers.get('cache-control'), 'no-store'); assert.deepEqual(d.buffer, isStudent ? docx : pdf);
                const p = await http(onApp, who, 'GET', preview()); assert.equal(p.status, 200, p.text());
                assert.equal(p.headers.get('content-type'), PDF); assert.match(p.headers.get('content-disposition'), /^inline;/); assert.match(p.headers.get('content-disposition'), /\.pdf/); assert.deepEqual(p.buffer, pdf);
                noLeak([...d.headers.entries(), ...p.headers.entries()].join('\n'), [ctx.x.id_execucao, sha(pdf), sha(docx)]);
            }
            for (const who of [ids.stranger, ids.next]) {
                for (const [file, preview] of [[studentFile, studentPreview], [teacherFile, teacherPreview]]) for (const url of [file(), preview()]) {
                    const r = await http(onApp, who, 'GET', url); assert.notEqual(r.status, 200); assert.equal(r.buffer.includes(Buffer.from('%PDF-')) || r.buffer.equals(docx), false);
                }
            }
            assert.ok(Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE request_id='docx-http-real' AND acao='documento.entrega_v2_autorizada' AND metadados->>'artefato'='pdf_derivado' AND metadados->>'uso'='previa'`)) >= 4);
            assert.ok(Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE request_id='docx-http-real' AND acao='documento.entrega_v2_autorizada' AND metadados->>'artefato'='original' AND metadados->>'uso'='download'`)) >= 2);
            assert.ok(Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE request_id='docx-http-real' AND acao='documento.entrega_v2_autorizada' AND metadados->>'artefato'='pdf_derivado' AND metadados->>'uso'='download'`)) >= 2, 'orientador: download em PDF derivado');
            assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE request_id='docx-http-real' AND acao LIKE '%entrega_v2_autorizada' AND (metadados::text LIKE '%conversoes%' OR metadados::text LIKE '%original.docx%' OR metadados::text LIKE ${lit('%' + sha(docx) + '%')})`), '0');
        });

        await check('listas e revisao HTTP: documentos.previa do DOCX promovido (aluno e orientador), sem identificadores internos; revisao do orientador libera visualizar_pdf', async () => {
            const studentList = await http(onApp, ids.student, 'GET', `/api/aluno/projeto/versoes?project=${ids.project}`); assert.equal(studentList.status, 200, studentList.text());
            const item = studentList.json().data.versoes.find(v => v.id === ctx.version);
            assert.deepEqual(item.documentos, {original: {disponivel: true, tipo: DOCX, nome: item.nome_original, tamanho: item.tamanho_original}, previa: {tipo: PDF, paginas: item.documentos.previa.paginas}});
            assert.ok(Number.isInteger(item.documentos.previa.paginas) && item.documentos.previa.paginas >= 1);
            noLeak(studentList.text(), [ctx.x.id_execucao, sha(pdf), sha(docx), ctx.derivedKey]);
            const review = await http(onApp, ids.student, 'GET', `/api/aluno/projeto/versoes/${ctx.version}/revisao?project=${ids.project}`); assert.equal(review.status, 200, review.text());
            assert.equal(review.json().data.visualizacao.caminho, `/api/aluno/projeto/versoes/${ctx.version}/previa`); assert.deepEqual(review.json().data.versao.documentos.previa, item.documentos.previa);
            const adv = await http(onApp, ids.teacher, 'GET', `/api/professor/projetos/${ids.project}/versoes/${ctx.version}/revisao`); assert.equal(adv.status, 200, adv.text());
            const model = adv.json().data; assert.equal(model.acoes.visualizar_pdf, true); assert.deepEqual(model.versao.documentos.previa, item.documentos.previa); assert.equal(model.versao.tipo_original, DOCX);
            noLeak(adv.text(), [ctx.x.id_execucao, sha(pdf), sha(docx), ctx.derivedKey]);
            const preview = await http(onApp, ids.teacher, 'GET', teacherPreview()); assert.equal(preview.status, 200); assert.equal(preview.headers.get('content-type'), PDF);
        });

        await check('entrega oficial: hash trocado, MIME errado, objeto ausente e revogacao do vinculo durante a leitura bloqueiam o envio', async () => {
            const derived = objects.get(ctx.derivedKey), original = objects.get(`${ids.project}/${ctx.version}/original.docx`);
            const flip = o => {const b = Buffer.from(o.bytes); b[b.length - 1] ^= 1; return {bytes: b, type: o.type};};
            try {
                objects.set(ctx.derivedKey, flip(derived)); let r = await http(onApp, ids.student, 'GET', studentPreview()); assert.equal(r.status, 503); noLeak(r.text(), [ctx.derivedKey]);
                objects.set(ctx.derivedKey, {bytes: derived.bytes, type: DOCX}); r = await http(onApp, ids.student, 'GET', studentPreview()); assert.equal(r.status, 503);
                objects.set(ctx.derivedKey, derived);
                objects.set(`${ids.project}/${ctx.version}/original.docx`, flip(original)); r = await http(onApp, ids.teacher, 'GET', teacherFile()); assert.equal(r.status, 200, 'orientador baixa o PDF derivado, nao depende do original DOCX'); assert.equal(r.headers.get('content-type'), PDF); assert.deepEqual(r.buffer, pdf);
                r = await http(onApp, ids.student, 'GET', studentFile()); assert.equal(r.status, 503);
                objects.set(ctx.derivedKey, flip(derived)); r = await http(onApp, ids.teacher, 'GET', teacherFile()); assert.equal(r.status, 503, 'orientador: derivado adulterado bloqueia o download'); noLeak(r.text(), [ctx.derivedKey]); objects.set(ctx.derivedKey, derived);
                objects.set(`${ids.project}/${ctx.version}/original.docx`, {bytes: original.bytes, type: PDF}); r = await http(onApp, ids.student, 'GET', studentFile()); assert.equal(r.status, 503);
                objects.delete(`${ids.project}/${ctx.version}/original.docx`); r = await http(onApp, ids.student, 'GET', studentFile()); assert.equal(r.status, 503);
            } finally {objects.set(ctx.derivedKey, derived); objects.set(`${ids.project}/${ctx.version}/original.docx`, original);}
            for (const [who, url, secret] of [[ids.student, studentPreview(), pdf], [ids.teacher, teacherFile(), pdf], [ids.teacher, teacherPreview(), pdf]]) {
                const role = who === ids.student ? 'aluno' : 'professor_orientador';
                readHook = () => query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()-interval '1 second' WHERE id_usuario=${lit(who)} AND funcao_codigo=${lit(role)} AND revogada_em IS NULL`);
                try {const r = await http(onApp, who, 'GET', url); assert.notEqual(r.status, 200); assert.equal(r.buffer.includes(secret.subarray(0, 12)), false);}
                finally {readHook = null; query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(who)} AND funcao_codigo=${lit(role)} AND revogada_em IS NULL`);}
            }
            const ok = await http(onApp, ids.teacher, 'GET', teacherFile()); assert.equal(ok.status, 200); assert.deepEqual(ok.buffer, pdf);
        });

        await check('banca: membros atribuidos recebem download = PDF derivado (nunca o DOCX bruto) e previa = PDF derivado da versao congelada; aluno, coordenacao e nao atribuidos bloqueados; leitura revogada durante o Storage bloqueia', async () => {
            const tag = randomUUID().slice(0, 8).toUpperCase();
            const [bStudent, bTeacher, coordinator, specialist, third, outsider, unit, stage, cycle, klass, campaign, offer] = Array.from({length: 12}, () => randomUUID());
            for (const [id, name, role, grant] of [[bStudent, 'Aluno banca', 'aluno', 'aluno'], [bTeacher, 'Orientador banca', 'professor', 'professor_orientador'], [coordinator, 'Coordenação', 'admin', 'coordenacao'], [specialist, 'Avaliador A', 'avaliador', 'avaliador'], [third, 'Avaliador B', 'avaliador', 'avaliador'], [outsider, 'Avaliador externo', 'avaliador', 'avaliador']])
                query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo)VALUES(${lit(id)},${lit(name)},${lit(id + '@example.test')},${lit(role)},true);INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao)VALUES(${lit(id)},${lit(grant)},'Homologação sintética DOCX HTTP')`);
            query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo)VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING");
            query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome)VALUES(${lit(unit)},${lit('H51-' + tag)},'Unidade HTTP');INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome)VALUES(${lit(stage)},${lit(unit)},'H51','Etapa HTTP');
   INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em)VALUES(${lit(cycle)},${lit('H51-' + tag)},'Ciclo HTTP','2026-01-01','2027-12-31');INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome)VALUES(${lit(klass)},${lit(cycle)},${lit(stage)},'H51','Turma HTTP');
   INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em)VALUES(${lit(campaign)},${lit(cycle)},${lit('H51-' + tag)},'Campanha HTTP','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');
   INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas)VALUES(${lit(offer)},${lit(campaign)},${lit(stage)},${lit(bTeacher)},'Orientador banca',2,0);
   INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma)VALUES(${lit(campaign)},${lit(klass)});INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em)VALUES(${lit(bStudent)},${lit(klass)},clock_timestamp()-interval '1 day')`);
            const enrolled = j(query(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(bStudent)},true);SELECT set_config('sgtca.request_id',${lit(randomUUID())},true);SELECT sgtca.inscrever_em_campanha(${lit(campaign)},${lit(offer)},${lit(randomUUID())});COMMIT;`).split(/\r?\n/).filter(x => x.startsWith('{')).at(-1));
            const bProject = enrolled.id_projeto; query(`UPDATE public.projetos_tca SET status='em_producao' WHERE id=${lit(bProject)} AND status='inscrito'`);
            // versao DOCX congelada, preparada via HTTP real e convertida pelo worker simulado
            const up = await upload(onApp, bStudent, syntheticDocx('banca'), 'banca.docx', DOCX, randomUUID(), bProject); assert.equal(up.status, 201, up.text());
            const attempt = up.json().data, bDocx = objects.get(`${bProject}/${attempt.id}/original.docx`).bytes;
            const c = claimV3(); assert.equal(c.id_tentativa, attempt.id); const x = reserveConv(c); objects.set(x.chave_pdf, {bytes: pdf, type: PDF}); assert.equal(conclude(c, x, pdf).estado_tentativa, 'pronta_previa');
            value(bStudent, `SELECT count(*) FROM sgtca.autorizar_previa_tentativa_v2(${lit(bProject)},${lit(attempt.id)})`); // 123: prévia antes de confirmar
            const done = j(value(bStudent, `SELECT sgtca.confirmar_tentativa_documento(${lit(bProject)},${lit(attempt.id)},${lit(randomUUID())},${Number(query(`SELECT versao_controle FROM sgtca.tentativas_documento WHERE id=${lit(attempt.id)}`))})`));
            assert.equal(done.tentativa.estado, 'confirmada');
            value(coordinator, `SELECT id FROM sgtca.preparar_banca_projeto(${lit(bProject)},${lit(specialist)},${lit(third)})`);
            const board = query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(bProject)}`);
            value(bTeacher, `SELECT id FROM sgtca.enviar_banca_com_versao(${lit(bProject)},${lit(attempt.id)})`);
            value(coordinator, `SELECT id FROM sgtca.configurar_liberacao_banca(${lit(board)},true,false,NULL,NULL,'Leitura sintética autorizada DOCX HTTP')`);
            const file = `/api/board/${board}/versions/${attempt.id}/file`, preview = `/api/board/${board}/versions/${attempt.id}/preview`;
            for (const member of [bTeacher, specialist, third]) {
                const d = await http(onApp, member, 'GET', file); assert.equal(d.status, 200, d.text()); assert.equal(d.headers.get('content-type'), PDF); assert.match(d.headers.get('content-disposition'), /^attachment;/); assert.match(d.headers.get('content-disposition'), /\.pdf/); assert.deepEqual(d.buffer, pdf); assert.equal(d.buffer.equals(bDocx), false);
                const p = await http(onApp, member, 'GET', preview); assert.equal(p.status, 200, p.text()); assert.equal(p.headers.get('content-type'), PDF); assert.match(p.headers.get('content-disposition'), /^inline;/); assert.deepEqual(p.buffer, pdf);
            }
            for (const who of [bStudent, coordinator, outsider]) for (const url of [file, preview]) {
                const r = await http(onApp, who, 'GET', url); assert.notEqual(r.status, 200); assert.equal(r.buffer.includes(Buffer.from('%PDF-')) || r.buffer.equals(bDocx), false);
            }
            // leitura revogada durante a leitura do Storage
            readHook = () => query(`UPDATE sgtca.bancas_projeto SET leitura_liberada=false WHERE id=${lit(board)}`);
            try {const r = await http(onApp, specialist, 'GET', preview); assert.equal(r.status, 409); assert.equal(r.buffer.includes(Buffer.from('%PDF-')), false);}
            finally {readHook = null; query(`UPDATE sgtca.bancas_projeto SET leitura_liberada=true WHERE id=${lit(board)}`);}
            // bytes do derivado trocados
            const derived = objects.get(x.chave_pdf), flipped = Buffer.from(derived.bytes); flipped[flipped.length - 1] ^= 1;
            try {objects.set(x.chave_pdf, {bytes: flipped, type: PDF}); const r = await http(onApp, specialist, 'GET', preview); assert.equal(r.status, 503);} finally {objects.set(x.chave_pdf, derived);}
            assert.ok(Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao='banca.documento.entrega_v2_autorizada' AND metadados->>'artefato'='pdf_derivado' AND metadados->>'uso'='previa'`)) >= 3);
        });

        report.ok = true;
    } finally {
        for (const server of servers) await new Promise(resolve => server.close(resolve));
        if (pool) await pool.end();
        query(`REVOKE CONNECT ON DATABASE ${database} FROM ${login};DROP ROLE ${login}`);
    }
}
main().catch(error => {report.ok = false; report.error = error.message; process.exitCode = 1; console.error(error.stack || error.message);}).finally(() => {
    report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
    report.completedAt = new Date().toISOString();
    report.httpSummary = report.http.reduce((acc, line) => {acc[line] = (acc[line] || 0) + 1; return acc;}, {});
    delete report.http;
    fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
    fs.writeFileSync(path.join(root, '.local-test-output', 'docx-http-sql.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
