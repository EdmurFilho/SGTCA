'use strict';
const {spawn,spawnSync}=require('node:child_process');
const {join}=require('node:path');
const {configuration,validateSql,PASSFILE}=require('./pg-client-helper.cjs');
const helper=join(__dirname,'pg-client-helper.cjs');
function createLocalTestClient({database,env=process.env,timeoutMs=20000,spawnProcess=spawn,spawnSyncProcess=spawnSync}={}){
    configuration({database,testDatabase:database});
    if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw new Error('LOCAL_TIMEOUT_INVALID');
    const childEnv=Object.fromEntries(Object.entries(env).filter(([name])=>!/^PG/i.test(name)));
    childEnv.PGPASSFILE=PASSFILE;
    const args=(mode,db,app)=>[helper,mode,JSON.stringify(app===undefined?{database:db,testDatabase:database}:{database:db,testDatabase:database,app})];
    // 070: os ensaios antigos usam contas de equipe sem sessão aal2. Ao aplicar a migração 070, a MFA de equipe é
    // desligada SÓ no banco descartável de teste (o harness da 070 religa e testa os dois estados).
    const MFA_TABLE='CREATE TABLE sgtca.configuracao_seguranca';
    function raw(sql,db=database){
        if(typeof sql==='string'&&sql.includes(MFA_TABLE))sql+='\nUPDATE sgtca.configuracao_seguranca SET mfa_obrigatorio_equipe=false;';
        configuration({database:db,testDatabase:database});validateSql(sql,db,database);
        const r=spawnSyncProcess(process.execPath,args('raw',db),{env:childEnv,input:sql,encoding:'utf8',windowsHide:true,timeout:timeoutMs,maxBuffer:16*1024*1024});
        if(r.error)throw new Error('LOCAL_TRANSPORT_'+(r.error.code==='ETIMEDOUT'?'TIMEOUT':'FAILED'));
        return {code:r.status,out:(r.stdout||'').trim(),err:(r.stderr||'').trim()};
    }
    function start(app){
        configuration({database,testDatabase:database,app});
        const child=spawnProcess(process.execPath,args('frames',database,app),{env:childEnv,windowsHide:true});
        let out='',err='',timedOut=false,settled=false;
        const timer=setTimeout(()=>{timedOut=true;child.kill();},timeoutMs);
        const done=new Promise((res,rej)=>{
            child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
            child.on('error',()=>{settled=true;clearTimeout(timer);rej(new Error('LOCAL_TRANSPORT_FAILED'));});
            child.on('close',(code,signal)=>{settled=true;clearTimeout(timer);res({code,signal,timedOut,out:out.trim(),err:err.trim()});});
        });
        child.stdin.on('error',()=>{});
        function send(sql){
            validateSql(sql,database,database);
            if(settled||!child.stdin.writable)throw new Error('Transação concorrente já encerrada');
            child.stdin.write(JSON.stringify({op:'query',sql})+'\n');
        }
        function close(){
            if(!settled&&child.stdin.writable)child.stdin.end(JSON.stringify({op:'close'})+'\n');
            else if(!settled)child.kill();
        }
        return {child,done,send,close,output:()=>out};
    }
    function launch(sql,app){
        validateSql(sql,database,database);const session=start(app);
        session.send(sql);session.close();return session.done;
    }
    function launchHeld(sql,app){
        validateSql(sql,database,database);const session=start(app);
        session.send("BEGIN; "+sql+"\n; SELECT 'SGTCA_RACE_READY';");
        return {done:session.done,execute:session.send,
            ready:async()=>{
                const until=Date.now()+7000;
                while(Date.now()<until){
                    if(session.output().split(/\r?\n/).includes('SGTCA_RACE_READY'))return;
                    const early=await Promise.race([session.done.then(result=>({result})),new Promise(resolve=>setTimeout(()=>resolve(null),40))]);
                    if(early)throw new Error('Primeira transação terminou antes da barreira: '+early.result.err);
                }
                throw new Error('Primeira transação não alcançou a barreira da corrida');
            },
            finish:commit=>{
                if(session.child.stdin.writable){session.send(commit?'COMMIT;':'ROLLBACK;');session.close();}
                else session.child.kill();
            }};
    }
    return {raw,launch,launchHeld};
}
module.exports={createLocalTestClient};
