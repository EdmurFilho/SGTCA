'use strict';

const test = require('node:test');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');

const studentId = '123e4567-e89b-42d3-a456-426614174000';
const themeProjectId = '323e4567-e89b-42d3-a456-426614174003';
const professorId = '123e4567-e89b-42d3-b456-426614174001';

function adminWithProfile(role) {
    let rpcCalled = false;
    const profileQuery = {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
            return { data: { id: studentId, nome: 'Usuário', email: 'u@e.test', funcao: role, ativo: true }, error: null };
        },
    };

    return {
        client: {
            auth: {},
            from(table) {
                assert.equal(table, 'usuarios');
                return profileQuery;
            },
            async rpc() {
                rpcCalled = true;
                return { data: { id_projeto: 'projeto-1' }, error: null };
            },
        },
        wasRpcCalled: () => rpcCalled,
    };
}

test('navegação expõe somente os acessos definidos no servidor para a função', async () => {
    const admin = themeAdmin();
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });
    const navigation = await service.getMyNavigation({ userId: studentId });
    assert.equal(navigation.perfil.funcao, 'aluno');
    assert.deepEqual(navigation.itens.map((item) => item.id), ['student-project', 'institutional-archive']);
    assert.deepEqual(navigation.itens.map((item) => item.href), ['/project', '/archive']);
    assert.equal(navigation.itens[0].enabled, true);
});

test('início mantém Meu TCA bloqueado sem projeto ou autorização e permite escolher contextos próprios', async () => {
    for (const [marker, enabled, state] of [
        ['PROJETO_NAO_ENCONTRADO', false, 'locked'],
        ['PROJETO_NAO_AUTORIZADO', false, 'restricted'],
        ['PROJETO_CONTEXTO_AMBIGUO', true, 'active'],
        ['ERRO_INTERNO', false, 'unavailable'],
    ]) {
        const admin = adminWithProfile('aluno');
        const postgresGateway = { async withActor(actor, fn) {
            assert.equal(actor.userId, studentId);
            return fn({ async query() { throw Object.assign(new Error(marker), { code: 'P0001' }); } });
        } };
        const result = await createSgtcaService({ supabaseAdmin: admin.client, postgresGateway }).getMyNavigation({ userId: studentId });
        assert.equal(result.itens[0].enabled, enabled);
        assert.equal(result.itens[0].state, state);
        assert.equal(result.itens[0].href, enabled ? '/project' : null);
        assert.equal(result.itens[1].href, '/archive');
    }
});

function themeAdmin({ role = 'aluno', status = 'em_producao', updateResult } = {}) {
    const calls = { rpc: [] };
    const client = {
        auth: {},
        from(table) {
            assert.equal(table, 'usuarios');
            return {
                select() { return this; },
                eq() { return this; },
                async maybeSingle() {
                    return { data: { id: studentId, nome: 'Usuário', email: 'u@e.test', funcao: role, ativo: true }, error: null };
                },
            };
        },
        async rpc() { throw new Error('Mutação legada de tema não autorizada na fixture'); },
    };
    const gateway = { async withActor(actor, operation) {
        return operation({ async query(sql, values) {
            calls.rpc.push([sql, values, actor]);
            if (sql.includes('resolver_projeto_proprio')) return { rows: [{ id: themeProjectId, id_aluno: studentId, id_professor: professorId, status }] };
            assert.match(sql, /alterar_tema_projeto_contextual/);
            assert.equal(values[0], themeProjectId);
            if (status === 'enviado_banca' || updateResult === null) throw Object.assign(new Error('PROJETO_ESTADO_INVALIDO'), { code: 'P0001' });
            return { rows: [{ id: themeProjectId, tema_proposto: values[1], status }] };
        } });
    } };
    return { client, calls, gateway };
}

test('alteração de tema bloqueia usuário que não é aluno', async () => {
    const admin = themeAdmin({ role: 'professor' });
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });

    await assert.rejects(
        service.updateStudentTheme({ studentId, theme: 'Novo tema válido para pesquisa' }),
        (error) => error.status === 403 && error.code === 'ROLE_FORBIDDEN',
    );
    assert.equal(admin.calls.rpc.length, 0);
});

