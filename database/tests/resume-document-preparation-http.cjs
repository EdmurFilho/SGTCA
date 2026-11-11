'use strict';
// Explicit retry against the last retained synthetic preparation database only.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {createLocalTestClient}=require('./local-test-client.cjs');
const root=path.resolve(__dirname,'../..');
const evidence=JSON.parse(fs.readFileSync(path.join(root,'.local-postgres/document-preparations-evidence.json'),'utf8'));
assert.equal(evidence.scope,'synthetic-local-postgresql-preparations');
const database=evidence.database;assert.match(database,/^sgtca_test_[a-f0-9]{16}$/);
const {raw}=createLocalTestClient({database});
const query=sql=>{const r=raw(sql);assert.equal(r.code,0,r.err);return r.out;};
const lit=v=>"'"+String(v).replaceAll("'","''")+"'";
const legacy=JSON.parse(evidence.legacyBefore[0])[0],ids={student:legacy.enviado_por,project:legacy.id_projeto};
async function main(){
 const pending=JSON.parse(query(`SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'revision',versao_controle)),'[]') FROM sgtca.tentativas_documento WHERE id_projeto=${lit(ids.project)} AND estado IN ('recebendo','quarentena','pronta_previa','falha_processamento','rejeitada') AND expira_em>clock_timestamp()`));
 for(const p of pending)query(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${lit(ids.student)},true);SELECT sgtca.descartar_tentativa_documento(${lit(ids.project)},${lit(p.id)},${lit(randomUUID())},${p.revision});COMMIT`);
 const result=await require('./document-preparation-http-runtime.cjs')({query,database,ids,lit});
 result.harnessHashes=Object.fromEntries(['document-preparations-local.cjs','document-preparation-http-runtime.cjs','resume-document-preparation-http.cjs'].map(file=>[file,createHash('sha256').update(fs.readFileSync(path.join(__dirname,file))).digest('hex')]));result.completedAt=new Date().toISOString();
 fs.writeFileSync(path.join(root,'.local-test-output/document-preparation-http-runtime.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}
main().catch(error=>{console.error(/^[A-Z_]+$/.test(error.message)?error.message:'LOCAL_INTEGRATION_FAILED');process.exitCode=1;});
