'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');
const { createApp } = require('../src/app');
const { createMemoryAdmin, ids } = require('./helpers/active-accounts-admin.cjs');
const { createMessageMemory } = require('./helpers/message-history-memory.cjs');
const { resolveProjectMemory, dashboardProjectMemory, projectGateway } = require('./helpers/project-context-memory.cjs');
const file = { buffer: Buffer.from('%PDF-1.7\n%%EOF'), fileName: 'sintetico.pdf', mimeType: 'application/pdf', size: 14 };
const input = { userId: ids.student, studentId: ids.student, professorId: ids.professor, projectId: ids.project,
    versionId: ids.version, notificationId: ids.notification, theme: 'Tema sintético para testes',
    content: 'Mensagem sintética', clientRequestId: randomUUID(), feedback: 'Parecer sintético', completed: true, file, messageIds:[ids.message] };
const methods = {
    getMyProfile: 'student', getMyNavigation: 'student',
    getStudentDashboard: 'student', listStudentProjects: 'student', updateStudentTheme: 'student', listStudentVersions: 'student',
    uploadStudentVersion: 'student', createStudentVersionDownload: 'student', createStudentVersionPreview: 'student', getStudentVersionReview: 'student',
    listStudentMessages: 'student', sendStudentMessage: 'student', markStudentMessagesRead: 'student',
    getProfessorDashboard: 'professor', listProfessorProjectVersions: 'professor', createProfessorVersionDownload: 'professor', createProfessorVersionPreview: 'professor',
    listProfessorProjectMessages: 'professor', sendProfessorProjectMessage: 'professor',
    markProfessorProjectMessagesRead: 'professor', listNotifications: 'student', markNotificationRead: 'student', sendProjectToBoard: 'professor',
};

function documentGateway(memory) {
    const messages=createMessageMemory(memory);
    return { async withActor({ userId }, operation) {
        return operation({ async query(sql, values) {
            if (sql.includes('consultar_perfil_orientador') || sql.includes('listar_projetos_orientados')) {
                if (memory.state.profileError) throw memory.state.profileError;
                const actor=memory.tables.usuarios.find(row=>row.id===userId);
                if(actor?.ativo !== true || !['aluno','professor','admin','avaliador'].includes(actor.funcao)) throw Object.assign(new Error('SGTCA_ATOR_NAO_AUTORIZADO'),{code:'P0001'});
                if(actor.funcao!=='professor') throw Object.assign(new Error('PROJETO_NAO_AUTORIZADO'),{code:'P0001'});
                return {rows:sql.includes('consultar_perfil_orientador') ? [{nome:actor.nome}] : [{id_projeto:ids.project,tema:input.theme,estado:'em_producao',aluno_nome:'Aluno'}]};
            }
            if(sql.includes('salvar_parecer_orientador_contextual')) throw Object.assign(new Error('SGTCA_ATOR_NAO_AUTORIZADO'),{code:'P0001'});
            const [projectId, versionId] = values;
            if(sql.includes('modelo_canal_mensagens')||sql.includes('enviar_mensagem_canal'))return messages.query(userId,sql,values);
            if(sql.includes('listar_mensagens_canal'))return messages.query(userId,sql,[projectId,versionId,null,null]);
            if(sql.includes('confirmar_leitura_canal'))return messages.query(userId,sql,[projectId,versionId]);
            if (sql.includes('listar_projetos_proprios')) return {rows:[{id_projeto:ids.project,tema:input.theme,estado:'em_producao',orientador_nome:'Docente'}]};
            if (sql.includes('consultar_projeto_proprio')) return dashboardProjectMemory(memory,userId,projectId);
            if (sql.includes('resolver_projeto_proprio')) return resolveProjectMemory(memory,userId,projectId);
            if (sql.includes('alterar_tema_projeto_contextual')) return {rows:[{id:ids.project,tema_proposto:input.theme,status:'em_producao'}]};
            if (userId === ids.otherStudent || projectId !== ids.project || versionId !== ids.version) {
                throw Object.assign(new Error('ENTREGA_NAO_AUTORIZADA'), { code: 'P0001' });
            }
            if (sql.includes('enviar_banca_com_versao')) return { rows: [{
                id_projeto: ids.project, id_versao_congelada: ids.version, estado: 'enviada',
            }] };
            return { rows: [{ schema: 2, id_tentativa: null, id_execucao: null, artefato: 'original', paginas: null,
                sha256_entrega: createHash('sha256').update(file.buffer).digest('hex'),
                id_versao: ids.version, id_projeto: ids.project,
                nome_entrega: 'sintetico.pdf', tipo_entrega: 'application/pdf', tamanho_entrega: '14',
                chave_entrega: `${ids.project}/${ids.version}/original.pdf` }] };
        } });
    } };
}