test('alteração de tema bloqueia projeto já enviado à banca', async () => {
    const admin = themeAdmin({ status: 'enviado_banca' });
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });

    await assert.rejects(
        service.updateStudentTheme({ studentId, theme: 'Novo tema válido para pesquisa' }),
        (error) => error.status === 409 && error.code === 'PROJETO_ESTADO_INVALIDO',
    );
    assert.equal(admin.calls.rpc.length, 2);
    assert.match(admin.calls.rpc[1][0], /alterar_tema_projeto_contextual/);
});

test('alteração de tema restringe o update ao projeto, aluno e estado atuais', async () => {
    const admin = themeAdmin();
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });

    const result = await service.updateStudentTheme({
        studentId,
        theme: 'Novo tema válido para pesquisa',
    });

    assert.equal(result.tema_proposto, 'Novo tema válido para pesquisa');
    assert.match(admin.calls.rpc[0][0], /resolver_projeto_proprio/);
    assert.deepEqual(admin.calls.rpc[0][1], [null]);
    assert.equal(admin.calls.rpc.length, 2);
    assert.match(admin.calls.rpc[1][0], /alterar_tema_projeto_contextual/);
    assert.deepEqual(admin.calls.rpc[1][1], [themeProjectId, 'Novo tema válido para pesquisa']);
});

test('alteração de tema detecta mudança concorrente de estado', async () => {
    const admin = themeAdmin({ updateResult: null });
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });

    await assert.rejects(
        service.updateStudentTheme({ studentId, theme: 'Novo tema válido para pesquisa' }),
        (error) => error.status === 409 && error.code === 'PROJETO_ESTADO_INVALIDO',
    );
});

function repositoryAdmin({ rpcError = null, rpcData, rpcThrows = null, professorProject = true, inspection = 'aprovado', state = 'pronto' } = {}) {
    const calls = { upload: null, remove: null, rpc: null, downloaded: null };
    const versionId = '223e4567-e89b-42d3-a456-426614174002';
    const projectId = '323e4567-e89b-42d3-a456-426614174003';
    const version = {
        id: versionId,
        id_projeto: projectId,
        numero_versao: 1,
        nome_original: 'tca.pdf',
        tipo_original: 'application/pdf',
        tamanho_original: 14,
        chave_original: `${projectId}/${versionId}/original.pdf`,
        inspecao_estado: inspection,
        estado: state,
    };

    const client = {
        auth: {},
        from(table) {
            const filters = [];
            return {
                select() { return this; },
                eq(field, value) { filters.push([field, value]); return this; },
                order() { return this; },
                async maybeSingle() {
                    if (table === 'usuarios') {
                        const requestedId = filters.find(([field]) => field === 'id')?.[1];
                        const role = requestedId === professorId ? 'professor' : 'aluno';
                        return { data: { id: requestedId, nome: 'Usuário', email: 'u@e.test', funcao: role, ativo: true }, error: null };
                    }
                    if (table === 'projetos_tca') {
                        const byProfessor = filters.some(([field]) => field === 'id_professor');
                        return {
                            data: byProfessor && !professorProject
                                ? null
                                : { id: projectId, id_aluno: studentId, id_professor: professorId, status: 'em_producao' },
                            error: null,
                        };
                    }
                    if (table === 'versoes_projeto') return { data: version, error: null };
                    throw new Error(`Tabela inesperada: ${table}`);
                },
            };
        },
        async rpc(name, args) {
            calls.rpc = [name, args];
            if (rpcThrows) throw rpcThrows;
            return { data: rpcData === undefined ? (rpcError ? null : version) : rpcData, error: rpcError };
        },
        storage: {
            from(bucketName) {
                assert.equal(bucketName, 'documentos-tca');
                return {
                    async upload(key, body, options) {
                        calls.upload = { key, body, options };
                        return { data: { path: key }, error: null };
                    },
                    async remove(keys) {
                        calls.remove = keys;
                        return { data: [], error: null };
                    },
                    async download(key) {
                        calls.downloaded = key;
                        return { data: new Blob([Buffer.from('%PDF-1.7\n%%EOF')], {type:'application/pdf'}), error: null };
                    },
                };
            },
        },
    };
    return { client, calls, projectId, versionId, version };
}

