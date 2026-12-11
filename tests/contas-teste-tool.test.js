'use strict';
// sgtca-contas-teste (deploy/sbin): excluir, definir senha e criar contas de teste em lote. Sem servidor: linha de
// comando, funções puras (carregadas do próprio script) e conferências estáticas. O ensaio contra PostgreSQL 16 local
// fica em database/tests/contas-teste-local.py (fora da suíte: exige o PostgreSQL local dos ensaios).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'deploy', 'sbin', 'sgtca-contas-teste');
const text = fs.readFileSync(script, 'utf8');
const python = process.platform !== 'win32' && spawnSync('python3', ['-I', '-c', 'import sys; sys.exit(0)']).status === 0;
const skip = { skip: !python };

const LOAD = `
import importlib.machinery, importlib.util, json, sys
sys.dont_write_bytecode = True
def load(path, name):
    loader = importlib.machinery.SourceFileLoader(name, path)
    spec = importlib.util.spec_from_loader(name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module
m = load(sys.argv[1], 'contas')
`;
function py(code, ...args) {
    const res = spawnSync('python3', ['-I', '-c', LOAD + code, script, ...args], { encoding: 'utf8', env: { ...process.env, SUDO_UID: String(process.getuid?.() ?? 0) } }); // o servidor roda a suíte sem root: o operador é quem roda o teste
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
}
function cli(args, options = {}) {
    return spawnSync('python3', ['-I', script, ...args], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, ...options });
}

test('contas-teste: --aplicar exige --confirmar e --confirmar exige --aplicar, antes de qualquer acesso', skip, () => {
    const motivo = ['--motivo', 'Motivo do teste unitário'];
    for (const args of [
        ['excluir', '--email', 'x@example.test', ...motivo, '--aplicar'],
        ['definir-senha', '--email', 'x@example.test', '--senha-stdin', '--troca-obrigatoria', ...motivo, '--aplicar'],
        ['criar-lote', '--entrada', '/nao/existe.csv', ...motivo, '--aplicar'],
    ]) {
        const res = cli(args);
        assert.equal(res.status, 2, args.join(' '));
        assert.match(res.stderr, /--aplicar exige --confirmar/);
    }
    const res = cli(['excluir', '--email', 'x@example.test', ...motivo, '--simular', '--confirmar']);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /--confirmar só vale com --aplicar/);
    const both = cli(['excluir', '--email', 'x@example.test', ...motivo, '--simular', '--aplicar', '--confirmar']);
    assert.equal(both.status, 2, 'simular e aplicar são exclusivos');
});