const invalidProfiles = [
    ['inativo', row => { row.ativo = false; }, 'PROFILE_INACTIVE'],
    ['ativo nulo', row => { row.ativo = null; }, 'PROFILE_INACTIVE'],
    ['ativo ausente', row => { delete row.ativo; }, 'PROFILE_INACTIVE'],
    ['ativo textual', row => { row.ativo = 'true'; }, 'PROFILE_INACTIVE'],
    ['ativo numérico', row => { row.ativo = 1; }, 'PROFILE_INACTIVE'],
    ['função nula', row => { row.funcao = null; }, 'ROLE_FORBIDDEN'],
    ['função desconhecida', row => { row.funcao = 'coordenador'; }, 'ROLE_FORBIDDEN'],
    ['nome herdado de objeto', row => { row.funcao = 'toString'; }, 'ROLE_FORBIDDEN'],
    ['chave de protótipo', row => { row.funcao = '__proto__'; }, 'ROLE_FORBIDDEN'],
];
for(const [scenario, alter, code] of invalidProfiles) {
    test(`todos os métodos negam ${scenario} antes de ler/escrever domínio`, async () => {
        for(const [method, actor] of Object.entries(methods)) {
            const db = createMemoryAdmin(); alter(db.profile(ids[actor]));
            const service = createSgtcaService({ supabaseAdmin: db.client, postgresGateway:documentGateway(db) });
            await assert.rejects(service[method](input), error => error.status === 403 && error.code === (method==='getProfessorDashboard'?'TEACHER_FORBIDDEN':code), method);
            assert.deepEqual(db.trace, method==='getProfessorDashboard'?[]:[{ kind: 'table', table: 'usuarios' }], method);
        }
    });
}

test('perfil ausente e falha de consulta não autorizam domínio', async () => {
    for(const [method, actor] of Object.entries(methods)) {
        const db = createMemoryAdmin(); db.tables.usuarios = db.tables.usuarios.filter(row => row.id !== ids[actor]);
        const service = createSgtcaService({ supabaseAdmin: db.client, postgresGateway:documentGateway(db) });
        await assert.rejects(service[method](input), error => error.code === (method==='getProfessorDashboard'?'TEACHER_FORBIDDEN':'PROFILE_NOT_FOUND'), method);
        db.state.profileError = new Error('Falha sintética de banco');
        await assert.rejects(service[method](input), method==='getProfessorDashboard'?error=>error.status===503 && error.code==='TEACHER_CONTEXT_UNAVAILABLE':/Falha sintética/);
        assert.ok(db.trace.every(call => call.kind === 'table' && call.table === 'usuarios'));
    }
});

