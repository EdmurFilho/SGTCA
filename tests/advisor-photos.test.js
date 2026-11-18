'use strict';
// F1-B (074): API de orientadores — permissão, conferência do arquivo, entrega, auditoria, worker.
// O banco é simulado (tests/helpers/advisor-photos-memory.cjs); a prova SQL está em database/tests/advisor-photos-local.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createAdvisorPhotosService } = require('../src/services/advisor-photos-service');
const { inspectAdvisorPhoto } = require('../src/advisor-photo-validation');
const { processOneAdvisorPhoto } = require('../src/advisor-photo-worker');
const { createAdvisorPhotosMemory } = require('./helpers/advisor-photos-memory.cjs');

const fx = name => fs.readFileSync(path.join(__dirname, 'fixtures/advisor-photo', name));
const JPG = fx('retrato-512.jpg'), WEBP = fx('retrato-512.webp');
const ID = Object.freeze({
    coord: '10000000-0000-4000-8000-000000000001', aluno: '10000000-0000-4000-8000-000000000002',
    prof: '10000000-0000-4000-8000-000000000003', aval: '10000000-0000-4000-8000-000000000004',
    pend: '10000000-0000-4000-8000-000000000005', prof2: '10000000-0000-4000-8000-000000000006',
});
const users = () => [
    { id: ID.coord, nome: 'Coordenação fictícia', funcao: 'admin', ativo: true, gestor: true },
    { id: ID.aluno, nome: 'Aluno fictício', funcao: 'aluno', ativo: true },
    { id: ID.prof, nome: 'Renato Vasques', funcao: 'professor', ativo: true },
    { id: ID.prof2, nome: 'Helena Brandão', funcao: 'professor', ativo: true },
    { id: ID.aval, nome: 'Avaliadora fictícia', funcao: 'avaliador', ativo: true },
    { id: ID.pend, nome: 'Senha pendente', funcao: 'aluno', ativo: true, trocaSenhaPendente: true },
];

