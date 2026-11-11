'use strict';
const assert=require('node:assert/strict');
module.exports=async function({query,denied,lit,test,randomUUID,race}) {
 const api=(actor,sql)=>`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(actor)},true);${sql} COMMIT;`;
 const parse=sql=>JSON.parse(query(sql).split(/\r?\n/).find(s=>s.startsWith('{')));
 const model=f=>api(f.manager,'SELECT sgtca.modelo_painel_acessos();');
 const search=(f,busca='',limit=50,cursor=null)=>api(f.manager,`SELECT sgtca.pesquisar_pessoas_acessos(${lit(busca)},${limit===null?'NULL':limit},${lit(cursor)});`);
 const detail=(f,target=f.target,limit=50,roleCursor=null,blockCursor=null)=>api(f.manager,`SELECT sgtca.consultar_acessos_pessoa(${lit(target)},${limit===null?'NULL':limit},${lit(roleCursor)},${lit(blockCursor)});`);
 function person(role='aluno',name='Pessoa sintética F04') {
  const id=randomUUID();query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(id)},${lit(name)},${lit(id+'@example.test')},${lit(role)});`);return id;
 }
 function grant(user,role='gestor_permissoes',scope='global',scopeId=null,id=randomUUID(),period="clock_timestamp(),NULL") {
  query(`INSERT INTO sgtca.atribuicoes_funcoes(id,id_usuario,funcao_codigo,escopo_tipo,escopo_id,inicio_em,fim_em,motivo_concessao) VALUES(${lit(id)},${lit(user)},${lit(role)},${lit(scope)},${lit(scopeId)},${period},'Motivo privado não retornável');`);return id;
 }
 function block(user,scope='global',scopeId=null,id=randomUUID(),period="clock_timestamp(),NULL") {
  query(`INSERT INTO sgtca.bloqueios_permissoes(id,id_usuario,permissao_codigo,escopo_tipo,escopo_id,inicio_em,fim_em,motivo) VALUES(${lit(id)},${lit(user)},'permissoes.gerenciar',${lit(scope)},${lit(scopeId)},${period},'Bloqueio privado não retornável');`);return id;
 }
 function fixture() {const f={manager:person('admin'),target:person(),other:person()};f.grant=grant(f.manager);return f;}
 const keys=(value,expected)=>assert.deepEqual(Object.keys(value).sort(),expected.sort());
 await test('F04 modelo somente consulta e DTOs sem campos privados',()=>{
  const f=fixture(),m=parse(model(f));assert.deepEqual(m.acoes,['pesquisar_pessoas','consultar_acessos']);
  assert.deepEqual(m.tipos_escopo,['global','ciclo','turma','campanha','projeto','banca']);
  for(const role of m.funcoes)keys(role,['codigo','nome','ativa']);for(const permission of m.permissoes)keys(permission,['codigo','ativa']);
  grant(f.target,'aluno');block(f.target);const d=parse(detail(f));keys(d.pessoa,['id','nome','ativo']);
  assert.equal(d.atribuicoes[0].situacao,'vigente');assert.equal(d.bloqueios[0].situacao,'vigente');
  for(const role of d.atribuicoes)keys(role,['id','tipo','funcao','escopo_tipo','escopo_id','escopo_rotulo','inicia_em','termina_em','revogada_em','situacao']);
  for(const b of d.bloqueios)keys(b,['id','tipo','permissao','escopo_tipo','escopo_id','escopo_rotulo','inicia_em','termina_em','revogada_em','situacao']);
  assert.equal(d.atribuicoes[0].escopo_rotulo,'Escola inteira');
  for(const p of parse(search(f)).pessoas)keys(p,['id','nome','ativo']);
  assert.equal(JSON.stringify(d).includes('não retornável'),false);
 });
 await test('F04 rótulos de escopo comprováveis sem tema/documento, ausentes genéricos e datas legadas',()=>{
  const f=fixture(),professor=person('professor'),project=randomUUID();
  query(`INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(project)},${lit(f.target)},${lit(professor)},'Tema privado jamais retornável','em_producao');`);
  const linked=grant(f.target,'aluno','projeto',project),missing=grant(f.target,'aluno','banca',randomUUID());
  const finite=grant(f.target,'aluno','global',null,randomUUID(),"'2026-01-01T10:00:00-03:00'::timestamptz,NULL");
  const infinite=grant(f.target,'aluno','global',null,randomUUID(),"'-infinity'::timestamptz,'infinity'::timestamptz");
  const rows=new Map(parse(detail(f)).atribuicoes.map(r=>[r.id,r]));assert.equal(rows.get(linked).escopo_rotulo,'Projeto de Pessoa sintética F04');assert.equal(rows.get(missing).escopo_rotulo,'Recurso indisponível');
  assert.equal(rows.get(finite).inicia_em,'2026-01-01T13:00:00+00:00');assert.equal(rows.get(infinite).inicia_em,'-infinity');assert.equal(rows.get(infinite).termina_em,'infinity');
  assert.equal(JSON.stringify([...rows.values()]).includes('Tema privado jamais retornável'),false);
  denied(api(f.manager,`SELECT sgtca._rotulo_escopo_acessos('projeto',${lit(project)});`),/permission denied/);
 });
 await test('F04 pessoas: UUID keyset, busca literal, inativas e limite inclusivo',()=>{
  const f=fixture(),prefix='F04grupo-'+randomUUID(),ids=[];
  for(let i=0;i<55;i++)ids.push(person('aluno',prefix+' '+i));ids.sort();
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(ids[0])};`);
  const page=parse(search(f,prefix,50));assert.deepEqual(page.pessoas.map(p=>p.id),ids.slice(0,50));assert.equal(page.proximo_cursor,ids[49]);assert.equal(page.pessoas[0].ativo,false);
  const end=parse(search(f,prefix,50,page.proximo_cursor));assert.deepEqual(end.pessoas.map(p=>p.id),ids.slice(50));assert.equal(end.proximo_cursor,null);
  assert.equal(parse(search(f,prefix,1)).pessoas.length,1);
  const literal=person('aluno',prefix+' %_literal\\');assert.deepEqual(parse(search(f,'%_literal\\')).pessoas.map(p=>p.id),[literal]);
  denied(search(f,prefix,50,f.manager),/ACESSOS_CURSOR_INVALIDO/);denied(search(f,prefix,50,randomUUID()),/ACESSOS_CURSOR_INVALIDO/);
 });
 await test('F04 acessos: páginas independentes, colisão UUID entre tabelas e vigências',()=>{
  const f=fixture(),ids=[];for(let i=0;i<5;i++){const id=randomUUID();ids.push(id);grant(f.target,'aluno','global',null,id);block(f.target,'global',null,id);}ids.sort();
  const p=parse(detail(f,f.target,2));assert.deepEqual(p.atribuicoes.map(r=>r.id),ids.slice(0,2));assert.deepEqual(p.bloqueios.map(r=>r.id),ids.slice(0,2));
  const next=parse(detail(f,f.target,2,p.proximo_cursor_funcao,p.proximo_cursor_bloqueio));assert.deepEqual(next.atribuicoes.map(r=>r.id),ids.slice(2,4));assert.deepEqual(next.bloqueios.map(r=>r.id),ids.slice(2,4));
  const end=parse(detail(f,f.target,2,next.proximo_cursor_funcao,next.proximo_cursor_bloqueio));assert.deepEqual(end.atribuicoes.map(r=>r.id),ids.slice(4));assert.equal(end.proximo_cursor_funcao,null);assert.equal(end.proximo_cursor_bloqueio,null);
  const future=grant(f.other,'aluno','global',null,randomUUID(),"clock_timestamp()+interval '1 day',NULL");
  const expired=grant(f.other,'aluno','global',null,randomUUID(),"clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day'");
  const revoked=grant(f.other,'aluno');query(`UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),revogada_por=${lit(f.manager)},motivo_revogacao='Motivo privado revogação' WHERE id=${lit(revoked)};`);
  const states=new Map(parse(detail(f,f.other)).atribuicoes.map(r=>[r.id,r.situacao]));assert.equal(states.get(future),'futura');assert.equal(states.get(expired),'expirada');assert.equal(states.get(revoked),'revogada');
  denied(detail(f,f.other,2,p.proximo_cursor_funcao),/ACESSOS_CURSOR_INVALIDO/);
  const onlyRole=grant(f.other,'aluno');denied(detail(f,f.other,2,null,onlyRole),/ACESSOS_CURSOR_INVALIDO/);
  denied(detail(f,randomUUID()),/ACESSOS_PESSOA_NAO_ENCONTRADA/);denied(detail(f,null),/ACESSOS_PESSOA_NAO_ENCONTRADA/);
 });
 await test('F04 autorização: gestor global explícito, sem admin/coordenador ou escopo automático',()=>{
  const f=fixture(),admin=person('admin'),coordinator=person('professor'),scoped=person('admin');grant(coordinator,'coordenacao');grant(scoped,'gestor_permissoes','projeto',randomUUID());
  for(const manager of [admin,coordinator,scoped,f.target])for(const call of [model,search,detail])denied(call({...f,manager}),/SGTCA_ACESSO_NEGADO/);
  for(const manager of [null,'',randomUUID(),'ator-malformado'])denied(model({...f,manager}),/SGTCA_ATOR/);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.manager)};`);denied(model(f),/SGTCA_ATOR_NAO_AUTORIZADO/);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(f.manager)};`);
  // O schema efetivo impede persistir perfil primário NULL/desconhecido. Testar
  // essa defesa real sem remover NOT NULL/enum para simular estados impossíveis.
  denied(`UPDATE public.usuarios SET funcao=NULL WHERE id=${lit(f.manager)};`,/not-null constraint/);
  denied(`UPDATE public.usuarios SET funcao='desconhecida' WHERE id=${lit(f.manager)};`,/invalid input value for enum/);
  const blocked=block(f.manager);for(const call of [model,search,detail])denied(call(f),/SGTCA_ACESSO_NEGADO/);
  query(`UPDATE sgtca.bloqueios_permissoes SET revogada_em=clock_timestamp(),revogado_por=${lit(f.manager)},motivo_revogacao='Revogação sintética bloqueio' WHERE id=${lit(blocked)};`);
  assert.ok(parse(model(f)).funcoes.length>0);
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id=${lit(f.grant)};`);denied(model(f),/SGTCA_ACESSO_NEGADO/);
  grant(f.manager,'gestor_permissoes','global',null,randomUUID(),"clock_timestamp()+interval '1 day',NULL");denied(model(f),/SGTCA_ACESSO_NEGADO/);
 });
 await test('F04 limites, parâmetros e API-only com papéis reais',()=>{
  const f=fixture();for(const n of [null,0,-1,51]){denied(search(f,'',n),/ACESSOS_LIMITE_INVALIDO/);denied(detail(f,f.target,n),/ACESSOS_LIMITE_INVALIDO/);}
  for(const busca of [null,'x'.repeat(121),'texto\nindevido','texto\x01indevido'])denied(search(f,busca),/ACESSOS_BUSCA_INVALIDA/);
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker'])for(const sql of ['modelo_painel_acessos()',"pesquisar_pessoas_acessos('',50,NULL)",`consultar_acessos_pessoa(${lit(f.target)},50,NULL,NULL)`])denied(`SET ROLE ${role};SELECT sgtca.${sql};`,/permission denied/);
  for(const table of ['public.usuarios','sgtca.atribuicoes_funcoes','sgtca.bloqueios_permissoes'])denied(`SET ROLE sgtca_api;SELECT * FROM ${table};`,/permission denied/);
 });
 await test('F04 catálogo: função ou permissão inativa nega as três consultas',()=>{
  const f=fixture();
  for(const [table,code] of [['sgtca.funcoes_institucionais','gestor_permissoes'],['sgtca.permissoes','permissoes.gerenciar']]) {
   const original=query(`SELECT ativa FROM ${table} WHERE codigo=${lit(code)};`);
   assert.equal(original,'t');
   query(`UPDATE ${table} SET ativa=false WHERE codigo=${lit(code)};`);
   try {for(const call of [model,search,detail])denied(call(f),/SGTCA_ACESSO_NEGADO/);}
   finally {query(`UPDATE ${table} SET ativa=${lit(original)}::boolean WHERE codigo=${lit(code)};`);}
   for(const call of [model,search,detail])assert.ok(parse(call(f)));
  }
 });
 await test('F04 bloqueios: futuro, expirado e revogado não negam; vigente prevalece',()=>{
  const f=fixture(),viewer=fixture();
  const future=block(f.manager,'global',null,randomUUID(),"clock_timestamp()+interval '1 day',NULL");
  const expired=block(f.manager,'global',null,randomUUID(),"clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day'");
  const revoked=block(f.manager);
  query(`UPDATE sgtca.bloqueios_permissoes SET revogada_em=clock_timestamp(),revogado_por=${lit(viewer.manager)},motivo_revogacao='Revogação sintética de bloqueio' WHERE id=${lit(revoked)};`);
  for(const call of [model,search,detail])assert.ok(parse(call(f)));
  let states=new Map(parse(detail(viewer,f.manager)).bloqueios.map(r=>[r.id,r.situacao]));
  assert.equal(states.get(future),'futura');assert.equal(states.get(expired),'expirada');assert.equal(states.get(revoked),'revogada');
  const active=block(f.manager);for(const call of [model,search,detail])denied(call(f),/SGTCA_ACESSO_NEGADO/);
  const consulted=parse(detail(viewer,f.manager));states=new Map(consulted.bloqueios.map(r=>[r.id,r.situacao]));
  assert.equal(states.get(active),'vigente');assert.equal(consulted.atribuicoes.find(r=>r.id===f.grant).situacao,'vigente');
  query(`UPDATE sgtca.bloqueios_permissoes SET revogada_em=clock_timestamp(),revogado_por=${lit(viewer.manager)},motivo_revogacao='Revogação sintética de bloqueio' WHERE id=${lit(active)};`);
  for(const call of [model,search,detail])assert.ok(parse(call(f)));
 });
 await test('F04 consulta não muda autorizações nem auditoria, inclusive rollback',()=>{
  const f=fixture();grant(f.target,'aluno');block(f.target);
  const snapshot=()=>query(`SELECT jsonb_build_object('roles',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM sgtca.atribuicoes_funcoes a WHERE id_usuario IN(${lit(f.manager)},${lit(f.target)})),'blocks',(SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM sgtca.bloqueios_permissoes b WHERE id_usuario=${lit(f.target)}),'events',(SELECT count(*) FROM sgtca.eventos_auditoria));`);
  const before=snapshot();parse(model(f));parse(search(f));parse(detail(f));assert.equal(snapshot(),before);
  denied(api(f.manager,`SELECT sgtca.consultar_acessos_pessoa(${lit(f.target)},50,NULL,NULL);SELECT 1/0;`),/division by zero/);assert.equal(snapshot(),before);
 });
 await test('F04 revogação real concorrente prevalece após espera',async()=>{
  const f=fixture();await race(`SELECT pg_advisory_xact_lock(hashtextextended('sgtca:auth:'||${lit(f.manager)},0));UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),revogada_por=${lit(f.manager)},motivo_revogacao='Revogação sintética concorrente' WHERE id=${lit(f.grant)};`,detail(f),/SGTCA_ACESSO_NEGADO/);
  denied(model(f),/SGTCA_ACESSO_NEGADO/);denied(search(f),/SGTCA_ACESSO_NEGADO/);
 });
};