test('contas ativas conservam a matriz de métodos e a API pública do perfil', async () => {
    // Painel docente, modelo de revisão e entrega da banca usam contrato PostgreSQL contextual;
    // advisor-review-service/route e a homologação 042 cobrem o modelo sem simular perfil privilegiado.
    // esta simulação verifica tradução/API, não autorização efetiva SQL.
    // Comentários delegam ao gateway contextual: review-comments.test.js verifica composição/recusa;
    // os cenários SQL 044 verificam perfil inativo, vínculo, rascunho privado e permissões efetivas.
    // F4-D: a marca do guia de primeiro acesso delega ao gateway contextual (first-access-guide.test.js e o ensaio SQL da 104).
    // F2-G: comunicados e lembrete delegam ao gateway contextual (coordination-notices.test.js e o ensaio SQL da 088).
    // F4-B: a comparação de versões delega ao gateway contextual (version-compare.test.js e o ensaio SQL da 102).
    const serviceMethods = Object.keys(createSgtcaService({ supabaseAdmin: createMemoryAdmin().client })).filter(method => !['authenticate', 'checkReadiness', 'createBoardVersionDownload', 'createBoardVersionPreview', 'getProfessorVersionReview', 'saveProfessorVersionReview', 'getMessageChannelModel', 'listMessageChannelMessages', 'sendMessageChannelMessage', 'markMessageChannelRead', 'listMessageChannels', 'listVersionComments', 'getVersionComment', 'saveVersionComment', 'getReviewFollowup', 'markReviewCorrection', 'markReviewSeen', 'listSavedComments', 'listSeenGuides', 'markGuideSeen', 'saveSavedComment', 'removeSavedComment', 'listMyNotices', 'listCoordinationNotices', 'publishCoordinationNotice', 'closeCoordinationNotice', 'getEnrollmentReminder', 'sendEnrollmentReminder', 'prepareStudentDocument', 'listStudentDocumentPreparations', 'createStudentPreparationPreview', 'confirmStudentDocumentPreparation', 'discardStudentDocumentPreparation', 'getStudentChecklist', 'compareStudentVersions', 'compareProfessorVersions'].includes(method));
    assert.deepEqual(serviceMethods.sort(), Object.keys(methods).sort(), 'novos métodos de domínio devem entrar na matriz');
    for(const method of Object.keys(methods).filter(name => name !== 'uploadStudentVersion')) {
        const db = createMemoryAdmin(); const service = createSgtcaService({ supabaseAdmin: db.client, postgresGateway: documentGateway(db) });
        if(method==='markStudentMessagesRead')await service.listStudentMessages(input);
        if(method==='markProfessorProjectMessagesRead')await service.listProfessorProjectMessages(input);
        const result = await service[method](input);
        assert.ok(result, method);
    }
    const unavailable = createSgtcaService({ supabaseAdmin: createMemoryAdmin().client });
    await assert.rejects(unavailable.uploadStudentVersion({ ...input, idempotencyKey: randomUUID() }),
        error => error.status === 409 && error.code === 'DOCUMENT_PREPARATION_REQUIRED');
    for(const role of ['aluno', 'professor', 'admin', 'avaliador']) {
        const db = createMemoryAdmin(); db.profile(ids.student).funcao = role;
        const profile = await createSgtcaService({ supabaseAdmin: db.client }).getMyProfile(input);
        assert.deepEqual(Object.keys(profile).sort(), ['email','funcao','id','nome']);
    }
});

test('desativação e mudança de função são percebidas sem cache na próxima chamada', async () => {
    const db = createMemoryAdmin(); const service = createSgtcaService({ supabaseAdmin: db.client, postgresGateway: documentGateway(db) });
    const snapshot = structuredClone(db.tables.mensagens_projeto);
    assert.equal((await service.listStudentMessages(input)).mensagens.length, 1);
    db.profile(ids.student).ativo = false;
    await assert.rejects(service.listStudentMessages(input), error => error.code === 'PROFILE_INACTIVE');
    db.profile(ids.student).ativo = true; db.profile(ids.student).funcao = 'avaliador';
    await assert.rejects(service.sendStudentMessage(input), error => error.code === 'ROLE_FORBIDDEN');
    db.profile(ids.student).funcao = 'aluno';
    assert.equal((await service.listStudentMessages(input)).mensagens.length, 1);
    assert.deepEqual(db.tables.mensagens_projeto, snapshot, 'histórico preservado');
});