function reservationGateway(admin, { reserveError = null, confirmError = null, state = 'reservada' } = {}) {
    const calls = [];
    return { calls, gateway: { async withActor(actor, operation) {
        return operation({ async query(sql, args) {
            if (sql.includes('resolver_projeto_proprio')) {
                assert.equal(actor.userId, studentId);
                assert.ok(args[0] === null || args[0] === admin.projectId);
                return { rows: [{ id: admin.projectId, id_aluno: studentId, id_professor: professorId, status: 'em_producao' }] };
            }
            calls.push({ actor, sql, args });
            if (sql.includes('reservar_upload_documento')) {
                if (reserveError) throw reserveError;
                return { rows: [{ id_requisicao: actor.requestId, id_versao: admin.versionId,
                    id_projeto: admin.projectId, id_aluno: actor.userId,
                    chave_original: `${admin.projectId}/${admin.versionId}/original.pdf`, estado: state }] };
            }
            if (confirmError) throw confirmError;
            return { rows: [{ id: admin.versionId, id_projeto: admin.projectId, numero_versao: 1,
                inspecao_estado: 'pendente', estado: 'quarentena',
                chave_original: `${admin.projectId}/${admin.versionId}/original.pdf`, secret_test_field: 'não enviar' }] };
        } });
    } } };
}

function deliveryGateway(admin, { rows, error } = {}) {
    const calls = [];
    return { calls, gateway: { async withActor(actor, operation) {
        return operation({ async query(sql, args) {
            if (sql.includes('resolver_projeto_proprio')) {
                assert.equal(actor.userId, studentId);
                assert.ok(args[0] === null || args[0] === admin.projectId);
                return { rows: [{ id: admin.projectId, id_aluno: studentId, id_professor: professorId, status: 'em_producao' }] };
            }
            calls.push({ actor, sql, args });
            if (error) throw error;
            if (admin.version.inspecao_estado !== 'aprovado' || admin.version.estado !== 'pronto') {
                throw Object.assign(new Error('DOCUMENTO_NAO_DISPONIVEL'), { code: 'P0001' });
            }
            return { rows: rows === undefined ? [{
                schema:2,id_tentativa:null,id_execucao:null,artefato:'original',paginas:null,sha256_entrega:createHash('sha256').update('%PDF-1.7\n%%EOF').digest('hex'),
                id_versao: admin.versionId,
                id_projeto: admin.projectId,
                nome_entrega: admin.version.nome_original,
                tipo_entrega: admin.version.tipo_original,
                tamanho_entrega: admin.version.tamanho_original,
                chave_entrega: admin.version.chave_original,
            }] : rows };
        } });
    } } };
}

const uploadRequestId = '123e4567-e89b-42d3-a456-426614174099';