test('contas-teste: a senha nunca é argumento; abreviações de opção desligadas; troca é escolha explícita', skip, () => {
    const base = ['definir-senha', '--email', 'x@example.test', '--motivo', 'Motivo do teste unitário', '--simular'];
    for (const args of [[...base, '--senha', 'Segredo-Teste-123', '--troca-obrigatoria'],
        [...base, '--senha-a', '/tmp/x', '--troca-obrigatoria'], [...base, '--senha-stdin']]) {
        const res = cli(args);
        assert.equal(res.status, 2, args.join(' '));
        assert.doesNotMatch(res.stdout + res.stderr, /Segredo-Teste-123/, 'a senha não é ecoada');
    }
    assert.doesNotMatch(text, /add_argument\('--senha'[,)]/);
    assert.match(text, /allow_abbrev=False/);
    // Nenhuma chamada ao banco recebe a senha; só o corpo HTTP do Auth local.
    for (const m of text.matchAll(/query\(([^\n]*)/g)) assert.doesNotMatch(m[1], /\bpassword\b|\bsenha\b/, m[0]);
    for (const m of text.matchAll(/print\(([^\n]*)/g)) assert.doesNotMatch(m[1], /\{(password|key)\}|\bpassword\b/, m[0]);
    assert.match(text, /'password': password/, 'a senha vai só no corpo JSON do Auth');
});

test('contas-teste: sem root recusa; trava compartilhada com a limpeza e trava própria exclusiva', skip, () => {
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
        const res = cli(['excluir', '--email', 'x@example.test', '--motivo', 'Motivo do teste unitário', '--simular']);
        assert.equal(res.status, 2);
        assert.match(res.stderr, /execute com sudo/);
    }
    assert.match(text, /RESET_LOCK = '\/run\/sgtca-teste-reset\.lock'/);
    assert.match(text, /fcntl\.flock\(reset, fcntl\.LOCK_SH \| fcntl\.LOCK_NB\)/);
    assert.match(text, /fcntl\.flock\(own, fcntl\.LOCK_EX \| fcntl\.LOCK_NB\)/);
    assert.match(text, /writes = write_locks\(\) if args\.aplicar else contextlib\.nullcontext\(\)/);
    assert.match(text, /subprocess\.run\(\['\/usr\/local\/sbin\/sgtca-mode-guard'\], check=True/);
    assert.match(text, /ENVIRONMENT_MARKER = 'admin\.teste@example\.test'/);
    // Guarda de modo e marca do ambiente vêm antes de qualquer alteração.
    assert.ok(text.indexOf("sgtca-mode-guard'], check=True") < text.indexOf('with writes:'));
});

test('contas-teste: KEPT_ACCOUNTS e domínios sintéticos iguais aos do sgtca-teste', skip, () => {
    const out = py(`
teste = load(sys.argv[2], 'teste')
print(json.dumps({'kept': [list(m.KEPT_ACCOUNTS), list(teste.KEPT_ACCOUNTS)],
  'synthetic': [[m.synthetic(e), teste.synthetic(e)] for e in ['a@example.test', 'a@example.com', 'a@example.org',
    'a@metis.teste', '67@gmail.com', 'a@example.test.evil.com', 'a@evil-example.test']]}))`,
    path.join(root, 'deploy', 'sbin', 'sgtca-teste'));
    assert.deepEqual(out.kept[0], out.kept[1]);
    for (const [mine, theirs] of out.synthetic.slice(0, 5)) assert.equal(mine, theirs);
    assert.deepEqual(out.synthetic.map(([mine]) => mine), [true, true, true, true, false, false, false]);
});

test('contas-teste: a cadeia da exclusão oficial bate com as migrações (painel_excluir_conta)', skip, () => {
    const chain = py('print(json.dumps(sorted(m.OFFICIAL_DELETE_CHAIN)))');
    const dir = path.join(root, 'database', 'migrations');
    const names = new Set();
    for (const file of fs.readdirSync(dir).filter((n) => /^\d{12}_.*\.sql$/.test(n)).sort()) {
        const sql = fs.readFileSync(path.join(dir, file), 'utf8').replace(/--[^\n]*/g, '');
        for (const m of sql.matchAll(/CREATE (?:OR REPLACE )?FUNCTION sgtca\.(\w*painel_excluir_conta\w*)\(/g)) names.add(m[1]);
        for (const m of sql.matchAll(/RENAME TO (\w*painel_excluir_conta\w*)/g)) names.add(m[1]);
    }
    assert.deepEqual([...names].sort(), chain,
        'painel_excluir_conta mudou: revise DELETE_APP e OFFICIAL_DELETE_CHAIN do sgtca-contas-teste');
    // Arquivos e definições, não só nomes: cada nova definição ou renomeação muda esta contagem.
    const defs = {}, renames = {};
    for (const file of fs.readdirSync(dir).filter((n) => /^\d{12}_.*\.sql$/.test(n)).sort()) {
        const sql = fs.readFileSync(path.join(dir, file), 'utf8').replace(/--[^\n]*/g, '');
        const d = [...sql.matchAll(/CREATE (?:OR REPLACE )?FUNCTION sgtca\.(\w*painel_excluir_conta\w*)\(/g)].map((m) => m[1]);
        const r = [...sql.matchAll(/RENAME TO (\w*painel_excluir_conta\w*)/g)].map((m) => m[1]);
        if (d.length) defs[file.slice(0, 16)] = d;
        if (r.length) renames[file.slice(0, 16)] = r;
    }
    assert.deepEqual(Object.entries(defs).map(([f, d]) => f.slice(0, 12) + ':' + d.join(',')), [
        '202611130071:painel_excluir_conta', '202611170074:painel_excluir_conta',
        '202611180080:painel_excluir_conta', '202611180088:painel_excluir_conta',
        '202611220104:painel_excluir_conta', '202611230111:painel_excluir_conta']);
    assert.deepEqual(Object.entries(renames).map(([f, r]) => f.slice(0, 12) + ':' + r.join(',')), [
        '202611170074:_painel_excluir_conta_071', '202611180080:_painel_excluir_conta_074',
        '202611180088:_painel_excluir_conta_antes_088', '202611220104:_painel_excluir_conta_antes_104',
        '202611230111:_painel_excluir_conta_antes_111']);
    const hashes = py('print(json.dumps(list(m.OFFICIAL_DELETE_CHAIN.values())))');
    assert.equal(hashes.length, 6);
    for (const h of hashes) assert.match(h, /^[0-9a-f]{64}$/);
    assert.match(text, /pg_get_functiondef\(p\.oid\)/);
    assert.match(text, /\[tuple\(item\) for item in state\['cadeia'\]\] != sorted\(OFFICIAL_DELETE_CHAIN\.items\(\)\)/);
    // Cada camada da exclusão oficial tem o equivalente em DELETE_APP.
    for (const piece of ['_cadastro_atualizar_usuario_066', '_cadastro_situacao_usuario_066', 'painel_liberacoes',
        "'excluida+' || replace(", '_apagar_apresentacao_orientador_074', 'comentarios_salvos_professor',
        'comunicados_coordenacao', 'guias_vistos', 'vagas_garantidas', "'conta.excluida'", 'sessoes_validas_desde']) {
        assert.ok(py('print(json.dumps(m.DELETE_APP))').includes(piece), piece);
    }
});

test('contas-teste: plano de exclusão protege o conjunto fixo, contas admin/gestão e e-mails reais', skip, () => {
    const out = py(`
ok = {'perfis': [{'id': 'u1', 'tipo': 'aluno', 'ativo': True, 'privilegiada': False}], 'logins': [{'id': 'u1', 'perfil': 'mesmo', 'email_confere': True}]}
adm = {'perfis': [{'id': 'u2', 'tipo': 'admin', 'ativo': True, 'privilegiada': True}], 'logins': [{'id': 'u2', 'perfil': 'mesmo', 'email_confere': True}]}
cases = {
 'kept': m.delete_plan('admin.teste@example.test', ok),
 'kept_flag': m.delete_plan('aluno.teste@example.test', ok, True, {'aluno.teste@example.test'}),
 'ok': m.delete_plan('x@example.test', ok),
 'admin': m.delete_plan('x@example.test', adm),
 'real': m.delete_plan('67@gmail.com', ok),
 'real_flag_only': m.delete_plan('67@gmail.com', ok, True, set()),
 'real_confirmed': m.delete_plan('67@gmail.com', ok, True, {'67@gmail.com'}),
 'confirm_no_flag': m.delete_plan('67@gmail.com', ok, False, {'67@gmail.com'}),
 'missing': m.delete_plan('x@example.test', None),
 'only_profile': m.delete_plan('x@example.test', {'perfis': ok['perfis'], 'logins': []}),
 'resume': m.delete_plan('x@example.test', {'perfis': [], 'logins': [{'id': 'u9', 'perfil': 'anonimizado', 'email_confere': True}]}),
 'orphan': m.delete_plan('x@example.test', {'perfis': [], 'logins': [{'id': 'u9', 'perfil': 'ausente', 'email_confere': True}]}),
 'other': m.delete_plan('x@example.test', {'perfis': [], 'logins': [{'id': 'u9', 'perfil': 'outro', 'email_confere': True}]}),
 'mismatch': m.delete_plan('x@example.test', {'perfis': ok['perfis'], 'logins': [{'id': 'u7', 'perfil': 'mesmo', 'email_confere': True}]}),
 'dup': m.delete_plan('x@example.test', {'perfis': ok['perfis'] * 2, 'logins': ok['logins']}),
 'login_outro_email': m.delete_plan('x@example.test', {'perfis': ok['perfis'],
     'logins': [{'id': 'u1', 'perfil': 'outro', 'email_confere': False}]}),
 'login_sem_marca': m.delete_plan('x@example.test', {'perfis': ok['perfis'], 'logins': [{'id': 'u1', 'perfil': 'mesmo'}]}),
}
print(json.dumps({k: v['acao'] for k, v in cases.items()}))`);
    assert.deepEqual(out, {
        kept: 'protegida', kept_flag: 'protegida', ok: 'completa', admin: 'protegida', real: 'recusada',
        real_flag_only: 'recusada', real_confirmed: 'completa', confirm_no_flag: 'recusada', missing: 'nao_encontrada',
        only_profile: 'so_cadastro', resume: 'so_login', orphan: 'so_login', other: 'inconsistente',
        mismatch: 'inconsistente', dup: 'inconsistente',
        login_outro_email: 'inconsistente', login_sem_marca: 'inconsistente',
    });
    assert.match(text, /blocked = \[p for p in plans if p\['acao'\] not in EXECUTABLE\]/);
    const sql = py('print(json.dumps({"del": m.DELETE_APP, "look": m.LOOKUP, "pw": m.PASSWORD_TARGET}))');
    assert.match(sql.del, /SELECT NOT \(sgtca\._conta_privilegiada_066\(:'conferido'::uuid\)/,
        'a proteção de conta admin é refeita dentro da transação');
    for (const q of [sql.del, sql.look, sql.pw]) {
        assert.match(q, /'coordenacao', 'secretaria', 'gestor_permissoes', 'administrador_tecnico', 'auditoria'/);
        assert.doesNotMatch(q, /__PRIV/);
    }
    // Como a 071: toda atribuição não revogada recebe revogada_em/revogada_por (o gatilho do último gestor atua).
    assert.match(sql.del, /UPDATE sgtca\.atribuicoes_funcoes SET revogada_em = clock_timestamp\(\), revogada_por = :'conferido'::uuid,[\s\S]*?WHERE id_usuario = :'conferido'::uuid AND revogada_em IS NULL;/);
    assert.doesNotMatch(sql.del, /SET fim_em/);
    // O login é procurado também pelo id do cadastro.
    assert.match(sql.look, /WHERE lower\(x\.email\) = a\.email OR x\.id IN \(SELECT p\.id FROM public\.usuarios p WHERE lower\(p\.email\) = a\.email\)/);
});

test('contas-teste: regras de senha iguais às da aplicação; senha gerada no formato da aplicação', skip, () => {
    const out = py(`
cases = ['curta1', 'a' * 12, 'aaaaaaaaaaaaaaaa', 'Senha-Boa-1234', 'x' * 73 + 'A1', 'Tem\\tTab-1234', 'fulano.silva-2026X', 'Senha boa com espaço 1']
print(json.dumps({'problems': [m.password_problem(c, 'fulano.silva@example.test') for c in cases],
  'generated': [m.generate_password() for _ in range(20)]}))`);
    assert.deepEqual(out.problems.map(Boolean), [true, true, true, false, true, true, true, false]);
    for (const p of out.generated) assert.match(p, /^[A-HJ-NP-Za-km-z2-9]{4}(-[A-HJ-NP-Za-km-z2-9]{4}){3}$/);
    assert.equal(new Set(out.generated).size, 20);
});

test('contas-teste: lote em CSV e JSON com validação por linha', skip, () => {
    const out = py(`
csv_text = 'nome,email,papel,etapa,turma,senha,funcoes\\nAna,Ana@Example.test,aluno,EM,1EM,,\\nBia,bia@example.test,coordenacao,,,Senha-Boa-1234,secretaria\\n'
good = m.parse_batch(csv_text, 'csv')
js = m.parse_batch(json.dumps([{'nome': 'Caio', 'email': 'caio@metis.teste', 'papel': 'professor'}]), 'json')
def err(text, kind='json'):
    try:
        m.parse_batch(text, kind)
    except m.ContasError as e:
        return str(e)
    return None
row = lambda **kw: json.dumps([{'nome': 'Nome', 'email': 'a@example.test', 'papel': 'aluno', 'etapa': 'EM', 'turma': '1EM', **kw}])
print(json.dumps({'good': good, 'js': js, 'errors': {
  'real': err(row(email='a@gmail.com')), 'papel': err(row(papel='gestor_permissoes')),
  'sem_turma': err(row(turma='')), 'turma_prof': err(row(papel='professor')),
  'campo': err(row(extra='x')), 'dup': err(json.dumps(json.loads(row()) * 2)), 'senha': err(row(senha='curta')),
  'funcao': err(row(papel='admin', etapa='', turma='', funcoes='gestor_permissoes')),
  'funcao_aluno': err(row(funcoes='secretaria')), 'nome': err(row(nome='x')), 'vazio': err('[]'),
  'csv_extra': err('nome,email,papel\\nA,a@example.test,aluno,demais\\n', 'csv'), 'nao_lista': err('{}'),
}}))`);
    assert.deepEqual(out.good.map((a) => [a.email, a.tipo, a.funcoes, a.etapa, a.turma, Boolean(a.senha)]), [
        ['ana@example.test', 'aluno', [], 'EM', '1EM', false],
        ['bia@example.test', 'admin', ['coordenacao', 'secretaria'], '', '', true],
    ]);
    assert.equal(out.js[0].tipo, 'professor');
    for (const [name, message] of Object.entries(out.errors)) assert.ok(message, `${name} deveria ser recusado`);
    assert.match(out.errors.sem_turma, /aluno exige etapa e turma/);
    assert.match(out.errors.real, /sintéticas/);
    assert.doesNotMatch(JSON.stringify(out.errors), /curta/, 'a senha recusada não aparece na mensagem');
});

test('contas-teste: decisão de turma (usar, criar com --criar-turmas, erro claro sem ela, conflito de etapa)', skip, () => {
    const out = py(`
def item(etapa, turma, etapas, series, turmas):
    return {'etapa': etapa, 'turma': turma, 'etapas': etapas, 'series': series, 'turmas': turmas}
use = item('EM', '1EM', ['e1'], ['1EM'], [{'id': 't1', 'id_etapa': 'e1', 'ativa': True, 'vigente': True}])
missing = item('EM', '2EM', ['e1'], ['2EM'], [])
arch = item('EM', '3EM', ['e1'], ['3EM'], [{'id': 't3', 'id_etapa': 'e1', 'ativa': False, 'vigente': False}])
alias = item('EM', 'SERIE-2EM', ['e1'], ['2EM'], [])
def err(items, create=False):
    try:
        m.class_decisions(items, create)
    except m.ContasError as e:
        return str(e)
d = m.class_decisions([use, missing, arch, alias], True)
print(json.dumps({'acoes': {k[1]: v['acao'] for k, v in d.items()}, 'shared': d[('EM', '2EM')] is d[('EM', 'SERIE-2EM')],
  'sem_flag': err([missing]), 'arquivada': err([arch]),
  'outra_etapa': err([item('EF', '1EM', ['e2'], ['1EM'], use['turmas'])], True),
  'etapa': err([item('XX', '1EM', [], ['1EM'], [])], True), 'serie': err([item('EM', '4EM', ['e1'], [], [])], True)}))`);
    assert.deepEqual(out.acoes, { '1EM': 'usar', '2EM': 'criar', '3EM': 'reativar', 'SERIE-2EM': 'criar' });
    assert.equal(out.shared, true, 'grafias da mesma turma criam uma única vez');
    assert.match(out.sem_flag, /não existe nesta etapa; use --criar-turmas/);
    assert.match(out.arquivada, /está arquivada/);
    assert.match(out.outra_etapa, /pertence a outra etapa/);
    assert.match(out.etapa, /inexistente ou inativa/);
    assert.match(out.serie, /série desconhecida/);
});

test('contas-teste: arquivos de senha só privados (600), sem link; saída nova com O_EXCL e modo 600', skip, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contas-teste-'));
    try {
        const file = path.join(dir, 'senha.txt');
        fs.writeFileSync(file, 'Senha-Boa-1234\n', { mode: 0o644 });
        fs.chmodSync(file, 0o644);
        fs.symlinkSync(file, path.join(dir, 'link.txt'));
        const out = py(`
import os
d = sys.argv[2]
def err(fn):
    try:
        fn()
    except m.ContasError as e:
        return str(e)
res = {'aberto': err(lambda: m.read_private(d + '/senha.txt', 4096)),
       'link': err(lambda: m.read_private(d + '/link.txt', 4096)),
       'diretorio': err(lambda: m.read_private(d, 4096))}
os.chmod(d + '/senha.txt', 0o600)
res['privado'] = m.single_line_password(m.read_private(d + '/senha.txt', 4096)[0]) == 'Senha-Boa-1234'
res['duas_linhas'] = err(lambda: m.single_line_password('a\\nb\\n'))
s = m.SecretOutput(d + '/saida.csv')
s.add('a@example.test', 'Senha-Boa-1234')
s.close()
res['modo'] = oct(os.stat(d + '/saida.csv').st_mode & 0o777)
res['existe'] = err(lambda: m.SecretOutput(d + '/saida.csv'))
os.symlink(d + '/alvo', d + '/saida-link')
res['saida_link'] = err(lambda: m.SecretOutput(d + '/saida-link'))
vazio = m.SecretOutput(d + '/vazio.csv'); vazio.close()
res['vazio_apagado'] = not os.path.exists(d + '/vazio.csv')
print(json.dumps(res))`, dir);
        assert.match(out.aberto, /modo 600/);
        assert.match(out.link, /link simbólico/);
        assert.ok(out.diretorio);
        assert.equal(out.privado, true);
        assert.match(out.duas_linhas, /única linha/);
        assert.equal(out.modo, '0o600');
        assert.match(out.existe, /já existe/);
        assert.ok(out.saida_link, 'link no destino é recusado');
        assert.equal(fs.existsSync(path.join(dir, 'alvo')), false);
        assert.equal(out.vazio_apagado, true);
        assert.equal(fs.readFileSync(path.join(dir, 'saida.csv'), 'utf8'), 'email,senha\na@example.test,Senha-Boa-1234\n');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('contas-teste: documentado no RUNBOOK e com o ensaio local versionado', () => {
    const runbook = fs.readFileSync(path.join(root, 'deploy', 'RUNBOOK.md'), 'utf8');
    assert.match(runbook, /### `sgtca-contas-teste`/);
    for (const cmd of ['excluir', 'definir-senha', 'criar-lote']) assert.match(runbook, new RegExp(`sgtca-contas-teste ${cmd}`));
    assert.match(runbook, /--permitir-privilegiada/);
    assert.match(runbook, /Cadastros anonimizados/);
    assert.ok(fs.existsSync(path.join(root, 'database', 'tests', 'contas-teste-local.py')));
    assert.match(text, /^#!\/usr\/bin\/python3 -I\n/);
});