test('professor perde vínculo e alunos não recebem documentos de outro projeto', async () => {
    const db = createMemoryAdmin(); const service = createSgtcaService({ supabaseAdmin: db.client, postgresGateway: documentGateway(db) });
    for(const method of ['listProfessorProjectVersions','createProfessorVersionDownload','listProfessorProjectMessages','sendProfessorProjectMessage','markProfessorProjectMessagesRead','sendProjectToBoard']) {
        await assert.rejects(service[method]({ ...input, projectId: ids.otherProject }), error => error.status === 404, method);
    }
    await assert.rejects(service.createStudentVersionDownload({ ...input, studentId: ids.otherStudent }), error => error.status === 403);
    assert.ok(!db.trace.some(call => ['storage','write'].includes(call.kind)));
    db.tables.projetos_tca[0].id_professor = ids.otherProfessor;
    await assert.rejects(service.listProfessorProjectMessages(input), error => error.status === 404);
    assert.equal((await service.listStudentMessages(input)).mensagens.length, 1);
});

test('dashboard sem projeto não consulta vagas legadas e devolve orientadores vazio', async () => {
    const db = createMemoryAdmin(); db.tables.projetos_tca = [];
    const service = createSgtcaService({ supabaseAdmin: db.client, postgresGateway: projectGateway(db) });
    db.trace.length = 0;
    const dashboard = await service.getStudentDashboard({...input,projectId:undefined});
    assert.deepEqual(dashboard.orientadores, []);
    assert.equal(dashboard.projeto, null);
    assert.ok(!db.trace.some(call => call.table === 'vagas_orientacao'), 'vagas_orientacao não é consultada');
    assert.equal(service.enrollStudent, undefined, 'inscrição legada removida do serviço');
});

test('recusa de perfil pela RPC após validação inicial vira 403', async () => {
    for(const method of ['sendStudentMessage','sendProfessorProjectMessage']) {
        const db = createMemoryAdmin(); db.state.rpcError = { message: 'PERFIL_NAO_AUTORIZADO' };
        const service = createSgtcaService({ supabaseAdmin: db.client, postgresGateway: documentGateway(db) });
        await assert.rejects(service[method]({...input,projectId: method === 'sendStudentMessage' ? undefined : input.projectId}), error => error.status === 403 && ['PROFILE_FORBIDDEN','CHANNEL_FORBIDDEN'].includes(error.code), method);
    }
});