test('upload legado preserva perfil ativo e fecha SQL e Storage mesmo com gateway disponível', async () => {
 const admin=repositoryAdmin();const {gateway,calls}=reservationGateway(admin);
 const service=createSgtcaService({supabaseAdmin:admin.client,postgresGateway:gateway});
 await assert.rejects(service.uploadStudentVersion({studentId,idempotencyKey:uploadRequestId,file:{buffer:Buffer.from('%PDF-1.7\n%%EOF'),fileName:'tca.pdf',mimeType:'application/pdf'}}),error=>error.status===409&&error.code==='DOCUMENT_PREPARATION_REQUIRED');
 assert.equal(calls.length,0);assert.equal(admin.calls.upload,null);assert.equal(admin.calls.remove,null);
});
test('orientador recebe somente o arquivo privado do projeto vinculado', async () => {
    const admin = repositoryAdmin();
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: deliveryGateway(admin).gateway });
    const download = await service.createProfessorVersionDownload({
        professorId,
        projectId: admin.projectId,
        versionId: admin.versionId,
    });
    assert.equal(download.mimeType, 'application/pdf');
    assert.equal(download.fileName, 'tca.pdf');
    assert.equal(admin.calls.downloaded, `${admin.projectId}/${admin.versionId}/original.pdf`);
    assert.equal(JSON.stringify(download).includes('chave_original'), false);

    const denied = repositoryAdmin({ professorProject: false });
    const deniedService = createSgtcaService({ supabaseAdmin: denied.client, postgresGateway: deliveryGateway(denied).gateway });
    await assert.rejects(
        deniedService.createProfessorVersionDownload({ professorId, projectId: denied.projectId, versionId: denied.versionId }),
        (error) => error.status === 404 && error.code === 'PROJECT_NOT_FOUND',
    );
    assert.equal(denied.calls.downloaded, null);
});

test('download recusa inspeção pendente, rejeitada ou ausente e estado não pronto', async () => {
    for (const [inspection, state] of [['pendente', 'quarentena'], ['rejeitado', 'rejeitado'], [null, 'pronto'], ['aprovado', 'processando']]) {
        const admin = repositoryAdmin({ inspection, state });
        const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: deliveryGateway(admin).gateway });
        for (const request of [
            service.createStudentVersionDownload({ studentId, versionId: admin.versionId }),
            service.createProfessorVersionDownload({ professorId, projectId: admin.projectId, versionId: admin.versionId }),
        ]) {
            await assert.rejects(request, (error) => error.status === 409 && error.code === 'DOCUMENT_NOT_AVAILABLE');
        }
        assert.equal(admin.calls.downloaded, null);
    }
});

test('entrega recusa metadados inválidos e não consulta Storage', async () => {
    for (const change of [
        { chave_original: '../outro.pdf' },
        { tipo_original: 'text/html' },
        { tamanho_original: 0 },
        { tamanho_original: 15 * 1024 * 1024 + 1 },
        { tamanho_original: null },
    ]) {
        const admin = repositoryAdmin();
        Object.assign(admin.version, change);
        const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: deliveryGateway(admin).gateway });
        await assert.rejects(service.createStudentVersionDownload({ studentId, versionId: admin.versionId }),
            error => error.status === 503 && error.code === 'DOCUMENT_AUTHORIZATION_UNAVAILABLE');
        assert.equal(admin.calls.downloaded, null);
    }
});

test('Storage ausente, divergente ou inválido recusa entrega sem URL', async () => {
    const cases = [
        async () => ({ data: null, error: null }),
        async () => ({ data: new Blob([Buffer.from('different')]), error: null }),
        async () => ({ data: new Blob([Buffer.from('evil HTML data')]), error: null }),
        async () => ({ data: null, error: new Error('storage down') }),
        async () => { throw new Error('network down'); },
    ];
    for (const download of cases) {
        const admin = repositoryAdmin();
        admin.client.storage.from = () => ({ download });
        const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: deliveryGateway(admin).gateway });
        await assert.rejects(service.createStudentVersionDownload({ studentId, versionId: admin.versionId }),
            error => error.status === 503 && error.code === 'DOCUMENT_STORAGE_UNAVAILABLE');
    }
});

test('prévia recusa DOCX mesmo aprovado sem ler o Storage', async () => {
    const admin = repositoryAdmin();
    admin.version.tipo_original = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    admin.version.chave_original = `${admin.projectId}/${admin.versionId}/original.docx`;
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: deliveryGateway(admin).gateway });
    await assert.rejects(service.createStudentVersionPreview({ studentId, versionId: admin.versionId }),
        error => error.status === 503 && error.code === 'DOCUMENT_AUTHORIZATION_UNAVAILABLE');
    assert.equal(admin.calls.downloaded, null);
});

