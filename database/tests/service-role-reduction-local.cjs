'use strict';
// Sintético e isolado: PostgreSQL local (127.0.0.1:55432), banco novo por execução; sem dotenv nem serviço remoto.
// Prova P6 localmente: (1) linha de base efetiva do service_role antes da 050, (2) 050 zera o inventário efetivo
// em public/sgtca, (3) as RPCs da 049 negam/permitem corretamente e devolvem DTO exato, (4) reversão exata.
// Não prova Storage/Auth reais, Studio, nem ACLs padrão FOR ROLE supabase_admin da plataforma hospedada.
// Uso: node database/tests/service-role-reduction-local.cjs [--write-rollback]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {ROLE_SETUP, IDENTITY_SQL} = require('./pg-client-helper.cjs');
const root = path.resolve(__dirname, '../..');
const database = 'sgtca_test_' + randomBytes(8).toString('hex');
const {raw, launch} = createLocalTestClient({database, timeoutMs: 60000});
const report = {database, scope: 'synthetic-local-postgresql-service-role-reduction', checks: [], migrations: [], warnings: [], limitations: [
 'Projetos, versões e revisões das fixtures são fabricados como superusuário com session_replication_role=replica (os gatilhos de inscrição impedem criação direta); as RPCs sob teste leem o resultado real.',
 'Fixtures sintéticas; sem Auth/Storage reais, Studio, nem deploy. A chave secreta continua poderosa no Auth Admin API e no Storage.',
 'ACLs padrão FOR ROLE de papéis de que o aplicador não é membro (p.ex. supabase_admin) não são alteradas pela 050; aqui só se prova que permanecem e não derrubam a migração.',
 'A linha de base é a do banco local sintético; a de homologação/produção Supabase deve ser capturada antes de aplicar a 050 (consulta registrada neste harness).',
 'Funções criadas pelo aplicador sem REVOKE explícito herdam EXECUTE de PUBLIC (padrão do PostgreSQL), inclusive para service_role; o padrão do projeto (REVOKE ALL ... FROM PUBLIC) é exigido.'
]};
const lit = v => v == null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'";
const sleep = ms => new Promise(r => setTimeout(r, ms));
function query(sql, db) {const r = raw(sql, db); assert.equal(r.code, 0, r.err); return r.out;}
function denied(sql, marker) {const r = raw(sql); assert.notEqual(r.code, 0, 'esperava falha: ' + sql.slice(0, 160)); assert.match(r.err, marker, r.err);}
const rt = (id, sql) => `BEGIN;SET LOCAL ROLE sgtca_api;${id == null ? '' : `SELECT set_config('sgtca.actor_id',${lit(id)},true);`}SELECT set_config('sgtca.request_id',${lit(randomUUID())},true),set_config('TimeZone','UTC',true);${sql};COMMIT;`;
const lastLine = out => out.split(/\r?\n/).at(-1);
const value = (id, sql) => lastLine(query(rt(id, sql)));
const json = (id, sql) => JSON.parse(value(id, sql));
const deniedAs = (id, sql, marker) => denied(rt(id, sql), marker);
async function check(name, fn) {await fn(); report.checks.push(name); console.log('PASS ' + name);}
const MIGRATION_050 = '202611020050_service_role_revoke.sql';
const WRITE_ROLLBACK = process.argv.includes('--write-rollback');
const PRIVS_BASE = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
// PostgreSQL 17 acrescentou MAINTAIN ao ALL de tabelas; a lista efetiva depende da versao do servidor.
let PRIVS = PRIVS_BASE;

// Inventário efetivo do service_role (consulta registrada para reuso em homologação/produção).
const INVENTORY_SQL = String.raw`SELECT jsonb_build_object(
 'relations', COALESCE((SELECT jsonb_agg(jsonb_build_object('schema', n.nspname, 'name', c.relname, 'kind', c.relkind::text,
    'privileges', (SELECT jsonb_agg(a.privilege_type ORDER BY a.privilege_type) FROM pg_catalog.aclexplode(COALESCE(c.relacl,
       pg_catalog.acldefault((CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))) a WHERE a.grantee = 'service_role'::regrole)
   ) ORDER BY n.nspname, c.relname)
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'sgtca') AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    AND EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(c.relacl,
       pg_catalog.acldefault((CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))) a WHERE a.grantee = 'service_role'::regrole)), '[]'::jsonb),
 'columns', COALESCE((SELECT jsonb_agg(jsonb_build_object('schema', n.nspname, 'relation', c.relname, 'column', t.attname,
    'privileges', (SELECT jsonb_agg(a.privilege_type ORDER BY a.privilege_type) FROM pg_catalog.aclexplode(t.attacl) a WHERE a.grantee = 'service_role'::regrole))
    ORDER BY n.nspname, c.relname, t.attname)
  FROM pg_catalog.pg_attribute t JOIN pg_catalog.pg_class c ON c.oid = t.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'sgtca') AND t.attnum > 0 AND NOT t.attisdropped AND t.attacl IS NOT NULL
    AND EXISTS (SELECT 1 FROM pg_catalog.aclexplode(t.attacl) a WHERE a.grantee = 'service_role'::regrole)), '[]'::jsonb),
 'functions', COALESCE((SELECT jsonb_agg(jsonb_build_object('schema', n.nspname, 'signature', n.nspname || '.' || quote_ident(p.proname) || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')',
    'explicit', EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a WHERE a.grantee = 'service_role'::regrole),
    'effective', pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')) ORDER BY n.nspname, n.nspname || '.' || quote_ident(p.proname) || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')')
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'sgtca')
    -- Membros de extensões (pg_depend 'e') ficam fora da 050 e do inventário (coerente com o REVOKE e a asserção da 050).
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
    AND (EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a WHERE a.grantee = 'service_role'::regrole)
      OR pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE'))), '[]'::jsonb),
 'public_execute', COALESCE((SELECT jsonb_agg(n.nspname || '.' || quote_ident(p.proname) || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')' ORDER BY n.nspname || '.' || quote_ident(p.proname) || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')')
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE p.pronamespace = 'public'::regnamespace
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
    AND EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')), '[]'::jsonb),
 'schemas', COALESCE((SELECT jsonb_agg(jsonb_build_object('schema', n.nspname, 'privileges',
    (SELECT jsonb_agg(a.privilege_type ORDER BY a.privilege_type) FROM pg_catalog.aclexplode(n.nspacl) a WHERE a.grantee = 'service_role'::regrole)) ORDER BY n.nspname)
  FROM pg_catalog.pg_namespace n WHERE n.nspname IN ('public', 'sgtca')
    AND EXISTS (SELECT 1 FROM pg_catalog.aclexplode(n.nspacl) a WHERE a.grantee = 'service_role'::regrole)), '[]'::jsonb),
 'default_acls', COALESCE((SELECT jsonb_agg(jsonb_build_object('role', pg_catalog.pg_get_userbyid(d.defaclrole),
    'schema', COALESCE(NULLIF(d.defaclnamespace, 0)::regnamespace::text, 'global'), 'type', d.defaclobjtype::text,
    'privileges', (SELECT jsonb_agg(a.privilege_type ORDER BY a.privilege_type) FROM pg_catalog.aclexplode(d.defaclacl) a WHERE a.grantee = 'service_role'::regrole))
    ORDER BY pg_catalog.pg_get_userbyid(d.defaclrole), d.defaclnamespace, d.defaclobjtype)
  FROM pg_catalog.pg_default_acl d
  WHERE EXISTS (SELECT 1 FROM pg_catalog.aclexplode(d.defaclacl) a WHERE a.grantee = 'service_role'::regrole)), '[]'::jsonb),
 'role', (SELECT jsonb_build_object('bypassrls', r.rolbypassrls, 'super', r.rolsuper, 'login', r.rolcanlogin) FROM pg_catalog.pg_roles r WHERE r.rolname = 'service_role')
)::text`;
const inventory = () => JSON.parse(lastLine(query(INVENTORY_SQL)));
const publicSchemaUsage = () => query("SELECT has_schema_privilege('service_role','public','USAGE'), has_schema_privilege('service_role','public','CREATE'), has_schema_privilege('service_role','sgtca','USAGE')");