const endpoints = [
    ['GET','/api/me'], ['GET','/api/navigation'], ['GET','/api/notifications'],
    ['PATCH',`/api/notifications/${ids.notification}/read`],
    ['GET','/api/aluno/dashboard'],
    ['PATCH','/api/aluno/projeto/tema',{ tema_proposto: input.theme }],
    ['GET','/api/aluno/projeto/versoes'],
    ['GET',`/api/aluno/projeto/versoes/${ids.version}/arquivo`], ['GET',`/api/aluno/projeto/versoes/${ids.version}/previa`], ['GET',`/api/aluno/projeto/versoes/${ids.version}/revisao`],
    ['GET','/api/aluno/projeto/mensagens'], ['POST','/api/aluno/projeto/mensagens',{ conteudo: input.content, client_request_id: input.clientRequestId }],
    ['POST','/api/aluno/projeto/mensagens/lidas',{message_ids:[ids.message]}],
    ['GET','/api/professor/dashboard'], ['GET',`/api/professor/projetos/${ids.project}/versoes`],
    ['GET',`/api/professor/projetos/${ids.project}/versoes/${ids.version}/arquivo`],
    ['GET',`/api/professor/projetos/${ids.project}/versoes/${ids.version}/previa`],
    ['PUT',`/api/professor/projetos/${ids.project}/versoes/${ids.version}/revisao`,{
        parecer: input.feedback,
        concluida: true,
        versao_esperada: 0,
        requisicao_cliente: input.clientRequestId,
    }],
    ['GET',`/api/professor/projetos/${ids.project}/mensagens`],
    ['POST',`/api/professor/projetos/${ids.project}/mensagens`,{ conteudo: input.content, client_request_id: input.clientRequestId }],
    ['POST',`/api/professor/projetos/${ids.project}/mensagens/lidas`,{message_ids:[ids.message]}],
    ['POST','/api/professor/enviar-banca',{ id_projeto: ids.project, id_versao: ids.version }],
];
test('HTTP real + serviço real recusam token válido de conta inativa em todas as rotas de domínio', async () => {
    const db = createMemoryAdmin();
    const app = createApp({ service: createSgtcaService({ supabaseAdmin: db.client, postgresGateway:documentGateway(db) }), logger: { log() {}, error() {} },
        config: { nodeEnv:'test', serveStatic:false, trustProxy:false, corsOrigins:[], supabaseUrl:'http://127.0.0.1', supabaseAnonKey:'synthetic', maxUploadBytes:15728640 } });
    const server = await new Promise(resolve => { const instance = app.listen(0,'127.0.0.1',()=>resolve(instance)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        let response = await fetch(`${base}/api/aluno/projeto/mensagens`, { headers: { Authorization: 'Bearer synthetic-student' } });
        assert.equal(response.status,200); await response.arrayBuffer();
        for(const id of [ids.student,ids.professor]) db.profile(id).ativo = false;
        db.trace.length = 0;
        for(const [method,path,body] of endpoints) {
            const token = path.includes('/professor/') ? 'synthetic-professor' : 'synthetic-student';
            response = await fetch(base+path,{ method, headers: { Authorization:`Bearer ${token}`,
                ...(body ? { 'Content-Type': Buffer.isBuffer(body)?'application/pdf':'application/json' } : {}),
                ...(Buffer.isBuffer(body)? { 'X-File-Name':'sintetico.pdf', 'Idempotency-Key': randomUUID() } : {}) },
                body: body ? Buffer.isBuffer(body) ? body : JSON.stringify(body) : undefined });
            assert.equal(response.status,403,`${method} ${path}`);
            assert.equal((await response.json()).code,path==='/api/professor/dashboard'?'TEACHER_FORBIDDEN':method==='PUT'&&path.endsWith('/revisao')?'REVIEW_FORBIDDEN':'PROFILE_INACTIVE',path);
            assert.equal(response.headers.get('cache-control'),'no-store');
        }
        assert.ok(db.trace.every(call => call.kind==='table' && call.table==='usuarios'));
        db.profile(ids.student).ativo = true;
        response = await fetch(`${base}/api/aluno/projeto/mensagens`,{ headers: { Authorization:'Bearer synthetic-student' } });
        assert.equal(response.status,200); assert.equal((await response.json()).data.mensagens.length,1);
    } finally { await new Promise(resolve => server.close(resolve)); }
});


test('preparation methods use contextual gateway for inactive actors and never fall back to privileged profile tables',async()=>{
 const methods=['prepareStudentDocument','listStudentDocumentPreparations','createStudentPreparationPreview','confirmStudentDocumentPreparation','discardStudentDocumentPreparation','getStudentChecklist']; // F1-J: + getStudentChecklist
 for(const method of methods){
  const db=createMemoryAdmin();db.profile(ids.student).ativo=false;let calls=0;
  const gateway={async withActor(actor){calls++;assert.equal(actor.userId,ids.student);throw Object.assign(new Error('SGTCA_ATOR_NAO_AUTORIZADO'),{code:'P0001'});}};
  const service=createSgtcaService({supabaseAdmin:db.client,postgresGateway:gateway});
  await assert.rejects(service[method]({...input,attemptId:ids.version,idempotencyKey:randomUUID(),expectedVersion:1}),e=>e.status===403,method);
  assert.equal(calls,1);assert.deepEqual(db.trace,[],method);
  const unavailable=createSgtcaService({supabaseAdmin:db.client});
  await assert.rejects(unavailable[method]({...input,attemptId:ids.version,idempotencyKey:randomUUID(),expectedVersion:1}),e=>e.status===503,method);assert.deepEqual(db.trace,[]);
 }
});