test('entrega envia identidade, projeto, versão e uso para autorização transacional', async () => {
    const admin = repositoryAdmin();
    const row = { schema: 2, id_tentativa: null, id_execucao: null, artefato: 'original', paginas: null,
        sha256_entrega: createHash('sha256').update('%PDF-1.7\n%%EOF').digest('hex'),
        id_versao: admin.versionId, id_projeto: admin.projectId,
        nome_entrega: admin.version.nome_original, tipo_entrega: admin.version.tipo_original,
        tamanho_entrega: String(admin.version.tamanho_original), chave_entrega: admin.version.chave_original };
    const { gateway, calls } = deliveryGateway(admin, { rows: [row] });
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: gateway });
    await service.createStudentVersionPreview({ studentId, versionId: admin.versionId });
    assert.deepEqual(calls[0], { actor: { userId: studentId },
        sql: 'SELECT * FROM sgtca.autorizar_entrega_documento_v2($1,$2,$3)',
        args: [admin.projectId, admin.versionId, 'previa'] });
    await service.createProfessorVersionDownload({ professorId, projectId: admin.projectId, versionId: admin.versionId });
    assert.deepEqual(calls[2].actor, { userId: professorId });
    assert.deepEqual(calls[2].args, [admin.projectId, admin.versionId, 'download']);
});

test('entrega falha fechada sem gateway e sem ler o Storage', async () => {
    const admin = repositoryAdmin();
    const service = createSgtcaService({ supabaseAdmin: admin.client });
    await assert.rejects(service.createStudentVersionDownload({ studentId, versionId: admin.versionId }),
        error => error.status === 503 && error.code === 'PROJECT_CONTEXT_UNAVAILABLE');
    assert.equal(admin.calls.downloaded, null);
});

test('recusas e falhas da autorização transacional não consultam o Storage', async () => {
    for (const [sqlError, code, status] of [
        [Object.assign(new Error('ENTREGA_NAO_AUTORIZADA'), { code: 'P0001' }), 'DOCUMENT_FORBIDDEN', 403],
        [Object.assign(new Error('PERFIL_NAO_AUTORIZADO'), { code: 'P0001' }), 'DOCUMENT_FORBIDDEN', 403],
        [Object.assign(new Error('DOCUMENTO_NAO_DISPONIVEL'), { code: 'P0001' }), 'DOCUMENT_NOT_AVAILABLE', 409],
        [new Error('connection lost'), 'DOCUMENT_AUTHORIZATION_UNAVAILABLE', 503],
        [Object.assign(new Error('ENTREGA_NAO_AUTORIZADA'), { code: 'XX000' }), 'DOCUMENT_AUTHORIZATION_UNAVAILABLE', 503],
    ]) {
        const admin = repositoryAdmin();
        const service = createSgtcaService({ supabaseAdmin: admin.client,
            postgresGateway: deliveryGateway(admin, { error: sqlError }).gateway });
        await assert.rejects(service.createStudentVersionDownload({ studentId, versionId: admin.versionId }),
            error => error.status === status && error.code === code && !String(error.message).includes('connection lost'));
        assert.equal(admin.calls.downloaded, null);
    }
});

test('retorno ausente, múltiplo ou divergente da autorização não consulta o Storage', async () => {
    for (const changedRows of [[], null, [{}], [{ id_versao: 'outro' }],
        [{ id_versao: 'outro' }, { id_versao: 'outro' }]]) {
        const admin = repositoryAdmin();
        const service = createSgtcaService({ supabaseAdmin: admin.client,
            postgresGateway: deliveryGateway(admin, { rows: changedRows }).gateway });
        await assert.rejects(service.createStudentVersionDownload({ studentId, versionId: admin.versionId }),
            error => error.status === 503 && error.code === 'DOCUMENT_AUTHORIZATION_UNAVAILABLE');
        assert.equal(admin.calls.downloaded, null);
    }
});

