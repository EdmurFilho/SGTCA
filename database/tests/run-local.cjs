'use strict';
// Integração PostgreSQL real pelo driver pg instalado, somente no cluster local.
const { createLocalTestClient } = require('./local-test-client.cjs');
const { ROLE_SETUP, IDENTITY_SQL } = require('./pg-client-helper.cjs');
const { readFileSync, writeFileSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { buildReviewPublicationCases, concurrentReviewPublication } = require('./review-publication-cases.cjs');
const permissionsFoundation = require('./permissions-foundation.cjs');
const postgresGatewayIntegration = require('./postgres-gateway-integration.cjs');
const academicCampaigns = require('./academic-campaigns.cjs');
const archiveCases = require('./archive-cases.cjs');
const archiveCatalogCases = require('./archive-catalog-cases.cjs');
const documentQuarantineCases = require('./document-quarantine-cases.cjs');
const documentCompletionCases = require('./document-completion-cases.cjs');
const documentReservationCases = require('./document-reservation-cases.cjs');
const documentDeliveryCases = require('./document-delivery-cases.cjs');
const documentReconciliationCases = require('./document-reconciliation-cases.cjs');
const boardFoundationCases = require('./board-foundation-cases.cjs');
const boardReleaseCases = require('./board-release-cases.cjs');
const boardManagementCatalogCases = require('./board-management-catalog-cases.cjs');
const boardRubricCases = require('./board-rubric-cases.cjs');
const boardMemberCatalogCases = require('./board-member-catalog-cases.cjs');
const boardScheduleCases = require('./board-schedule-cases.cjs');
const boardCalendarCases = require('./board-calendar-cases.cjs');
const projectContextCases = require('./project-context-cases.cjs');
const messageChannelCases = require('./message-channel-cases.cjs');
const accessManagementCatalogCases = require('./access-management-catalog-cases.cjs');
const messageChannelModelCases = require('./message-channel-model-cases.cjs');
const projectCampaignFoundationCases = require('./project-campaign-foundation-cases.cjs');
const teacherProjectContextCases = require('./teacher-project-context-cases.cjs');
const teacherProjectContextFile = '202610090039_teacher_project_context.sql';
const projectJourneyCases = require('./project-journey-cases.cjs');
const projectJourneyHttp = require('./project-journey-http.cjs');
const advisorReviewCases = require('./advisor-review-cases.cjs');
const advisorReviewWriteCases = require('./advisor-review-write-cases.cjs');
const journeyPrerequisitesFile = '202610250040_project_journey_prerequisites.sql';
const journeyActivationFile = '202610250041_campaign_project_activation.sql';
const projectCampaignFoundationFile = '202610060038_project_campaign_foundation.sql';
const root = resolve(__dirname, '../..');
const migrationFiles = Object.freeze([
    '202608180001_foundation_hardening.sql',
    '202608180002_api_only.sql',
    '202608250003_document_repository.sql',
    '202608250004_version_reviews.sql',
    '202609080005_messages_notifications.sql',
    '202609100006_active_accounts.sql',
    '202609110007_review_publication.sql',
    '202609110008_permissions_foundation.sql',
    '202609150009_academic_campaigns.sql',
    '202609150010_profile_lock_policy.sql',
    '202609170011_campaign_access_hardening.sql',
    '202609220012_campaign_reassignment_hardening.sql',
    '202609230013_campaign_reassignment_authorization.sql',
    '202609240014_campaign_cancellation_reason_not_null.sql',
    '202609250015_recover_legacy_campaign_snapshot.sql',
    '202609250016_institutional_archive.sql',
    '202609250017_archive_catalog_intake.sql',
    '202609250018_archive_catalog_search.sql',
    '202609250019_document_quarantine_queue.sql',
    '202609260020_document_inspection_completion.sql',
    '202609280021_document_upload_reservations.sql',
    '202609280022_document_delivery_authorization.sql',
    '202609280023_document_upload_reconciliation.sql',
    '202609280024_board_foundation.sql',
    '202609280025_revoke_legacy_board_send.sql',
    '202609290026_board_releases.sql',
    '202609290027_board_document_delivery.sql',
    '202609290028_board_management_catalog.sql',
    '202609290029_board_rubric.sql',
    '202609290030_board_member_catalog.sql',
    '202609300031_board_schedule.sql',
    '202609300032_board_calendar.sql',
    '202610010033_project_context.sql',
    '202610020034_message_channel_receipts.sql',
    '202610020035_message_channel_identity_immutability.sql',
    '202610030036_access_management_catalog.sql',
    '202610040037_message_channel_model.sql',
]);
const migrationIndex=name=>{
    const index=migrationFiles.findIndex(file=>file.startsWith(name));
    if(index<0) throw new Error(`Migração ausente: ${name}`);
    return index;
};
const local = join(root, '.local-postgres');
const database = `sgtca_test_${randomBytes(8).toString('hex')}`;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
Object.assign(env, { PGPASSFILE: join(local, 'pgpass.conf'), PGCLIENTENCODING: 'UTF8',
    PGOPTIONS: '-c statement_timeout=15000 -c lock_timeout=10000', LC_ALL: 'C' });
const results = [], migrations = [];
let created = false, failure = null, serverVersion = null, catalog = null;
let messageBackfill = null;
const { raw, launch, launchHeld } = createLocalTestClient({ database, env });
function query(sql, db) { const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out; }
function denied(sql, pattern) { const r = raw(sql); assert.notEqual(r.code, 0, 'Operação indevida aceita'); assert.match(r.err, pattern); }
function asService(sql) { return `SET ROLE service_role; ${sql}`; }
function outputLines(out) { return out === '' ? [] : out.split(/\r?\n/); }
function parsedRows(out, fields) {
    return outputLines(out).map(line=>{
        const values=line.split('|');
        assert.equal(values.length,fields.length,`Quantidade inesperada de colunas em: ${line}`);
        return Object.fromEntries(values.map((value,index)=>[
            fields[index], value === '\\N' ? '' : value,
        ]));
    });
}
async function test(name, fn) {
    const start = Date.now();
    try { await fn(); results.push({ name, ok: true, ms: Date.now()-start }); console.log(`PASS ${name}`); }
    catch(e) { results.push({ name, ok: false, error: e.message }); throw e; }
}
const lit = x => x === null ? 'NULL' : `'${String(x).replaceAll("'", "''")}'`;
function migrationSource(file) {
    const sql=readFileSync(join(root,'database/migrations',file),'utf8');
    return {file,sql,sha256:createHash('sha256').update(sql).digest('hex')};
}
function applyPendingMigrations(files = migrationFiles) {
    const applied=[];
    for(const source of files.map(migrationSource)) {
        const recorded=query(`SELECT sha256 FROM local_homologacao.migracoes_aplicadas WHERE arquivo=${lit(source.file)};`);
        if(recorded) {
            assert.equal(recorded,source.sha256,`Hash divergente para migração já aplicada: ${source.file}`);
            continue;
        }
        if (source.file === '202610020034_message_channel_receipts.sql') {
            const student=randomUUID(),professor=randomUUID(),project=randomUUID();
            const ids=[randomUUID(),randomUUID()].sort();
            query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
              (${lit(student)},'Aluno backfill sintético',${lit(student+'@example.test')},'aluno'),
              (${lit(professor)},'Docente backfill sintético',${lit(professor+'@example.test')},'professor');
              INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
              (${lit(project)},${lit(student)},${lit(professor)},'Tema backfill sintético','em_producao');
              INSERT INTO public.mensagens_projeto(id,id_projeto,enviado_por,requisicao_cliente,conteudo,criado_em) VALUES
              (${lit(ids[1])},${lit(project)},${lit(professor)},${lit(randomUUID())},'Histórico sintético B','2025-06-01T10:20:30.123456Z'),
              (${lit(ids[0])},${lit(project)},${lit(student)},${lit(randomUUID())},'Histórico sintético A','2025-06-01T10:20:30.123456Z');`);
            const before=query(`SELECT id||'|'||criado_em::text FROM public.mensagens_projeto WHERE id_projeto=${lit(project)} ORDER BY id;`);
            messageBackfill={student,professor,project,ids,before};
        }
        query(source.sql);
        query(`INSERT INTO local_homologacao.migracoes_aplicadas(arquivo,sha256) VALUES(${lit(source.file)},${lit(source.sha256)});`);
        migrations.push({file:source.file,sha256:source.sha256});
        applied.push(source.file);
    }
    return applied;
}
async function verifyProjectCampaignFoundation(includeTeacherContext = false, includeJourney = false) {
    const source = migrationSource(projectCampaignFoundationFile);
    const harness = {query,denied,lit,test,randomUUID,race,launchHeld,foundationMigrationSql:source.sql};
    if (process.argv.includes('--advisor-review-write-only')) await advisorReviewWriteCases.prepare(harness);
    if (process.argv.includes('--advisor-review-only') || process.argv.includes('--advisor-review-write-only')) await advisorReviewCases.prepare(harness);
    if (includeTeacherContext) await teacherProjectContextCases.prepare(harness);
    const journeyState = includeJourney ? await projectJourneyCases.prepare(harness) : null;
    const foundationState = await projectCampaignFoundationCases.prepare(harness);
    await test('038 fundação contextual aplica após preparação e preserva migrações anteriores',()=>applyPendingMigrations([projectCampaignFoundationFile]));
    await projectCampaignFoundationCases(harness);
    if (includeTeacherContext) {
        await test('039 leitura docente contextual aplica sem abrir gates',()=>applyPendingMigrations([teacherProjectContextFile]));
        await teacherProjectContextCases(harness);
    }
    if (includeJourney) {
        await test('040 pré-requisitos contextuais aplicam com inscrição ainda fechada',()=>applyPendingMigrations([journeyPrerequisitesFile]));
        // A fixture negativa 038 representa legado incompleto. Encerrá-la pela
        // operação autorizada, sem associar o projeto órfão por suposição.
        await test('J01 encerra fixture legada sem fotografia pelo fluxo autorizado',()=>query(`BEGIN;
            SET LOCAL ROLE sgtca_api;
            SELECT set_config('sgtca.actor_id',${lit(foundationState.teacher)},true);
            SELECT sgtca.cancelar_inscricao_campanha(${lit(foundationState.unlinkedInscription)},'Encerramento de fixture sintética sem fotografia');COMMIT;`));
        harness.activationMigrationSql = migrationSource(journeyActivationFile).sql;
        await projectJourneyCases.beforeActivation(harness);
        await test('041 ativa inscrição e projeto após reconciliação estrita',()=>applyPendingMigrations([journeyActivationFile]));
        await projectJourneyCases(harness);
        await projectJourneyHttp({query,lit,test,database,state:journeyState});
    }
}
async function verifyMessageBackfill() {
    if (!messageBackfill) throw new Error('Fixture histórica anterior à migração 034 ausente');
    await test('M01 backfill preserva UUID/data e continua contador após empate histórico',()=>{
        const f=messageBackfill;
        assert.equal(query(`SELECT id||'|'||criado_em::text FROM public.mensagens_projeto WHERE id_projeto=${lit(f.project)} ORDER BY id;`),f.before);
        assert.deepEqual(outputLines(query(`SELECT id FROM public.mensagens_projeto WHERE id_projeto=${lit(f.project)} ORDER BY ordem_canal;`)),f.ids);
        assert.equal(query(`SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=${lit(f.project)};`),'2');
        const id=randomUUID();
        query(`INSERT INTO public.mensagens_projeto(id,id_projeto,enviado_por,requisicao_cliente,conteudo) VALUES
          (${lit(id)},${lit(f.project)},${lit(f.professor)},${lit(randomUUID())},'Nova mensagem sintética após backfill');`);
        assert.equal(query(`SELECT ordem_canal FROM public.mensagens_projeto WHERE id=${lit(id)};`),'3');
        assert.equal(query(`SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=${lit(f.project)};`),'3');
    });
}
function fixture({ inspected = true } = {}) {
    const f = Object.fromEntries(['s','p','s2','p2','fresh','project','project2','version','notice'].map(k=>[k, randomUUID()]));
    query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES
      (${lit(f.s)},'Aluno sintético',${lit(f.s+'@example.test')},'aluno'),
      (${lit(f.s2)},'Outro aluno',${lit(f.s2+'@example.test')},'aluno'),
      (${lit(f.fresh)},'Aluno sem projeto',${lit(f.fresh+'@example.test')},'aluno'),
      (${lit(f.p)},'Professor sintético',${lit(f.p+'@example.test')},'professor'),
      (${lit(f.p2)},'Outro professor',${lit(f.p2+'@example.test')},'professor');
      INSERT INTO public.vagas_orientacao(id_professor,limite_vagas,vagas_ocupadas) VALUES (${lit(f.p)},7,1),(${lit(f.p2)},7,1);
      INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
      (${lit(f.project)},${lit(f.s)},${lit(f.p)},'Pesquisa sintética inicial','em_producao'),
      (${lit(f.project2)},${lit(f.s2)},${lit(f.p2)},'Outra pesquisa sintética','em_producao');
      INSERT INTO public.notificacoes(id,id_usuario,tipo,titulo,corpo,chave_dedup) VALUES
      (${lit(f.notice)},${lit(f.s)},'sistema','Teste','Aviso sintético',${lit(f.notice)});`);
    query(asService(upload(f, f.s, f.version)));
    // Only for legacy regression scenarios unrelated to inspection; simulated
    // administrator transition in synthetic DB, never a production approval API.
    if (inspected) query(`UPDATE public.versoes_projeto SET inspecao_estado='aprovado',estado='pronto' WHERE id=${lit(f.version)};`);
    return f;
}
function upload(f, actor=f.s, id=randomUUID(), hash=randomBytes(32).toString('hex')) {
    return `SELECT id FROM public.registrar_versao_projeto(${lit(id)},${lit(f.project)},${lit(actor)},'sintetico.pdf','application/pdf',32,${lit(hash)},${lit(f.project+'/'+id+'/original.pdf')});`;
}
function operations(f) { return [
    ['inscricao', f.fresh, a=>`SELECT public.inscrever_aluno_atomico(${lit(a)},${lit(f.p)},'Pesquisa sintética nova');`],
    ['upload', f.s, a=>upload(f,a)],
    ['revisao', f.p, a=>`SELECT id FROM public.salvar_revisao_versao(${lit(randomUUID())},${lit(f.version)},${lit(a)},'Parecer sintético',true);`],
    ['mensagem', f.s, a=>`SELECT id FROM public.enviar_mensagem_projeto(${lit(randomUUID())},${lit(f.project)},NULL,${lit(a)},${lit(randomUUID())},'Mensagem sintética');`],
    ['tema', f.s, a=>`SELECT id FROM public.alterar_tema_projeto(${lit(a)},'Novo tema sintético');`],
    ['banca', f.p, a=>`SELECT id FROM public.enviar_projeto_banca(${lit(a)},${lit(f.project)});`],
    ['leitura', f.s, a=>`SELECT id_usuario FROM public.marcar_leitura_canal(${lit(a)},${lit(f.project)},now());`],
    ['notificacao', f.s, a=>`SELECT id FROM public.marcar_notificacao_lida(${lit(a)},${lit(f.notice)},now());`],
]; }
function childFailure(result) {
    const errorLine=result.err.split(/\r?\n/).find(line=>/^ERROR:/i.test(line.trim()));
    const summary=errorLine ? errorLine.trim() : 'sem mensagem SQL';
    return `código ${result.code}, sinal ${result.signal || 'nenhum'}, timeout ${result.timedOut}; ${summary}`;
}
async function waitEvent(app, event, done) {
    const until=Date.now()+7000;
    while(Date.now()<until) {
        if(query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name=${lit(app)} AND wait_event_type=${lit(event)});`)==='t') return;
        const early=await Promise.race([
            done.then(result=>({finished:true,result})),
            new Promise(resolve=>setTimeout(()=>resolve(null),40)),
        ]);
        if(early?.finished) throw new Error(`Processo ${app} terminou antes da espera ${event}: ${childFailure(early.result)}`);
    }
    throw new Error(`Espera ${event} não observada: ${app}`);
}
async function race(first, second, expectedSecond, hooks = {}) {
    const a='a_'+randomBytes(4).toString('hex'), b='b_'+randomBytes(4).toString('hex');
    const held=launchHeld(first,a);
    try { await held.ready(); }
    catch(error) { held.finish(false); await held.done; throw error; }
    const two=launch(second,b);
    try {
        await waitEvent(b,'Lock',two);
        // Gancho deterministico: age somente depois que a segunda transacao ja espera o lock (sem depender de relogio/carga).
        if(typeof hooks.afterLock==='function') await hooks.afterLock();
        await new Promise(resolve=>setTimeout(resolve,1500));
        held.finish(true);
    } catch(error) {
        held.finish(false);
        await Promise.all([held.done,two]);
        throw error;
    }
    const [r1,r2]=await Promise.all([held.done,two]);
    assert.equal(r1.code,0,`Primeira transação falhou: ${JSON.stringify(r1)}`);
    if(expectedSecond) {
        assert.notEqual(r2.code,0,`Segunda transação foi aceita: ${JSON.stringify(r2)}`);
        assert.match(r2.err,expectedSecond);
    } else assert.equal(r2.code,0,`Segunda transação falhou: ${JSON.stringify(r2)}`);
    return {first:r1,second:r2};
}
function reviewSnapshot(f) {
    return query(`SELECT jsonb_build_object(
      'reviews',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY numero_revisao) FROM public.revisoes_versao r WHERE id_versao=${lit(f.version)}),'[]'::jsonb),
      'operations',COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY id_requisicao) FROM public.operacoes_revisao_versao o WHERE id_versao=${lit(f.version)}),'[]'::jsonb),
      'events',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.eventos_auditoria e WHERE recurso='revisao_versao' AND metadados->>'id_versao'=${lit(f.version)}),'[]'::jsonb)
    );`);
}
async function reviewPublicationTests(f) {
    const ids={student:f.s,professor:f.p,otherProfessor:f.p2,project:f.project,version:f.version};
    for(const scenario of buildReviewPublicationCases(ids)) {
        await test(`A08: ${scenario.name}`,()=>{
            const before=reviewSnapshot(f);
            if(scenario.error) {
                const sql=scenario.sql.startsWith('SET LOCAL ROLE ')
                    ? `BEGIN; ${scenario.sql}`
                    : `BEGIN; ${asService(scenario.sql)}`;
                denied(sql,scenario.error);
                assert.equal(reviewSnapshot(f),before,'Cenário negado deixou efeito parcial');
                return;
            }
            const out=query(`BEGIN; ${asService(scenario.sql)} COMMIT;`);
            if(scenario.rows) {
                const fields=Object.keys(scenario.rows[0]);
                assert.deepEqual(parsedRows(out,fields),scenario.rows);
            }
            if(scenario.scalarSequence) assert.deepEqual(outputLines(out),scenario.scalarSequence);
        });
    }

    await test('A08: DELETE direto e cascata do projeto preservam parecer publicado',()=>{
        const review='b23e4567-e89b-42d3-a456-426614174011';
        const before=reviewSnapshot(f);
        denied(`BEGIN; ${asService(`DELETE FROM public.revisoes_versao WHERE id=${lit(review)};`)}`,/permission denied for table revisoes_versao/i);
        assert.equal(reviewSnapshot(f),before,'DELETE direto alterou o histórico');
        denied(`BEGIN; DELETE FROM public.revisoes_versao WHERE id=${lit(review)};`,/HISTORICO_REVISAO_IMUTAVEL/);
        assert.equal(reviewSnapshot(f),before,'DELETE pelo dono alterou o histórico');
        denied(`BEGIN; DELETE FROM public.projetos_tca WHERE id=${lit(f.project)};`,/HISTORICO_REVISAO_IMUTAVEL/);
        assert.equal(reviewSnapshot(f),before,'DELETE em cascata alterou o histórico');
        assert.equal(query(`SELECT count(*) FROM public.projetos_tca WHERE id=${lit(f.project)};`),'1');
    });

    await test('A08: dono da tabela não sobrescreve parecer publicado',()=>{
        const review='b23e4567-e89b-42d3-a456-426614174011';
        const before=reviewSnapshot(f);
        denied(`BEGIN; UPDATE public.revisoes_versao SET parecer='Sobrescrita indevida' WHERE id=${lit(review)};`,/REVISAO_PUBLICADA_IMUTAVEL/);
        assert.equal(reviewSnapshot(f),before,'UPDATE pelo dono alterou o histórico');
    });

    await test('A08: grants e gatilhos protegem operações e truncamento dos históricos',()=>{
        const before=reviewSnapshot(f);
        for(const statement of [
            'UPDATE public.operacoes_revisao_versao SET concluida=concluida',
            'DELETE FROM public.operacoes_revisao_versao',
            'TRUNCATE public.revisoes_versao',
            'TRUNCATE public.operacoes_revisao_versao',
        ]) denied(`BEGIN; ${asService(statement+';')}`,/permission denied for table (revisoes_versao|operacoes_revisao_versao)/i);
        denied('BEGIN; UPDATE public.operacoes_revisao_versao SET concluida=concluida;',/OPERACAO_REVISAO_IMUTAVEL/);
        denied('BEGIN; DELETE FROM public.operacoes_revisao_versao;',/OPERACAO_REVISAO_IMUTAVEL/);
        denied('BEGIN; TRUNCATE public.revisoes_versao, public.operacoes_revisao_versao;',/HISTORICO_REVISAO_IMUTAVEL/);
        denied('BEGIN; TRUNCATE public.operacoes_revisao_versao;',/HISTORICO_REVISAO_IMUTAVEL/);
        assert.equal(reviewSnapshot(f),before,'Tentativa direta alterou os históricos');
    });

    await test(`A08: ${concurrentReviewPublication.name}`,async()=>{
        const g=fixture();
        const tx=(request,review,text)=>concurrentReviewPublication.transactionSql({
            version:g.version,professor:g.p,expectedRevision:0,request,review,text,
        }).replace(/^BEGIN;\s*/,'').replace(/\s*COMMIT;$/,'');
        await race(asService(tx(randomUUID(),randomUUID(),'Primeira publicação sintética')),
            `BEGIN; ${asService(tx(randomUUID(),randomUUID(),'Segunda publicação sintética'))} COMMIT;`,
            /REVISAO_DESATUALIZADA/);
        assert.equal(query(`SELECT count(*) FROM public.revisoes_versao WHERE id_versao=${lit(g.version)} AND concluida IS TRUE;`),'1');
        assert.equal(query(`SELECT count(*) FROM public.eventos_auditoria WHERE recurso='revisao_versao' AND metadados->>'id_versao'=${lit(g.version)};`),'1');
    });
}
async function main() {
    const identity=query(IDENTITY_SQL,'postgres');
    assert.match(identity,/^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
    serverVersion=query('SHOW server_version;','postgres');
    // Papéis de plataforma somente neste cluster local. Não altera papéis existentes.
    query(ROLE_SETUP,'postgres');
    query(`CREATE DATABASE ${database};`,'postgres'); created=true;
    await test('baseline e migrações aplicam em banco novo',()=>{
        query(readFileSync(join(__dirname,'local-platform.sql'),'utf8'));
        query("SET sgtca.allow_destructive_bootstrap='yes';\n"+readFileSync(join(root,'sgtca_infraestrutura.sql'),'utf8'));
        query(readFileSync(join(root,'rpc_inscrever_aluno.sql'),'utf8'));
        query(`CREATE SCHEMA local_homologacao; CREATE TABLE local_homologacao.migracoes_aplicadas(
          arquivo text PRIMARY KEY, sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'), aplicada_em timestamptz NOT NULL DEFAULT clock_timestamp()
        );`);
        const foundation=migrationFiles.slice(0,8);
        const campaigns=migrationFiles.slice(8,migrationIndex('202609250019'));
        const applied=applyPendingMigrations(foundation);
        const legacyStudent=randomUUID(), legacyProfessor=randomUUID();
        const legacyProject=randomUUID(), legacyVacancy=randomUUID();
        query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
          (${lit(legacyStudent)},'Aluno legado sintético',${lit(legacyStudent+'@example.test')},'aluno',true),
          (${lit(legacyProfessor)},'Professor legado sintético',${lit(legacyProfessor+'@example.test')},'professor',true);
          INSERT INTO public.vagas_orientacao(id,id_professor,limite_vagas,vagas_ocupadas)
          VALUES(${lit(legacyVacancy)},${lit(legacyProfessor)},3,1);
          INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status)
          VALUES(${lit(legacyProject)},${lit(legacyStudent)},${lit(legacyProfessor)},'Fotografia legada sintética','em_producao');`);
        applied.push(...applyPendingMigrations(campaigns));
        const legacyVersion=randomUUID();
        query(asService(`SELECT id FROM public.registrar_versao_projeto(${lit(legacyVersion)},${lit(legacyProject)},${lit(legacyStudent)},'legado.pdf','application/pdf',64,${lit(randomBytes(32).toString('hex'))},${lit(legacyProject+'/'+legacyVersion+'/original.pdf')});`));
        assert.equal(query(`SELECT estado FROM public.versoes_projeto WHERE id=${lit(legacyVersion)};`),'pronto');
        applied.push(...applyPendingMigrations(migrationFiles.slice(migrationIndex('202609250019'),migrationIndex('202609280021'))));
        assert.deepEqual(applied,migrationFiles.slice(0,migrationIndex('202609280021')));
        assert.equal(query(`SELECT count(*) FROM sgtca.inscricoes_campanhas
          WHERE id_projeto_legado=${lit(legacyProject)};`),'1','Fotografia 009 não preservou o projeto legado');
        assert.equal(query(`SELECT estado||'|'||inspecao_estado FROM public.versoes_projeto WHERE id=${lit(legacyVersion)};`),'quarentena|pendente');
        assert.equal(query(`SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE id_versao=${lit(legacyVersion)};`),'1');
    });
    await test('executor pg local preserva autocommit, rollback em erro e sessões isoladas',()=>{
        query('CREATE TABLE local_homologacao.transporte_validacao(valor integer NOT NULL);');
        denied('INSERT INTO local_homologacao.transporte_validacao VALUES(1);SELECT 1/0;INSERT INTO local_homologacao.transporte_validacao VALUES(2);',/22012/);
        assert.equal(query('SELECT count(*) FROM local_homologacao.transporte_validacao;'),'1');
        denied('BEGIN;UPDATE local_homologacao.transporte_validacao SET valor=9;SELECT 1/0;COMMIT;',/22012/);
        assert.equal(query('SELECT valor FROM local_homologacao.transporte_validacao;'),'1');
        query("SET ROLE sgtca_api;SELECT set_config('sgtca.actor_id','123e4567-e89b-42d3-a456-426614174000',false);");
        assert.equal(query("SELECT current_user||'|'||COALESCE(current_setting('sgtca.actor_id',true),'');"),'sgtca_local|');
        query('DROP TABLE local_homologacao.transporte_validacao;');
    });
    if (process.argv.includes('--advisor-review-only') || process.argv.includes('--advisor-review-write-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await verifyProjectCampaignFoundation(true,true);
        applyPendingMigrations(['202610250042_advisor_review_model.sql']);
        await advisorReviewCases({query,denied,lit,test,randomUUID,race,launchHeld});
        if (process.argv.includes('--advisor-review-write-only')) {
            applyPendingMigrations(['202610280043_contextual_advisor_review_write.sql']);
            await advisorReviewWriteCases({query,denied,lit,test,randomUUID,race,launchHeld});
        }
        return;
    }
    if (process.argv.includes('--project-journey-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await verifyProjectCampaignFoundation(true,true);
        return;
    }
    if (process.argv.includes('--teacher-project-context-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await verifyProjectCampaignFoundation(true);
        return;
    }
    if (process.argv.includes('--project-campaign-foundation-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await verifyProjectCampaignFoundation();
        return;
    }
    if (process.argv.includes('--message-channel-model-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await messageChannelModelCases({query,denied,lit,test,randomUUID,race,launchHeld});
        return;
    }
    if (process.argv.includes('--access-management-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await accessManagementCatalogCases({query,denied,lit,test,randomUUID,race});
        return;
    }
    if (process.argv.includes('--message-channel-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await verifyMessageBackfill();
        await messageChannelCases({query,denied,lit,test,randomUUID,race,launchHeld});
        return;
    }
    if (process.argv.includes('--project-context-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await projectContextCases({query,denied,lit,test,randomUUID,race});
        return;
    }
    if (process.argv.includes('--document-completion-only')) {
        await documentCompletionCases({query,denied,lit,test,randomUUID,fixture,upload,asService});
        return;
    }
    if (process.argv.includes('--document-reservation-only')) {
        const reservationFixtures=Array.from({length:8},()=>fixture());
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021'),migrationIndex('202609280022')));
        await documentReservationCases({query,denied,lit,test,randomUUID,fixture:()=>reservationFixtures.shift(),asService,race});
        return;
    }
    if (process.argv.includes('--document-delivery-only')) {
        const deliveryFixtures=Array.from({length:6},()=>fixture());
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021'),migrationIndex('202609280023')));
        await documentDeliveryCases({query,denied,lit,test,randomUUID,fixture:()=>deliveryFixtures.shift(),asService});
        return;
    }
    if (process.argv.includes('--document-reconciliation-only')) {
        const fixtures=Array.from({length:7},()=>fixture());
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021'),migrationIndex('202609280024')));
        await documentReconciliationCases({query,denied,lit,test,randomUUID,fixture:()=>fixtures.shift(),race});
        return;
    }
    if (process.argv.includes('--board-release-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021'),migrationIndex('202609290029')));
        await boardReleaseCases({query,denied,lit,test,randomUUID,race});
        return;
    }
    if (process.argv.includes('--board-catalog-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021'),migrationIndex('202609290029')));
        await boardManagementCatalogCases({query,denied,lit,test,randomUUID});
        return;
    }
    if (process.argv.includes('--board-rubric-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await boardRubricCases({query,denied,lit,test,randomUUID,race});
        return;
    }
    if (process.argv.includes('--board-calendar-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await boardCalendarCases({query,denied,lit,test,randomUUID,race});
        return;
    }
    if (process.argv.includes('--board-schedule-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await boardScheduleCases({query,denied,lit,test,randomUUID,race});
        return;
    }
    if (process.argv.includes('--board-member-only')) {
        applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021')));
        await boardMemberCatalogCases({query,denied,lit,test,randomUUID});
        return;
    }
    await test('papéis sem privilégios administrativos e bucket privado',()=>{
        assert.equal(query("SELECT bool_and(NOT rolsuper) FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role');"),'t');
        assert.equal(query("SELECT public FROM storage.buckets WHERE id='documentos-tca';"),'f');
        assert.equal(query(asService('SELECT current_user;')),'service_role');
    });
    const f=fixture();
    await test('grants negam leitura/escrita direta e RPC a anon/authenticated',()=>{
        const tables=query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename;").split('\n');
        for(const role of ['anon','authenticated']) {
            for(const table of tables) for(const statement of [`SELECT * FROM public.${table}`,`DELETE FROM public.${table} WHERE false`,`INSERT INTO public.${table} DEFAULT VALUES`])
                denied(`SET ROLE ${role}; ${statement};`,/permission denied/);
            denied(`SET ROLE ${role}; UPDATE public.usuarios SET ativo=true WHERE false;`,/permission denied/);
            denied(`SET ROLE ${role}; CREATE TABLE public.injecao_sintetica(id int);`,/permission denied/);
            for(const [,actor,call] of operations(f)) denied(`SET ROLE ${role}; ${call(actor)}`,/permission denied/);
            denied(`SET ROLE ${role}; SELECT public.fn_get_minha_funcao();`,/permission denied/);
            denied(`SET ROLE ${role}; SELECT public.fn_inscrever_aluno(${lit(f.p)},'Pesquisa sintética');`,/permission denied/);
        }
        assert.equal(query("SELECT bool_and(relrowsecurity) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r';"),'t');
    });
    await test('RPCs A02 preservam owner e search_path explicitamente seguro',()=>{
        const names=['fn_get_minha_funcao','fn_inscrever_aluno','inscrever_aluno_atomico','registrar_versao_projeto','salvar_revisao_versao','enviar_mensagem_projeto','alterar_tema_projeto','enviar_projeto_banca','marcar_leitura_canal','marcar_notificacao_lida'];
        assert.equal(query(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND proname IN (${names.map(lit)}) AND prosecdef AND proowner='sgtca_local'::regrole AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp'];`),'10');
    });
    for(const [name,actor,call] of operations(f)) {
        await test(`${name}: ativo permitido; inativo, ausente e NULL recusados`,()=>{
            const nullActorError=name==='revisao'
                ? /PERFIL_NAO_AUTORIZADO|REVISAO_ENTRADA_INVALIDA/
                : /PERFIL_NAO_AUTORIZADO/;
            query(`BEGIN; SET LOCAL ROLE service_role; ${call(actor)} ROLLBACK;`);
            denied(`BEGIN; UPDATE public.usuarios SET ativo=false WHERE id=${lit(actor)}; SET LOCAL ROLE service_role; ${call(actor)}`,/PERFIL_NAO_AUTORIZADO/);
            const beforeNull=name==='revisao' ? reviewSnapshot(f) : null;
            denied(asService(call(null)),nullActorError);
            if(beforeNull!==null) assert.equal(reviewSnapshot(f),beforeNull,'Ator NULL alterou a revisão');
            denied(asService(call(randomUUID())),/PERFIL_NAO_AUTORIZADO/);
            // Fixture nula transacional: nunca enfraquece o esquema persistido.
            denied(`BEGIN; ALTER TABLE public.usuarios ALTER COLUMN ativo DROP NOT NULL; UPDATE public.usuarios SET ativo=NULL WHERE id=${lit(actor)}; SET LOCAL ROLE service_role; ${call(actor)}`,/PERFIL_NAO_AUTORIZADO/);
        });
    }
    await test('vínculos cruzados e estados fechados negados',()=>{
        const ops=operations(f);
        for(const name of ['upload','mensagem','banca','revisao','leitura','notificacao']) {
            const [,actor,call]=ops.find(o=>o[0]===name);
            denied(asService(call(actor===f.p?f.p2:f.s2)),/PROJETO_NAO_ENCONTRADO|CANAL_NAO_AUTORIZADO|REVISAO_NAO_AUTORIZADA|NOTIFICACAO_NAO_ENCONTRADA/);
        }
        for(const name of ['upload','tema','banca']) {
            const [,actor,call]=ops.find(o=>o[0]===name);
            denied(`BEGIN; UPDATE public.projetos_tca SET status='aprovado' WHERE id=${lit(f.project)}; SET LOCAL ROLE service_role; ${call(actor)}`,/UPLOAD_BLOQUEADO_PELO_ESTADO|TEMA_BLOQUEADO|ESTADO_INVALIDO/);
        }
    });
    await test('perfil legado ausente/inativo e professor inválido negados',()=>{
        denied(asService(`SELECT public.fn_inscrever_aluno(${lit(f.p)},'Pesquisa sintética');`),/PERFIL_NAO_AUTORIZADO/);
        assert.equal(query(asService('SELECT public.fn_get_minha_funcao() IS NULL;')),'t');
        denied(`BEGIN; UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.p)}; SET LOCAL ROLE service_role; SELECT public.inscrever_aluno_atomico(${lit(f.fresh)},${lit(f.p)},'Pesquisa sintética');`,/PROFESSOR_NAO_ENCONTRADO/);
    });
    await test('tipos/constraints rejeitam valores inválidos; funções incompatíveis negadas',()=>{
        denied(`UPDATE public.usuarios SET ativo=NULL WHERE id=${lit(f.s)};`,/not-null constraint/);
        denied(`UPDATE public.usuarios SET funcao=NULL WHERE id=${lit(f.s)};`,/not-null constraint/);
        denied(`UPDATE public.usuarios SET funcao='coordenador_inexistente' WHERE id=${lit(f.s)};`,/invalid input value for enum/);
        for(const [name,actor,call] of operations(f).filter(o=>o[0]!=='notificacao')) {
            denied(`BEGIN; UPDATE public.usuarios SET funcao='avaliador' WHERE id=${lit(actor)}; SET LOCAL ROLE service_role; ${call(actor)}`,/PERFIL_NAO_AUTORIZADO/);
        }
    });
    await test('reativação preserva histórico e libera operação válida',()=>{
        const g=fixture();
        query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(g.s)};`);
        denied(asService(operations(g).find(o=>o[0]==='tema')[2](g.s)),/PERFIL_NAO_AUTORIZADO/);
        query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(g.s)};`);
        query(asService(operations(g).find(o=>o[0]==='tema')[2](g.s)));
        assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=${lit(g.project)};`),'1');
    });
    await test('hash duplicado e limite de dez versões preservados',()=>{
        const g=fixture(), hash='a'.repeat(64);
        query(asService(upload(g,g.s,randomUUID(),hash)));
        denied(asService(upload(g,g.s,randomUUID(),hash)),/ARQUIVO_DUPLICADO/);
        for(let i=2;i<10;i++) query(asService(upload(g)));
        denied(asService(upload(g)),/LIMITE_DE_VERSOES/);
        assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=${lit(g.project)};`),'10');
    });
    for(const name of operations(f).map(o=>o[0])) await test(`${name}: desativação aguarda commit; chamada seguinte negada`,async()=>{
        const g=fixture(); const [,actor,call]=operations(g).find(o=>o[0]===name);
        await race(asService(call(actor)),`UPDATE public.usuarios SET ativo=false WHERE id=${lit(actor)};`);
        denied(asService(call(actor)),/PERFIL_NAO_AUTORIZADO/);
    });
    for(const name of operations(f).map(o=>o[0])) await test(`${name}: RPC em espera recusa desativação já confirmada`,async()=>{
        const g=fixture(); const [,actor,call]=operations(g).find(o=>o[0]===name);
        await race(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(actor)};`,asService(call(actor)),/PERFIL_NAO_AUTORIZADO/);
    });
    await test('mesmo aluno em dois orientadores: uma inscrição',async()=>{
        const g=fixture();
        await race(asService(`SELECT public.inscrever_aluno_atomico(${lit(g.fresh)},${lit(g.p)},'Tema sintético A');`),asService(`SELECT public.inscrever_aluno_atomico(${lit(g.fresh)},${lit(g.p2)},'Tema sintético B');`),/JA_INSCRITO/);
        assert.equal(query(`SELECT count(*) FROM public.projetos_tca WHERE id_aluno=${lit(g.fresh)};`),'1');
        assert.equal(query(`SELECT sum(vagas_ocupadas) FROM public.vagas_orientacao WHERE id_professor IN (${lit(g.p)},${lit(g.p2)});`),'3');
    });
    await test('última vaga concorrente: sem exceder capacidade',async()=>{
        const g=fixture(), other=fixture().fresh;
        query(`UPDATE public.vagas_orientacao SET limite_vagas=2 WHERE id_professor=${lit(g.p)};`);
        await race(asService(`SELECT public.inscrever_aluno_atomico(${lit(g.fresh)},${lit(g.p)},'Tema sintético A');`),asService(`SELECT public.inscrever_aluno_atomico(${lit(other)},${lit(g.p)},'Tema sintético B');`),/VAGAS_ESGOTADAS/);
        assert.equal(query(`SELECT vagas_ocupadas=limite_vagas FROM public.vagas_orientacao WHERE id_professor=${lit(g.p)};`),'t');
    });
    await test('banca concorrente bloqueia upload que aguardou estado',async()=>{
        const g=fixture();
        await race(asService(`SELECT id FROM public.enviar_projeto_banca(${lit(g.p)},${lit(g.project)});`),asService(upload(g)),/UPLOAD_BLOQUEADO_PELO_ESTADO/);
        assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=${lit(g.project)};`),'1');
    });
    await test('troca de vínculo durante espera impede mensagem/revisão',async()=>{
        for(const name of ['mensagem','revisao']) {
            const g=fixture();
            const call=name==='mensagem'?`SELECT id FROM public.enviar_mensagem_projeto(${lit(randomUUID())},${lit(g.project)},NULL,${lit(g.p)},${lit(randomUUID())},'Teste sintético');`:operations(g).find(o=>o[0]==='revisao')[2](g.p);
            await race(`UPDATE public.projetos_tca SET id_professor=${lit(g.p2)} WHERE id=${lit(g.project)};`,asService(call),/CANAL_NAO_AUTORIZADO|REVISAO_NAO_AUTORIZADA/);
        }
    });
    await test('envio concorrente idempotente produz mensagem e notificação únicas',async()=>{
        const g=fixture(), request=randomUUID();
        const send=()=>asService(`SELECT id FROM public.enviar_mensagem_projeto(${lit(randomUUID())},${lit(g.project)},NULL,${lit(g.s)},${lit(request)},'Mensagem sintética');`);
        await race(send(),send());
        assert.equal(query(`SELECT count(*) FROM public.mensagens_projeto WHERE requisicao_cliente=${lit(request)};`),'1');
        assert.equal(query(`SELECT count(*) FROM public.notificacoes n JOIN public.mensagens_projeto m ON n.chave_dedup='message:'||m.id::text WHERE m.requisicao_cliente=${lit(request)};`),'1');
    });
    await test('mesma chave em outro projeto e versão alheia são recusadas',()=>{
        const g=fixture(), request=randomUUID();
        query(`UPDATE public.projetos_tca SET id_professor=${lit(g.p)} WHERE id=${lit(g.project2)};`);
        const send=(project,version='NULL')=>asService(`SELECT id FROM public.enviar_mensagem_projeto(${lit(randomUUID())},${lit(project)},${version},${lit(g.p)},${lit(request)},'Teste sintético');`);
        query(send(g.project));
        denied(send(g.project2),/REQUISICAO_REUTILIZADA/);
        denied(send(g.project2,lit(g.version)),/VERSAO_INVALIDA/);
    });
    await test('uploads concorrentes recebem números diferentes',async()=>{
        const g=fixture();
        await race(asService(upload(g)),asService(upload(g)));
        assert.equal(query(`SELECT string_agg(numero_versao::text,',' ORDER BY numero_versao) FROM public.versoes_projeto WHERE id_projeto=${lit(g.project)};`),'1,2,3');
    });
    await reviewPublicationTests(fixture());
    await permissionsFoundation({query,raw,denied,lit,test,randomUUID,race});
    await postgresGatewayIntegration({
        adminQuery:query,database,host:'127.0.0.1',port:55432,test,uuid:randomUUID,
    });
    await academicCampaigns({query,denied,lit,test,randomUUID,race});
    await archiveCases({query,denied,lit,test,randomUUID});
    await archiveCatalogCases({query,denied,lit,test,randomUUID});
    await documentQuarantineCases({query,denied,lit,test,randomUUID,fixture,upload,asService});
    await documentCompletionCases({query,denied,lit,test,randomUUID,fixture,upload,asService});
    const reservationFixtures=Array.from({length:8},()=>fixture());
    const deliveryFixtures=Array.from({length:6},()=>fixture());
    const reconciliationFixtures=Array.from({length:7},()=>fixture());
    applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280021'),migrationIndex('202609280022')));
    await documentReservationCases({query,denied,lit,test,randomUUID,fixture:()=>reservationFixtures.shift(),asService,race});
    applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280022'),migrationIndex('202609280023')));
    await documentDeliveryCases({query,denied,lit,test,randomUUID,fixture:()=>deliveryFixtures.shift(),asService});
    applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280023'),migrationIndex('202609280024')));
    await documentReconciliationCases({query,denied,lit,test,randomUUID,fixture:()=>reconciliationFixtures.shift(),race});
    applyPendingMigrations(migrationFiles.slice(migrationIndex('202609280024'),migrationIndex('202609290029')));
    await boardFoundationCases({query,denied,lit,test,randomUUID,race});
    await boardReleaseCases({query,denied,lit,test,randomUUID,race});
    await boardManagementCatalogCases({query,denied,lit,test,randomUUID});
    applyPendingMigrations(migrationFiles.slice(migrationIndex('202609290029')));
    await boardRubricCases({query,denied,lit,test,randomUUID,race});
    await boardMemberCatalogCases({query,denied,lit,test,randomUUID});
    await boardScheduleCases({query,denied,lit,test,randomUUID,race});
    await boardCalendarCases({query,denied,lit,test,randomUUID,race});
    await projectContextCases({query,denied,lit,test,randomUUID,race});
    await verifyMessageBackfill();
    await messageChannelCases({query,denied,lit,test,randomUUID,race,launchHeld});
    await accessManagementCatalogCases({query,denied,lit,test,randomUUID,race});
    await messageChannelModelCases({query,denied,lit,test,randomUUID,race,launchHeld});
    await verifyProjectCampaignFoundation(true);
    await test('segunda execução do migrador mantém registros e valida hashes',()=>{
        const snapshot=()=>query(`SELECT name||'|'||rows||'|'||digest FROM (
          SELECT 'projetos' name,count(*) rows,md5(COALESCE(jsonb_agg(to_jsonb(p) ORDER BY id)::text,'[]')) digest FROM public.projetos_tca p
          UNION ALL SELECT 'versoes',count(*),md5(COALESCE(jsonb_agg(to_jsonb(v) ORDER BY id)::text,'[]')) FROM public.versoes_projeto v
          UNION ALL SELECT 'mensagens',count(*),md5(COALESCE(jsonb_agg(to_jsonb(m) ORDER BY id)::text,'[]')) FROM public.mensagens_projeto m
          UNION ALL SELECT 'revisoes',count(*),md5(COALESCE(jsonb_agg(to_jsonb(r) ORDER BY id)::text,'[]')) FROM public.revisoes_versao r
          UNION ALL SELECT 'operacoes_revisao',count(*),md5(COALESCE(jsonb_agg(to_jsonb(o) ORDER BY id_requisicao)::text,'[]')) FROM public.operacoes_revisao_versao o
          UNION ALL SELECT 'eventos_publicos',count(*),md5(COALESCE(jsonb_agg(to_jsonb(e) ORDER BY id)::text,'[]')) FROM public.eventos_auditoria e
          UNION ALL SELECT 'atribuicoes',count(*),md5(COALESCE(jsonb_agg(to_jsonb(a) ORDER BY id)::text,'[]')) FROM sgtca.atribuicoes_funcoes a
          UNION ALL SELECT 'eventos_permissoes',count(*),md5(COALESCE(jsonb_agg(to_jsonb(e) ORDER BY id)::text,'[]')) FROM sgtca.eventos_auditoria e
        ) s ORDER BY name;`);
        const before=snapshot();
        assert.deepEqual(applyPendingMigrations([...migrationFiles,projectCampaignFoundationFile,teacherProjectContextFile]),[]);
        const after=snapshot();
        if(after!==before) {
            const a=new Map(outputLines(before).map(line=>[line.split('|')[0],line]));
            const b=new Map(outputLines(after).map(line=>[line.split('|')[0],line]));
            const changed=[...new Set([...a.keys(),...b.keys()])].filter(k=>a.get(k)!==b.get(k));
            assert.fail(`Migrador alterou tabelas já aplicadas: ${changed.join(', ')}`);
        }
        const first=migrationFiles[0], original=query(`SELECT sha256 FROM local_homologacao.migracoes_aplicadas WHERE arquivo=${lit(first)};`);
        query(`UPDATE local_homologacao.migracoes_aplicadas SET sha256=${lit('0'.repeat(64))} WHERE arquivo=${lit(first)};`);
        assert.throws(()=>applyPendingMigrations(),/Hash divergente/);
        query(`UPDATE local_homologacao.migracoes_aplicadas SET sha256=${lit(original)} WHERE arquivo=${lit(first)};`);
    });
    catalog=JSON.parse(query(`SELECT json_build_object(
      'functions',(SELECT json_agg(json_build_object('name',p.oid::regprocedure::text,'owner',pg_get_userbyid(p.proowner),'securityDefiner',p.prosecdef,'settings',p.proconfig,'acl',p.proacl::text) ORDER BY p.proname)
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef),
      'tables',(SELECT json_agg(json_build_object('name',c.relname,'rls',c.relrowsecurity,'acl',c.relacl::text) ORDER BY c.relname)
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r')
    );`));
}
main().catch(error=>{ failure=error.message; console.error(error.message); process.exitCode=1; }).finally(()=>{
    // Preserva o banco sintético para inspeção. Jamais remove banco existente.
    const report={date:new Date().toISOString(),database:created?database:null,postgres:serverVersion,ok:!failure,failure,
        platform:'auth.uid, storage.buckets e papéis são fixtures; PostgreSQL/locks/grants reais',migrations,catalog,results};
    try {
        writeFileSync(join(__dirname,'last-sql-test.json'),JSON.stringify(report,null,2));
    } catch (writeError) {
        console.error(`Relatório não pôde ser salvo: ${writeError.code || writeError.message}`);
        process.exitCode=1;
    }
    console.log(`${results.filter(r=>r.ok).length}/${results.length} cenários; ${created?'banco sintético preservado: '+database:'nenhum banco criado'}`);
});
