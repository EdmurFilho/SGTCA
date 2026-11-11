'use strict';
const assert=require('node:assert/strict');

module.exports=async function documentDeliveryCases({query,denied,lit,test,randomUUID,fixture}) {
    const api=(actor,sql,requestId='')=>`BEGIN; SET LOCAL ROLE sgtca_api;
        SELECT set_config('sgtca.actor_id',${lit(actor)},true),set_config('sgtca.request_id',${lit(requestId)},true);
        ${sql} COMMIT;`;
    const call=(f,actor=f.s,project=f.project,version=f.version,use='download')=>
        api(actor,`SELECT id_versao||'|'||id_projeto||'|'||chave_original FROM sgtca.autorizar_entrega_documento(${lit(project)},${lit(version)},${lit(use)});`);
    const mutated=(mutation,f,actor=f.s,project=f.project,version=f.version,use='download')=>
        `BEGIN; ${mutation} SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true);
         SELECT * FROM sgtca.autorizar_entrega_documento(${lit(project)},${lit(version)},${lit(use)});`;
    const result=sql=>query(sql).split(/\r?\n/).at(-1);
    const count=(version)=>Number(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE recurso='versao_projeto' AND id_recurso=${lit(version)} AND acao LIKE 'documento.%_autorizad%';`));
    await test('P3: entrega PDF aprovada audita aluno, orientador e prévia sem expor URL',()=>{
        const f=fixture(),key=`${f.project}/${f.version}/original.pdf`,before=count(f.version);
        const requestId=randomUUID();
        assert.equal(result(api(f.s,`SELECT id_versao||'|'||id_projeto||'|'||chave_original
          FROM sgtca.autorizar_entrega_documento(${lit(f.project)},${lit(f.version)},'download');`,requestId)),
          `${f.version}|${f.project}|${key}`);
        assert.equal(result(call(f,f.p,f.project,f.version,'previa')),`${f.version}|${f.project}|${key}`);
        assert.equal(count(f.version),before+2);
        assert.equal(query(`SELECT string_agg(acao,',' ORDER BY acao) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.version)} AND acao LIKE 'documento.%_autorizad%';`),
            'documento.download_autorizado,documento.previa_autorizada');
        assert.equal(query(`SELECT bool_and(NOT metadados ?| ARRAY['chave_original','url','token','conteudo']) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.version)} AND acao LIKE 'documento.%_autorizad%';`),'t');
        assert.equal(query(`SELECT request_id FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.version)} AND acao='documento.download_autorizado';`),requestId);
    });
    await test('P3: papéis externos e worker não executam decisão de entrega',()=>{
        const f=fixture();
        for(const role of ['anon','authenticated','service_role','sgtca_document_worker'])
            denied(`SET ROLE ${role}; SELECT * FROM sgtca.autorizar_entrega_documento(${lit(f.project)},${lit(f.version)},'download');`,/permission denied/);
        denied(`SET ROLE sgtca_api; SELECT * FROM sgtca.autorizar_entrega_documento(${lit(f.project)},${lit(f.version)},'download');`,/SGTCA_ATOR_AUSENTE/);
    });
    await test('P3: identidades, funções e vínculos indevidos são negados sem auditoria',()=>{
        const f=fixture(),before=count(f.version);
        denied(call(f,f.s2),/ENTREGA_NAO_AUTORIZADA/);
        denied(call(f,f.p2),/ENTREGA_NAO_AUTORIZADA/);
        denied(call(f,f.fresh),/ENTREGA_NAO_AUTORIZADA/);
        denied(call(f,randomUUID()),/SGTCA_ATOR_NAO_AUTORIZADO/);
        denied(mutated(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.s)};`,f),/SGTCA_ATOR_NAO_AUTORIZADO/);
        denied(mutated(`UPDATE public.usuarios SET funcao='avaliador' WHERE id=${lit(f.p)};`,f,f.p),/ENTREGA_NAO_AUTORIZADA/);
        denied(mutated(`UPDATE public.projetos_tca SET id_professor=${lit(f.p2)} WHERE id=${lit(f.project)};`,f,f.p),/ENTREGA_NAO_AUTORIZADA/);
        assert.equal(count(f.version),before);
    });
    await test('P3: versão de outro projeto e parâmetros inválidos não geram auditoria',()=>{
        const f=fixture(),before=count(f.version);
        denied(call(f,f.s,f.project2),/ENTREGA_NAO_AUTORIZADA/);
        denied(call(f,f.s,f.project,randomUUID()),/DOCUMENTO_NAO_DISPONIVEL/);
        for(const use of [null,'preview','DOWNLOAD','']) denied(call(f,f.s,f.project,f.version,use),/ENTREGA_ENTRADA_INVALIDA/);
        for(const [project,version] of [[null,f.version],[f.project,null]])
            denied(call(f,f.s,project,version),/ENTREGA_ENTRADA_INVALIDA/);
        assert.equal(count(f.version),before);
    });
    await test('P3: quarentena, rejeição, estado incoerente e chave inválida bloqueiam entrega',()=>{
        const f=fixture(),before=count(f.version);
        for(const mutation of [
            `UPDATE public.versoes_projeto SET inspecao_estado='pendente',estado='quarentena' WHERE id=${lit(f.version)};`,
            `UPDATE public.versoes_projeto SET inspecao_estado='rejeitado',estado='rejeitado' WHERE id=${lit(f.version)};`,
            `UPDATE public.versoes_projeto SET estado='quarentena' WHERE id=${lit(f.version)};`,
            `UPDATE public.versoes_projeto SET chave_original='arbitrary/key' WHERE id=${lit(f.version)};`,
        ]) denied(mutated(mutation,f),/DOCUMENTO_NAO_DISPONIVEL/);
        assert.equal(count(f.version),before);
    });
    await test('P3: DOCX não possui prévia e rollback remove evento junto da decisão',()=>{
        const f=fixture(),version=randomUUID();
        query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
          VALUES(${lit(version)},${lit(f.project)},2,'teste.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document',32,
          ${lit('a'.repeat(64))},${lit(`${f.project}/${version}/original.docx`)},'quarentena',${lit(f.s)});`);
        query(`UPDATE public.versoes_projeto SET inspecao_estado='aprovado',estado='pronto' WHERE id=${lit(version)};`);
        denied(call(f,f.s,f.project,version,'previa'),/DOCUMENTO_NAO_DISPONIVEL/);
        assert.equal(result(call(f,f.s,f.project,version)),`${version}|${f.project}|${f.project}/${version}/original.docx`);
        const before=count(f.version);
        query(`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(f.s)},true);
          SELECT id_versao FROM sgtca.autorizar_entrega_documento(${lit(f.project)},${lit(f.version)},'download'); ROLLBACK;`);
        assert.equal(count(f.version),before);
    });
};
