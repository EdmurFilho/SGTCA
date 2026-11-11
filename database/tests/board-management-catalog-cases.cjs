'use strict';
const assert=require('node:assert/strict');

module.exports=async function boardManagementCatalogCases({query,denied,lit,test,randomUUID}) {
  const api=(actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SET LOCAL sgtca.actor_id = ${lit(actor)}; ${sql} COMMIT;`;
  const projects=(actor,limit=10,cursor='NULL')=>api(actor,`SELECT id_projeto FROM sgtca.listar_projetos_gestao_banca(${limit},${cursor});`);
  const candidates=(actor,project,limit=50,cursor='NULL')=>api(actor,`SELECT id_usuario FROM sgtca.listar_candidatos_banca(${lit(project)},${limit},${cursor});`);
  const f=Object.fromEntries(['coordinator','student','student2','professor','candidate','candidate2','candidateOther','inactive','outsider','project','otherProject'].map(k=>[k,randomUUID()]));
  query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
    (${lit(f.coordinator)},'Coordenação sintética',${lit(f.coordinator+'@example.test')},'admin',true),
    (${lit(f.student)},'Aluno sintético',${lit(f.student+'@example.test')},'aluno',true),
    (${lit(f.student2)},'Outro aluno sintético',${lit(f.student2+'@example.test')},'aluno',true),
    (${lit(f.professor)},'Orientador sintético',${lit(f.professor+'@example.test')},'professor',true),
    (${lit(f.candidate)},'Avaliador sintético',${lit(f.candidate+'@example.test')},'avaliador',true),
    (${lit(f.candidate2)},'Segundo avaliador',${lit(f.candidate2+'@example.test')},'professor',true),
    (${lit(f.candidateOther)},'Avaliador de outro projeto',${lit(f.candidateOther+'@example.test')},'avaliador',true),
    (${lit(f.inactive)},'Avaliador inativo',${lit(f.inactive+'@example.test')},'avaliador',false),
    (${lit(f.outsider)},'Pessoa sem função',${lit(f.outsider+'@example.test')},'admin',true);
    INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
    (${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Tema autorizado','em_producao'),
    (${lit(f.otherProject)},${lit(f.student2)},${lit(f.professor)},'Tema privado','em_producao');
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES
    (${lit(f.coordinator)},'coordenacao','projeto',${lit(f.project)},'Gestão sintética da banca'),
    (${lit(f.candidate)},'avaliador','global',NULL,'Candidato sintético habilitado'),
    (${lit(f.candidate2)},'avaliador','projeto',${lit(f.project)},'Candidato sintético de projeto'),
    (${lit(f.candidateOther)},'avaliador','projeto',${lit(f.otherProject)},'Candidato de outro projeto'),
    (${lit(f.inactive)},'avaliador','global',NULL,'Candidato sintético inativo');
    INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo)
      VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;`);
  await test('P4 catálogo: projeto retorna somente escopo concedido e campos mínimos',()=>{
    const rows=query(api(f.coordinator,`SELECT id_projeto,tema,estado_projeto,aluno_nome,orientador_nome,
      coalesce(id_banca::text,''),coalesce(estado_banca,'') FROM sgtca.listar_projetos_gestao_banca(10,NULL);`));
    assert.match(rows,new RegExp(f.project));
    assert.doesNotMatch(rows,new RegExp(f.otherProject));
    assert.doesNotMatch(rows,/@example\.test/);
    assert.equal(query(projects(f.student)).includes(f.project),false);
  });
  await test('P4 catálogo: candidato exige projeto acessível e função contextual vigente',()=>{
    let rows='',cursor='NULL';
    for(let page=0;page<20;page++) {
      const part=query(candidates(f.coordinator,f.project,50,cursor));
      const ids=part.split(/\r?\n/).filter(x=>/^[0-9a-f-]{36}$/.test(x));
      rows+=part+'\n';
      if(ids.length<50) break;
      cursor=lit(ids.at(-1));
    }
    assert.match(rows,new RegExp(f.candidate));
    assert.match(rows,new RegExp(f.candidate2));
    for(const excluded of [f.student,f.professor,f.candidateOther,f.inactive,f.outsider]) assert.doesNotMatch(rows,new RegExp(excluded));
    denied(candidates(f.coordinator,f.otherProject),/SGTCA_ACESSO_NEGADO/);
    denied(candidates(f.student,f.project),/SGTCA_ACESSO_NEGADO/);
    denied(candidates(f.coordinator,randomUUID()),/SGTCA_ACESSO_NEGADO/);
  });
  await test('P4 catálogo: paginação e limites recusam valores inválidos',()=>{
    const first=query(candidates(f.coordinator,f.project,1));
    assert.equal(first.split(/\r?\n/).filter(x=>/^[0-9a-f-]{36}$/.test(x)).length,1);
    const cursor=first.split(/\r?\n/).find(x=>/^[0-9a-f-]{36}$/.test(x));
    const second=query(candidates(f.coordinator,f.project,10,lit(cursor)));
    const later=second.split(/\r?\n/).filter(x=>/^[0-9a-f-]{36}$/.test(x));
    assert.ok(later.length>=1);
    assert.ok(later.every(id=>id>cursor));
    denied(projects(f.coordinator,0),/BANCA_LIMITE_INVALIDO/);
    denied(candidates(f.coordinator,f.project,51),/BANCA_ENTRADA_INVALIDA/);
  });
  await test('P4 catálogo: identidade ausente/inativa e grants diretos são negados',()=>{
    denied(`SET ROLE sgtca_api; SELECT * FROM sgtca.listar_projetos_gestao_banca(10,NULL);`,/SGTCA_ATOR_AUSENTE/);
    query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.coordinator)};`);
    denied(projects(f.coordinator),/SGTCA_ATOR_NAO_AUTORIZADO/);
    denied(candidates(f.coordinator,f.project),/SGTCA_ATOR_NAO_AUTORIZADO/);
    for(const role of ['anon','authenticated','service_role','sgtca_document_worker']) {
      denied(`SET ROLE ${role}; SELECT * FROM sgtca.listar_projetos_gestao_banca(10,NULL);`,/permission denied/);
      denied(`SET ROLE ${role}; SELECT * FROM sgtca.listar_candidatos_banca(${lit(f.project)},10,NULL);`,/permission denied/);
    }
  });
};