test('tamanho BIGINT textual do PostgreSQL exige decimal canônico dentro do limite', async () => {
    for (const size of ['0', '-1', '014', '14.0', 'NaN', '15728641', '9007199254740992']) {
        const admin = repositoryAdmin();
        const row = { schema: 2, id_tentativa: null, id_execucao: null, artefato: 'original', paginas: null,
            sha256_entrega: createHash('sha256').update('%PDF-1.7\n%%EOF').digest('hex'),
            id_versao: admin.versionId, id_projeto: admin.projectId,
            nome_entrega: admin.version.nome_original, tipo_entrega: admin.version.tipo_original,
            tamanho_entrega: size, chave_entrega: admin.version.chave_original };
        const service = createSgtcaService({ supabaseAdmin: admin.client,
            postgresGateway: deliveryGateway(admin, { rows: [row] }).gateway });
        await assert.rejects(service.createStudentVersionDownload({ studentId, versionId: admin.versionId }),
            error => error.status === 503 && error.code === 'DOCUMENT_AUTHORIZATION_UNAVAILABLE');
        assert.equal(admin.calls.downloaded, null);
    }
});

function reviewAdmin({ actorRole = 'aluno', rpcError = null, inspection = 'aprovado', state = 'pronto' } = {}) {
    const versionId = '423e4567-e89b-42d3-a456-426614174004';
    const projectId = '523e4567-e89b-42d3-a456-426614174005';
    const calls = { reviewFilters: [], rpc: null, signed: 0 };
    const versions = [{
        id: versionId,
        id_projeto: projectId,
        numero_versao: 1,
        nome_original: 'parecer.pdf',
        tipo_original: 'application/pdf',
        tamanho_original: 100,
        estado: state,
        inspecao_estado: inspection,
        criado_em: '2026-09-11T10:00:00Z',
        chave_original: `${projectId}/${versionId}/original.pdf`,
    }];
    const reviews = [
        { id: '623e4567-e89b-42d3-a456-426614174006', id_versao: versionId, id_professor: professorId, numero_revisao: 1, parecer: 'Rascunho secreto', concluida: false, versao_controle: 1 },
        { id: '723e4567-e89b-42d3-a456-426614174007', id_versao: versionId, numero_revisao: 2, parecer: 'Parecer publicado', concluida: true, versao_controle: 2, publicada_em: '2026-09-11T11:00:00Z' },
    ];
    const client = {
        auth: {},
        from(table) {
            const filters = [];
            const query = {
                select() { return this; },
                eq(field, value) { filters.push([field, value]); if (table === 'revisoes_versao') calls.reviewFilters.push([field, value]); return this; },
                in(field, values) { filters.push([field, new Set(values)]); return this; },
                order() { return this; },
                async maybeSingle() {
                    if (table === 'usuarios') return { data: { id: actorRole === 'professor' ? professorId : studentId, nome: 'Pessoa', email: 'p@example.test', funcao: actorRole, ativo: true }, error: null };
                    if (table === 'projetos_tca') return { data: { id: projectId, id_aluno: studentId, id_professor: professorId, status: 'em_producao' }, error: null };
                    if (table === 'versoes_projeto') return { data: versions[0], error: null };
                    throw new Error(`Tabela inesperada: ${table}`);
                },
                then(resolve, reject) {
                    let rows = table === 'versoes_projeto' ? versions : reviews;
                    rows = rows.filter((row) => filters.every(([field, value]) => value instanceof Set ? value.has(row[field]) : row[field] === value));
                    return Promise.resolve({ data: structuredClone(rows), error: null }).then(resolve, reject);
                },
            };
            return query;
        },
        async rpc(name, args) {
            calls.rpc = [name, args];
            return { data: rpcError ? null : { id: args.p_id_revisao, parecer: args.p_parecer, concluida: args.p_concluida, numero_revisao: 2, versao_controle: 3 }, error: rpcError };
        },
        storage: { from() { return { async createSignedUrl() { calls.signed += 1; return { data: { signedUrl: 'https://storage.test/review' }, error: null }; } }; } },
    };
    const gateway = { async withActor({ userId }, operation) {

        return operation({ async query(sql, values) {
            if(sql.includes('salvar_parecer_orientador_contextual')) {
                assert.equal(userId,professorId);
                if(rpcError) throw Object.assign(new Error(rpcError.message),{code:'P0001'});
                if(inspection!=='aprovado'||state!=='pronto')throw Object.assign(new Error('VERSAO_NAO_INSPECIONADA'),{code:'P0001'});
                const [project,version,id,request,feedback,completed,expected,reason]=values;
                calls.rpc=['salvar_parecer_orientador_contextual',{p_id_revisao:id,p_id_requisicao:request,p_id_versao:version,p_parecer:feedback,p_concluida:completed,p_versao_esperada:expected,p_justificativa:reason}];
                return {rows:[{id,id_versao:version,id_professor:userId,parecer:feedback,concluida:completed,numero_revisao:2,versao_controle:'3'}]};
            }
            assert.equal(userId,studentId);
            assert.match(sql, /resolver_projeto_proprio/);
            assert.ok(values[0] === null || values[0] === projectId);
            return { rows: [{ id: projectId, id_aluno: studentId, id_professor: professorId, status: 'em_producao' }] };
        } });
    } };
    return { client, calls, versionId, projectId, gateway };
}

