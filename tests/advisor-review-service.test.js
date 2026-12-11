'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { createAdvisorReviewService } = require('../src/services/advisor-review-service');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');
const ids = ['123e4567-e89b-42d3-a456-426614174001','123e4567-e89b-42d3-a456-426614174002','123e4567-e89b-42d3-a456-426614174003'];
const input = { professorId:ids[0],projectId:ids[1],versionId:ids[2],requestId:'synthetic-review' };
function model() { return { projeto:{id:ids[1],tema:null},versao:{id:ids[2],id_projeto:ids[1],numero_versao:1,nome_original:'trabalho.pdf',tipo_original:'application/pdf',tamanho_original:100,estado:'pronto',inspecao_estado:'aprovado',congelada_banca:false,criado_em:'2026-10-25T00:00:00Z'},revisoes:[],revisao_atual:null,acoes:{visualizar_pdf:true,baixar:true,salvar_rascunho:true,publicar:true,corrigir_publicado:false},motivo_indisponibilidade:null }; }
const DOCX_MIME='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const withDocs=(m,original,previa)=>({visto_pelo_aluno:null,...m,versao:{...m.versao,documentos:{original:{disponivel:original,tipo:m.versao.tipo_original,nome:m.versao.nome_original,tamanho:m.versao.tamanho_original},previa}}});
const PREVIA_PDF={tipo:'application/pdf',paginas:null};
function review() { return {id:ids[0],id_versao:ids[2],id_professor:ids[0],parecer:'Parecer sintético',concluida:false,numero_revisao:1,versao_controle:1,publicada_em:null,corrigida_em:null,criado_em:'2026-10-25T00:00:00Z',atualizado_em:'2026-10-25T00:00:00Z',justificativa_correcao:null,id_revisao_anterior:null}; }
// F1-G (076): a leitura do orientador traz também o "visto pelo aluno" do parecer atual.
function followupOf(parecer=null){return {papel:'orientador',versao:{id:ids[2],id_projeto:ids[1],numero_versao:1},marcas:[],parecer};}
function fixture(value=model(),followup=followupOf()) {
 const calls=[]; const gateway={async withActor(actor,fn){calls.push(actor);return fn({async query(sql,params){calls.push({sql,params});return {rows:[{modelo:/acompanhamento_correcoes_versao/.test(sql)?followup:value}]};}});}};
 return {calls,gateway,service:createAdvisorReviewService({gateway})};
}
test('modelo usa ator/token e request ID na RPC contextual, sem leitura admin e com DTO mínimo',async()=>{
 const value=model();value.versao.chave_original='private';value.projeto.email='private';value.scanner='private';
 const f=fixture(value);const service=createSgtcaService({postgresGateway:f.gateway,supabaseAdmin:{from(){assert.fail('consulta privilegiada');}}});
 const result=await service.getProfessorVersionReview(input);
 assert.deepEqual(f.calls[0],{userId:ids[0],requestId:'synthetic-review'});assert.deepEqual(f.calls[1].params,[ids[1],ids[2]]);
 assert.match(f.calls[1].sql,/sgtca.modelo_revisao_orientador/);assert.deepEqual(result,withDocs(model(),true,PREVIA_PDF));assert.doesNotMatch(JSON.stringify(result),/private|scanner|chave_original/);
});
test('rascunho próprio e publicação anterior visíveis preservam controle de versão',async()=>{
 for(const published of [false,true]) {const value=model();const r=review();if(published){r.concluida=true;r.id_professor=ids[1];r.publicada_em=r.corrigida_em=r.criado_em;value.acoes.salvar_rascunho=value.acoes.publicar=false;value.acoes.corrigir_publicado=true;}
 value.revisoes=[r];value.revisao_atual={...r,email:'private'};const result=await fixture(value).service.get(input);assert.deepEqual(result.revisao_atual,r);}
});
test('DTO recusa dados cruzados, privados de outro autor, NULL, estados desconhecidos e ações inconsistentes',async()=>{
 const changes=[m=>m.projeto.id=ids[0],m=>m.versao.id=ids[0],m=>m.versao.id_projeto=ids[0],m=>m.versao.estado=null,m=>m.versao.estado='novo',m=>m.versao.inspecao_estado='erro',m=>m.versao.congelada_banca=null,m=>m.versao.tamanho_original=null,m=>m.acoes.publicar=null,m=>m.revisoes=null,m=>m.revisao_atual=review(),m=>{m.versao.estado='quarentena';},m=>{m.versao.congelada_banca=true;},m=>{const r={...review(),id_professor:ids[1]};m.revisoes=[r];m.revisao_atual=r;},m=>{const r=review();m.revisoes=[r,r];m.revisao_atual=r;}];
 for(const change of changes){const m=model();change(m);await assert.rejects(fixture(m).service.get(input),e=>e.status===503);}
 for(const value of [null,{},[]])await assert.rejects(fixture(value).service.get(input),e=>e.status===503);
});
test('documento bloqueado mantém metadados sem ações; gateway ausente e erros SQL falham fechados',async()=>{
 const m=model();m.versao.estado='quarentena';m.versao.inspecao_estado='pendente';Object.keys(m.acoes).forEach(k=>m.acoes[k]=false);m.motivo_indisponibilidade='DOCUMENTO_NAO_DISPONIVEL';assert.deepEqual(await fixture(m).service.get(input),withDocs(m,false,null));
 await assert.rejects(createAdvisorReviewService({}).get(input),e=>e.status===503);
 for(const marker of ['SGTCA_ACESSO_NEGADO','SGTCA_ATOR_NAO_AUTORIZADO','PERFIL_NAO_AUTORIZADO','REVISAO_NAO_AUTORIZADA','senha privada'])for(const code of ['P0001','XX000']){
 const service=createAdvisorReviewService({gateway:{async withActor(){throw Object.assign(new Error(marker),{code});}}});
 await assert.rejects(service.get(input),e=>e.status===(code==='P0001'&&marker!=='senha privada'?403:503)&&!e.message.includes(marker));
 }
 for(const key of ['professorId','projectId','versionId'])await assert.rejects(fixture().service.get({...input,[key]:null}),e=>e.status===400);
});

