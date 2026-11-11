'use strict';
const assert = require('node:assert/strict');

module.exports = async function documentQuarantineCases({query,denied,lit,test,randomUUID,fixture,upload,asService}) {
    await test('P3: PDF novo entra em quarentena e tarefa atômica; acesso comum não lê fila', () => {
        const f=fixture({inspected:false});
        assert.equal(query(`SELECT estado||'|'||inspecao_estado FROM public.versoes_projeto WHERE id=${lit(f.version)};`),'quarentena|pendente');
        assert.equal(query(`SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE id_versao=${lit(f.version)};`),'1');
        for(const role of ['anon','authenticated','service_role','sgtca_api']) {
            denied(`SET ROLE ${role}; SELECT * FROM sgtca.tarefas_inspecao_documento;`,/permission denied/);
            denied(`SET ROLE ${role}; SELECT * FROM sgtca.reivindicar_inspecao_documento();`,/permission denied/);
        }
        denied(asService(`SELECT public.salvar_revisao_versao(${lit(randomUUID())},${lit(f.version)},${lit(f.p)},'Parecer sintético',true);`),/VERSAO_NAO_INSPECIONADA/);
        denied(asService(`SELECT public.enviar_projeto_banca(${lit(f.p)},${lit(f.project)});`),/VERSAO_NAO_INSPECIONADA/);
    });
    await test('P3: DOCX novo também entra em quarentena e rollback não deixa tarefa órfã', () => {
        const f=fixture();
        const id=randomUUID(),hash='b'.repeat(64);
        query(asService(`SELECT id FROM public.registrar_versao_projeto(${lit(id)},${lit(f.project)},${lit(f.s)},'sintetico.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document',64,${lit(hash)},${lit(f.project+'/'+id+'/original.docx')});`));
        assert.equal(query(`SELECT estado||'|'||inspecao_estado FROM public.versoes_projeto WHERE id=${lit(id)};`),'quarentena|pendente');
        assert.equal(query(`SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE id_versao=${lit(id)};`),'1');
        const cancelled=randomUUID();
        query(`BEGIN; ${asService(upload(f,f.s,cancelled))} ROLLBACK;`);
        assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=${lit(cancelled)};`),'0');
        assert.equal(query(`SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE id_versao=${lit(cancelled)};`),'0');
    });
    await test('P3: somente worker retira tarefa, no máximo uma posse, sem poder aprovar', () => {
        const before=query(`SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE estado='em_execucao';`);
        assert.equal(before,'0');
        const first=query('SET ROLE sgtca_document_worker; SELECT id_tarefa||\'|\'||tentativa FROM sgtca.reivindicar_inspecao_documento();');
        assert.match(first,/^[0-9a-f-]{36}\|1$/);
        assert.equal(query('SET ROLE sgtca_document_worker; SELECT count(*) FROM sgtca.reivindicar_inspecao_documento();'),'0');
        denied(`SET ROLE sgtca_document_worker; UPDATE public.versoes_projeto SET inspecao_estado='aprovado';`,/permission denied/);
        denied(`SET ROLE sgtca_document_worker; UPDATE sgtca.tarefas_inspecao_documento SET estado='pendente';`,/permission denied/);
        const id=first.split('|')[0];
        query(`UPDATE sgtca.tarefas_inspecao_documento SET posse_ate=clock_timestamp()-interval '1 second' WHERE id=${lit(id)};`);
        const retry=query('SET ROLE sgtca_document_worker; SELECT id_tarefa||\'|\'||tentativa FROM sgtca.reivindicar_inspecao_documento();');
        assert.equal(retry,`${id}|2`);
    });
};
