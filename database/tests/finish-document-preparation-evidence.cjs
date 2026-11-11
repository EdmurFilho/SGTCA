'use strict';
// Finish only the last-slot group on the retained synthetic fixture after the optional HTTP run.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {createLocalTestClient}=require('./local-test-client.cjs');
const root=path.resolve(__dirname,'../..'),file=path.join(root,'.local-postgres/document-preparations-evidence.json');
const report=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(report.scope,'synthetic-local-postgresql-preparations');assert.equal(report.checks.length,17);
const {raw,launch}=createLocalTestClient({database:report.database});
const query=sql=>{const r=raw(sql);assert.equal(r.code,0,r.err);return r.out;};const lit=v=>"'"+String(v).replaceAll("'","''")+"'";
const original=JSON.parse(report.legacyBefore[0])[0],project=original.id_projeto,student=original.enviado_por;
const actor=sql=>`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(student)},true);${sql};COMMIT;`;
const value=sql=>query(actor(sql)).split(/\r?\n/).at(-1),hash=()=>createHash('sha256').update(randomBytes(32)).digest('hex');
function ready(){const request=randomUUID();const p=JSON.parse(value(`SELECT row_to_json(t) FROM sgtca.reservar_tentativa_documento(${lit(project)},${lit(request)},'slot.pdf','application/pdf',32,${lit(hash())}) t`));value(`SELECT sgtca.concluir_recebimento_tentativa(${lit(project)},${lit(p.id)},${lit(request)})`);const c=JSON.parse(query('SET ROLE sgtca_document_worker;SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento_v2() t'));assert.equal(c.id_tentativa,p.id);query(`SET ROLE sgtca_document_worker;SELECT sgtca.concluir_inspecao_documento(${lit(c.id_tarefa)},${lit(c.posse)},'limpo',${lit(p.sha256_original)},'ScannerLocal','1','{"estrutura_pdf":true,"antimalware":"limpo"}')`);return p;}
async function main(){
 const count=Number(query(`SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=${lit(project)}`));assert.ok(count<10);
 for(let i=count+1;i<=9;i++){const id=randomUUID();query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)VALUES(${lit(id)},${lit(project)},${i},'slot.pdf','application/pdf',32,${lit(hash())},${lit(project+'/'+id+'/original.pdf')},'quarentena',${lit(student)})`);}
 query("UPDATE sgtca.tarefas_inspecao_documento SET estado='falhou' WHERE estado='pendente' AND id_versao IS NOT NULL");
 const a=ready(),b=ready();const action=p=>actor(`SELECT sgtca.confirmar_tentativa_documento(${lit(project)},${lit(p.id)},${lit(randomUUID())},3)`);
 const results=await Promise.all([launch(action(a),'finish_slot_a'),launch(action(b),'finish_slot_b')]);assert.equal(results.filter(r=>r.code===0).length,1);assert.match(results.find(r=>r.code!==0).err,/TENTATIVA_LIMITE/);assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=${lit(project)}`),'10');
 report.checks.push('last official slot serialized, attempts do not occupy official numbers');
 report.legacyAfter=['public.versoes_projeto','sgtca.resultados_inspecao_documento','sgtca.tarefas_inspecao_documento'].map((table,index)=>{const ids=JSON.parse(report.legacyBefore[index]).map(row=>lit(row.id)).join(',');return query(`SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY id),'[]') FROM ${table} x WHERE id IN (${ids})`).replaceAll(', "id_tentativa_origem": null','').replaceAll(', "id_tentativa": null','');});assert.deepEqual(report.legacyAfter,report.legacyBefore);
 report.ok=true;delete report.error;report.completedAt=new Date().toISOString();report.resumedAfter='Local ACL setup failure; same retained synthetic database, no schema change or bootstrap.';
 report.harnessHashes=Object.fromEntries(['document-preparations-local.cjs','document-preparation-http-runtime.cjs','resume-document-preparation-http.cjs','finish-document-preparation-evidence.cjs'].map(name=>[name,createHash('sha256').update(fs.readFileSync(path.join(__dirname,name))).digest('hex')]));
 fs.writeFileSync(file,JSON.stringify(report,null,2));fs.writeFileSync(path.join(root,'.local-test-output/document-preparations-sql.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({ok:report.ok,checks:report.checks.length,database:report.database,legacyPreserved:true}));
}
main().catch(error=>{console.error(/^[A-Z_]+$/.test(error.message)?error.message:'LOCAL_SQL_EVIDENCE_FINISH_FAILED');process.exitCode=1;});