function buildRollback(baseline, revokedPublic, applier, remaining) {
 const out = ['-- Reversão da 050 (NÃO aplicada automaticamente). Gerada de .local-test-output/service-role-baseline.json,',
  '-- a linha de base efetiva capturada ANTES da 050 no banco local sintético. Em homologação/produção capture a linha de base',
  '-- real (INVENTORY_SQL em database/tests/service-role-reduction-local.cjs) antes da 050 e regenere/confira este arquivo.',
  '-- A linha de base local emula default privileges de plataforma para funções e sequências (o fixture só cobre tabelas). Funções de membros de extensões (ex.: uuid-ossp) ficam fora da 050 e deste inventário.',
  '-- ATENCAO (ordem com a 051): este arquivo concede SELECT de TABELA em public.versoes_projeto a service_role. Aplicado DEPOIS da 051, esse SELECT cobriria também as colunas novas',
  '-- (chave_pdf, sha256_pdf, tamanho_pdf, paginas_pdf, id_conversao_aprovada). Reverta a 051 primeiro, ou troque o GRANT de tabela por grants de coluna que as excluam. A 051 recusa aplicar com esse SELECT presente.',
  `-- Substitua o papel aplicador "${applier}" pelo papel que aplicou as migrações no ambiente de destino. Execute em uma transação.`,
  '-- RISCOS NO SUPABASE HOSPEDADO: (1) esta reversão só concede o que o aplicador pode conceder; concessões originais com grantor supabase_admin',
  '-- (que a 050 não consegue revogar e que por isso a abortariam) não são recriadas por ela; (2) CREATE em public para service_role pode ter vindo',
  '-- da plataforma e não é restaurado aqui; (3) funções de membros de extensões em public (pg_depend deptype e) não são tocadas pela 050 nem por esta reversão; (4) a reversão não',
  '-- recria associações de papel (service_role nunca é membro dos papéis sgtca_*; a 050 aborta se for); (5) capture a linha de base real antes.'];
 for (const r of baseline.relations) out.push(`GRANT ${r.privileges.join(', ')} ON ${r.kind === 'S' ? 'SEQUENCE' : 'TABLE'} ${r.schema}.${r.name} TO service_role;`);
 for (const c of baseline.columns) out.push(`GRANT ${c.privileges.map(p => p + ' (' + c.column + ')').join(', ')} ON TABLE ${c.schema}.${c.relation} TO service_role;`);
 for (const f of baseline.functions.filter(f => f.explicit)) out.push(`GRANT EXECUTE ON FUNCTION ${f.signature} TO service_role;`);
 for (const f of revokedPublic) out.push(`GRANT EXECUTE ON FUNCTION ${f} TO PUBLIC;`);
 for (const s of baseline.schemas) {
  const extra = s.privileges.filter(p => !(s.schema === 'public' && p === 'USAGE'));
  if (extra.length) out.push(`GRANT ${extra.join(', ')} ON SCHEMA ${s.schema} TO service_role;`);
 }
 const kind = {r: 'TABLES', S: 'SEQUENCES', f: 'FUNCTIONS', T: 'TYPES', n: 'SCHEMAS'};
 for (const d of baseline.default_acls.filter(d => !remaining.some(r => r.role === d.role && r.schema === d.schema && r.type === d.type))) {
  out.push(`ALTER DEFAULT PRIVILEGES FOR ROLE ${d.role === applier ? '"' + applier + '"' : d.role}${d.schema === 'global' ? '' : ' IN SCHEMA ' + d.schema} GRANT ${d.privileges.join(', ')} ON ${kind[d.type]} TO service_role;`);
 }
 return out.join('\n') + '\n';
}

