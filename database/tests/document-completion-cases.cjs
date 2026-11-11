'use strict';
const assert=require('node:assert/strict');

module.exports=async function documentCompletionCases({query,denied,lit,test,randomUUID,fixture,asService}) {
    const worker=sql=>`SET ROLE sgtca_document_worker; ${sql}`;
    const complete=(task,posse,outcome,hash,evidence)=>{
        const parts=Object.entries(evidence).flatMap(([key,value])=>[lit(key),typeof value==='boolean'?String(value):lit(value)]);
        return worker(`SELECT sgtca.concluir_inspecao_documento(${lit(task)},${lit(posse)},${lit(outcome)},${lit(hash)},'SGTCA Inspector','1.0',jsonb_build_object(${parts.join(',')}));`);
    };
    function claim(version) {
        query(`UPDATE sgtca.tarefas_inspecao_documento SET estado='pendente',posse=NULL,posse_ate=NULL,
            proxima_tentativa_em=clock_timestamp()+interval '1 day' WHERE estado='em_execucao';
          UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()+interval '1 day' WHERE estado='pendente';
          UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id_versao=${lit(version)};`);
        const row=query(worker(`SELECT id_tarefa||'|'||posse||'|'||tentativa FROM sgtca.reivindicar_inspecao_documento();`)).split('|');
        assert.equal(row.length,3);
        return {task:row[0],posse:row[1],attempt:Number(row[2])};
    }
    await test('P3: PDF limpo exige evidência e posse vigente; conclusão atômica e replay negado',()=>{
        const f=fixture({inspected:false});
        const c=claim(f.version);
        const hash=query(`SELECT sha256_original FROM public.versoes_projeto WHERE id=${lit(f.version)};`);
        denied(complete(c.task,c.posse,'limpo',hash,{estrutura_pdf:true,antimalware:'desconhecido'}),/RESULTADO_INSPECAO_INVALIDO/);
        assert.equal(query(`SELECT count(*) FROM sgtca.resultados_inspecao_documento WHERE id_tarefa=${lit(c.task)};`),'0');
        assert.equal(query(complete(c.task,c.posse,'limpo',hash,{estrutura_pdf:true,antimalware:'limpo'})),'limpo');
        assert.equal(query(`SELECT estado||'|'||inspecao_estado FROM public.versoes_projeto WHERE id=${lit(f.version)};`),'pronto|aprovado');
        assert.equal(query(`SELECT estado FROM sgtca.tarefas_inspecao_documento WHERE id=${lit(c.task)};`),'concluida');
        denied(complete(c.task,c.posse,'limpo',hash,{estrutura_pdf:true,antimalware:'limpo'}),/POSSE_INSPECAO_INVALIDA/);
        assert.equal(query(`SELECT count(*) FROM sgtca.resultados_inspecao_documento WHERE id_tarefa=${lit(c.task)};`),'1');
    });
    await test('P3: rejeição mantém arquivo bloqueado e grava motivo limitado',()=>{
        const f=fixture({inspected:false}),c=claim(f.version);
        assert.equal(query(complete(c.task,c.posse,'rejeitado',null,{motivo:'estrutura_invalida'})),'rejeitado');
        assert.equal(query(`SELECT estado||'|'||inspecao_estado FROM public.versoes_projeto WHERE id=${lit(f.version)};`),'rejeitado|rejeitado');
        denied(`UPDATE sgtca.resultados_inspecao_documento SET resultado='limpo' WHERE id_tarefa=${lit(c.task)};`,/SGTCA_AUDITORIA_APPEND_ONLY/);
    });
    await test('P3: posse expirada ou falsa não conclui; falha agenda retry e conserva quarentena',()=>{
        const f=fixture({inspected:false}),c=claim(f.version);
        denied(complete(c.task,randomUUID(),'falha_transitoria',null,{motivo:'timeout'}),/POSSE_INSPECAO_INVALIDA/);
        query(`UPDATE sgtca.tarefas_inspecao_documento SET posse_ate=clock_timestamp()-interval '1 second' WHERE id=${lit(c.task)};`);
        denied(complete(c.task,c.posse,'falha_transitoria',null,{motivo:'timeout'}),/POSSE_INSPECAO_INVALIDA/);
        const retry=claim(f.version);
        assert.notEqual(retry.posse,c.posse);
        denied(complete(c.task,c.posse,'falha_transitoria',null,{motivo:'timeout'}),/POSSE_INSPECAO_INVALIDA/);
        assert.equal(query(complete(retry.task,retry.posse,'falha_transitoria',null,{motivo:'scanner_indisponivel'})),'falha_transitoria');
        assert.equal(query(`SELECT estado FROM sgtca.tarefas_inspecao_documento WHERE id=${lit(c.task)};`),'pendente');
        assert.equal(query(`SELECT estado||'|'||inspecao_estado FROM public.versoes_projeto WHERE id=${lit(f.version)};`),'quarentena|pendente');
        query(`UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id=${lit(c.task)};`);
        const last=claim(f.version);
        assert.equal(last.attempt,3);
        assert.equal(query(complete(last.task,last.posse,'falha_transitoria',null,{motivo:'timeout'})),'falha_transitoria');
        assert.equal(query(`SELECT estado FROM sgtca.tarefas_inspecao_documento WHERE id=${lit(c.task)};`),'falhou');
        assert.equal(query(`SELECT count(*) FROM sgtca.resultados_inspecao_documento WHERE id_tarefa=${lit(c.task)};`),'2');
    });
    await test('P3: DOCX não pode ser aprovado sem conversão',()=>{
        const f=fixture({inspected:false});
        const id=randomUUID(),hash='b'.repeat(64);
        query(asService(`SELECT id FROM public.registrar_versao_projeto(${lit(id)},${lit(f.project)},${lit(f.s)},'teste.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document',64,${lit(hash)},${lit(f.project+'/'+id+'/original.docx')});`));
        const c=claim(id);
        denied(complete(c.task,c.posse,'limpo',hash,{estrutura_pdf:true,antimalware:'limpo'}),/RESULTADO_INSPECAO_INVALIDO/);
        assert.equal(query(`SELECT estado||'|'||inspecao_estado FROM public.versoes_projeto WHERE id=${lit(id)};`),'quarentena|pendente');
    });
    await test('P3: API, service_role e usuários comuns não executam conclusão',()=>{
        for(const role of ['anon','authenticated','service_role','sgtca_api']) {
            denied(`SET ROLE ${role}; SELECT sgtca.concluir_inspecao_documento(${lit(randomUUID())},${lit(randomUUID())},'limpo',NULL,'SGTCA Inspector','1.0','{}'::jsonb);`,/permission denied/);
            denied(`SET ROLE ${role}; SELECT * FROM sgtca.resultados_inspecao_documento;`,/permission denied/);
        }
        denied(`SET ROLE service_role; UPDATE public.versoes_projeto SET inspecao_estado='aprovado',estado='pronto' WHERE false;`,/permission denied/);
    });
};