const writeInput={...input,feedback:'Parecer sintético',completed:false,expectedRevision:0,clientRequestId:ids[1]};
test('escrita usa somente gateway contextual e minimiza retorno',async()=>{
 const calls=[];const service=createSgtcaService({supabaseAdmin:{from(){assert.fail('admin');},rpc(){assert.fail('rpc legada');}},postgresGateway:{async withActor(actor,fn){calls.push(actor);return fn({async query(sql,params){calls.push({sql,params});return {rows:[{...review(),versao_controle:'1',email:'privado'}]};}});}}});
 const result=await service.saveProfessorVersionReview(writeInput);
 assert.deepEqual(result,review());assert.deepEqual(calls[0],{userId:ids[0],requestId:input.requestId});
 assert.match(calls[1].sql,/sgtca.salvar_parecer_orientador_contextual/);assert.deepEqual(calls[1].params.slice(3),[ids[1],'Parecer sintético',false,0,null]);
 assert.ok(!calls[1].params.includes(ids[0]));
});
test('escrita falha fechada sem gateway, entrada inválida e erros SQL sanitizados',async()=>{
 await assert.rejects(createAdvisorReviewService({}).save(writeInput),e=>e.status===503);
 for(const change of [{feedback:'x'},{completed:null},{expectedRevision:-1},{clientRequestId:'inválido'}])await assert.rejects(createAdvisorReviewService({}).save({...writeInput,...change}),e=>e.status===400);
 for(const [marker,status] of [['REVISAO_NAO_AUTORIZADA',403],['REVISAO_BLOQUEADA',409],['VERSAO_NAO_INSPECIONADA',409],['REVISAO_DESATUALIZADA',409],['JUSTIFICATIVA_OBRIGATORIA',400],['REQUISICAO_REVISAO_REUTILIZADA',409],['privado',503]])for(const code of ['P0001','XX000']){
 const service=createAdvisorReviewService({gateway:{async withActor(){throw Object.assign(new Error(marker),{code});}}});
 await assert.rejects(service.save(writeInput),e=>e.status===(code==='P0001'?status:503)&&!e.message.includes(marker));
 }
});

