'use strict';
const { resolve, join } = require('node:path');
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');
const TEST_DATABASE = /^sgtca_test_[a-f0-9]{16}$/;
const PASSFILE = join(resolve(__dirname, '../..'), '.local-postgres', 'pgpass.conf');
const ROLE_SETUP = String.raw`DO $$ BEGIN
      IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('anon','authenticated') AND (rolsuper OR rolbypassrls OR rolcanlogin))
      OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role' AND (rolsuper OR rolcanlogin OR NOT rolbypassrls))
      THEN RAISE EXCEPTION 'PAPEIS_LOCAIS_INESPERADOS'; END IF;
    END $$;`;
const IDENTITY_SQL="SELECT current_user || '|' || inet_server_addr() || '|' || inet_server_port();";
const digest=sql=>createHash('sha256').update(sql.replace(/\r\n/g,'\n').trim().replace(/;$/,'')).digest('hex');
function configuration(value) {
    if(!value||Object.keys(value).some(k=>!['database','app','testDatabase'].includes(k)))throw new Error('LOCAL_CONFIG_INVALID');
    if(!TEST_DATABASE.test(value.testDatabase)||!(value.database==='postgres'||value.database===value.testDatabase))throw new Error('LOCAL_DATABASE_DENIED');
    if(value.app!==undefined&&!/^[A-Za-z0-9_-]{1,63}$/.test(value.app))throw new Error('LOCAL_APP_INVALID');
    return {host:'127.0.0.1',port:55432,user:'sgtca_local',database:value.database,
        application_name:value.app||'sgtca_local_test',ssl:false,connectionTimeoutMillis:5000,
        statement_timeout:15000,lock_timeout:10000,options:'-c client_encoding=UTF8 -c standard_conforming_strings=on'};
}
function statements(sql) {
    if(typeof sql!=='string'||Buffer.byteLength(sql)>8*1024*1024)throw new Error('LOCAL_SQL_INVALID');
    let start=0,i=0,quote=null,dollar=null,depth=0,line=false,escape=false;
    const out=[];
    function push(end){
        const part=sql.slice(start,end).trim();
        if(part&&stripComments(part).trim().replace(/;$/,'').trim())out.push(part);
        start=end;
    }
    while(i<sql.length){
        const c=sql[i],n=sql[i+1];
        if(line){if(c==='\n')line=false;i++;continue;}
        if(depth){if(c==='/'&&n==='*'){depth++;i+=2;}else if(c==='*'&&n==='/'){depth--;i+=2;}else i++;continue;}
        if(dollar){if(sql.startsWith(dollar,i)){i+=dollar.length;dollar=null;}else i++;continue;}
        if(quote){
            if(escape&&c==='\\'){i+=2;continue;}
            if(c===quote){if(n===quote){i+=2;continue;}quote=null;}
            i++;continue;
        }
        if(c==='-'&&n==='-'){line=true;i+=2;continue;}
        if(c==='/'&&n==='*'){depth=1;i+=2;continue;}
        if(c==='\\')throw new Error('LOCAL_META_COMMAND_DENIED');
        if(c==="'"||c==='"'){
            quote=c;escape=c==="'"&&/[eE]/.test(sql[i-1]||'')&&!/[A-Za-z0-9_$]/.test(sql[i-2]||'');
            i++;continue;
        }
        if(c==='$'&&!/[A-Za-z0-9_$]/.test(sql[i-1]||'')){
            const m=sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
            if(m){dollar=m[0];i+=dollar.length;continue;}
        }
        if(c===';')push(i+1);
        i++;
    }
    if(quote||dollar||depth)throw new Error('LOCAL_SQL_UNTERMINATED');
    push(sql.length);
    for(const part of out){
        const plain=stripComments(part);
        if(/\bCOPY\b[\s\S]*\b(?:STDIN|STDOUT)\b/i.test(plain)||/\bBEGIN\s+ATOMIC\b/i.test(plain))throw new Error('LOCAL_SQL_PROTOCOL_UNSUPPORTED');
        if(/\b(?:SET|RESET)\s+(?:(?:SESSION|LOCAL)\s+)?standard_conforming_strings\b/i.test(plain)||/\bset_config\s*\(\s*'standard_conforming_strings'/i.test(plain))throw new Error('LOCAL_SQL_STRING_MODE_DENIED');
    }
    return out;
}
function stripComments(sql){return sql.replace(/\/\*[\s\S]*?\*\//g,' ').replace(/--[^\r\n]*/g,' ');}
function validateSql(sql,db,testDatabase){
    const parts=statements(sql);
    if(db==='postgres')for(const part of parts){
        if(digest(part)!==digest('CREATE DATABASE '+testDatabase+';')&&digest(part)!==digest(ROLE_SETUP)
            &&digest(part)!==digest(IDENTITY_SQL)&&digest(part)!==digest('SHOW server_version;'))throw new Error('LOCAL_ADMIN_SQL_DENIED');
    }
    return parts;
}
function formatResult(result){
    return !result||!Array.isArray(result.rows)?'':result.rows.map(row=>row.map(v=>v===null?'\\N':String(v)).join('|')).join('\n');
}
function errorSummary(error){
    const code=/^[A-Z0-9]{5}$/.test(error?.code||'')?error.code:'LOCAL';
    const marker=String(error?.message||'').match(/^(?:SGTCA_)?[A-Z][A-Z0-9_]{3,100}$/)?.[0];
    const safe={'22012':'division by zero','42501':'permission denied','23502':'not-null constraint','23503':'foreign key constraint','23505':'duplicate key unique constraint','23514':'check constraint','22P02':'invalid input value for enum','57014':'query canceled','55P03':'lock timeout'}[code];
    const permission=code==='42501'&&String(error?.message||'').match(/^permission denied for (table (?:revisoes_versao|operacoes_revisao_versao)|function)(?:$|[ (])/);
    const truncateForeignKey=code==='0A000'&&/^cannot truncate a table referenced in a foreign key constraint$/.test(error?.message||'');
    const diagnostic=truncateForeignKey?'foreign key constraint':permission?'permission denied for '+permission[1]:code==='42501'&&/^new row violates row-level security policy/.test(error?.message||'')?'row-level security policy':code==='22P02'&&/^invalid input syntax/.test(error?.message||'')?'invalid input syntax':safe;
    const constraint=/^[A-Za-z_][A-Za-z0-9_]{0,100}$/.test(error?.constraint||'')?error.constraint:'';
    return 'ERROR: '+code+' '+(marker||diagnostic||'local SQL operation failed')+(constraint?' '+constraint:'');
}
async function executeSql(client,sql,db,testDatabase,emit){
    // One simple-query message per command preserves psql autocommit boundaries.
    for(const text of validateSql(sql,db,testDatabase)){
        const result=await client.query({text,rowMode:'array',types:{getTypeParser:()=>value=>value}});
        const output=formatResult(result);if(result.rows?.length)emit(output+'\n');
    }
}
async function runHelper({input=process.stdin,output=process.stdout,errors=process.stderr,Client,argv=process.argv.slice(2)}={}){
    let client;
    try{
        const value=JSON.parse(argv[1]||'{}'),config=configuration(value);
        if(!['raw','frames'].includes(argv[0]))throw new Error('LOCAL_MODE_INVALID');
        for(const name of Object.keys(process.env))if(/^PG/i.test(name))delete process.env[name];
        process.env.PGPASSFILE=PASSFILE;
        const PgClient=Client||require('pg').Client;client=new PgClient(config);
        client.on?.('error',()=>{}); // Pending query rejects; idle disconnect cannot dump a raw error.
        if(argv[0]==='raw'){
            let sql='';for await(const chunk of input){sql+=chunk;if(Buffer.byteLength(sql)>8*1024*1024)throw new Error('LOCAL_SQL_INVALID');}
            validateSql(sql,config.database,value.testDatabase);await client.connect();
            await executeSql(client,sql,config.database,value.testDatabase,text=>output.write(text));
        }else{
            let connected=false;
            for await(const line of createInterface({input,crlfDelay:Infinity})){
                if(Buffer.byteLength(line)>16*1024*1024)throw new Error('LOCAL_FRAME_INVALID');
                const frame=JSON.parse(line);
                if(!frame||Object.keys(frame).some(k=>!['op','sql'].includes(k)))throw new Error('LOCAL_FRAME_INVALID');
                if(frame.op==='close'&&frame.sql===undefined)break;
                if(frame.op!=='query'||typeof frame.sql!=='string')throw new Error('LOCAL_FRAME_INVALID');
                validateSql(frame.sql,config.database,value.testDatabase);
                if(!connected){await client.connect();connected=true;}
                await executeSql(client,frame.sql,config.database,value.testDatabase,text=>output.write(text));
            }
        }
        return 0;
    }catch(error){errors.write(errorSummary(error)+'\n');return 1;}
    finally{if(client)try{await client.end();}catch{}}
}
module.exports={configuration,statements,validateSql,formatResult,errorSummary,executeSql,runHelper,PASSFILE,ROLE_SETUP,IDENTITY_SQL};
if(require.main===module)runHelper().then(code=>{process.exitCode=code;});