const ids = {};
const people = {};
const ENUM_FUNCTION = 'funcao_teste_invalida';
async function main() {
 assert.match(query(IDENTITY_SQL, 'postgres'), /^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
 report.version = query('SHOW server_version;', 'postgres');
 PRIVS = parseInt(report.version, 10) >= 17 ? [...PRIVS_BASE, 'MAINTAIN'] : PRIVS_BASE;
 query(ROLE_SETUP, 'postgres'); query('CREATE DATABASE ' + database + ';', 'postgres');
 query(fs.readFileSync(path.join(__dirname, 'local-platform.sql'), 'utf8'));
 // Emula default privileges de plataforma para funções e sequências (o fixture só cobre tabelas), antes de qualquer objeto.
 query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;');
 // ACL padrão de um papel do qual o aplicador NÃO é membro (como supabase_admin hospedado): deve permanecer e não derrubar a 050.
 query("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sgtca_foreign_definer') THEN CREATE ROLE sgtca_foreign_definer NOLOGIN; END IF; END $$;");
 query('ALTER DEFAULT PRIVILEGES FOR ROLE sgtca_foreign_definer IN SCHEMA public GRANT SELECT ON TABLES TO service_role;');
 query("SET sgtca.allow_destructive_bootstrap='yes';\n" + fs.readFileSync(path.join(root, 'sgtca_infraestrutura.sql'), 'utf8'));
 query(fs.readFileSync(path.join(root, 'rpc_inscrever_aluno.sql'), 'utf8'));
 const all = fs.readdirSync(path.join(root, 'database/migrations')).filter(f => /^\d{12}_.*\.sql$/.test(f)).sort();
 assert.ok(all.includes('202611020049_service_role_replacement_rpcs.sql') && all.includes(MIGRATION_050));
 // Migrações posteriores à 050 (ex.: 051) são aplicadas depois dela, ao final, e não podem conceder nada ao service_role.
 const postMigrations = all.filter(f => f > MIGRATION_050);
 for (const file of all.filter(f => f < MIGRATION_050)) {
  report.stage = file;
  const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
  query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
 }
 delete report.stage;
 const applier = query('SELECT current_user');

 // ---------------------------------------------------------------- 1. linha de base efetiva (antes da 050)
 const baseline = inventory();
 const publicExecuteBefore = baseline.public_execute;
 await check('linha de base: service_role tem privilégios efetivos legados em public, nenhum em sgtca, e BYPASSRLS', () => {
  assert.ok(baseline.relations.length >= 10, 'tabelas legadas com privilégios');
  assert.ok(baseline.relations.every(r => r.schema === 'public'));
  for (const table of ['eventos_auditoria', 'mensagens_projeto', 'leituras_canal', 'notificacoes']) {
   const row = baseline.relations.find(r => r.name === table);
   assert.deepEqual(row.privileges, [...PRIVS].sort(), table + ' com ALL residual');
  }
  assert.deepEqual(baseline.relations.find(r => r.name === 'versoes_projeto').privileges, PRIVS.includes('MAINTAIN') ? ['MAINTAIN', 'REFERENCES', 'SELECT', 'TRIGGER'] : ['REFERENCES', 'SELECT', 'TRIGGER']);
  const legacy = ['fn_get_minha_funcao', 'fn_inscrever_aluno', 'inscrever_aluno_atomico', 'alterar_tema_projeto', 'enviar_mensagem_projeto', 'marcar_leitura_canal', 'marcar_notificacao_lida'];
  for (const fn of legacy) assert.ok(baseline.functions.some(f => f.explicit && f.signature.startsWith('public.' + fn + '(')), fn);
  for (const trigger of ['fn_set_atualizado_em', 'fn_notificar_nova_versao']) {
   assert.ok(baseline.public_execute.some(f => f.startsWith('public.' + trigger + '(')), trigger + ' com EXECUTE de PUBLIC');
   assert.ok(baseline.functions.some(f => f.effective && f.signature.startsWith('public.' + trigger + '(')), trigger + ' executável pelo service_role');
  }
  assert.ok(baseline.functions.every(f => f.schema === 'public'), 'sgtca não tem EXECUTE do service_role');
  assert.ok(baseline.default_acls.some(d => d.role === applier && d.schema === 'public' && d.type === 'r'));
  assert.ok(baseline.default_acls.some(d => d.role === applier && d.schema === 'public' && d.type === 'f'));
  assert.ok(baseline.default_acls.some(d => d.role === 'sgtca_foreign_definer'));
  assert.equal(baseline.role.bypassrls, true);
  fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
  fs.writeFileSync(path.join(root, '.local-test-output', 'service-role-baseline.json'), JSON.stringify({capturedBefore: MIGRATION_050, database, applier, baseline}, null, 2));
 });
 // Tabela descartável com o gatilho legado de public, disparada por papel comum (não superusuário) antes e depois da 050.
 query(`CREATE TABLE public.zz_p6_trg(id int PRIMARY KEY, valor text, atualizado_em timestamptz NOT NULL DEFAULT '2000-01-01');
  CREATE TRIGGER trg_zz_p6 BEFORE UPDATE ON public.zz_p6_trg FOR EACH ROW EXECUTE FUNCTION public.fn_set_atualizado_em();
  INSERT INTO public.zz_p6_trg(id,valor) VALUES(1,'a'); GRANT SELECT, UPDATE ON public.zz_p6_trg TO sgtca_owner`);
 const fireTrigger = n => lastLine(query(`BEGIN;SET LOCAL ROLE sgtca_owner;UPDATE public.zz_p6_trg SET valor=${lit('v' + n)} WHERE id=1;COMMIT;SELECT atualizado_em > '2000-01-02' FROM public.zz_p6_trg WHERE id=1`));
 await check('baseline de gatilho: papel comum dispara fn_set_atualizado_em antes da 050', () => {
  assert.equal(fireTrigger(1), 't');
  query("UPDATE public.zz_p6_trg SET atualizado_em='2000-01-01'");
 });
 const snapshotOther = () => query(`SELECT coalesce(string_agg(n.nspname||'.'||c.relname||'='||coalesce(c.relacl::text,'-'),';' ORDER BY n.nspname,c.relname),'')||'#'||
  coalesce((SELECT string_agg(p.oid::regprocedure::text||'='||coalesce(p.proacl::text,'-'),';' ORDER BY p.oid::regprocedure::text) FROM pg_proc p WHERE p.pronamespace IN ('auth'::regnamespace,'storage'::regnamespace)),'')||'#'||
  coalesce((SELECT string_agg(nspname||'='||coalesce(nspacl::text,'-'),';' ORDER BY nspname) FROM pg_namespace WHERE nspname NOT IN ('public','sgtca')),'')
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('public','sgtca')`);
 const otherBefore = snapshotOther();
 const extFunctionAcls = () => query(`SELECT coalesce(string_agg(p.oid::regprocedure::text||'='||coalesce(p.proacl::text,'-'),';' ORDER BY p.oid::regprocedure::text),'') FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace,'sgtca'::regnamespace) AND EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e')`);
 const extFunctionAclsBefore = extFunctionAcls();
 assert.ok(otherBefore.length > 20);

 // ---------------------------------------------------------------- 2. aplica a 050
 const source050 = fs.readFileSync(path.join(root, 'database/migrations', MIGRATION_050), 'utf8');
 query(source050); report.migrations.push({file: MIGRATION_050, sha256: createHash('sha256').update(source050).digest('hex')});
 const after = inventory();
 const publicExecuteAfter = after.public_execute;
 const revokedPublic = publicExecuteBefore.filter(f => !publicExecuteAfter.includes(f));
 const rollback = buildRollback(baseline, revokedPublic, applier, after.default_acls);

 await check('050: inventário efetivo vazio (exceto USAGE do esquema public) e alterações restritas a public/sgtca', () => {
  assert.deepEqual(after.relations, []); assert.deepEqual(after.columns, []); assert.deepEqual(after.functions, []);
  assert.deepEqual(after.schemas, [{schema: 'public', privileges: ['USAGE']}]);
  assert.equal(publicSchemaUsage(), 't|f|f');
  assert.deepEqual(after.default_acls.map(d => d.role), ['sgtca_foreign_definer']);
  assert.ok(revokedPublic.length >= 2 && revokedPublic.some(f => f.startsWith('public.fn_set_atualizado_em(')), 'PUBLIC revogado em funções de gatilho');
  assert.equal(after.role.bypassrls, true, 'atributo BYPASSRLS da plataforma não é alterado');
  assert.equal(query("SELECT has_schema_privilege('service_role','auth','USAGE')"), 't', 'auth não foi tocado');
  assert.equal(snapshotOther(), otherBefore, 'ACLs de auth/storage/extensions/pg_* e esquemas fora de public/sgtca intactas');
  assert.ok(extFunctionAclsBefore.includes('uuid_generate_v4'), 'o fixture tem funções de extensão em public');
  assert.equal(extFunctionAcls(), extFunctionAclsBefore, 'ACLs de funções de membros de extensões em public não são tocadas pela 050');
  // Privilégios efetivos de esquema e acesso a donos (SET/USAGE) — as mesmas verificações da asserção final da 050.
  assert.equal(query("SELECT has_schema_privilege('service_role','public','CREATE')"), 'f');
  assert.equal(query("SELECT has_schema_privilege('service_role','sgtca','USAGE')"), 'f');
  assert.equal(query(`SELECT count(*) FROM pg_roles o, (VALUES ('SET'),('USAGE')) k(m) WHERE o.rolname<>'service_role' AND pg_has_role('service_role',o.oid,k.m)
    AND (EXISTS (SELECT 1 FROM pg_class c WHERE c.relowner=o.oid AND c.relnamespace IN ('public'::regnamespace,'sgtca'::regnamespace))
      OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.proowner=o.oid AND p.pronamespace IN ('public'::regnamespace,'sgtca'::regnamespace)))`), '0', 'service_role não assume nem herda donos de relação/função');
 });
 await check('050: ACL padrão de papel alheio permanece (limite documentado) e a 050 não falha', () => {
  report.warnings.push('ACL padrão FOR ROLE sgtca_foreign_definer com service_role permanece após a 050 (aplicador não é membro).');
  assert.equal(after.default_acls.length, 1);
 });
 await check('050: todas as tabelas, colunas e sequências de public/sgtca negam service_role (efetivo e por comando)', () => {
  assert.equal(query(`SELECT count(*) FROM pg_class c WHERE relnamespace IN ('public'::regnamespace,'sgtca'::regnamespace) AND relkind IN ('r','p','v','m','f')
    AND (has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))`), '0');
  const tables = query("SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY 1").split(/\r?\n/);
  assert.ok(tables.length >= 12);
  const sgtcaTables = Number(query("SELECT count(*) FROM pg_class WHERE relnamespace='sgtca'::regnamespace AND relkind='r'"));
  assert.ok(sgtcaTables > 30);
  // Todas as tabelas de public e sgtca, todos os comandos, em uma única sessão como service_role.
  const r = query(`SET ROLE service_role;
   DO $$ DECLARE t record; op text; col text; bad text[] := '{}'; n int := 0;
   BEGIN
    FOR t IN SELECT n.nspname, c.relname, c.oid AS reloid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname IN ('public','sgtca') AND c.relkind='r' LOOP
     SELECT a.attname INTO col FROM pg_attribute a WHERE a.attrelid = t.reloid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum LIMIT 1;
     FOREACH op IN ARRAY ARRAY[format('SELECT 1 FROM %1$I.%2$I LIMIT 1', t.nspname, t.relname),
        format('INSERT INTO %1$I.%2$I DEFAULT VALUES', t.nspname, t.relname),
        format('UPDATE %1$I.%2$I SET %3$I = %3$I WHERE false', t.nspname, t.relname, col),
        format('DELETE FROM %1$I.%2$I WHERE false', t.nspname, t.relname),
        format('TRUNCATE %1$I.%2$I', t.nspname, t.relname)] LOOP
      BEGIN
       EXECUTE op; bad := bad || (t.relname || ':' || left(op, 12));
      EXCEPTION WHEN insufficient_privilege THEN n := n + 1;
                WHEN OTHERS THEN bad := bad || (t.relname || ':' || left(op, 12) || ':' || SQLSTATE);
      END;
     END LOOP;
    END LOOP;
    IF cardinality(bad) > 0 THEN RAISE EXCEPTION 'SERVICE_ROLE_ACESSOU_TABELA' USING DETAIL = array_to_string(bad, ','); END IF;
    PERFORM set_config('sgtca.negados', n::text, false);
   END $$;
   SELECT current_setting('sgtca.negados')`);
  assert.ok(Number(lastLine(r)) >= (tables.length + sgtcaTables) * 5, 'comandos negados: ' + r);
  report.deniedTableCommands = Number(lastLine(r));
  for (const table of ['usuarios', 'notificacoes', 'eventos_auditoria', 'mensagens_projeto', 'leituras_canal', 'versoes_projeto', 'revisoes_versao', 'operacoes_revisao_versao', 'projetos_tca', 'vagas_orientacao']) {
   denied(`SET ROLE service_role; SELECT * FROM public.${table}`, /permission denied/);
   denied(`SET ROLE service_role; DELETE FROM public.${table} WHERE false`, /permission denied/);
  }
  assert.equal(query("SELECT count(*) FROM pg_class WHERE relnamespace IN ('public'::regnamespace,'sgtca'::regnamespace) AND relkind='S'"), '0', 'não há sequências hoje; teste descartável cobre o caso');
 });
 await check('050: nenhuma função de public/sgtca é executável pelo service_role (efetivo e chamada real)', () => {
  assert.equal(query(`SELECT count(*) FROM pg_proc p WHERE pronamespace IN ('public'::regnamespace,'sgtca'::regnamespace)
    AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e') AND has_function_privilege('service_role',p.oid,'EXECUTE')`), '0');
  const r = query(`SET ROLE service_role;
   DO $$ DECLARE f record; bad text[] := '{}'; n int := 0; call text;
   BEGIN
    FOR f IN SELECT n.nspname, p.proname, p.oid, p.proargtypes::oid[] AS args FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
             WHERE n.nspname IN ('public','sgtca') AND p.prokind='f' AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e') LOOP
     call := format('SELECT %I.%I(%s)', f.nspname, f.proname,
        (SELECT coalesce(string_agg('NULL::' || format_type(a, NULL), ',' ORDER BY o), '') FROM unnest(f.args) WITH ORDINALITY u(a,o)));
     BEGIN EXECUTE call; bad := bad || (f.nspname || '.' || f.proname);
     EXCEPTION WHEN insufficient_privilege THEN n := n + 1; WHEN OTHERS THEN bad := bad || (f.nspname || '.' || f.proname || ':' || SQLSTATE);
     END;
    END LOOP;
    IF cardinality(bad) > 0 THEN RAISE EXCEPTION 'SERVICE_ROLE_EXECUTOU_FUNCAO' USING DETAIL = array_to_string(bad, ','); END IF;
    PERFORM set_config('sgtca.negadas', n::text, false);
   END $$;
   SELECT current_setting('sgtca.negadas')`);
  assert.ok(Number(lastLine(r)) >= 130, 'funções negadas: ' + r);
  report.deniedFunctionCalls = Number(lastLine(r));
  for (const fn of ['fn_get_minha_funcao()', 'fn_inscrever_aluno(NULL::uuid,NULL::text)', 'inscrever_aluno_atomico(NULL::uuid,NULL::uuid,NULL::text)', 'alterar_tema_projeto(NULL::uuid,NULL::text)',
   'marcar_leitura_canal(NULL::uuid,NULL::uuid,NULL::timestamptz)', 'marcar_notificacao_lida(NULL::uuid,NULL::uuid,NULL::timestamptz)', 'fn_set_atualizado_em()', 'fn_notificar_nova_versao()']) {
   denied(`SET ROLE service_role; SELECT public.${fn}`, /permission denied/);
  }
  for (const fn of ['consultar_perfil_sessao()', 'resolver_projeto_orientado(NULL::uuid)', 'listar_versoes_projeto_contextual(NULL::uuid,NULL::uuid)',
   'listar_notificacoes(1,false,NULL::timestamptz,NULL::uuid)', 'marcar_notificacao_lida_ator(NULL::uuid)', 'exigir_ator()']) {
   denied(`SET ROLE service_role; SELECT * FROM sgtca.${fn}`, /permission denied/);
  }
 });
 await check('050: objetos descartáveis do aplicador não nascem com privilégios do service_role', () => {
  query(`CREATE TABLE public.zz_p6_disp(id int PRIMARY KEY, segredo text); CREATE SEQUENCE public.zz_p6_seq;
   CREATE FUNCTION public.zz_p6_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'; REVOKE ALL ON FUNCTION public.zz_p6_fn() FROM PUBLIC;
   CREATE FUNCTION public.zz_p6_fn_publica() RETURNS int LANGUAGE sql AS 'SELECT 2';
   CREATE VIEW public.zz_p6_view AS SELECT id FROM public.zz_p6_disp;
   CREATE TABLE sgtca.zz_p6_disp_sgtca(id int)`);
  try {
   for (const priv of PRIVS) assert.equal(query(`SELECT has_table_privilege('service_role','public.zz_p6_disp','${priv}')`), 'f', priv);
   assert.equal(query("SELECT has_any_column_privilege('service_role','public.zz_p6_disp','SELECT,INSERT,UPDATE,REFERENCES')"), 'f');
   assert.equal(query("SELECT has_table_privilege('service_role','public.zz_p6_view','SELECT')"), 'f');
   assert.equal(query("SELECT has_table_privilege('service_role','sgtca.zz_p6_disp_sgtca','SELECT')"), 'f');
   for (const priv of ['USAGE', 'SELECT', 'UPDATE']) assert.equal(query(`SELECT has_sequence_privilege('service_role','public.zz_p6_seq','${priv}')`), 'f', priv);
   assert.equal(query("SELECT has_function_privilege('service_role','public.zz_p6_fn()','EXECUTE')"), 'f');
   assert.equal(query("SELECT count(*) FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.proname='zz_p6_fn_publica' AND a.grantee='service_role'::regrole"), '0', 'sem entrada explícita do service_role');
   report.disposableFunctionWithoutRevokeEffective = query("SELECT has_function_privilege('service_role','public.zz_p6_fn_publica()','EXECUTE')") === 't';
   denied('SET ROLE service_role; SELECT * FROM public.zz_p6_disp', /permission denied/);
   denied('SET ROLE service_role; SELECT nextval(\'public.zz_p6_seq\')', /permission denied/);
   denied('SET ROLE service_role; SELECT public.zz_p6_fn()', /permission denied/);
   assert.equal(query("SELECT count(*) FROM pg_default_acl WHERE defaclacl::text LIKE '%service_role%' AND pg_get_userbyid(defaclrole)<>'sgtca_foreign_definer'"), '0');
   assert.deepEqual(inventory().relations, []);
  } finally {
   query('DROP VIEW public.zz_p6_view; DROP TABLE public.zz_p6_disp; DROP SEQUENCE public.zz_p6_seq; DROP FUNCTION public.zz_p6_fn(); DROP FUNCTION public.zz_p6_fn_publica(); DROP TABLE sgtca.zz_p6_disp_sgtca');
  }
 });
 await check('050: gatilhos continuam disparando para papéis comuns sem EXECUTE da função de gatilho', () => {
  assert.equal(query("SELECT has_function_privilege('sgtca_owner','public.fn_set_atualizado_em()','EXECUTE')"), 'f');
  assert.equal(query("SELECT has_function_privilege('sgtca_api','public.fn_set_atualizado_em()','EXECUTE')"), 'f');
  assert.equal(fireTrigger(2), 't');
  assert.equal(query("SELECT valor FROM public.zz_p6_trg WHERE id=1"), 'v2');
  query('DROP TABLE public.zz_p6_trg');
 });
 await check('050: asserção final falha (RAISE) diante de qualquer privilégio remanescente', () => {
  const start = source050.indexOf('-- Asserção final');
  const block = source050.slice(start, source050.lastIndexOf('COMMIT;'));
  assert.ok(block.includes('SERVICE_ROLE_PRIVILEGIOS_REMANESCENTES'));
  query(`BEGIN; ${block} ROLLBACK;`); // limpo: passa
  const mutations = {
   tabela: 'GRANT SELECT ON public.usuarios TO service_role',
   coluna: 'GRANT UPDATE (nome) ON public.usuarios TO service_role',
   relacao_sgtca: 'GRANT SELECT ON sgtca.eventos_auditoria TO service_role',
   funcao_public: 'GRANT EXECUTE ON FUNCTION public.fn_get_minha_funcao() TO service_role',
   funcao_sgtca: 'GRANT EXECUTE ON FUNCTION sgtca.exigir_ator() TO service_role',
   funcao_public_via_PUBLIC: 'CREATE FUNCTION public.zz_p6_publica() RETURNS int LANGUAGE sql AS \'SELECT 1\'',
   esquema_public_create: 'GRANT CREATE ON SCHEMA public TO service_role',
   esquema_sgtca_usage: 'GRANT USAGE ON SCHEMA sgtca TO service_role',
   acl_padrao_aplicador: `ALTER DEFAULT PRIVILEGES FOR ROLE ${applier} IN SCHEMA public GRANT SELECT ON TABLES TO service_role`,
   dono: 'CREATE TABLE public.zz_p6_dono(id int); ALTER TABLE public.zz_p6_dono OWNER TO service_role',
   sequencia: 'CREATE SEQUENCE public.zz_p6_seq2; GRANT USAGE ON SEQUENCE public.zz_p6_seq2 TO service_role',
   membro_api_inherit_false: 'GRANT sgtca_api TO service_role WITH INHERIT FALSE',
   membro_owner_padrao: 'GRANT sgtca_owner TO service_role',
   membro_worker_set_false: 'GRANT sgtca_document_worker TO service_role WITH INHERIT TRUE, SET FALSE',
   membro_upload_inherit_set_false: 'GRANT sgtca_upload_maintenance TO service_role WITH INHERIT FALSE, SET FALSE',
   membro_api_so_set: 'GRANT sgtca_api TO service_role WITH INHERIT FALSE, SET TRUE',
   esquema_public_create_via_PUBLIC: 'GRANT CREATE ON SCHEMA public TO PUBLIC',
   esquema_sgtca_usage_via_PUBLIC: 'GRANT USAGE ON SCHEMA sgtca TO PUBLIC',
   dono_acessivel_set: 'CREATE ROLE zz_p6_dono_role; CREATE TABLE public.zz_p6_dono2(id int); ALTER TABLE public.zz_p6_dono2 OWNER TO zz_p6_dono_role; GRANT zz_p6_dono_role TO service_role WITH INHERIT FALSE, SET TRUE',
   dono_acessivel_usage: 'CREATE ROLE zz_p6_dono_role; CREATE FUNCTION public.zz_p6_f2() RETURNS int LANGUAGE sql AS \'SELECT 1\'; ALTER FUNCTION public.zz_p6_f2() OWNER TO zz_p6_dono_role; REVOKE ALL ON FUNCTION public.zz_p6_f2() FROM PUBLIC; GRANT zz_p6_dono_role TO service_role WITH INHERIT TRUE, SET FALSE',
  };
  // O cliente local só exibe marcadores; a variante abaixo (mesma consulta) põe o primeiro item de associação violado na mensagem.
  const detailed = block.replace("RAISE EXCEPTION 'SERVICE_ROLE_PRIVILEGIOS_REMANESCENTES' USING DETAIL = array_to_string(v_viol, ', ')",
   "RAISE EXCEPTION '%', 'X_' || left(upper(regexp_replace((SELECT x FROM unnest(v_viol) x WHERE x LIKE 'membro_catalogo:%' LIMIT 1), '[^a-zA-Z0-9]+', '_', 'g')), 90)");
  assert.notEqual(detailed, block);
  const expected = {membro_api_inherit_false: /X_MEMBRO_CATALOGO_SGTCA_API_INHERIT_FALSE/, membro_owner_padrao: /X_MEMBRO_CATALOGO_SGTCA_OWNER/,
   membro_worker_set_false: /X_MEMBRO_CATALOGO_SGTCA_DOCUMENT_WORKER_INHERIT_TRUE_SET_FALSE/, membro_upload_inherit_set_false: /X_MEMBRO_CATALOGO_SGTCA_UPLOAD_MAINTENANCE_INHERIT_FALSE_SET_FALSE/,
   membro_api_so_set: /X_MEMBRO_CATALOGO_SGTCA_API_INHERIT_FALSE_SET_TRUE/};
  for (const [name, mutation] of Object.entries(mutations)) {
   denied(`BEGIN; ${mutation}; ${block} ROLLBACK;`, /SERVICE_ROLE_PRIVILEGIOS_REMANESCENTES/);
   if (expected[name]) denied(`BEGIN; ${mutation}; ${detailed} ROLLBACK;`, expected[name]);
  }
  // Membros de extensões ficam fora da asserção (e do REVOKE): uma concessão explícita em função de extensão não a dispara.
  query(`BEGIN; GRANT EXECUTE ON FUNCTION public.uuid_generate_v4() TO service_role; ${block} ROLLBACK;`);
  assert.equal(query("SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='service_role'"), '0', 'mutações de associação foram desfeitas');
  assert.deepEqual(inventory().relations, []);
  assert.equal(query("SELECT count(*) FROM pg_proc WHERE proname IN ('zz_p6_publica')"), '0', 'mutações foram desfeitas');
 });

 // ---------------------------------------------------------------- 3. RPCs da 049
 const person = (role, grant, ativo = true) => {
  const id = randomUUID();
  query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},${lit('Pessoa P6 ' + role)},${lit(id + '@example.test')},${lit(role)},true);` +
   (grant ? `INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(grant)},'Concessão sintética P6');` : '') +
   (ativo ? '' : `UPDATE public.usuarios SET ativo=false WHERE id=${lit(id)};`));
  return id;
 };
 const project = (student, teacher, status = 'em_producao') => {
  const id = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(id)},${lit(student)},${lit(teacher)},'Tema sintético P6',${lit(status)})`);
  return id;
 };
 const version = (proj, student, n, extra = {}) => {
  const id = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,inspecao_estado,enviado_por)
   VALUES(${lit(id)},${lit(proj)},${n},${lit(extra.name || `tca${n}.pdf`)},'application/pdf',${32 + n},${lit(createHash('sha256').update(id).digest('hex'))},${lit(`${proj}/${id}/original.pdf`)},${lit(extra.estado || 'pronto')},${lit(extra.inspecao || 'aprovado')},${lit(student)})`);
  return id;
 };
 const draft = (v, teacher, text, n = 1) => { const id = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,numero_revisao,versao_controle) VALUES(${lit(id)},${lit(v)},${lit(teacher)},${lit(text)},false,${n},1)`); return id; };
 const published = (v, teacher, text, n = 1, previous = null) => { const id = randomUUID();
  query(`SET session_replication_role=replica;INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,numero_revisao,versao_controle,publicada_em,corrigida_em,justificativa_correcao,id_revisao_anterior)
   VALUES(${lit(id)},${lit(v)},${lit(teacher)},${lit(text)},true,${n},${n},clock_timestamp()+(${n} || ' seconds')::interval,clock_timestamp(),${n > 1 ? "'Correção sintética do parecer'" : 'NULL'},${lit(previous)})`); return id; };
 Object.assign(people, {
  s1: person('aluno', 'aluno'), s2: person('aluno', 'aluno'), s3: person('aluno', 'aluno'), sBig: person('aluno', 'aluno'), sEmpty: person('aluno', 'aluno'), sNoGrant: person('aluno', null), sInactive: person('aluno', 'aluno', false),
  p1: person('professor', 'professor_orientador'), p2: person('professor', 'professor_orientador'), pNoGrant: person('professor', null), admin: person('admin', null), ava: person('avaliador', null),
 });
 const p = people;
 ids.proj1 = project(p.s1, p.p1); ids.proj2 = project(p.s2, p.p2); ids.projNoGrantT = project(p.s3, p.pNoGrant); ids.projNoGrantS = project(p.sNoGrant, p.p1);
 ids.v1 = version(ids.proj1, p.s1, 1); ids.v2 = version(ids.proj1, p.s1, 2); ids.v3 = version(ids.proj1, p.s1, 3, {estado: 'quarentena', inspecao: 'pendente'}); ids.vForeign = version(ids.proj2, p.s2, 1);
 ids.v1draft = draft(ids.v1, p.p1, 'Rascunho privado do orientador P6');
 ids.v2rev1 = published(ids.v2, p.p1, 'Parecer publicado v2 revisão 1', 1);
 ids.v2rev2 = published(ids.v2, p.p1, 'Parecer publicado v2 revisão 2 corrigido', 2, ids.v2rev1);
 ids.v3peerDraft = draft(ids.v3, p.p2, 'Rascunho privado de OUTRO professor P6');
 ids.vForeignPub = published(ids.vForeign, p.p2, 'Parecer publicado do projeto alheio', 1);
 ids.v3noReview = ids.v3;
 // Projeto grande: limite de 200 versões.
 ids.big = project(p.sBig, p.p1);
 query(`SET session_replication_role=replica;INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,inspecao_estado,enviado_por)
  SELECT g.v,${lit(ids.big)},g.n,'grande.pdf','application/pdf',40,md5(g.v::text)||md5(g.n::text),${lit(ids.big)}||'/'||g.v::text||'/original.pdf','pronto','aprovado',${lit(p.sBig)}
  FROM (SELECT gen_random_uuid() v, n FROM generate_series(1,205) n) g`);
 const FN = ['consultar_perfil_sessao', 'resolver_projeto_orientado', 'listar_versoes_projeto_contextual', 'listar_notificacoes', 'marcar_notificacao_lida_ator'];
 const sql = {
  perfil: () => 'SELECT row_to_json(t) FROM sgtca.consultar_perfil_sessao() t',
  resolver: id => `SELECT row_to_json(t) FROM sgtca.resolver_projeto_orientado(${lit(id)}) t`,
  versoes: (id, v) => `SELECT sgtca.listar_versoes_projeto_contextual(${lit(id)}${v === undefined ? '' : ',' + lit(v)})`,
  notifs: (limit, unread, at, id) => `SELECT sgtca.listar_notificacoes(${limit ?? 'NULL'},${unread ?? 'NULL'},${at == null ? 'NULL::timestamptz' : lit(at) + '::timestamptz'},${id == null ? 'NULL::uuid' : lit(id) + '::uuid'})`,
  mark: id => `SELECT row_to_json(t) FROM sgtca.marcar_notificacao_lida_ator(${id == null ? 'NULL::uuid' : lit(id)}) t`,
 };

 await check('049: execução restrita a sgtca_api; demais papéis e service_role negados; dono e SECURITY DEFINER conferidos', () => {
  const calls = [sql.perfil(), sql.resolver(ids.proj1), sql.versoes(ids.proj1), sql.notifs(20, false), sql.mark(randomUUID())];
  for (const role of ['anon', 'authenticated', 'service_role', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
   for (const call of calls) denied(`SET ROLE ${role}; ${call}`, /permission denied/);
  for (const name of FN) {
   assert.equal(query(`SELECT bool_and(p.prosecdef AND pg_get_userbyid(p.proowner)='sgtca_owner' AND p.proconfig::text LIKE '%search_path=pg_catalog, pg_temp%'
     AND has_function_privilege('sgtca_api',p.oid,'EXECUTE') AND NOT has_function_privilege('service_role',p.oid,'EXECUTE')
     AND NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')
     AND NOT has_function_privilege('sgtca_document_worker',p.oid,'EXECUTE') AND NOT has_function_privilege('sgtca_upload_maintenance',p.oid,'EXECUTE')
     AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0)) FROM pg_proc p WHERE p.pronamespace='sgtca'::regnamespace AND p.proname=${lit(name)}`), 't', name);
  }
  denied('SET ROLE sgtca_api; SELECT * FROM public.notificacoes', /permission denied/);
  denied('SET ROLE sgtca_api; SELECT * FROM public.usuarios', /permission denied/);
 });
 await check('049: sem ator configurado, ator inexistente ou inativo nenhuma RPC devolve dado (perfil distingue a situação)', () => {
  for (const call of [sql.perfil(), sql.resolver(ids.proj1), sql.versoes(ids.proj1), sql.notifs(20, false), sql.mark(randomUUID())])
   denied(rt(null, call), /SGTCA_ATOR_AUSENTE/);
  denied(`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id','nao-e-uuid',true);${sql.perfil()};COMMIT`, /SGTCA_ATOR_INVALIDO/);
  const ghost = randomUUID();
  assert.deepEqual(json(ghost, sql.perfil()), {situacao: 'inexistente', id: null, nome: null, email: null, funcao: null});
  assert.deepEqual(json(p.sInactive, sql.perfil()), {situacao: 'inativo', id: null, nome: null, email: null, funcao: null});
  for (const id of [ghost, p.sInactive]) for (const call of [sql.resolver(ids.proj1), sql.versoes(ids.proj1), sql.notifs(20, false), sql.mark(randomUUID())])
   deniedAs(id, call, /SGTCA_ATOR_NAO_AUTORIZADO/);
 });
 await check('049: perfil devolve DTO exato somente para conta ativa; função inválida é distinguida sem vazar dados', () => {
  assert.deepEqual(json(p.s1, sql.perfil()), {situacao: 'ativo', id: p.s1, nome: 'Pessoa P6 aluno', email: p.s1 + '@example.test', funcao: 'aluno'});
  assert.deepEqual(json(p.p1, sql.perfil()), {situacao: 'ativo', id: p.p1, nome: 'Pessoa P6 professor', email: p.p1 + '@example.test', funcao: 'professor'});
  for (const [who, funcao] of [[p.admin, 'admin'], [p.ava, 'avaliador']]) assert.equal(json(who, sql.perfil()).funcao, funcao);
  assert.equal(query(rt(p.s1, "SELECT count(*) FROM sgtca.consultar_perfil_sessao()")).split(/\r?\n/).at(-1), '1');
  // Valor de enum fora da lista aceita: fabricado como a plataforma poderia deixar (função desconhecida).
  query(`ALTER TYPE public.funcao_usuario ADD VALUE IF NOT EXISTS '${ENUM_FUNCTION}'`);
  const odd = randomUUID();
  query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(odd)},'Função inválida P6',${lit(odd + '@example.test')},'${ENUM_FUNCTION}',true)`);
  assert.deepEqual(json(odd, sql.perfil()), {situacao: 'funcao_invalida', id: null, nome: null, email: null, funcao: null});
  deniedAs(odd, sql.resolver(ids.proj1), /SGTCA_ATOR_NAO_AUTORIZADO/);
  // A coluna email foi concedida SOMENTE ao dono (a política legada de usuarios para o dono já era ampla; o filtro por ator está na função).
  assert.equal(query("SELECT has_column_privilege('sgtca_owner','public.usuarios','email','SELECT')"), 't');
  for (const role of ['sgtca_api', 'service_role', 'anon', 'authenticated', 'sgtca_document_worker', 'sgtca_upload_maintenance'])
   assert.equal(query(`SELECT has_column_privilege('${role}','public.usuarios','email','SELECT')`), 'f', role);
  // Risco residual documentado (A04/LGPD): o dono lê email de todos; só funções de uma lista fechada do dono podem citar a coluna.
  // Qualquer função/gatilho de public ou sgtca (qualquer dono, SECURITY DEFINER ou não) cuja fonte cite a palavra email,
  // ou exponha linhas inteiras de usuarios (u.*, to_jsonb(u), row_to_json(u), SELECT * FROM usuarios), é um leitor potencial.
  const emailReaders = query(`SELECT coalesce(string_agg(n.nspname||'.'||p.proname,',' ORDER BY n.nspname,p.proname),'') FROM pg_proc p
   JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname IN ('public','sgtca') AND p.prokind IN ('f','p')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e')
     AND (p.prosrc ~* '\\memail\\M'
       OR p.prosrc ~* '(to_jsonb|row_to_json|to_json)\\s*\\(\\s*(u|usuarios)\\s*\\)'
       OR p.prosrc ~* '\\m(u|usuarios)\\.\\*'
       OR p.prosrc ~* 'select\\s+\\*\\s+from\\s+(public\\.)?usuarios\\M')`);
  assert.equal(emailReaders, 'sgtca.consultar_perfil_sessao', 'funções do dono que leem usuarios.email (nova leitura exige revisão): ' + emailReaders);
 });
 await check('049: resolver_projeto_orientado exige professor dono com permissão contextual; demais recebem 403/404 lógico', () => {
  assert.deepEqual(json(p.p1, sql.resolver(ids.proj1)), {id: ids.proj1, id_professor: p.p1, status: 'em_producao'});
  deniedAs(p.p2, sql.resolver(ids.proj1), /PROJETO_NAO_ENCONTRADO/);
  deniedAs(p.p1, sql.resolver(ids.proj2), /PROJETO_NAO_ENCONTRADO/);
  deniedAs(p.p1, sql.resolver(randomUUID()), /PROJETO_NAO_ENCONTRADO/);
  deniedAs(p.pNoGrant, sql.resolver(ids.projNoGrantT), /PROJETO_NAO_ENCONTRADO/);
  for (const who of [p.s1, p.admin, p.ava]) deniedAs(who, sql.resolver(ids.proj1), /PERFIL_NAO_AUTORIZADO/);
  deniedAs(p.p1, `SELECT row_to_json(t) FROM sgtca.resolver_projeto_orientado(NULL::uuid) t`, /PROJETO_NAO_ENCONTRADO/);
  // Revogar a concessão contextual no meio do ciclo nega imediatamente.
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()-interval '1 second' WHERE id_usuario=${lit(p.p2)} AND revogada_em IS NULL`);
  try {deniedAs(p.p2, sql.resolver(ids.proj2), /PROJETO_NAO_ENCONTRADO/);}
  finally {query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(p.p2)}`);}
  assert.equal(json(p.p2, sql.resolver(ids.proj2)).id, ids.proj2);
 });
 const VERSION_KEYS = ['id', 'id_projeto', 'numero_versao', 'nome_original', 'tipo_original', 'tamanho_original', 'estado', 'inspecao_estado', 'congelada_banca', 'criado_em', 'revisao', 'revisoes'].sort();
 const REVIEW_KEYS = 'id,id_versao,id_professor,numero_revisao,parecer,concluida,publicada_em,justificativa_correcao,id_revisao_anterior,versao_controle,criado_em,atualizado_em'.split(',').sort();
 const list = (who, proj, v) => json(who, sql.versoes(proj, v));
 await check('049: versões do aluno dono: DTO exato, ordem decrescente, só revisões concluídas, sem rascunhos e sem campos internos', () => {
  const versions = list(p.s1, ids.proj1);
  assert.deepEqual(versions.map(v => v.numero_versao), [3, 2, 1]);
  for (const v of versions) { assert.deepEqual(Object.keys(v).sort(), VERSION_KEYS); for (const r of v.revisoes) assert.deepEqual(Object.keys(r).sort(), REVIEW_KEYS); }
  const [vv3, vv2, vv1] = versions;
  assert.deepEqual([vv3.revisao, vv3.revisoes], [null, []]);
  assert.deepEqual(vv1.revisoes, []); assert.equal(vv1.revisao, null, 'rascunho privado não aparece ao aluno');
  assert.deepEqual(vv2.revisoes.map(r => r.numero_revisao), [1, 2]);
  assert.equal(vv2.revisao.id, ids.v2rev2); assert.deepEqual(vv2.revisao, vv2.revisoes.at(-1));
  assert.equal(vv2.revisao.id_revisao_anterior, ids.v2rev1); assert.equal(vv2.revisao.concluida, true);
  assert.equal(typeof vv2.tamanho_original, 'number'); assert.equal(typeof vv2.numero_versao, 'number'); assert.equal(vv2.congelada_banca, false);
  assert.match(vv2.criado_em, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?\+00:00$/);
  const text = JSON.stringify(versions);
  for (const secret of ['Rascunho privado', 'OUTRO professor', 'chave_original', 'sha256_original', 'enviado_por', 'previa_url', 'original.pdf', '@example.test']) assert.ok(!text.includes(secret), secret);
  assert.equal(vv3.estado, 'quarentena'); assert.equal(vv3.inspecao_estado, 'pendente');
 });
 await check('049: versões do professor orientador: concluídas e rascunhos próprios, nunca o rascunho de outro professor', () => {
  const versions = list(p.p1, ids.proj1);
  assert.deepEqual(versions.map(v => v.numero_versao), [3, 2, 1]);
  assert.equal(versions[2].revisoes.length, 1); assert.equal(versions[2].revisao.parecer, 'Rascunho privado do orientador P6'); assert.equal(versions[2].revisao.concluida, false);
  assert.deepEqual(versions[1].revisoes.map(r => r.numero_revisao), [1, 2]);
  assert.deepEqual(versions[0].revisoes, [], 'rascunho de outro professor na v3 fica oculto'); assert.equal(versions[0].revisao, null);
  assert.ok(!JSON.stringify(versions).includes('OUTRO professor'));
  for (const v of versions) { assert.deepEqual(Object.keys(v).sort(), VERSION_KEYS); for (const r of v.revisoes) assert.deepEqual(Object.keys(r).sort(), REVIEW_KEYS); }
  // O outro professor só vê o próprio rascunho no projeto dele; no projeto 1 não tem acesso algum.
  deniedAs(p.p2, sql.versoes(ids.proj1), /PROJETO_NAO_ENCONTRADO/);
 });
 await check('049: versões com p_versao: apenas aquela versão; versão de outro projeto ou inexistente é VERSAO_NAO_ENCONTRADA', () => {
  const one = list(p.s1, ids.proj1, ids.v2);
  assert.equal(one.length, 1); assert.equal(one[0].id, ids.v2); assert.equal(one[0].revisoes.length, 2);
  assert.equal(list(p.p1, ids.proj1, ids.v1)[0].revisao.concluida, false);
  deniedAs(p.s1, sql.versoes(ids.proj1, ids.vForeign), /VERSAO_NAO_ENCONTRADA/);
  deniedAs(p.s1, sql.versoes(ids.proj1, randomUUID()), /VERSAO_NAO_ENCONTRADA/);
  deniedAs(p.p1, sql.versoes(ids.proj1, ids.vForeign), /VERSAO_NAO_ENCONTRADA/);
  assert.equal(list(p.s1, ids.proj1, null).length, 3, 'p_versao NULL lista todas');
 });
 await check('049: versões negam outro aluno/professor, sem permissão contextual, NULL, inexistente e função indevida', () => {
  deniedAs(p.s2, sql.versoes(ids.proj1), /PROJETO_NAO_ENCONTRADO/);
  deniedAs(p.s1, sql.versoes(ids.proj2), /PROJETO_NAO_ENCONTRADO/);
  deniedAs(p.p1, sql.versoes(ids.proj2), /PROJETO_NAO_ENCONTRADO/);
  deniedAs(p.sNoGrant, sql.versoes(ids.projNoGrantS), /PROJETO_NAO_ENCONTRADO/);
  deniedAs(p.pNoGrant, sql.versoes(ids.projNoGrantT), /PROJETO_NAO_ENCONTRADO/);
  deniedAs(p.s1, sql.versoes(randomUUID()), /PROJETO_NAO_ENCONTRADO/);
  deniedAs(p.s1, 'SELECT sgtca.listar_versoes_projeto_contextual(NULL::uuid,NULL::uuid)', /PROJETO_NAO_ENCONTRADO/);
  for (const who of [p.admin, p.ava]) deniedAs(who, sql.versoes(ids.proj1), /PERFIL_NAO_AUTORIZADO/);
  // Professor com concessão não alcança projeto de outro orientador, mesmo existindo e com aluno concedido.
  deniedAs(p.p1, sql.versoes(ids.projNoGrantT), /PROJETO_NAO_ENCONTRADO/);
  // Projeto sem versões devolve lista vazia, nunca NULL.
  assert.deepEqual(list(p.s2, ids.proj2).map(v => v.numero_versao), [1]);
  const empty = project(p.sEmpty, p.p1);
  assert.deepEqual(list(p.sEmpty, empty), []);
  assert.deepEqual(list(p.p1, empty), []);
 });
 await check('049: lista de versões é limitada a 200 (as mais recentes) para aluno e professor', () => {
  for (const who of [p.sBig, p.p1]) {
   const versions = list(who, ids.big);
   assert.equal(versions.length, 200); assert.equal(versions[0].numero_versao, 205); assert.equal(versions.at(-1).numero_versao, 6);
  }
 });
 // Notificações: 7 do s1 com empates de criado_em, 2 do s2.
 const noticeIds = [];
 query(`INSERT INTO public.notificacoes(id,id_usuario,tipo,titulo,corpo,link,chave_dedup,criado_em,lida_em) VALUES
  ${[0, 1, 2, 3, 4, 5, 6].map(i => {
   const id = '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'); noticeIds.push(id);
   const at = i < 3 ? '2026-11-02T10:00:00.123456+00' : `2026-11-02T0${i}:00:00+00`;
   return `(${lit(id)},${lit(p.s1)},'sistema',${lit('Aviso ' + i)},'Corpo sintético',${i % 2 ? "'/calendar'" : 'NULL'},${lit('p6:' + i)},${lit(at)},${i === 5 ? "'2026-11-02T12:00:00+00'" : 'NULL'})`;
  }).join(',')},
  ('00000000-0000-4000-8000-00000000f001',${lit(p.s2)},'sistema','Aviso de outro aluno','Privado','/messages','p6:s2','2026-11-02T11:00:00+00',NULL),
  ('00000000-0000-4000-8000-00000000f002',${lit(p.p1)},'sistema','Aviso do professor','Privado',NULL,'p6:p1','2026-11-02T11:30:00+00',NULL)`);
 const page = (who, ...args) => json(who, sql.notifs(...args));
 await check('049: notificações: DTO exato, ordem estável com empate, cursor microssegundo, contagem do ator e filtro de não lidas', () => {
  const first = page(p.s1, 3, false);
  assert.deepEqual(Object.keys(first).sort(), ['ha_mais', 'itens', 'nao_lidas']);
  assert.equal(first.nao_lidas, 6); assert.equal(first.ha_mais, true);
  assert.deepEqual(Object.keys(first.itens[0]).sort(), ['corpo', 'criado_em', 'id', 'lida_em', 'link', 'tipo', 'titulo']);
  assert.deepEqual(first.itens.map(i => i.id), [noticeIds[2], noticeIds[1], noticeIds[0]], 'empate de criado_em desempata por id decrescente');
  assert.equal(first.itens[0].criado_em, '2026-11-02T10:00:00.123456+00:00');
  const last = first.itens.at(-1);
  const second = page(p.s1, 3, false, last.criado_em, last.id);
  assert.deepEqual(second.itens.map(i => i.id), [noticeIds[6], noticeIds[5], noticeIds[4]]); assert.equal(second.ha_mais, true);
  const third = page(p.s1, 3, false, second.itens.at(-1).criado_em, second.itens.at(-1).id);
  assert.deepEqual(third.itens.map(i => i.id), [noticeIds[3]]); assert.equal(third.ha_mais, false);
  const all = [...first.itens, ...second.itens, ...third.itens];
  assert.equal(new Set(all.map(i => i.id)).size, 7); assert.ok(all.every(i => i.id !== '00000000-0000-4000-8000-00000000f001'));
  assert.ok(!JSON.stringify(all).includes('chave_dedup') && !JSON.stringify(all).includes('id_usuario'));
  const unread = page(p.s1, 50, true);
  assert.equal(unread.itens.length, 6); assert.ok(unread.itens.every(i => i.lida_em === null)); assert.equal(unread.ha_mais, false);
  assert.equal(page(p.s1, 50, false).itens.length, 7);
  assert.equal(page(p.s2, 50, false).itens.length, 1); assert.equal(page(p.s2, 50, false).nao_lidas, 1);
  assert.equal(page(p.sNoGrant, 20, false).itens.length, 0);
  assert.deepEqual(page(p.p1, 50, false).itens.map(i => i.titulo), ['Aviso do professor']);
  assert.equal(page(p.s1, 1, false).itens.length, 1); assert.equal(page(p.s1, 50, false).ha_mais, false);
 });
 await check('049: notificações negam limite/cursor inválidos, NULLs e combinações incompletas', () => {
  const bad = [[0, false], [-1, false], [51, false], [null, false], [20, null], [20, false, '2026-11-02T10:00:00+00', null], [20, false, null, noticeIds[0]], [1000000, false]];
  for (const args of bad) deniedAs(p.s1, sql.notifs(...args), /NOTIFICACAO_PAGINA_INVALIDA/);
  denied(rt(p.s1, "SELECT sgtca.listar_notificacoes(1,false,'não-é-data'::timestamptz,NULL::uuid)"), /invalid input syntax|local SQL operation failed/);
  assert.equal(page(p.s1, 50, false).itens.length, 7);
 });
 await check('049: marcar lida: idempotente, só devolve id e lida_em, ausente/de outro/NULL vira NOTIFICACAO_NAO_ENCONTRADA', () => {
  const target = noticeIds[3];
  const first = json(p.s1, sql.mark(target));
  assert.deepEqual(Object.keys(first).sort(), ['id', 'lida_em']); assert.equal(first.id, target); assert.ok(first.lida_em);
  const at = query(`SELECT lida_em::text FROM public.notificacoes WHERE id=${lit(target)}`);
  const replay = json(p.s1, sql.mark(target));
  assert.deepEqual(replay, first, 'segunda chamada devolve o mesmo instante');
  assert.equal(typeof first.lida_em, 'string');
  assert.match(first.lida_em, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?\+00:00$/, 'mesmo formato jsonb da listagem');
  assert.equal(page(p.s1, 50, false).itens.find(i => i.id === target).lida_em, first.lida_em, 'marcação e listagem devolvem o mesmo texto');
  assert.equal(query(`SELECT lida_em::text FROM public.notificacoes WHERE id=${lit(target)}`), at, 'lida_em não é reescrito');
  assert.equal(page(p.s1, 50, false).nao_lidas, 5);
  const already = json(p.s1, sql.mark(noticeIds[5]));
  assert.equal(already.lida_em, '2026-11-02T12:00:00+00:00', 'notificação já lida preserva o instante original');
  const other = '00000000-0000-4000-8000-00000000f001';
  deniedAs(p.s1, sql.mark(other), /NOTIFICACAO_NAO_ENCONTRADA/);
  assert.equal(query(`SELECT lida_em IS NULL FROM public.notificacoes WHERE id=${lit(other)}`), 't', 'notificação alheia intocada');
  deniedAs(p.s1, sql.mark(randomUUID()), /NOTIFICACAO_NAO_ENCONTRADA/);
  deniedAs(p.s1, sql.mark(null), /NOTIFICACAO_NAO_ENCONTRADA/);
  deniedAs(p.s2, sql.mark(noticeIds[0]), /NOTIFICACAO_NAO_ENCONTRADA/);
  assert.equal(json(p.s2, sql.mark(other)).id, other);
 });
 await check('049: privilégios novos do dono são mínimos: colunas e linhas filtradas pelo ator, sem ler/alterar notificações alheias', () => {
  const asOwner = (actor, body) => query(`BEGIN;SET LOCAL ROLE sgtca_owner;${actor ? `SELECT set_config('sgtca.actor_id',${lit(actor)},true);` : ''}${body};COMMIT`).split(/\r?\n/).at(-1);
  denied(`BEGIN;SET LOCAL ROLE sgtca_owner;SELECT count(*) FROM public.notificacoes;COMMIT`, /SGTCA_ATOR_AUSENTE/);
  assert.equal(asOwner(p.s2, 'SELECT count(*) FROM public.notificacoes'), '1');
  assert.equal(asOwner(p.s2, `SELECT count(*) FROM public.notificacoes WHERE id_usuario=${lit(p.s1)}`), '0');
  assert.equal(asOwner(p.s2, `WITH u AS (UPDATE public.notificacoes SET lida_em=NULL WHERE id_usuario=${lit(p.s1)} RETURNING 1) SELECT count(*) FROM u`), '0');
  denied(`BEGIN;SET LOCAL ROLE sgtca_owner;SELECT set_config('sgtca.actor_id',${lit(p.s1)},true);UPDATE public.notificacoes SET corpo='x';COMMIT`, /permission denied/);
  denied(`BEGIN;SET LOCAL ROLE sgtca_owner;SELECT set_config('sgtca.actor_id',${lit(p.s1)},true);DELETE FROM public.notificacoes;COMMIT`, /permission denied/);
  denied(`BEGIN;SET LOCAL ROLE sgtca_owner;SELECT set_config('sgtca.actor_id',${lit(p.s1)},true);SELECT chave_dedup FROM public.notificacoes;COMMIT`, /permission denied/);
  // revisoes_versao: aluno dono vê só concluídas do próprio projeto; o dono sem ator não lê nada.
  assert.equal(asOwner(p.s1, 'SELECT count(*) FROM public.revisoes_versao'), '2');
  assert.equal(asOwner(p.s2, 'SELECT count(*) FROM public.revisoes_versao'), '1');
  assert.equal(asOwner(p.sNoGrant, 'SELECT count(*) FROM public.revisoes_versao'), '0');
 });
 await check('049: a 049 não concede nada ao service_role e a 050 continua zerada depois das fixtures', () => {
  assert.deepEqual(inventory().relations, []); assert.deepEqual(inventory().functions, []);
  assert.deepEqual(inventory().columns, []);
 });

 // ---------------------------------------------------------------- 4. reversão exata
 await check('rollback_050: aplicar a reversão restaura exatamente a linha de base efetiva (em transação descartada)', () => {
  const lines = rollback.split('\n').filter(l => l && !l.startsWith('--'));
  assert.ok(lines.length >= 20);
  const out = query(`BEGIN;\n${lines.join('\n')}\n${INVENTORY_SQL};\nROLLBACK;`);
  const restored = JSON.parse(lastLine(out));
  assert.deepEqual(restored, baseline);
  assert.deepEqual(inventory(), after, 'a transação foi descartada');
  // A linha de base (e portanto a reversao) depende da versao: PG17 inclui MAINTAIN. Um arquivo documentado por versao maior.
  const docsName = parseInt(report.version, 10) >= 17 ? 'rollback_050.pg17.sql' : 'rollback_050.sql';
  const docsPath = path.join(root, 'docs', docsName);
  if (WRITE_ROLLBACK) fs.writeFileSync(docsPath, rollback);
  assert.equal(fs.readFileSync(docsPath, 'utf8'), rollback, 'docs/' + docsName + ' difere da reversão gerada (use --write-rollback)');
  report.rollbackStatements = lines.length; report.rollbackSha256 = createHash('sha256').update(rollback).digest('hex');
 });
 await check('migrações posteriores à 050 aplicadas depois dela mantêm o inventário do service_role vazio', () => {
  for (const file of postMigrations) {
   report.stage = file;
   const source = fs.readFileSync(path.join(root, 'database/migrations', file), 'utf8');
   query(source); report.migrations.push({file, sha256: createHash('sha256').update(source).digest('hex')});
  }
  delete report.stage;
  const final = inventory();
  assert.deepEqual(final.relations, []); assert.deepEqual(final.columns, []); assert.deepEqual(final.functions, []);
  assert.deepEqual(final.schemas, [{schema: 'public', privileges: ['USAGE']}]);
  report.postMigrations = postMigrations;
  // rollback_050 aplicado DEPOIS das migrações posteriores (ex.: 051), em transação descartada: restaura a linha de base e não toca objetos novos.
  const lines = rollback.split('\n').filter(l => l && !l.startsWith('--'));
  const restored = JSON.parse(lastLine(query(`BEGIN;\n${lines.join('\n')}\n${INVENTORY_SQL};\nROLLBACK;`)));
  assert.deepEqual(restored, baseline);
  assert.deepEqual(inventory(), final, 'a transação foi descartada');
  report.rollbackAfterPostMigrations = true;
 });
 await check('051: guarda inicial recusa aplicar sem a 050 (service_role com SELECT em versoes_projeto)', () => {
  const source051 = fs.readFileSync(path.join(root, 'database/migrations/202611020051_docx_conversion_integration.sql'), 'utf8');
  const start = source051.indexOf("DO $$ BEGIN\n IF to_regrole('service_role')");
  assert.ok(start > 0, 'guarda presente no início da 051');
  const guard = source051.slice(start, source051.indexOf('END $$;', start) + 'END $$;'.length);
  assert.ok(guard.includes('SGTCA_051_EXIGE_050_APLICADA'));
  query(`BEGIN; ${guard} ROLLBACK;`); // 050 aplicada: passa
  denied(`BEGIN; GRANT SELECT ON public.versoes_projeto TO service_role; ${guard} ROLLBACK;`, /SGTCA_051_EXIGE_050_APLICADA/);
  denied(`BEGIN; GRANT SELECT (id) ON public.versoes_projeto TO service_role; ${guard} ROLLBACK;`, /SGTCA_051_EXIGE_050_APLICADA/);
 });
 // ---------------------------------------------------------------- 5. papéis legítimos continuam funcionando depois da 050 e da 051
 await check('após 050 e 051: cada papel de runtime executa sua chamada mínima legítima e service_role segue sem acesso', () => {
  const asRole = (role, sqlText) => lastLine(query(`BEGIN;SET LOCAL ROLE ${role};${sqlText};COMMIT`));
  // sgtca_api: RPC de perfil da sessão.
  assert.equal(json(p.s1, sql.perfil()).situacao, 'ativo');
  assert.equal(json(p.p1, sql.perfil()).funcao, 'professor');
  // sgtca_document_worker: reivindicação v2 e v3 sem tarefa pendente devolve zero linhas (sem permission denied).
  assert.equal(asRole('sgtca_document_worker', 'SELECT count(*) FROM sgtca.reivindicar_inspecao_documento_v2()'), '0');
  assert.equal(asRole('sgtca_document_worker', 'SELECT count(*) FROM sgtca.reivindicar_inspecao_documento_v3(true)'), '0');
  // sgtca_upload_maintenance: reivindicação de limpeza (upload legado, tentativa de preparação e conversão) sem pendência.
  for (const fn of ['reivindicar_limpeza_upload', 'reivindicar_limpeza_tentativa', 'reivindicar_limpeza_conversao'])
   assert.equal(asRole('sgtca_upload_maintenance', `SELECT count(*) FROM sgtca.${fn}()`), '0', fn);
  // RPC da 048 (prévia) pelo sgtca_api: ator com permissão global chega à regra de domínio; sem permissão recebe negação de domínio.
  const coord = person('admin', 'coordenacao');
  deniedAs(coord, `SELECT sgtca.previa_inicio_producao_campanha(${lit(randomUUID())})`, /SGTCA_CAMPANHA_NAO_ENCONTRADA/);
  deniedAs(p.s1, `SELECT sgtca.previa_inicio_producao_campanha(${lit(randomUUID())})`, /SGTCA_ACESSO_NEGADO/);
  // Cada papel continua sem acesso ao que não é seu (função de outro papel) e service_role continua sem nada.
  denied('BEGIN;SET LOCAL ROLE sgtca_document_worker;SELECT * FROM sgtca.reivindicar_limpeza_upload();COMMIT', /permission denied/);
  denied('BEGIN;SET LOCAL ROLE sgtca_upload_maintenance;SELECT * FROM sgtca.reivindicar_inspecao_documento_v3(true);COMMIT', /permission denied/);
  denied('SET ROLE service_role; SELECT * FROM sgtca.reivindicar_inspecao_documento_v3(true)', /permission denied/);
  denied('SET ROLE service_role; SELECT * FROM sgtca.reivindicar_limpeza_upload()', /permission denied/);
  assert.equal(query("SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='service_role'"), '0');
  assert.deepEqual(inventory().relations, []);
 });
 report.ok = true;
}
main().catch(e => {report.ok = false; report.error = String(e.message).slice(0, 4000); process.exitCode = 1; console.error(e.stack || e.message);}).finally(() => {
 try {
  query('ALTER DEFAULT PRIVILEGES FOR ROLE sgtca_foreign_definer IN SCHEMA public REVOKE ALL ON TABLES FROM service_role; DROP OWNED BY sgtca_foreign_definer;');
  query('DROP ROLE IF EXISTS sgtca_foreign_definer;');
 } catch (e) {report.cleanup = String(e.message).slice(0, 300);}
 report.harnessSha256 = createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
 report.completedAt = new Date().toISOString();
 fs.mkdirSync(path.join(root, '.local-test-output'), {recursive: true});
 fs.writeFileSync(path.join(root, '.local-test-output', 'service-role-reduction-sql.json'), JSON.stringify(report, null, 2));
 console.log(JSON.stringify({database, ok: report.ok, checks: report.checks.length}));
});
