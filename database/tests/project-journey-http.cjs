'use strict';
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { createApp } = require('../../src/app');
const { createPostgresPool, closePostgresPool } = require('../../src/infra/postgres');
const { createPostgresGateway } = require('../../src/infra/postgres-gateway');
const { createSgtcaService } = require('../../src/services/sgtca-service');
const { createCampaignsService } = require('../../src/services/campaigns-service');

// Auth e leitura do perfil próprio são sintéticos. As operações de domínio
// percorrem Express, serviços, gateway e PostgreSQL sob login sem privilégio.
module.exports = async function ({ query, lit, test, database, state }) {
    assert.match(database,/^sgtca_test_[a-f0-9]{16}$/);
    const login='sgtca_j01_'+randomBytes(8).toString('hex');
    const password=randomBytes(36).toString('base64url');
    const token=randomBytes(32).toString('base64url');
    const peerToken=randomBytes(32).toString('base64url');
    const users=JSON.parse(query(`SELECT jsonb_agg(to_jsonb(u)) FROM
        (SELECT id,nome,email,funcao,ativo FROM public.usuarios WHERE id IN (${lit(state.students[6])},${lit(state.students[7])})) u;`));
    const identities=new Map([[token,state.students[6]],[peerToken,state.students[7]]]);
    const logger={log(){},error(){}};
    let pool,server;
    query(`CREATE ROLE ${login} LOGIN PASSWORD ${lit(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
        GRANT sgtca_api TO ${login}; GRANT CONNECT ON DATABASE ${database} TO ${login};`);
    try {
        pool=createPostgresPool({config:{host:'127.0.0.1',port:55432,database,user:login,password,sslMode:'disable'},max:2,logger});
        const realGateway=createPostgresGateway({pool});
        // O perfil da sessão é sintético neste harness (anterior à 049); o restante usa PostgreSQL real.
        const syntheticProfile=(actor,operation)=>operation({query:(sql)=>{
            if(!/sgtca\.consultar_perfil_sessao/.test(sql))throw new Error('withSessionProfile só atende o perfil.');
            const user=users.find(row=>row.id===actor.userId);
            return Promise.resolve({rows:[user?{situacao:user.ativo===true?'ativo':'inativo',id:user.id,nome:user.nome,email:user.email,funcao:user.funcao}:{situacao:'inexistente'}]});
        }});
        const gateway={ready:()=>realGateway.ready(),withActor:(actor,operation)=>realGateway.withActor(actor,operation),withSessionProfile:syntheticProfile};
        const auth={async getUser(value){const id=identities.get(value);return {data:{user:id?{id}:null}};}};
        const service=createSgtcaService({auth,postgresGateway:gateway});
        const campaignsService=createCampaignsService({gateway});
        const config={nodeEnv:'test',serveStatic:false,trustProxy:false,corsOrigins:[],supabaseUrl:'https://supabase.test',supabaseAnonKey:'synthetic'};
        const app=createApp({config,service,campaignsService,logger});
        server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
        const base='http://127.0.0.1:'+server.address().port;
        async function request(path,options={}){
            const r=await fetch(base+path,{...options,headers:{authorization:'Bearer '+token,'content-type':'application/json',...options.headers}});
            return {status:r.status,body:await r.json(),cache:r.headers.get('cache-control')};
        }
        await test('J01 HTTP + PostgreSQL: confirmar, abrir UUID, salvar tema, recarregar e repetir sem duplicar',async()=>{
            const campaign=state.campaigns[2],offer=state.offers[2];
            const before=await request('/api/campaigns/'+campaign);assert.equal(before.status,200);
            assert.ok(before.body.data.ofertas.some(row=>row.id===offer));
            const body={offerId:offer,clientRequestId:randomUUID()};
            const confirmed=await request('/api/campaigns/'+campaign+'/enroll',{method:'POST',body:JSON.stringify(body)});
            assert.equal(confirmed.status,201);assert.ok(confirmed.body.data.id_projeto);
            const id=confirmed.body.data.id_projeto;
            const opened=await request('/api/aluno/dashboard?project='+id);
            assert.equal(opened.status,200);assert.equal(opened.body.data.projeto.tema_proposto,null);assert.equal(opened.cache,'no-store');
            const changed=await request('/api/aluno/projeto/tema?project='+id,{method:'PATCH',body:JSON.stringify({tema_proposto:'Tema confirmado da jornada HTTP'})});
            assert.equal(changed.status,200);
            const reloaded=await request('/api/aluno/dashboard?project='+id);
            assert.equal(reloaded.body.data.projeto.tema_proposto,'Tema confirmado da jornada HTTP');
            const replay=await request('/api/campaigns/'+campaign+'/enroll',{method:'POST',body:JSON.stringify(body)});
            assert.equal(replay.status,201);assert.equal(replay.body.data.id_projeto,id);assert.equal(replay.body.data.replay,true);
            const detail=await request('/api/campaigns/'+campaign);assert.equal(detail.body.data.inscricao.id_projeto,id);
            const denied=await request('/api/aluno/dashboard?project='+id,{headers:{authorization:'Bearer '+peerToken}});
            assert.equal(denied.status,403);assert.equal(denied.body.data,undefined);
        });
    } finally {
        if(server)await new Promise(resolve=>server.close(resolve));
        if(pool)await closePostgresPool(pool,logger);
        query(`REVOKE CONNECT ON DATABASE ${database} FROM ${login}; REVOKE sgtca_api FROM ${login}; DROP ROLE ${login};`);
    }
};