async function server(memoryOptions = {}) {
    const memory = createAdvisorPhotosMemory({ users: users(), ...memoryOptions });
    const service = { authenticate: async token => {
        const userId = Object.entries(ID).find(([k]) => `t-${k}` === token)?.[1];
        if (!userId) throw new HttpError(401, 'AUTH_INVALID', 'Sessão inválida.');
        return { userId };
    } };
    const app = createApp({ config: { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'x' },
        service, advisorPhotosService: createAdvisorPhotosService({ gateway: memory.gateway }), logger: { log() {}, info() {}, error() {} } });
    const srv = http.createServer(app); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}/api`;
    const call = (who, url, { method = 'GET', body, type, headers = {} } = {}) => fetch(base + url, { method, body,
        headers: { ...(who ? { Authorization: `Bearer t-${who}` } : {}), ...(type ? { 'Content-Type': type } : {}), ...headers } });
    return { memory, call, close: () => new Promise(r => srv.close(r)) };
}

test('F1-B permissão: aluno, professor e avaliador recebem 403; sem token 401; coordenação 200', async t => {
    const s = await server(); t.after(s.close);
    const ops = [
        ['/orientadores', {}],
        [`/orientadores/${ID.prof}`, { method: 'PATCH', type: 'application/json', body: JSON.stringify({ linha_interesse: 'Hortas' }) }],
        [`/orientadores/${ID.prof}/foto`, { method: 'PUT', type: 'image/jpeg', body: JPG }],
        [`/orientadores/${ID.prof}/foto`, { method: 'DELETE' }],
    ];
    for (const [url, options] of ops) {
        for (const who of ['aluno', 'prof', 'aval']) {
            const res = await s.call(who, url, options);
            assert.equal(res.status, 403, `${who} ${options.method || 'GET'} ${url}`);
            assert.equal((await res.json()).code, 'SGTCA_ACESSO_NEGADO');
        }
        assert.equal((await s.call(null, url, options)).status, 401);
    }
    assert.equal(s.memory.photos.length, 0, 'nada gravado pelos recusados');
    const ok = await s.call('coord', '/orientadores');
    assert.equal(ok.status, 200); assert.match(ok.headers.get('cache-control'), /no-store/);
    const lista = (await ok.json()).data;
    assert.deepEqual(lista.orientadores.map(o => o.nome), ['Helena Brandão', 'Renato Vasques']);
    assert.equal((await s.call('pend', '/orientadores')).status, 403, 'troca de senha pendente');
});

test('F1-B :id validado; conta que não é de professor é recusada', async t => {
    const s = await server(); t.after(s.close);
    assert.equal((await s.call('coord', '/orientadores/nao-e-uuid/foto', { method: 'PUT', type: 'image/jpeg', body: JPG })).status, 400);
    assert.equal((await s.call('coord', '/orientadores/123/foto')).status, 400);
    for (const alvo of [ID.aluno, ID.aval, ID.coord, '20000000-0000-4000-8000-000000000009']) {
        const res = await s.call('coord', `/orientadores/${alvo}/foto`, { method: 'PUT', type: 'image/jpeg', body: JPG });
        assert.equal(res.status, 404); assert.equal((await res.json()).code, 'ORIENTADOR_NAO_ENCONTRADO');
        assert.equal((await s.call('coord', `/orientadores/${alvo}`, { method: 'PATCH', type: 'application/json', body: '{"linha_interesse":"x"}' })).status, 404);
    }
});

test('F1-B linha de interesse: só o campo, até 60 caracteres, sem controle; espaços normalizados; vazio limpa', async t => {
    const s = await server(); t.after(s.close);
    const patch = body => s.call('coord', `/orientadores/${ID.prof}`, { method: 'PATCH', type: 'application/json', body: JSON.stringify(body) });
    assert.equal((await patch({ linha_interesse: 'x'.repeat(61) })).status, 400);
    assert.equal((await patch({ linha_interesse: 'a\u0007b' })).status, 400);
    assert.equal((await patch({ linha_interesse: 'ok', extra: 1 })).status, 400);
    assert.equal((await patch({ linha_interesse: 5 })).status, 400);
    const ok = await patch({ linha_interesse: '  Memória   e patrimônio do bairro ' });
    assert.equal(ok.status, 200); assert.equal((await ok.json()).data.linha_interesse, 'Memória e patrimônio do bairro');
    assert.equal((await (await patch({ linha_interesse: '   ' })).json()).data.linha_interesse, null);
    assert.equal(s.memory.events.filter(e => e.acao === 'orientador.linha_interesse_alterada').length, 2);
});

test('F1-B validação do arquivo: cada tipo recusado com frase; tamanho; dimensões; truncado; tipo mentindo', async t => {
    const s = await server(); t.after(s.close);
    const put = (body, type = 'image/jpeg', headers) => s.call('coord', `/orientadores/${ID.prof}/foto`, { method: 'PUT', type, body, headers });
    const expect = async (res, status, code) => {
        const body = await res.json();
        assert.equal(res.status, status, `${code}: ${JSON.stringify(body)}`); assert.equal(body.code, code);
        assert.match(body.error, /^[A-ZÁÉÍÓÚÃÕÇ].+\.$/u, 'mensagem em frase'); assert.doesNotMatch(body.error, /FOTO_|undefined/);
    };
    await expect(await put(fx('retrato-512.png'), 'application/octet-stream'), 415, 'FOTO_PNG');
    await expect(await put(fx('retrato-512.gif'), 'application/octet-stream'), 415, 'FOTO_GIF');
    await expect(await put(fx('retrato.svg'), 'application/octet-stream'), 415, 'FOTO_TEXTO');
    await expect(await put(Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>'), 'application/octet-stream'), 415, 'FOTO_TEXTO');
    await expect(await put(Buffer.from('%PDF-1.7\n' + 'x'.repeat(200)), 'application/octet-stream'), 415, 'FOTO_TIPO');
    // Content-Type recusado antes de ler: PNG, SVG, HTML, JSON.
    await expect(await put(JPG, 'image/png'), 415, 'FOTO_PNG');
    await expect(await put(JPG, 'image/svg+xml'), 415, 'FOTO_TEXTO');
    await expect(await put(JPG, 'text/html'), 415, 'FOTO_TEXTO');
    // Tipo declarado mentindo: PNG/SVG declarado como JPEG, JPEG declarado como WebP.
    await expect(await put(fx('retrato-512.png'), 'image/jpeg'), 415, 'FOTO_PNG');
    await expect(await put(fx('retrato.svg'), 'image/webp'), 415, 'FOTO_TEXTO');
    await expect(await put(JPG, 'image/webp'), 415, 'FOTO_TIPO_DIVERGENTE');
    // Dimensões, truncado, vazio.
    await expect(await put(fx('retrato-256.jpg')), 422, 'FOTO_DIMENSOES');
    await expect(await put(fx('retrato-512x384.webp'), 'image/webp'), 422, 'FOTO_DIMENSOES');
    await expect(await put(JPG.subarray(0, 200)), 422, 'FOTO_INCOMPLETA');
    await expect(await put(JPG.subarray(0, JPG.length - 2)), 422, 'FOTO_INCOMPLETA');
    await expect(await put(WEBP.subarray(0, WEBP.length - 10), 'image/webp'), 422, 'FOTO_INCOMPLETA');
    await expect(await put(JPG.subarray(0, 40)), 422, 'FOTO_INCOMPLETA');
    await expect(await put(Buffer.alloc(0)), 422, 'FOTO_VAZIA');
    // Poliglotas óbvios: dados depois do fim da imagem e marcação HTML dentro dela.
    await expect(await put(Buffer.concat([JPG, Buffer.from('PK\u0003\u0004 arquivo zip anexado')])), 422, 'FOTO_CONTEUDO_SUSPEITO');
    const withScript = Buffer.from(JPG); withScript.write('<script>', JPG.length - 60, 'latin1');
    await expect(await put(withScript), 422, 'FOTO_CONTEUDO_SUSPEITO');
    // Tamanho: declarado acima de 400 KB é recusado antes de ler (o limite de envio já contou 20 tentativas aqui).
    const s2 = await server(); t.after(s2.close);
    await expect(await s2.call('coord', `/orientadores/${ID.prof}/foto`, { method: 'PUT', type: 'image/jpeg', body: Buffer.alloc(400 * 1024 + 1, 0xff) }), 413, 'FOTO_GRANDE');
    assert.equal(s.memory.photos.length, 0, 'nenhum envio recusado chega ao banco');
});

test('F1-B validação: corpo enviado em pedaços acima do limite é cortado com frase (sem Content-Length)', async t => {
    const s = await server(); t.after(s.close);
    const port = Number(new URL((await s.call('coord', '/orientadores')).url).port);
    const status = await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method: 'PUT', path: `/api/orientadores/${ID.prof}/foto`,
            headers: { Authorization: 'Bearer t-coord', 'Content-Type': 'image/jpeg', 'Transfer-Encoding': 'chunked' } }, res => {
            let body = ''; res.on('data', c => { body += c; }); res.on('end', () => resolve([res.statusCode, JSON.parse(body).code]));
        });
        req.on('error', reject);
        for (let i = 0; i < 9; i++) req.write(Buffer.alloc(50 * 1024, 0xff));
        req.end();
    });
    assert.deepEqual(status, [413, 'FOTO_GRANDE']);
});

test('F1-B conferência: JPEG perde metadados de câmera; WebP com metadados ou animação é recusado', () => {
    // Insere um APP1 Exif e um comentário logo depois do SOI.
    const segment = (marker, text) => { const data = Buffer.from(text, 'latin1'); const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(data.length + 2, 2); return Buffer.concat([h, data]); };
    const exif = segment(0xe1, 'Exif\0\0GPS-dados'), com = segment(0xfe, 'comentario');
    const withMeta = Buffer.concat([JPG.subarray(0, 2), exif, com, JPG.subarray(2)]);
    const out = inspectAdvisorPhoto(withMeta);
    assert.equal(out.type, 'image/jpeg'); assert.ok(out.bytes.equals(JPG), 'volta a ser exatamente a imagem sem metadados');
    // F1-R2: JPEG progressivo é recusado (o recorte gera WebP ou JPEG baseline; ver o teste do achado 4 abaixo).
    assert.throws(() => inspectAdvisorPhoto(fx('retrato-512-progressivo.jpg')), e => e.code === 'FOTO_FORMATO_RARO');
    assert.ok(inspectAdvisorPhoto(fx('retrato-512-sem-perdas.webp')));
    // VP8X com bandeira de animação / EXIF.
    const vp8 = WEBP.subarray(12);
    const vp8x = flags => { const c = Buffer.alloc(18); c.write('VP8X', 0, 'latin1'); c.writeUInt32LE(10, 4); c[8] = flags; c.writeUIntLE(511, 12, 3); c.writeUIntLE(511, 15, 3); return c; };
    const riff = body => { const h = Buffer.alloc(12); h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(body.length + 4, 4); h.write('WEBP', 8, 'latin1'); return Buffer.concat([h, body]); };
    assert.equal(inspectAdvisorPhoto(riff(Buffer.concat([vp8x(0), vp8]))).width, 512);
    assert.throws(() => inspectAdvisorPhoto(riff(Buffer.concat([vp8x(0x02), vp8]))), e => e.code === 'FOTO_ANIMADA');
    assert.throws(() => inspectAdvisorPhoto(riff(Buffer.concat([vp8x(0x08), vp8]))), e => e.code === 'FOTO_METADADOS');
    const exifChunk = Buffer.concat([Buffer.from('EXIF', 'latin1'), Buffer.from([4, 0, 0, 0]), Buffer.from('abcd')]);
    assert.throws(() => inspectAdvisorPhoto(riff(Buffer.concat([vp8, exifChunk]))), e => e.code === 'FOTO_METADADOS');
    // JPEG aritmético/sem perdas (SOF9): variação recusada.
    const sof = JPG.indexOf(Buffer.from([0xff, 0xc0])); const odd = Buffer.from(JPG); odd[sof + 1] = 0xc9;
    assert.throws(() => inspectAdvisorPhoto(odd), e => e.code === 'FOTO_FORMATO_RARO');
});

test('F1-B envio, entrega e auditoria: quarentena até o antivírus; cabeçalhos; ETag/304; 404 sem foto; pendente não recebe', async t => {
    const s = await server(); t.after(s.close);
    const get = (who, headers) => s.call(who, `/orientadores/${ID.prof}/foto`, { headers });
    const nofoto = await get('aluno');
    assert.equal(nofoto.status, 404); assert.equal((await nofoto.json()).code, 'ORIENTADOR_SEM_FOTO');
    const sent = await s.call('coord', `/orientadores/${ID.prof}/foto`, { method: 'PUT', type: 'image/webp', body: WEBP });
    assert.equal(sent.status, 202); assert.ok((await sent.json()).data.foto_em_verificacao.enviada_em);
    assert.equal((await get('aluno')).status, 404, 'em quarentena não é entregue');
    let lista = (await (await s.call('coord', '/orientadores')).json()).data.orientadores.find(o => o.id === ID.prof);
    assert.equal(lista.foto, null); assert.ok(lista.foto_em_verificacao);
    s.memory.approveAll();
    for (const who of ['aluno', 'prof2', 'aval', 'coord', 'prof']) {
        const res = await get(who);
        assert.equal(res.status, 200, who);
        assert.equal(res.headers.get('content-type'), 'image/webp');
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.get('content-disposition'), 'inline; filename="foto-orientador.webp"');
        assert.equal(res.headers.get('cache-control'), 'private, max-age=300');
        assert.equal(res.headers.get('etag'), `"${createHash('sha256').update(WEBP).digest('hex')}"`);
        assert.ok(Buffer.from(await res.arrayBuffer()).equals(WEBP));
    }
    const etag = (await get('aluno')).headers.get('etag');
    const cached = await get('aluno', { 'If-None-Match': etag });
    assert.equal(cached.status, 304); assert.equal((await cached.arrayBuffer()).byteLength, 0);
    assert.equal((await s.call('aluno', `/orientadores/${ID.prof}/foto?v=zzz`)).status, 400);
    assert.equal((await s.call('aluno', `/orientadores/${ID.prof}/foto?outro=1`)).status, 400);
    assert.equal((await get(null)).status, 401);
    const pend = await get('pend');
    assert.equal(pend.status, 403); assert.equal((await pend.json()).code, 'PASSWORD_CHANGE_REQUIRED');
    lista = (await (await s.call('coord', '/orientadores')).json()).data.orientadores.find(o => o.id === ID.prof);
    assert.equal(lista.foto.versao, createHash('sha256').update(WEBP).digest('hex').slice(0, 16));
    // Remover: 200, depois 404 para todos; segunda remoção 404.
    assert.equal((await s.call('coord', `/orientadores/${ID.prof}/foto`, { method: 'DELETE' })).status, 200);
    assert.equal((await get('aluno')).status, 404);
    assert.equal((await s.call('coord', `/orientadores/${ID.prof}/foto`, { method: 'DELETE' })).status, 404);
    // Auditoria: quem, de quem; nunca a imagem.
    const ev = s.memory.events.filter(e => e.acao.startsWith('orientador.foto_'));
    assert.deepEqual(ev.map(e => [e.acao, e.id_ator, e.id_recurso]), [['orientador.foto_enviada', ID.coord, ID.prof], ['orientador.foto_removida', ID.coord, ID.prof]]);
    assert.doesNotMatch(JSON.stringify(s.memory.events), /RIFF|UklGR/);
});

test('F1-B serviço: falha fechada quando o banco devolve bytes que não conferem com o registro', async () => {
    const row = extra => ({ async withActor(_w, fn) { return fn({ async query() { return { rows: [{ foto_conteudo: JPG, foto_tipo: 'image/jpeg', foto_sha256: createHash('sha256').update(JPG).digest('hex'), foto_tamanho: JPG.length, ...extra }] }; } }); } });
    const id = ID.prof, actor = { userId: ID.aluno };
    assert.equal((await createAdvisorPhotosService({ gateway: row({}) }).read(actor, id)).bytes.length, JPG.length);
    await assert.rejects(createAdvisorPhotosService({ gateway: row({ foto_sha256: '0'.repeat(64) }) }).read(actor, id), e => e.status === 503);
    await assert.rejects(createAdvisorPhotosService({ gateway: row({ foto_tipo: 'text/html' }) }).read(actor, id), e => e.status === 503);
    await assert.rejects(createAdvisorPhotosService({ gateway: row({ foto_tamanho: 5 }) }).read(actor, id), e => e.status === 503);
    await assert.rejects(createAdvisorPhotosService({ gateway: null }).list(actor), e => e.status === 503);
});

test('F1-B limite próprio de envio: 20 fotos em 10 minutos por conta', async t => {
    const s = await server(); t.after(s.close);
    for (let i = 0; i < 20; i++) assert.equal((await s.call('coord', `/orientadores/${ID.prof}/foto`, { method: 'PUT', type: 'image/jpeg', body: JPG })).status, 202);
    const limited = await s.call('coord', `/orientadores/${ID.prof}/foto`, { method: 'PUT', type: 'image/jpeg', body: JPG });
    assert.equal(limited.status, 429); assert.match((await limited.json()).error, /Aguarde/);
    assert.equal(s.memory.photos.filter(p => p.estado === 'quarentena').length, 1, 'cada envio descarta o pendente anterior');
});

test('F1-B worker: antivírus limpo aprova; vírus rejeita; indisponível mantém em quarentena; bytes divergentes rejeitam', async t => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sgtca-foto-teste-')); t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
    const task = (bytes = JPG, extra = {}) => ({ id_foto: '30000000-0000-4000-8000-000000000001', posse: '30000000-0000-4000-8000-000000000002',
        tipo: 'image/jpeg', tamanho: bytes.length, sha256_esperado: createHash('sha256').update(bytes).digest('hex'), conteudo: bytes, tentativa: 1, ...extra });
    const run = async (claimed, runCommand) => {
        const finished = [], scanned = [];
        const out = await processOneAdvisorPhoto({ tempRoot, queue: { claim: async () => claimed, finish: async c => { finished.push(c); return c.resultado; } },
            inspectionTools: runCommand ? { clamavPath: 'clamscan', version: 'abc123', runCommand: async (tool, args) => {
                scanned.push([tool, args.slice(0, 2), fs.readFileSync(args[2])]); return runCommand(); } } : {} });
        return { out, finished, scanned };
    };
    assert.deepEqual((await run(null, () => ({ code: 0 }))).out, { status: 'idle' });
    const clean = await run(task(), () => ({ code: 0, stdout: '' }));
    assert.equal(clean.out.status, 'limpo'); assert.equal(clean.finished[0].motivo, null);
    assert.deepEqual(clean.scanned[0][0], 'clamscan'); assert.deepEqual(clean.scanned[0][1], ['--no-summary', '--infected']);
    assert.ok(clean.scanned[0][2].equals(JPG), 'o antivírus lê exatamente os bytes guardados');
    assert.equal(fs.readdirSync(tempRoot).length, 0, 'arquivo temporário apagado');
    assert.equal((await run(task(), () => ({ code: 1 }))).finished[0].motivo, 'malware');
    assert.equal((await run(task(), () => ({ error: 'preflight_required' }))).finished[0].resultado, 'falha_transitoria');
    assert.equal((await run(task(), () => ({ code: 2 }))).finished[0].resultado, 'falha_transitoria');
    assert.equal((await run(task(), null)).finished[0].motivo, 'scanner_indisponivel', 'sem antivírus configurado: fechado');
    assert.equal((await run(task(JPG, { sha256_esperado: '0'.repeat(64) }), () => ({ code: 0 }))).finished[0].motivo, 'hash_divergente');
    const png = fx('retrato-512.png');
    const notImage = await run(task(png), () => ({ code: 0 }));
    assert.equal(notImage.finished[0].motivo, 'tipo_invalido'); assert.equal(notImage.scanned.length, 0);
    await assert.rejects(run(task(JPG, { posse: 'x' }), () => ({ code: 0 })), /invalid_advisor_photo_claim/);
});

test('F1-B runtime do worker: fila de fotos só com as outras vazias e com DOCUMENT_WORKER_ADVISOR_PHOTOS=1', async t => {
    const { createRuntime } = require('../src/document-worker-runtime');
    const { loadDocumentWorkerConfig } = require('../src/document-worker-config');
    const { secureTestTempRoot } = require('./helpers/document-worker-private-temp');
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sgtca-runtime-foto-'));
    fs.chmodSync(tempRoot, 0o700); await secureTestTempRoot(tempRoot);
    t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
    const imageId = `sha256:${'a'.repeat(64)}`;
    const info = { schemaVersion: 1, qpdfVersion: 'q', clamavVersion: 'c', databaseVersion: 1, databaseTimestamp: new Date().toISOString() };
    const make = (advisorPhotos, statuses, photoStatus = 'limpo') => {
        const calls = [];
        class Pool { on() {} async end() {} }
        return { calls, runtime: createRuntime({ Pool, createClient: () => ({}),
            loadConfig: async () => ({ tempRoot, imageId, maxDatabaseAgeHours: 24, databaseUrl: 'd', storageUrl: 'http://127.0.0.1:1', storageKey: 'k', dockerPath: 'docker', archiveBucket: 'acervo-tca', advisorPhotos }),
            createContainer: () => ({ version: imageId.slice(7), preflight: async () => info, runCommand: async () => ({ code: 0 }) }),
            createQueue: () => ({ kind: 'projetos' }), createArchiveQueue: () => ({ kind: 'acervo' }), createStorage: () => ({}),
            processDocument: async ({ queue }) => { calls.push(queue.kind); return { status: statuses.shift() }; },
            createPhotoQueue: () => ({ kind: 'fotos' }),
            processPhoto: async ({ queue, inspectionTools }) => { calls.push([queue.kind, inspectionTools.clamavPath, typeof inspectionTools.runCommand]); return { status: photoStatus }; } }) };
    };
    const off = make(false, ['idle', 'idle']);
    assert.deepEqual(await off.runtime.run(), { status: 'idle' }); assert.deepEqual(off.calls, ['projetos', 'acervo']);
    const busy = make(true, ['idle', 'limpo']);
    assert.deepEqual(await busy.runtime.run(), { status: 'limpo', fila: 'acervo' }); assert.deepEqual(busy.calls, ['projetos', 'acervo']);
    const on = make(true, ['idle', 'idle']);
    assert.deepEqual(await on.runtime.run(), { status: 'limpo', fila: 'fotos_orientadores' });
    assert.deepEqual(on.calls, ['projetos', 'acervo', ['fotos', 'clamscan', 'function']]);
    assert.deepEqual(await make(true, ['idle', 'idle'], 'qualquer').runtime.run(), { status: 'indisponivel' });
    // Configuração: desligada por padrão; só "0" ou "1".
    const env = { DOCUMENT_WORKER_ADVISOR_PHOTOS: 'sim' };
    await assert.rejects(loadDocumentWorkerConfig(env));
});

test('F1-R2 (achado 4): nada de metadados ou texto depois da primeira varredura; progressivo recusado; o worker usa a mesma regra', () => {
    const segment = (marker, text) => { const data = Buffer.from(text, 'latin1'); const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(data.length + 2, 2); return Buffer.concat([h, data]); };
    const texto = 'GPS -23.5505,-46.6333 Canon EOS <img src=x onerror=alert(1)>';
    // O arquivo montado pelo revisor (/tmp/f1r/jpg.cjs): COM entre a 1ª e a 2ª varredura do JPEG progressivo.
    const prog = fx('retrato-512-progressivo.jpg');
    const first = prog.indexOf(Buffer.from([0xff, 0xda])), second = prog.indexOf(Buffer.from([0xff, 0xda]), first + 2);
    const revisor = Buffer.concat([prog.subarray(0, second), segment(0xfe, texto), prog.subarray(second)]);
    assert.throws(() => inspectAdvisorPhoto(revisor, { declaredType: 'image/jpeg' }), e => e.code === 'FOTO_FORMATO_RARO');
    // O mesmo truque no JPEG baseline: comentário, APP1 ou varredura extra entre os dados e o fim.
    const eoi = JPG.length - 2;
    assert.ok(JPG.subarray(eoi).equals(Buffer.from([0xff, 0xd9])));
    for (const [extra, code] of [[segment(0xfe, texto), 'FOTO_METADADOS'], [segment(0xe1, 'Exif\0\0' + texto), 'FOTO_METADADOS'], [segment(0xc4, 'tabela'), 'FOTO_FORMATO_RARO']]) {
        const forjado = Buffer.concat([JPG.subarray(0, eoi), extra, JPG.subarray(eoi)]);
        assert.throws(() => inspectAdvisorPhoto(forjado), e => e.code === code, code);
    }
    // Texto depois do fim continua recusado; a foto do recorte (baseline) continua aceita.
    assert.throws(() => inspectAdvisorPhoto(Buffer.concat([JPG, Buffer.from(texto)])), e => e.code === 'FOTO_CONTEUDO_SUSPEITO');
    const ok = inspectAdvisorPhoto(JPG); assert.equal(ok.width, 512); assert.ok(!ok.bytes.includes(Buffer.from('onerror')));
    // O worker (segunda conferência, depois do antivírus) chama a mesma função.
    const worker = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/advisor-photo-worker.js'), 'utf8');
    assert.match(worker, /require\('\.\/advisor-photo-validation'\)/); assert.match(worker, /inspectAdvisorPhoto\(task\.conteudo/);
});
