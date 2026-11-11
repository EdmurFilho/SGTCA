'use strict';
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');

module.exports=async function documentReconciliationCases({query,denied,lit,test,randomUUID,fixture,race}) {
    const api=(actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql} COMMIT;`;
    const maintenance=sql=>`SET ROLE sgtca_upload_maintenance; ${sql}`;
    const reserve=(f,key)=>api(f.s,`SELECT id_versao FROM sgtca.reservar_upload_documento(
        ${lit(f.project)},${lit(key)},'sintetico.pdf','application/pdf',32,${lit(randomBytes(32).toString('hex'))});`);
    const expire=key=>query(`UPDATE sgtca.reservas_upload_documento SET expira_em=clock_timestamp()-interval '10 minutes'
        WHERE id_requisicao=${lit(key)};`);
    const claim=()=>query(maintenance('SELECT id_requisicao||\'|\'||chave_original||\'|\'||posse FROM sgtca.reivindicar_limpeza_upload();'));
    const finish=(key,posse,removed='true')=>maintenance(`SELECT sgtca.concluir_limpeza_upload(${lit(key)},${lit(posse)},${removed});`);
    const park=()=>query("UPDATE sgtca.reservas_upload_documento SET limpeza_proxima_em=clock_timestamp()+interval '3 hours' WHERE estado='expirada';");

    await test('P3: papel de manutenção é exclusivo e não pode ler ou alterar tabelas',()=>{
        const flags=query("SELECT rolcanlogin||'|'||rolsuper||'|'||rolbypassrls FROM pg_roles WHERE rolname='sgtca_upload_maintenance';");
        assert.equal(flags,'false|false|false');
        assert.equal(query("SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='sgtca_upload_maintenance';"),'0');
        for(const role of ['anon','authenticated','service_role','sgtca_api','sgtca_document_worker']) {
            denied(`SET ROLE ${role}; SELECT * FROM sgtca.reivindicar_limpeza_upload();`,/permission denied/);
            denied(`SET ROLE ${role}; SELECT sgtca.concluir_limpeza_upload(${lit(randomUUID())},${lit(randomUUID())},true);`,/permission denied/);
        }
        denied(maintenance('SELECT * FROM sgtca.reservas_upload_documento;'),/permission denied/);
        denied(maintenance("DELETE FROM storage.objects WHERE bucket_id='documentos-tca';"),/permission denied/);
    });
    await test('P3: claim usa somente reserva expirada e chave interna exata',()=>{
        park();
        const f=fixture(),active=randomUUID(),confirmed=randomUUID(),expired=randomUUID();
        query(reserve(f,active));query(reserve(f,confirmed));query(reserve(f,expired));
        assert.equal(query(`SELECT count(*) FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(confirmed)};`),'1');
        query(api(f.s,`SELECT id FROM sgtca.confirmar_upload_documento(${lit(confirmed)});`));
        expire(expired);
        const row=claim().split('|');
        assert.equal(row.length,3);
        assert.equal(row[0],expired);
        assert.equal(row[1],query(`SELECT chave_original FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(expired)};`));
        assert.match(row[1],new RegExp(`^${f.project}/[0-9a-f-]{36}/original\\.pdf$`));
        assert.equal(query(`SELECT estado FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(expired)};`),'expirada');
        denied(api(f.s,`SELECT sgtca.confirmar_upload_documento(${lit(expired)});`),/RESERVA_EXPIRADA/);
        assert.equal(claim(),'');
        park();
    });
    await test('P3: conclusão exige posse vigente e atestado; rechecagem permanece',()=>{
        park();const f=fixture(),key=randomUUID();query(reserve(f,key));expire(key);
        const [, ,posse]=claim().split('|');
        denied(finish(key,randomUUID()),/LIMPEZA_POSSE_INVALIDA/);
        denied(finish(key,posse,'false'),/LIMPEZA_EVIDENCIA_INVALIDA/);
        query(finish(key,posse));
        denied(finish(key,posse),/LIMPEZA_POSSE_INVALIDA/);
        assert.equal(query(`SELECT estado||'|'||(limpeza_proxima_em>clock_timestamp()) FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(key)};`),'expirada|true');
        assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE recurso='reserva_upload' AND id_recurso=(SELECT id_versao FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(key)}) AND acao LIKE 'documento.limpeza_%';`),'2');
        query(`UPDATE sgtca.reservas_upload_documento SET limpeza_proxima_em=clock_timestamp()-interval '1 second' WHERE id_requisicao=${lit(key)};`);
        const next=claim().split('|');assert.equal(next[0],key);assert.notEqual(next[2],posse);
        query(`UPDATE sgtca.reservas_upload_documento SET limpeza_tentativas=4 WHERE id_requisicao=${lit(key)};`);
        query(finish(key,next[2]));
        assert.equal(query(`SELECT limpeza_proxima_em>clock_timestamp()+interval '23 hours' FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(key)};`),'t');
        park();
    });
    await test('P3: lease expirado recupera trabalho e recusa processo antigo',()=>{
        park();const f=fixture(),key=randomUUID();query(reserve(f,key));expire(key);
        const [, ,old]=claim().split('|');
        query(`UPDATE sgtca.reservas_upload_documento SET limpeza_posse_ate=clock_timestamp()-interval '1 second' WHERE id_requisicao=${lit(key)};`);
        const [, ,fresh]=claim().split('|');assert.notEqual(fresh,old);
        denied(finish(key,old),/LIMPEZA_POSSE_INVALIDA/);
        query(finish(key,fresh));
        park();
    });
    await test('P3: versão confirmada ou chave anômala nunca autoriza exclusão',()=>{
        park();const f=fixture(),key=randomUUID();query(reserve(f,key));expire(key);
        const row=claim().split('|');
        query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
          SELECT id_versao,id_projeto,99,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,'quarentena',id_aluno
          FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(key)};`);
        denied(finish(key,row[2]),/RESERVA_CONFIRMADA_OU_INCONSISTENTE/);
        query(`UPDATE sgtca.reservas_upload_documento SET limpeza_posse_ate=clock_timestamp()-interval '1 second' WHERE id_requisicao=${lit(key)};`);
        denied(maintenance('SELECT * FROM sgtca.reivindicar_limpeza_upload();'),/RESERVA_CONFIRMADA_OU_INCONSISTENTE/);
        park();
    });
    await test('P3: confirmação já efetuada exclui reserva da limpeza',()=>{
        park();const f=fixture(),key=randomUUID();query(reserve(f,key));expire(key);
        query(`UPDATE sgtca.reservas_upload_documento SET expira_em=clock_timestamp()+interval '10 minutes' WHERE id_requisicao=${lit(key)};`);
        query(api(f.s,`SELECT id FROM sgtca.confirmar_upload_documento(${lit(key)});`));
        assert.equal(claim(),'');
    });
    await test('P3: corrida real, claim primeiro bloqueia confirmação tardia',async()=>{
        park();const f=fixture(),key=randomUUID();query(reserve(f,key));expire(key);
        await race(maintenance('SELECT * FROM sgtca.reivindicar_limpeza_upload();'),
            `SET ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.s)},false);
             SELECT id FROM sgtca.confirmar_upload_documento(${lit(key)});`,/RESERVA_EXPIRADA/);
        assert.equal(query(`SELECT estado FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(key)};`),'expirada');
        assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=(SELECT id_versao FROM sgtca.reservas_upload_documento WHERE id_requisicao=${lit(key)});`),'0');
        park();
    });
};