// 125 "Publicar junto": a publicação continua sendo a mesma RPC (o banco publica os rascunhos na mesma transação) e
// as recusas da etapa dos comentários chegam traduzidas, sem o marcador interno; o retorno não muda de contrato.
test('125: publicar usa a mesma RPC contextual com concluida=true; recusas dos rascunhos viram 409/403 sem marcador',async()=>{
 const calls=[];const published={...review(),concluida:true,publicada_em:'2026-10-25T00:00:00Z',corrigida_em:'2026-10-25T00:00:00Z',versao_controle:2};
 const service=createAdvisorReviewService({gateway:{async withActor(actor,fn){return fn({async query(sql,params){calls.push({sql,params});return {rows:[{...published,rascunhos_publicados:3}]};}});}}});
 const result=await service.save({...writeInput,completed:true,expectedRevision:1});
 assert.equal(calls.length,1);assert.match(calls[0].sql,/sgtca\.salvar_parecer_orientador_contextual/);assert.equal(calls[0].params[5],true);
 assert.deepEqual(result,published,'só os campos do parecer; nada a mais sobe para a tela');
 for(const [marker,status,code] of [['REVISAO_BLOQUEADA',409,'REVIEW_BLOCKED'],['COMENTARIO_ACESSO_NEGADO',403,'REVIEW_FORBIDDEN'],['AUDITORIA_FALHOU',503,'ADVISOR_REVIEW_UNAVAILABLE']]){
  const failing=createAdvisorReviewService({gateway:{async withActor(){throw Object.assign(new Error(marker),{code:'P0001'});}}});
  await assert.rejects(failing.save({...writeInput,completed:true}),e=>e.status===status&&e.code===code&&!e.message.includes(marker));
 }
});
test('escrita recusa retorno com autoria divergente dentro da transação',async()=>{
 let rolledBack=false;
 const service=createAdvisorReviewService({gateway:{async withActor(actor,fn){
  try{return await fn({async query(){return {rows:[{...review(),id_professor:ids[1]}]};}});}catch(error){rolledBack=true;throw error;}
 }}});
 await assert.rejects(service.save(writeInput),error=>error.status===503&&error.code==='ADVISOR_REVIEW_UNAVAILABLE');
 assert.equal(rolledBack,true);
});

function docxModel(over={}){const m=model();m.versao.tipo_original=DOCX_MIME;m.versao.nome_original='trabalho.docx';m.versao.previa_pdf=over.previa===undefined?{paginas:7}:over.previa;m.acoes.visualizar_pdf=over.view??true;m.acoes.baixar=over.download??true;return m;}
test('DOCX com derivado aprovado: prévia liberada como PDF derivado, DTO sem identificadores internos',async()=>{
 const r=await fixture(docxModel()).service.get(input);
 assert.deepEqual(r.versao.documentos,{original:{disponivel:true,tipo:DOCX_MIME,nome:'trabalho.docx',tamanho:100},previa:{tipo:'application/pdf',paginas:7}});
 assert.equal(r.acoes.visualizar_pdf,true);assert.equal(r.versao.previa_pdf,undefined);
 assert.doesNotMatch(JSON.stringify(r),/sha256|chave|id_execucao|id_conversao/);
});
test('DOCX sem derivado coerente: sem prévia; ação de prévia inconsistente falha fechada',async()=>{
 const none=docxModel({previa:null,view:false,download:false});none.motivo_indisponibilidade='DOCUMENTO_NAO_DISPONIVEL';none.acoes.salvar_rascunho=none.acoes.publicar=false;
 const r=await fixture(none).service.get(input);assert.equal(r.versao.documentos.previa,null);assert.equal(r.versao.documentos.original.disponivel,false);
 await assert.rejects(fixture(docxModel({previa:null,view:true,download:false})).service.get(input),e=>e.status===503);
 await assert.rejects(fixture(docxModel({previa:null,view:false,download:true})).service.get(input),e=>e.status===503);
 const legacy=docxModel({view:false,download:false});delete legacy.versao.previa_pdf;legacy.acoes.salvar_rascunho=legacy.acoes.publicar=false;
 await assert.rejects(fixture({...legacy,acoes:{...legacy.acoes,visualizar_pdf:true}}).service.get(input),e=>e.status===503);
 for(const bad of [{paginas:'7'},{paginas:7,chave:'x'},[],7])await assert.rejects(fixture(docxModel({previa:bad})).service.get(input),e=>e.status===503);
});

test('F1-G: leitura do orientador expõe o visto pelo aluno do parecer atual, na mesma transação e com o mesmo ator',async()=>{
 const seen={numero_revisao:1,visto_em:'2026-11-17T12:00:00.000Z'};
 const f=fixture(model(),followupOf(seen));const r=await f.service.get(input);
 assert.deepEqual(r.visto_pelo_aluno,seen);assert.equal(f.calls.filter(c=>c.userId).length,1);
 assert.match(f.calls[2].sql,/sgtca\.acompanhamento_correcoes_versao/);assert.deepEqual(f.calls[2].params,[ids[1],ids[2]]);
 assert.deepEqual((await fixture(model(),followupOf({numero_revisao:1,visto_em:null})).service.get(input)).visto_pelo_aluno,{numero_revisao:1,visto_em:null});
 // papel diferente de orientador, versão cruzada ou formato inválido: falha fechada
 for(const bad of [{...followupOf(),papel:'aluno'},{...followupOf(),versao:{id:ids[0],id_projeto:ids[1],numero_versao:1}},{...followupOf(),parecer:{numero_revisao:1,visto_em:'ontem'}},null])
  await assert.rejects(fixture(model(),bad).service.get(input),e=>e.status===503);
});
