'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Readable,PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const {configuration,statements,validateSql,formatResult,errorSummary,executeSql,runHelper,ROLE_SETUP,IDENTITY_SQL,PASSFILE}=require('./pg-client-helper.cjs');
const {createLocalTestClient}=require('./local-test-client.cjs');
const database='sgtca_test_0123456789abcdef';
const config={database,testDatabase:database};
test('connection allowlist forbids remote/environment overrides and another synthetic database',()=>{
    assert.deepEqual([configuration(config).host,configuration(config).port,configuration(config).user],['127.0.0.1',55432,'sgtca_local']);
    for(const value of [{...config,host:'evil'}, {...config,database:'production'}, {...config,database:'sgtca_test_abcdef0123456789'},{database:'postgres'}, {...config,app:'x\nsecret'}])assert.throws(()=>configuration(value));
});
test('scanner preserves nested comments, SQL dollar bodies, semicolons, E strings and quoted identifiers',()=>{
    const sql=String.raw`-- lead ;
SELECT 'a;''b', E'escaped\';still', "semi;""col"; /* outer /* nested; */ tail */ DO $body$ BEGIN PERFORM ';'; END; $body$; SELECT $$x;y$$;`;
    const parts=statements(sql);assert.equal(parts.length,3);assert.match(parts[1],/END; \$body\$/);
    assert.deepEqual(statements("SELECT 'C:\\temp'; SELECT 2;").length,2);
    assert.equal(statements('-- only;\n').length,0);
    for(const sql of ["SELECT 'unterminated", '/* unterminated', 'DO $$ unterminated', 'SELECT "unterminated'])assert.throws(()=>statements(sql),/UNTERMINATED/);
});
test('scanner rejects meta commands, unsupported copy and changing string mode',()=>{
    for(const sql of ['\\q','SELECT 1; \\connect production','COPY a FROM STDIN;','SET standard_conforming_strings=off;', "SELECT set_config('standard_conforming_strings','off',false);", 'CREATE FUNCTION f() RETURNS int LANGUAGE SQL BEGIN ATOMIC SELECT 1; END;'])assert.throws(()=>statements(sql));
    assert.equal(statements("SELECT '\\q';").length,1);
});
test('postgres administrator permits only exact bootstrap, handshake and current test database creation',()=>{
    for(const sql of [ROLE_SETUP,IDENTITY_SQL,'SHOW server_version;','CREATE DATABASE '+database+';'])assert.equal(validateSql(sql,'postgres',database).length,1);
    for(const sql of ['DO $$ BEGIN DROP ROLE anon; END $$;', 'CREATE DATABASE sgtca_test_abcdef0123456789;', 'DROP DATABASE '+database+';', 'SELECT 1;', ROLE_SETUP.replace('NOLOGIN','LOGIN')])assert.throws(()=>validateSql(sql,'postgres',database),/ADMIN_SQL_DENIED/);
});
test('text result formatting preserves native PostgreSQL representations and nulls',()=>{
    const json='{"number":9007199254740993}';
    assert.equal(formatResult({rows:[['9007199254740993','t','f',json,'2026-01-01 12:34:56.123456+00',null]]}),'9007199254740993|t|f|'+json+'|2026-01-01 12:34:56.123456+00|\\N');
});
test('error diagnostic retains code/markers/constraint but never SQL detail, secret or values',()=>{
    assert.equal(errorSummary({code:'42501',message:'permission denied for relation private_token',detail:'secret'}),'ERROR: 42501 permission denied');
    assert.equal(errorSummary({code:'42501',message:'permission denied for table revisoes_versao',detail:'secret'}),'ERROR: 42501 permission denied for table revisoes_versao');
    assert.equal(errorSummary({code:'42501',message:'permission denied for function secret_function'}),'ERROR: 42501 permission denied for function');
    assert.equal(errorSummary({code:'22P02',message:'invalid input syntax for type bigint: secret'}),'ERROR: 22P02 invalid input syntax');
    assert.equal(errorSummary({code:'0A000',message:'cannot truncate a table referenced in a foreign key constraint',detail:'private data'}),'ERROR: 0A000 foreign key constraint');
    assert.equal(errorSummary({code:'0A000',message:'unsupported private SQL'}),'ERROR: 0A000 local SQL operation failed');
    assert.equal(errorSummary({code:'22012',message:'division by zero',detail:'private'}),'ERROR: 22012 division by zero');
    assert.match(errorSummary({code:'P0001',message:'SGTCA_ACESSO_NEGADO'}),/SGTCA_ACESSO_NEGADO/);
    assert.equal(errorSummary({code:'23514',message:'row contains secret',constraint:'chk_valid',detail:'secret'}),'ERROR: 23514 check constraint chk_valid');
    assert.doesNotMatch(errorSummary({message:'password secret SQL SELECT'}),/secret|SELECT/);
});
test('separate statements preserve autocommit and ON_ERROR_STOP, raw parsers do not lose precision',async()=>{
    const seen=[],output=[];
    const client={query:async q=>{
        seen.push(q.text);assert.equal(q.rowMode,'array');assert.equal(q.types.getTypeParser(20,'text')('9007199254740993'),'9007199254740993');
        if(q.text==='SELECT bad;')throw Object.assign(new Error('PRIVATE_ROW secret'),{code:'42501'});
        return {rows:q.text==='SELECT 1;'?[['1']]:[]};
    }};
    await assert.rejects(executeSql(client,'SET ROLE service_role; SELECT 1; SELECT bad; SELECT 2;',database,database,x=>output.push(x)));
    assert.deepEqual(seen,['SET ROLE service_role;','SELECT 1;','SELECT bad;']);assert.deepEqual(output,['1\n']);
});
async function mockedHelper(mode,data,query){
    const calls=[],output=[],errors=[];
    class FakeClient{
        constructor(c){calls.push(['config',c]);}async connect(){calls.push('connect');}
        async query(q){calls.push(q.text);return query?query(q):{rows:[]};}async end(){calls.push('end');}
    }
    const code=await runHelper({argv:[mode,JSON.stringify(config)],input:Readable.from([data]),output:{write:x=>output.push(x)},errors:{write:x=>errors.push(x)},Client:FakeClient});
    return {code,calls,output,errors};
}
test('persistent frame protocol executes serially on one client and closes after commit',async()=>{
    const frames=[{op:'query',sql:"BEGIN; SELECT 'SGTCA_RACE_READY';"},{op:'query',sql:'SELECT 2;'},{op:'query',sql:'COMMIT;'},{op:'close'}].map(x=>JSON.stringify(x)).join('\n')+'\n';
    const result=await mockedHelper('frames',frames,q=>({rows:q.text.includes('READY')?[['SGTCA_RACE_READY']]:[]}));
    assert.equal(result.code,0);assert.equal(result.calls.filter(x=>x==='connect').length,1);
    assert.deepEqual(result.calls.slice(1),['connect','BEGIN;',"SELECT 'SGTCA_RACE_READY';",'SELECT 2;','COMMIT;','end']);
    assert.deepEqual(result.output,['SGTCA_RACE_READY\n']);
});
test('malformed frame/raw denied before connection; query error stops all subsequent frames and closes',async()=>{
    const denied=await mockedHelper('frames','{"op":"query","sql":"SELECT 1;","host":"evil"}\n');
    assert.equal(denied.code,1);assert.ok(!denied.calls.includes('connect'));assert.equal(denied.calls.at(-1),'end');
    const raw=await mockedHelper('raw','\\connect evil');assert.equal(raw.code,1);assert.ok(!raw.calls.includes('connect'));
    const error=await mockedHelper('frames',[{op:'query',sql:'BEGIN; SELECT bad; COMMIT;'},{op:'query',sql:'SELECT later;'}].map(x=>JSON.stringify(x)).join('\n'),()=>{throw Object.assign(new Error('private secret'),{code:'42501'});});
    assert.equal(error.code,1);assert.ok(!error.calls.includes('COMMIT;'));assert.ok(!error.calls.includes('SELECT later;'));assert.equal(error.calls.at(-1),'end');assert.doesNotMatch(error.errors.join(''),/secret/);
});
test('raw child contract strips PG credentials and supplies only canonical pgpass',()=>{
    let invocation;
    const client=createLocalTestClient({database,env:{PATH:'safe',PGHOST:'remote',PGPASSWORD:'secret',pgservice:'remote'},spawnSyncProcess:(...args)=>{invocation=args;return {status:0,stdout:'t\n',stderr:''};}});
    assert.deepEqual(client.raw('SELECT true;'),{code:0,out:'t',err:''});
    assert.equal(invocation[0],process.execPath);assert.deepEqual(invocation[2].env,{PATH:'safe',PGPASSFILE:PASSFILE});
    assert.equal(JSON.parse(invocation[1][2]).testDatabase,database);
    assert.throws(()=>client.raw('DROP DATABASE anything;','postgres'));
});
function fakeSpawn(){
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();child.frames=[];
    let input='';child.stdin.on('data',b=>{input+=b;let p;while((p=input.indexOf('\n'))>=0){child.frames.push(JSON.parse(input.slice(0,p)));input=input.slice(p+1);}});
    child.kill=()=>{child.killed=true;child.emit('close',null,'SIGTERM');};
    child.stdin.on('finish',()=>child.emit('close',0,null));return child;
}
test('held facade sends valid JSON frames and rollback, while timeout destroys child',async()=>{
    const child=fakeSpawn(),client=createLocalTestClient({database,spawnProcess:()=>child});
    const held=client.launchHeld("SELECT 'a\nb' -- comentário final",'a_1234');
    child.stdout.write('SGTCA_RACE_READY\n');await held.ready();held.execute('SELECT 2;');held.finish(false);
    const result=await held.done;assert.equal(result.code,0);assert.equal(child.frames[0].op,'query');
    assert.match(child.frames[0].sql,/comentário final\n; SELECT 'SGTCA_RACE_READY'/);
    assert.equal(child.frames.at(-2).sql,'ROLLBACK;');assert.equal(child.frames.at(-1).op,'close');
    const timed=fakeSpawn(),short=createLocalTestClient({database,timeoutMs:5,spawnProcess:()=>timed});
    const second=short.launchHeld('SELECT 1;','b_1234');const timedResult=await second.done;
    assert.equal(timedResult.timedOut,true);assert.equal(timed.killed,true);
});
