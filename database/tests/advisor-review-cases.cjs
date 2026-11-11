'use strict';
// Somente dados sintéticos. A transição administrativa da fixture não representa
// inspeção de arquivo nem comprova qpdf, ClamAV, conversão ou Storage reais.
const assert = require('node:assert/strict');
let state;
const runtime = (h, actor, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${h.lit(actor)},true); ${sql}; COMMIT;`;
const parse = output => output.split(/\r?\n/).filter(line => line.startsWith('{')).map(JSON.parse).at(-1);

async function cases(h) {
    const {query, denied, lit, test, randomUUID} = h;
    if (!state) throw new Error('Prepare as fixtures J02 antes da migração 038.');
    const s = state;
    const call = (actor=s.teacher, project=s.project, version=s.version) => runtime(h,actor,`SELECT sgtca.modelo_revisao_orientador(${lit(project)},${lit(version)})`);
    const model = (...args) => parse(query(call(...args)));
    await test('042: orientador recebe modelo mínimo da versão contextual', () => {
        const result=model();
        assert.ok(result && typeof result === 'object');
        assert.deepEqual(Object.keys(result).sort(),['projeto','versao','revisoes','revisao_atual','acoes','motivo_indisponibilidade'].sort());
        assert.deepEqual(result.projeto,{id:s.project,tema:'Tema sintético J02'});
        assert.deepEqual(Object.keys(result.versao).sort(),['id','id_projeto','numero_versao','nome_original','tipo_original','tamanho_original','estado','inspecao_estado','congelada_banca','criado_em'].sort());
        assert.deepEqual(result.acoes,{visualizar_pdf:true,baixar:true,salvar_rascunho:true,publicar:true,corrigir_publicado:false});
        const text=JSON.stringify(result);
        assert.ok(text.includes(s.version));
        for (const secret of [s.teacher+'@example.test',s.student+'@example.test',`${s.project}/${s.version}/original.pdf`,'sha256_original','chave_original','chave_pdf','scanner','posse','sgtca_owner']) assert.ok(!text.includes(secret),`DTO expôs ${secret}`);
    });
    await test('042: rascunho próprio visível, publicação histórica preservada e rascunho alheio privado', () => {
        const review=randomUUID();
        query(`SELECT public.salvar_parecer_orientacao(${lit(review)},${lit(randomUUID())},${lit(s.version)},${lit(s.teacher)},'Rascunho privado sintético J02',false,0,NULL)`);
        assert.equal(model().revisao_atual.parecer,'Rascunho privado sintético J02');
        query(`SELECT public.salvar_parecer_orientacao(${lit(randomUUID())},${lit(randomUUID())},${lit(s.version)},${lit(s.teacher)},'Parecer publicado sintético J02',true,1,NULL)`);
        const published=model();
        assert.equal(published.revisoes.length,1);
        assert.equal(published.revisao_atual.concluida,true);
        assert.deepEqual(published.acoes,{visualizar_pdf:true,baixar:true,salvar_rascunho:false,publicar:false,corrigir_publicado:true});
        // Simula somente autoria histórica de rascunho com privilégios do
        // preparador local; o endpoint não recebe nem controla essa autoria.
        query(`INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,numero_revisao,versao_controle) VALUES(${lit(randomUUID())},${lit(s.oldDraftVersion)},${lit(s.peer)},'Segredo do orientador anterior J02',false,1,1)`);
        const hidden=model(s.teacher,s.project,s.oldDraftVersion);
        assert.deepEqual(hidden.revisoes,[]);assert.equal(hidden.revisao_atual,null);
        assert.equal(hidden.motivo_indisponibilidade,'REVISAO_BLOQUEADA');
        assert.deepEqual(hidden.acoes,{visualizar_pdf:true,baixar:true,salvar_rascunho:false,publicar:false,corrigir_publicado:false});
        assert.ok(!JSON.stringify(hidden).includes('Segredo do orientador anterior'));
        query(`INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,corrigida_em,publicada_em,numero_revisao,versao_controle) VALUES(${lit(randomUUID())},${lit(s.oldPublishedVersion)},${lit(s.peer)},'Parecer anterior publicado J02',true,clock_timestamp(),clock_timestamp(),1,1)`);
        const historical=model(s.teacher,s.project,s.oldPublishedVersion);
        assert.equal(historical.revisoes.length,1);assert.equal(historical.revisoes[0].parecer,'Parecer anterior publicado J02');
        assert.equal(historical.revisoes[0].id_professor,s.peer);assert.equal(historical.acoes.corrigir_publicado,true);
    });
    await test('042: quarentena, rejeição e falha não habilitam leitura de bytes nem edição', () => {
        for (const [inspection,status] of [['pendente','quarentena'],['rejeitado','rejeitado'],['pendente','falha_conversao']]) {
            query(`UPDATE public.versoes_projeto SET inspecao_estado=${lit(inspection)},estado=${lit(status)} WHERE id=${lit(s.version)}`);
            try {
                const result=model();assert.equal(result.motivo_indisponibilidade,'DOCUMENTO_NAO_DISPONIVEL');
                assert.ok(Object.values(result.acoes).every(value=>value===false));
            } finally {query(`UPDATE public.versoes_projeto SET inspecao_estado='aprovado',estado='pronto' WHERE id=${lit(s.version)}`);}
        }
    });
    await test('042: versão congelada mantém leitura autorizada e bloqueia edição', () => {
        query(`UPDATE public.versoes_projeto SET congelada_banca=true WHERE id=${lit(s.version)}`);
        try {assert.deepEqual(model().acoes,{visualizar_pdf:true,baixar:true,salvar_rascunho:false,publicar:false,corrigir_publicado:false});}
        finally {query(`UPDATE public.versoes_projeto SET congelada_banca=false WHERE id=${lit(s.version)}`);}
    });
    await test('042: estado acadêmico NULL sintético nega todo o modelo e preserva estado após rollback', () => {
        // A autorização contextual 039 recusa estado desconhecido antes do DTO.
        // A conexão encerrada após o erro reverte inclusive a mudança de schema.
        denied(`BEGIN; ALTER TABLE public.projetos_tca ALTER COLUMN status DROP NOT NULL; UPDATE public.projetos_tca SET status=NULL WHERE id=${lit(s.project)}; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(s.teacher)},true); SELECT sgtca.modelo_revisao_orientador(${lit(s.project)},${lit(s.version)}); ROLLBACK`,/REVISAO_NAO_AUTORIZADA/);
        assert.equal(query(`SELECT status FROM public.projetos_tca WHERE id=${lit(s.project)}`),'em_producao');
        assert.equal(model().acoes.corrigir_publicado,true);
    });
    await test('042: aluno, terceiro, administrador sem vínculo e ator ausente não leem rascunho', () => {
        for (const actor of [s.student,s.peer,s.admin]) denied(call(actor),/REVISAO_NAO_AUTORIZADA/);
        denied(call(randomUUID()),/ATOR_NAO_AUTORIZADO/);
        denied(`SET ROLE sgtca_api; SELECT sgtca.modelo_revisao_orientador(${lit(s.project)},${lit(s.version)})`,/ATOR_AUSENTE/);
    });
    await test('042: inativação, bloqueio contextual e concessão expirada recusam leitura', () => {
        query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(s.teacher)}`);
        try { denied(call(),/ATOR_NAO_AUTORIZADO/); } finally { query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(s.teacher)}`); }
        const block=randomUUID();
        query(`INSERT INTO sgtca.bloqueios_permissoes(id,id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(block)},${lit(s.teacher)},'projeto.orientado.acessar','projeto',${lit(s.project)},'Bloqueio sintético J02')`);
        try { denied(call(),/REVISAO_NAO_AUTORIZADA/); } finally { query(`DELETE FROM sgtca.bloqueios_permissoes WHERE id=${lit(block)}`); }
        query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(s.teacher)}`);
        try { denied(call(),/REVISAO_NAO_AUTORIZADA/); } finally { query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(s.teacher)}`); }
    });
    await test('042: versão cruzada, recurso inexistente e parâmetros NULL falham fechados', () => {
        for (const [project,version] of [[s.project,s.foreignVersion],[s.foreignProject,s.version],[s.project,randomUUID()],[null,s.version],[s.project,null]]) denied(call(s.teacher,project,version),/REVISAO_NAO_AUTORIZADA/);
    });
    await test('042: API executa somente RPC, sem acesso direto ou helpers', () => {
        for (const role of ['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance']) denied(`SET ROLE ${role}; SELECT sgtca.modelo_revisao_orientador(${lit(s.project)},${lit(s.version)})`,/permission denied/);
        for (const table of ['public.versoes_projeto','public.revisoes_versao','sgtca.resultados_inspecao_documento']) denied(`SET ROLE sgtca_api; SELECT * FROM ${table}`,/permission denied/);
        denied(runtime(h,s.teacher,`SELECT sgtca._possui_permissao_projeto_contextual(${lit(s.teacher)},'projeto.orientado.acessar',${lit(s.project)})`),/permission denied/);
    });
}

cases.prepare = async function(h) {
    const {query,lit,randomUUID}=h;
    const s=state=Object.fromEntries(['teacher','peer','admin','student','otherStudent','project','foreignProject','version','foreignVersion','oldDraftVersion','oldPublishedVersion'].map(key=>[key,randomUUID()]));
    for (const [id,role] of [[s.teacher,'professor'],[s.peer,'professor'],[s.admin,'admin'],[s.student,'aluno'],[s.otherStudent,'aluno']]) {
        query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},'Pessoa sintética J02',${lit(id+'@example.test')},${lit(role)},true)`);
        if (role!=='admin') query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(role==='professor'?'professor_orientador':'aluno')},'Concessão sintética J02')`);
    }
    for (const [id,student,teacher] of [[s.project,s.student,s.teacher],[s.foreignProject,s.otherStudent,s.peer]]) query(`INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(id)},${lit(student)},${lit(teacher)},'Tema sintético J02','em_producao')`);
    for (const [version,project,student,number] of [[s.version,s.project,s.student,1],[s.foreignVersion,s.foreignProject,s.otherStudent,1],[s.oldDraftVersion,s.project,s.student,2],[s.oldPublishedVersion,s.project,s.student,3]]) {
        query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por) VALUES(${lit(version)},${lit(project)},${number},'sintetico.pdf','application/pdf',32,${lit(String(number).repeat(64))},${lit(`${project}/${version}/original.pdf`)},'quarentena',${lit(student)}); UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(version)}`);
    }
    return s;
};
module.exports=cases;
