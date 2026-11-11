'use strict';
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');

module.exports=async function documentReservationCases({query,denied,lit,test,randomUUID,fixture,asService,race}) {
    const api=(actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql} COMMIT;`;
    const hash=()=>randomBytes(32).toString('hex');
    const reserve=(f,key,digest=hash(),actor=f.s,project=f.project,name='tca.pdf')=>
        api(actor,`SELECT id_versao||'|'||chave_original||'|'||estado FROM sgtca.reservar_upload_documento(
            ${lit(project)},${lit(key)},${lit(name)},'application/pdf',32,${lit(digest)});`);
    const confirm=(actor,key)=>api(actor,`SELECT id||'|'||numero_versao||'|'||estado||'|'||inspecao_estado
        FROM sgtca.confirmar_upload_documento(${lit(key)});`);
    await test('P3: reserva idempotente, chave interna e confirmação única em quarentena',()=>{
        const f=fixture(),key=randomUUID(),digest=hash();
        const first=query(reserve(f,key,digest)).split('\n').find(x=>x.includes('|reservada'));
        assert.ok(first);
        const [version,objectKey,state]=first.split('|');
        assert.equal(state,'reservada');
        assert.equal(objectKey,`${f.project}/${version}/original.pdf`);
        assert.equal(query(reserve(f,key,digest)).split('\n').find(x=>x.includes('|reservada')),first);
        denied(reserve(f,key,hash()),/REQUISICAO_REUTILIZADA/);
        assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=${lit(version)};`),'0');
        const done=query(confirm(f.s,key)).split('\n').find(x=>x.includes('|quarentena|pendente'));
        assert.equal(done,`${version}|2|quarentena|pendente`);
        assert.equal(query(confirm(f.s,key)).split('\n').find(x=>x.includes('|quarentena|pendente')),done);
        assert.equal(query(`SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE id_versao=${lit(version)};`),'1');
        assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE request_id=${lit(key)};`),'2');
    });
    await test('P3: privilégios e identidade ausente/cross-project são negados',()=>{
        const f=fixture(),key=randomUUID();
        for(const role of ['anon','authenticated','service_role','sgtca_document_worker']) {
            denied(`SET ROLE ${role}; SELECT sgtca.reservar_upload_documento(${lit(f.project)},${lit(key)},'tca.pdf','application/pdf',32,${lit(hash())});`,/permission denied/);
            denied(`SET ROLE ${role}; SELECT sgtca.confirmar_upload_documento(${lit(key)});`,/permission denied/);
        }
        denied(asService(`SELECT public.registrar_versao_projeto(${lit(randomUUID())},${lit(f.project)},${lit(f.s)},'tca.pdf','application/pdf',32,${lit(hash())},'arbitrary/key');`),/permission denied/);
        denied(asService(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
            VALUES(${lit(randomUUID())},${lit(f.project)},2,'tca.pdf','application/pdf',32,${lit(hash())},'arbitrary/key','quarentena',${lit(f.s)});`),/permission denied/);
        denied(`SET ROLE sgtca_api; SELECT sgtca.reservar_upload_documento(${lit(f.project)},${lit(key)},'tca.pdf','application/pdf',32,${lit(hash())});`,/SGTCA_ATOR_AUSENTE/);
        denied(reserve(f,key,hash(),f.s2),/PROJETO_NAO_ENCONTRADO/);
        denied(reserve(f,key,hash(),f.p),/PERFIL_NAO_AUTORIZADO/);
    });
    await test('P3: desativação, mudança de vínculo e banca bloqueiam confirmação',()=>{
        for(const mutation of [
            f=>`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.s)};`,
            f=>`UPDATE public.projetos_tca SET id_aluno=${lit(f.fresh)} WHERE id=${lit(f.project)};`,
            f=>`UPDATE public.projetos_tca SET status='aprovado' WHERE id=${lit(f.project)};`,
        ]) {
            const f=fixture(),key=randomUUID();query(reserve(f,key));query(mutation(f));
            denied(confirm(f.s,key),/SGTCA_ATOR_NAO_AUTORIZADO|PROJETO_NAO_ENCONTRADO|UPLOAD_BLOQUEADO_PELO_ESTADO/);
            assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=(SELECT id_versao FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(key)});`),'0');
        }
    });
    await test('P3: expiração bloqueia confirmação; reservas ativas consomem as dez vagas',()=>{
        const f=fixture();
        const keys=Array.from({length:9},()=>randomUUID());
        for(const key of keys) query(reserve(f,key));
        denied(reserve(f,randomUUID()),/LIMITE_DE_VERSOES/);
        query(`UPDATE sgtca.reservas_upload_documento SET expira_em=clock_timestamp()-interval '1 second' WHERE id_requisicao=${lit(keys[0])};`);
        denied(confirm(f.s,keys[0]),/RESERVA_EXPIRADA/);
        query(reserve(f,randomUUID()));
        assert.equal(query(`SELECT estado FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(keys[0])};`),'expirada');
    });
    await test('P3: banca que confirma primeiro impede reserva que aguardava lock',async()=>{
        const f=fixture(),key=randomUUID(),digest=hash();
        const reserveSql=`SET ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.s)},false);
            SELECT id_versao FROM sgtca.reservar_upload_documento(${lit(f.project)},${lit(key)},'tca.pdf','application/pdf',32,${lit(digest)});`;
        await race(asService(`UPDATE public.projetos_tca SET status='aprovado' WHERE id=${lit(f.project)};`),reserveSql,/UPLOAD_BLOQUEADO_PELO_ESTADO/);
        assert.equal(query(`SELECT count(*) FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(key)};`),'0');
    });
    await test('P3: duas reservas disputam última vaga sem exceder dez versões',async()=>{
        const f=fixture();
        for(let i=0;i<8;i++) query(reserve(f,randomUUID()));
        const reservationSql=(key,digest)=>`SET ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.s)},false);
            SELECT id_versao FROM sgtca.reservar_upload_documento(${lit(f.project)},${lit(key)},'tca.pdf','application/pdf',32,${lit(digest)});`;
        const a=randomUUID(),b=randomUUID();
        await race(reservationSql(a,hash()),reservationSql(b,hash()),/LIMITE_DE_VERSOES/);
        assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=${lit(f.project)};`),'1');
        assert.equal(query(`SELECT count(*) FROM sgtca.reservas_upload_documento WHERE id_projeto=${lit(f.project)} AND estado='reservada';`),'9');
    });
};