test('prévia PDF só informa caminho da API para versão pronta e inspecionada', async () => {
    for (const [inspection, state] of [['pendente', 'quarentena'], ['rejeitado', 'rejeitado'], [null, 'pronto'], ['aprovado', 'processando']]) {
        const admin = reviewAdmin({ inspection, state });
        const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });
        const detail = await service.getStudentVersionReview({ studentId, versionId: admin.versionId });
        assert.deepEqual(detail.visualizacao, { caminho: null });
        assert.equal(detail.versao.inspecao_estado, inspection);
        assert.equal(JSON.stringify(detail).includes('chave_original'), false);
        assert.equal(admin.calls.signed, 0);
    }
    const approved = reviewAdmin();
    const service = createSgtcaService({ supabaseAdmin: approved.client, postgresGateway: approved.gateway });
    const detail = await service.getStudentVersionReview({ studentId, versionId: approved.versionId });
    assert.equal(detail.visualizacao.caminho, `/api/aluno/projeto/versoes/${approved.versionId}/previa`);
    assert.equal(approved.calls.signed, 0);
});

test('listagem do aluno filtra rascunhos antes de montar a resposta', async () => {
    const admin = reviewAdmin();
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });
    const versions = await service.listStudentVersions({ studentId });
    assert.equal(versions[0].revisoes.length, 1);
    assert.equal(versions[0].revisao.parecer, 'Parecer publicado');
    assert.equal(JSON.stringify(versions).includes('Rascunho secreto'), false);
});

test('orientador vinculado recebe o rascunho e o histórico publicado', async () => {
    const admin = reviewAdmin({ actorRole: 'professor' });
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });
    const versions = await service.listProfessorProjectVersions({ professorId, projectId: admin.projectId });
    assert.equal(versions[0].revisoes.length, 2);
    assert.equal(versions[0].revisoes[0].parecer, 'Rascunho secreto');
});

test('salvamento de parecer envia controle otimista, justificativa e chave idempotente à RPC segura', async () => {
    const admin = reviewAdmin({ actorRole: 'professor' });
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });
    const requestId = '823e4567-e89b-42d3-a456-426614174008';
    await service.saveProfessorVersionReview({
        professorId,
        projectId: admin.projectId,
        versionId: admin.versionId,
        feedback: 'Parecer corrigido com segurança.',
        completed: true,
        expectedRevision: 2,
        clientRequestId: requestId,
        correctionJustification: 'Correção de uma referência no parecer anterior.',
    });
    assert.equal(admin.calls.rpc[0], 'salvar_parecer_orientador_contextual');
    assert.deepEqual(admin.calls.rpc[1], {
        p_id_revisao: admin.calls.rpc[1].p_id_revisao,
        p_id_requisicao: requestId,
        p_id_versao: admin.versionId,
        p_parecer: 'Parecer corrigido com segurança.',
        p_concluida: true,
        p_versao_esperada: 2,
        p_justificativa: 'Correção de uma referência no parecer anterior.',
    });
    assert.match(admin.calls.rpc[1].p_id_revisao, /^[0-9a-f-]{36}$/);
});

test('parecer recusa versão não inspecionada antes de chamar a RPC', async () => {
    for (const inspection of ['pendente', 'rejeitado', null]) {
        const admin = reviewAdmin({ actorRole: 'professor', inspection, state: 'pronto' });
        const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });
        await assert.rejects(service.saveProfessorVersionReview({
            professorId, projectId: admin.projectId, versionId: admin.versionId,
            feedback: 'Parecer reservado', completed: false, expectedRevision: 0,
            clientRequestId: '823e4567-e89b-42d3-a456-426614174008',
        }), (error) => error.status === 409 && error.code === 'DOCUMENT_NOT_AVAILABLE');
        assert.equal(admin.calls.rpc, null);
    }
});

test('parecer traduz recusa de inspeção revalidada na RPC', async () => {
    const admin = reviewAdmin({ actorRole: 'professor', rpcError: { message: 'VERSAO_NAO_INSPECIONADA' } });
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });
    await assert.rejects(service.saveProfessorVersionReview({
        professorId, projectId: admin.projectId, versionId: admin.versionId,
        feedback: 'Parecer reservado', completed: false, expectedRevision: 0,
        clientRequestId: '823e4567-e89b-42d3-a456-426614174008',
    }), (error) => error.status === 409 && error.code === 'DOCUMENT_NOT_AVAILABLE');
});

test('concorrência de parecer é traduzida em conflito claro', async () => {
    const admin = reviewAdmin({ actorRole: 'professor', rpcError: { message: 'REVISAO_DESATUALIZADA' } });
    const service = createSgtcaService({ supabaseAdmin: admin.client, postgresGateway: admin.gateway });
    await assert.rejects(
        service.saveProfessorVersionReview({
            professorId,
            projectId: admin.projectId,
            versionId: admin.versionId,
            feedback: 'Parecer concorrente.',
            completed: true,
            expectedRevision: 2,
            clientRequestId: '923e4567-e89b-42d3-a456-426614174009',
            correctionJustification: 'Outra aba já publicou uma correção.',
        }),
        (error) => error.status === 409 && error.code === 'REVIEW_STALE',
    );
});


test('requestId da requisição chega ao ator em listStudentProjects e sendProjectToBoard', async () => {
    const requestId = '923e4567-e89b-42d3-a456-426614174009';
    const seen = [];
    const make = (role) => ({ auth: {}, from(table) {
        const row = table === 'usuarios'
            ? { id: role === 'professor' ? professorId : studentId, nome: 'Usuário', email: 'u@e.test', funcao: role, ativo: true }
            : { id: themeProjectId, id_aluno: studentId, id_professor: professorId, status: 'em_producao' };
        return { select() { return this; }, eq() { return this; }, async maybeSingle() { return { data: row, error: null }; } };
    } });
    const gateway = { async withActor(actor, operation) {
        return operation({ async query(sql) {
            seen.push([sql.match(/sgtca\.(\w+)/)[1], actor.requestId]);
            if (sql.includes('listar_projetos_proprios')) return { rows: [] };
            return { rows: [{ id: themeProjectId, status: 'enviado_banca', id_versao_congelada: themeProjectId }] };
        } });
    } };
    const student = createSgtcaService({ supabaseAdmin: make('aluno'), postgresGateway: gateway });
    await student.listStudentProjects({ studentId, requestId });
    const professor = createSgtcaService({ supabaseAdmin: make('professor'), postgresGateway: gateway });
    await professor.sendProjectToBoard({ professorId, projectId: themeProjectId, versionId: themeProjectId, requestId }).catch(() => {});
    assert.deepEqual(seen.filter(([name]) => ['listar_projetos_proprios', 'enviar_banca_com_versao'].includes(name)),
        [['listar_projetos_proprios', requestId], ['enviar_banca_com_versao', requestId]]);
});
