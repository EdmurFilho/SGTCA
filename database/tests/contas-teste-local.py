#!/usr/bin/python3 -I
"""Ensaio local do sgtca-contas-teste contra um PostgreSQL 16 descartável (dados sintéticos).

Aplica baseline + todas as migrações num banco sgtca_test_<hex> do PostgreSQL local (127.0.0.1, porta 55432 e usuário
sgtca_local, como os demais ensaios em database/tests; mude com SGTCA_ENSAIO_PG_PORT e SGTCA_ENSAIO_PG_USER). O Auth é
simulado por um servidor HTTP local que grava em auth.users. O utilitário roda de verdade (main com argumentos),
com o docker exec trocado pelo psql local e a guarda de modo simulada. No fim, o banco é apagado.

Uso: python3 -I database/tests/contas-teste-local.py
"""
import contextlib
import hashlib
import http.server
import importlib.machinery
import importlib.util
import io
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import threading
import uuid

ROOT = Path(__file__).resolve().parents[2]
TOOL = ROOT / 'deploy' / 'sbin' / 'sgtca-contas-teste'
HOST, PORT = '127.0.0.1', os.environ.get('SGTCA_ENSAIO_PG_PORT', '55432')
USER = os.environ.get('SGTCA_ENSAIO_PG_USER', 'sgtca_local')
DATABASE = 'sgtca_test_' + secrets.token_hex(8)
PG_ENV = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C.UTF-8'}
passfile = ROOT / '.local-postgres' / 'pgpass.conf'
if passfile.exists():
    PG_ENV['PGPASSFILE'] = str(passfile)
SERVICE_KEY = 'chave-de-servico-sintetica-' + secrets.token_hex(8)
ROLE_SETUP = """DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;"""

checks = []
secrets_seen = set()      # toda senha usada no ensaio: não pode aparecer em argv, SQL, saída nem erro
argv_log, sql_log, out_log = [], [], []


def psql(sql, database=DATABASE, check=True):
    result = subprocess.run(['psql', '-XwqAt', '-h', HOST, '-p', PORT, '-U', USER, '-d', database,
                             '-v', 'ON_ERROR_STOP=1'], input=sql, text=True, capture_output=True, env=PG_ENV,
                            timeout=600)
    if check and result.returncode:
        raise AssertionError(result.stderr[-3000:])
    return result.stdout.strip()


def lit(value):
    return "'" + str(value).replace("'", "''") + "'"


def check(name, condition, detail=''):
    if not condition:
        raise AssertionError(f'FALHOU: {name} {detail}')
    checks.append(name)
    print('PASS ' + name)


# ------------------------------------------------------------------ Auth simulado
class FakeAuth:
    fail_delete = 0
    requests = []


def auth_row(uid):
    return psql(f"SELECT coalesce((SELECT row_to_json(a)::text FROM auth.users a WHERE id = {lit(uid)}), '')")


class AuthHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body=None):
        data = json.dumps(body or {}).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_any(self):
        length = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(length) or b'{}')
        FakeAuth.requests.append((self.command, self.path))
        if self.headers.get('apikey') != SERVICE_KEY or self.headers.get('Authorization') != 'Bearer ' + SERVICE_KEY:
            return self.reply(401)
        prefix = '/auth/v1/admin/users'
        if self.command == 'POST' and self.path == prefix:
            email = body['email'].lower()
            if psql(f'SELECT count(*) FROM auth.users WHERE lower(email) = {lit(email)}') != '0':
                return self.reply(422, {'msg': 'email_exists'})
            uid = str(uuid.uuid4())
            digest = hashlib.sha256(body['password'].encode()).hexdigest()
            psql(f'INSERT INTO auth.users (id, email, email_confirmed_at, senha_sha256) VALUES '
                 f'({lit(uid)}, {lit(email)}, now(), {lit(digest)})')
            return self.reply(200, {'id': uid, 'email': email})
        if not self.path.startswith(prefix + '/'):
            return self.reply(404)
        uid = self.path[len(prefix) + 1:]
        if not auth_row(uid):
            return self.reply(404)
        if self.command == 'DELETE':
            if FakeAuth.fail_delete:
                FakeAuth.fail_delete -= 1
                return self.reply(500)
            psql(f'DELETE FROM auth.users WHERE id = {lit(uid)}')
            return self.reply(200, {})
        if self.command == 'PUT':
            if 'password' in body:
                digest = hashlib.sha256(body['password'].encode()).hexdigest()
                psql(f'UPDATE auth.users SET senha_sha256 = {lit(digest)} WHERE id = {lit(uid)}')
            if 'ban_duration' in body:
                psql(f"UPDATE auth.users SET banned_until = now() + interval '100 years' WHERE id = {lit(uid)}")
            return self.reply(200, {'id': uid})
        return self.reply(405)

    do_POST = do_PUT = do_DELETE = handle_any


# ------------------------------------------------------------------ utilitário com o servidor trocado
def load_tool(workdir):
    sys.dont_write_bytecode = True
    loader = importlib.machinery.SourceFileLoader('sgtca_contas_teste', str(TOOL))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    real = subprocess

    class Shim:
        DEVNULL, PIPE = real.DEVNULL, real.PIPE
        SubprocessError, CalledProcessError, CompletedProcess = (real.SubprocessError, real.CalledProcessError,
                                                                 real.CompletedProcess)
        mode = 'study'

        @staticmethod
        def run(args, **kwargs):
            argv_log.append(list(args))
            if args == ['/usr/local/sbin/sgtca-mode-guard']:
                if Shim.mode != 'study':
                    raise real.CalledProcessError(1, args)
                return real.CompletedProcess(args, 0)
            base = module.DB_COMMAND
            assert list(args[:len(base)]) == base, args
            sql_log.append(kwargs.get('input') or '')
            local = ['psql', '-XwqAt', '-h', HOST, '-p', PORT, '-U', USER, '-d', DATABASE, '-v', 'ON_ERROR_STOP=1']
            kwargs['env'] = {**kwargs.get('env', {}), **PG_ENV}
            return real.run(local + list(args[len(base):]), **kwargs)

    module.subprocess = Shim
    key_file = workdir / 'supabase.env'
    key_file.write_text(f'POSTGRES_PASSWORD=nao-usada\nSERVICE_ROLE_KEY={SERVICE_KEY}\n')
    key_file.chmod(0o600)
    module.SUPABASE_ENV = str(key_file)
    module.AUTH_PORT = FakeAuth.port
    module.RESET_LOCK = str(workdir / 'reset.lock')
    module.OWN_LOCK = str(workdir / 'contas.lock')
    return module, Shim


def run_tool(module, argv, stdin=''):
    out, err = io.StringIO(), io.StringIO()
    old_stdin = sys.stdin
    sys.stdin = io.StringIO(stdin)
    code = 0
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                module.main(argv)
            except module.ContasError as error:
                print(f'sgtca-contas-teste: {error}', file=sys.stderr)
                code = 1
            except SystemExit as error:
                code = error.code if isinstance(error.code, int) else 1
            except subprocess.CalledProcessError:
                code = 3
    finally:
        sys.stdin = old_stdin
    out_log.append(out.getvalue() + err.getvalue())
    return code, out.getvalue(), err.getvalue()


def write(path, text, mode=0o600):
    path.write_text(text)
    path.chmod(mode)
    return str(path)


def sha(password):
    return hashlib.sha256(password.encode()).hexdigest()


def one(sql):
    output = psql(sql)
    return output.splitlines()[-1] if output else ''


def account(email):
    return json.loads(one(f"""SELECT coalesce((SELECT json_build_object('id', u.id, 'nome', u.nome, 'email', u.email,
      'tipo', u.funcao::text, 'ativo', u.ativo,
      'troca', (SELECT troca_senha_pendente FROM sgtca.contas_acesso WHERE id_usuario = u.id),
      'funcoes', (SELECT coalesce(json_agg(funcao_codigo ORDER BY funcao_codigo), '[]') FROM sgtca.atribuicoes_funcoes
                  WHERE id_usuario = u.id AND revogada_em IS NULL AND (fim_em IS NULL OR fim_em > now())),
      'turma', (SELECT t.serie_codigo FROM sgtca.matriculas_permanentes m JOIN sgtca.turmas_permanentes t ON t.id = m.id_turma
                WHERE m.id_aluno = u.id AND m.fim_em IS NULL),
      'login', (SELECT a.senha_sha256 FROM auth.users a WHERE a.id = u.id))::text
      FROM public.usuarios u WHERE lower(u.email) = {lit(email)}), 'null')"""))


def seed_person(email, tipo, funcao=None, nome='Pessoa sintética'):
    uid = str(uuid.uuid4())
    psql(f"""INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ({lit(uid)}, {lit(email)}, now());
INSERT INTO public.usuarios (id, nome, email, funcao) VALUES ({lit(uid)}, {lit(nome)}, {lit(email)}, {lit(tipo)});
INSERT INTO sgtca.contas_acesso (id_usuario, troca_senha_pendente, origem) VALUES ({lit(uid)}, false, 'inicializacao');""")
    if funcao:
        psql(f"INSERT INTO sgtca.atribuicoes_funcoes (id_usuario, funcao_codigo, motivo_concessao) VALUES "
             f"({lit(uid)}, {lit(funcao)}, 'Atribuição sintética para o ensaio')")
    return uid


def events(action):
    return int(one(f"SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao = {lit(action)} "
                   "AND ator_tipo = 'migracao' AND ator_referencia = 'sgtca-contas-teste'"))


def main():
    identity = psql("SELECT current_user || '|' || inet_server_addr() || '|' || inet_server_port()", 'postgres')
    assert identity.split('|')[0] == USER and identity.split('|')[1].startswith('127.0.0.1'), identity
    psql(ROLE_SETUP, 'postgres')
    psql(f'CREATE DATABASE {DATABASE};', 'postgres')
    try:
        scenario()
    finally:
        psql(f'DROP DATABASE IF EXISTS {DATABASE} WITH (FORCE);', 'postgres', check=False)
    print(json.dumps({'banco': DATABASE, 'verificacoes': len(checks), 'resultado': 'ok'}, ensure_ascii=False))


def scenario():
    psql((ROOT / 'database' / 'tests' / 'local-platform.sql').read_text())
    psql("SET sgtca.allow_destructive_bootstrap='yes';\n" + (ROOT / 'sgtca_infraestrutura.sql').read_text())
    psql((ROOT / 'rpc_inscrever_aluno.sql').read_text())
    for file in sorted((ROOT / 'database' / 'migrations').glob('[0-9]' * 12 + '_*.sql')):
        psql(file.read_text())
    # Superfície mínima do Auth usada pelo utilitário (o Supabase real tem mais colunas).
    psql("""CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz,
  deleted_at timestamptz, banned_until timestamptz, senha_sha256 text);""")
    print(f'Banco {DATABASE}: baseline e migrações aplicadas.')

    for email in ('admin.teste@example.test', 'gestor.teste@example.test'):
        seed_person(email, 'admin', 'gestor_permissoes')
    seed_person('aluno.teste@example.test', 'aluno', 'aluno')
    unidade = one("INSERT INTO sgtca.unidades_academicas (codigo, nome) VALUES ('ESC', 'Escola sintética') RETURNING id")
    psql(f"INSERT INTO sgtca.etapas_academicas (id_unidade, codigo, nome) VALUES ({lit(unidade)}, 'EM', "
             "'Ensino Médio')")
    ef = one(f"INSERT INTO sgtca.etapas_academicas (id_unidade, codigo, nome) VALUES ({lit(unidade)}, 'EF2', "
             "'Ensino Fundamental II') RETURNING id")
    psql(f"INSERT INTO sgtca.turmas_permanentes (id_etapa, serie_codigo) VALUES ({lit(ef)}, '9')")

    work = Path(tempfile.mkdtemp(prefix='contas-teste-'))
    tool, shim = load_tool(work)
    check('a cadeia oficial no banco tem os nomes e os hashes de pg_get_functiondef fixados no utilitário',
          [tuple(i) for i in tool.check_environment()['cadeia']] == sorted(tool.OFFICIAL_DELETE_CHAIN.items()))
    check('a cadeia da exclusão oficial no banco é a esperada pelo utilitário',
          json.loads(one("SELECT to_jsonb(ARRAY(SELECT proname::text FROM pg_proc WHERE proname LIKE "
                         "'%painel_excluir_conta%' ORDER BY 1))")) == sorted(tool.OFFICIAL_DELETE_CHAIN))

    # ------------------------------------------------ criar em lote
    p1 = 'Lote-Sint3tico#Senha'
    secrets_seen.add(p1)
    batch = write(work / 'lote.csv',
                  'nome,email,papel,etapa,turma,senha,funcoes\n'
                  'Aluna Um,aluna.um@example.test,aluno,EM,1EM,,\n'
                  'Aluno Dois,aluno.dois@example.test,aluno,Ensino Médio,SERIE-1EM,' + p1 + ',\n'
                  'Aluno Tres,aluno.tres@example.test,aluno,EF2,9,,\n'
                  "Prof O'Hara,prof.um@example.test,professor,,,,\n"
                  'Coord Um,coord.um@example.test,coordenacao,,,,secretaria\n')
    out = str(work / 'senhas.csv')
    code, stdout, stderr = run_tool(tool, ['criar-lote', '--entrada', batch, '--senhas-saida', out,
                                           '--motivo', 'Ensaio local do lote', '--simular'])
    check('criar-lote sem turma da etapa: recusa com erro claro e sugere --criar-turmas',
          code == 1 and 'não existe' in stderr and '--criar-turmas' in stderr, stderr)
    code, stdout, stderr = run_tool(tool, ['criar-lote', '--entrada', batch, '--senhas-saida', out, '--criar-turmas',
                                           '--motivo', 'Ensaio local do lote', '--simular'])
    check('criar-lote --simular: plano com turma a criar, nada gravado, arquivo de senhas não criado',
          code == 0 and 'turma 1EM (criar)' in stdout and 'turma 9 (usar)' in stdout and account('aluna.um@example.test') is None
          and not Path(out).exists(), stdout + stderr)
    (work / 'lote.csv').chmod(0o644)
    code, _, stderr = run_tool(tool, ['criar-lote', '--entrada', batch, '--senhas-saida', out, '--criar-turmas',
                                      '--motivo', 'Ensaio local do lote', '--aplicar', '--confirmar'])
    check('criar-lote: entrada com senha precisa de modo 600', code == 1 and 'modo 600' in stderr, stderr)
    (work / 'lote.csv').chmod(0o600)
    code, _, stderr = run_tool(tool, ['criar-lote', '--entrada', batch, '--criar-turmas',
                                      '--motivo', 'Ensaio local do lote', '--aplicar', '--confirmar'])
    check('criar-lote: senha gerada exige --senhas-saida', code == 1 and '--senhas-saida' in stderr, stderr)
    code, stdout, stderr = run_tool(tool, ['criar-lote', '--entrada', batch, '--senhas-saida', out, '--criar-turmas',
                                           '--motivo', 'Ensaio local do lote', '--aplicar', '--confirmar'])
    check('criar-lote --aplicar: 5 contas criadas', code == 0 and 'Lote concluído: 5' in stdout, stdout + stderr)
    info = os.stat(out)
    generated = dict(line.split(',', 1) for line in Path(out).read_text().splitlines()[1:])
    secrets_seen.update(generated.values())
    check('arquivo de senhas: modo 600, só as 4 geradas (a do arquivo de entrada não é repetida)',
          info.st_mode & 0o777 == 0o600 and sorted(generated) == ['aluna.um@example.test', 'aluno.tres@example.test',
                                                                  'coord.um@example.test', 'prof.um@example.test'])
    a1, a2, a3 = (account(e) for e in ('aluna.um@example.test', 'aluno.dois@example.test', 'aluno.tres@example.test'))
    prof, coord = account('prof.um@example.test'), account('coord.um@example.test')
    check('aluno: tipo, função acadêmica, matrícula na turma da etapa (criada pela ferramenta) e troca obrigatória',
          a1['tipo'] == 'aluno' and a1['funcoes'] == ['aluno'] and a1['turma'] == '1EM' and a1['troca'] is True
          and a2['turma'] == '1EM' and a3['turma'] == '9', [a1, a2, a3])
    check('senhas no Auth: a do arquivo de entrada e as geradas conferem',
          a2['login'] == sha(p1) and a1['login'] == sha(generated['aluna.um@example.test']))
    check("professor (nome com apóstrofo) e coordenação: funções pelo mesmo caminho do sgtca-admin-conta/sgtca-acessos",
          prof['nome'] == "Prof O'Hara" and prof['funcoes'] == ['professor_orientador']
          and coord['tipo'] == 'admin' and coord['funcoes'] == ['coordenacao', 'secretaria'])
    check('auditoria da criação: conta, funções, turma e matrículas, ator migracao/sgtca-contas-teste',
          events('conta.criada') == 5 and events('funcao.concedida') == 6
          and events('estrutura.turma_permanente_ativada') == 1 and events('estrutura.matricula_permanente_alterada') == 3)
    code, _, stderr = run_tool(tool, ['criar-lote', '--entrada', batch, '--senhas-saida', str(work / 'outra.csv'),
                                      '--criar-turmas', '--motivo', 'Ensaio local do lote', '--aplicar', '--confirmar'])
    check('criar-lote repetido: e-mails já cadastrados são recusados antes de qualquer criação',
          code == 1 and 'já cadastrados' in stderr and not (work / 'outra.csv').exists(), stderr)

    # Falha no banco depois do Auth: compensação apaga o login e o arquivo de senhas vazio.
    psql("UPDATE sgtca.funcoes_institucionais SET ativa = false WHERE codigo = 'secretaria'")
    batch2 = write(work / 'lote2.json', json.dumps([{'nome': 'Sec Um', 'email': 'sec.um@example.test',
                                                     'papel': 'secretaria'}]))
    code, _, stderr = run_tool(tool, ['criar-lote', '--entrada', batch2, '--senhas-saida', str(work / 's2.csv'),
                                      '--motivo', 'Ensaio da compensação', '--aplicar', '--confirmar'])
    check('falha no banco: login compensado no Auth, nenhum cadastro, arquivo de senhas removido',
          code == 1 and 'SGTCA_FUNCAO_INDISPONIVEL' in stderr and account('sec.um@example.test') is None
          and one("SELECT count(*) FROM auth.users WHERE email = 'sec.um@example.test'") == '0'
          and not (work / 's2.csv').exists(), stderr)
    psql("UPDATE sgtca.funcoes_institucionais SET ativa = true WHERE codigo = 'secretaria'")
    code, _, stderr = run_tool(tool, ['criar-lote', '--entrada', write(work / 'lote3.json', json.dumps(
        [{'nome': 'Real', 'email': 'alguem@gmail.com', 'papel': 'aluno'}])), '--senhas-saida', str(work / 's3.csv'),
        '--motivo', 'Ensaio de domínio real', '--simular'])
    check('criar-lote recusa e-mail não sintético', code == 1 and 'sintéticas' in stderr, stderr)

    # ------------------------------------------------ definir senha
    p2 = 'Nova-Senha-Sintetica-42'
    secrets_seen.add(p2)
    before = json.loads(one("SELECT json_build_object('g', geracao) FROM sgtca.contas_acesso c JOIN public.usuarios u "
                            "ON u.id = c.id_usuario WHERE u.email = 'aluna.um@example.test'"))
    code, stdout, stderr = run_tool(tool, ['definir-senha', '--email', 'aluna.um@example.test', '--senha-stdin',
                                           '--sem-troca-obrigatoria', '--motivo', 'Ensaio de senha',
                                           '--aplicar', '--confirmar'], stdin=p2 + '\n')
    a1 = account('aluna.um@example.test')
    after = json.loads(one("SELECT json_build_object('g', geracao, 'cut', sessoes_validas_desde < now() + interval '2 s') "
                           "FROM sgtca.contas_acesso c JOIN public.usuarios u ON u.id = c.id_usuario "
                           "WHERE u.email = 'aluna.um@example.test'"))
    check('definir-senha (stdin): Auth atualizado, troca desligada, geração +1, sessões cortadas, auditado',
          code == 0 and a1['login'] == sha(p2) and a1['troca'] is False and after['g'] == before['g'] + 1
          and after['cut'] is True and events('conta.senha_definida') == 1, stdout + stderr)
    p3 = 'Arquivo-Senha-Sint-77'
    secrets_seen.add(p3)
    pw_file = write(work / 'senha.txt', p3 + '\n', 0o644)
    code, _, stderr = run_tool(tool, ['definir-senha', '--email', 'prof.um@example.test', '--senha-arquivo', pw_file,
                                      '--troca-obrigatoria', '--motivo', 'Ensaio de senha', '--aplicar', '--confirmar'])
    check('definir-senha: arquivo de senha com modo 644 é recusado', code == 1 and 'modo 600' in stderr, stderr)
    os.symlink(pw_file, work / 'link.txt')
    code, _, stderr = run_tool(tool, ['definir-senha', '--email', 'prof.um@example.test', '--senha-arquivo',
                                      str(work / 'link.txt'), '--troca-obrigatoria', '--motivo', 'Ensaio de senha',
                                      '--simular'])
    check('definir-senha: link simbólico é recusado', code == 1 and 'link simbólico' in stderr, stderr)
    os.chmod(pw_file, 0o600)
    code, _, stderr = run_tool(tool, ['definir-senha', '--email', 'prof.um@example.test', '--senha-arquivo', pw_file,
                                      '--troca-obrigatoria', '--motivo', 'Ensaio de senha', '--aplicar', '--confirmar'])
    prof = account('prof.um@example.test')
    check('definir-senha (arquivo 600): Auth atualizado e troca obrigatória ligada',
          code == 0 and prof['login'] == sha(p3) and prof['troca'] is True, stderr)
    code, _, stderr = run_tool(tool, ['definir-senha', '--email', 'prof.um@example.test', '--senha-stdin',
                                      '--troca-obrigatoria', '--motivo', 'Ensaio de senha', '--simular'],
                               stdin='curta1\n')
    check('definir-senha: senha fraca recusada pelas regras da aplicação', code == 1 and '12 caracteres' in stderr)
    code, _, stderr = run_tool(tool, ['definir-senha', '--email', 'pessoa@gmail.com', '--senha-stdin',
                                      '--troca-obrigatoria', '--motivo', 'Ensaio de senha', '--simular'], stdin=p2)
    check('definir-senha: só contas sintéticas', code == 1 and 'sintéticas' in stderr, stderr)
    p4 = 'Coord-Senha-Sintetica-9'
    secrets_seen.add(p4)
    base_args = ['definir-senha', '--email', 'coord.um@example.test', '--senha-stdin', '--troca-obrigatoria',
                 '--motivo', 'Ensaio de conta privilegiada', '--aplicar', '--confirmar']
    code, _, stderr = run_tool(tool, base_args, stdin=p4)
    check('definir-senha: conta de gestão recusada sem --permitir-privilegiada',
          code == 1 and '--permitir-privilegiada' in stderr and account('coord.um@example.test')['login'] != sha(p4), stderr)
    code, _, stderr = run_tool(tool, base_args + ['--permitir-privilegiada'], stdin=p4)
    check('definir-senha: conta de gestão aceita com --permitir-privilegiada',
          code == 0 and account('coord.um@example.test')['login'] == sha(p4), stderr)
    seed_person('aud.um@example.test', 'admin', 'auditoria')
    code, _, stderr = run_tool(tool, ['definir-senha', '--email', 'aud.um@example.test', '--senha-stdin',
                                      '--troca-obrigatoria', '--motivo', 'Ensaio de auditoria', '--simular'], stdin=p4)
    check('definir-senha: conta com função auditoria também é privilegiada', code == 1 and 'privilegiada' in stderr)

    # ------------------------------------------------ excluir
    for target in ('admin.teste@example.test', 'coord.um@example.test', 'nao.existe@example.test'):
        code, stdout, stderr = run_tool(tool, ['excluir', '--email', target, '--email', 'aluno.tres@example.test',
                                               '--motivo', 'Ensaio de exclusão', '--aplicar', '--confirmar'])
        check(f'excluir recusa o lote inteiro com {target} (protegida/admin/inexistente)',
              code == 1 and 'nada foi alterado' in stderr and account('aluno.tres@example.test')['ativo'] is True,
              stdout + stderr)
    psql("INSERT INTO sgtca.guias_vistos (id_usuario, guia) SELECT id, 'aluno' FROM public.usuarios "
         "WHERE email = 'aluno.tres@example.test'")
    odd = seed_person('login.outro@example.test', 'aluno', 'aluno')
    psql(f"UPDATE auth.users SET email = 'diferente@example.test' WHERE id = {lit(odd)}")
    code, stdout, stderr = run_tool(tool, ['excluir', '--email', 'login.outro@example.test', '--motivo',
                                           'Ensaio de login divergente', '--aplicar', '--confirmar'])
    check('excluir: login do cadastro com outro e-mail (achado pelo id) é inconsistente e recusado',
          code == 1 and 'outro e-mail' in stdout and account('login.outro@example.test')['ativo'] is True
          and auth_row(odd), stdout + stderr)
    psql(f"UPDATE auth.users SET email = 'login.outro@example.test' WHERE id = {lit(odd)}")
    uid3 = account('aluno.tres@example.test')['id']
    code, stdout, _ = run_tool(tool, ['excluir', '--email', 'aluno.tres@example.test', '--motivo', 'Ensaio de exclusão',
                                      '--simular'])
    check('excluir --simular: mostra a ação completa e não altera nada',
          code == 0 and 'completa' in stdout and account('aluno.tres@example.test')['ativo'] is True, stdout)
    code, stdout, stderr = run_tool(tool, ['excluir', '--email', 'Aluno.Tres@example.test', '--motivo',
                                           'Ensaio de exclusão', '--aplicar', '--confirmar'])
    gone = json.loads(one(f"SELECT json_build_object('email', email, 'nome', nome, 'ativo', ativo, "
                          f"'funcoes', (SELECT count(*) FROM sgtca.atribuicoes_funcoes WHERE id_usuario = u.id "
                          f"AND revogada_em IS NULL AND (fim_em IS NULL OR fim_em > now())), "
                          f"'guias', (SELECT count(*) FROM sgtca.guias_vistos WHERE id_usuario = u.id)) "
                          f"FROM public.usuarios u WHERE id = {lit(uid3)}"))
    check('excluir: cadastro anonimizado e inativo (como o painel), funções encerradas, guias apagados, login apagado',
          code == 0 and gone['email'] == 'excluida+' + uid3.replace('-', '') + '@sgtca.invalid'
          and gone['nome'] == 'Conta excluída' and gone['ativo'] is False and gone['funcoes'] == 0
          and gone['guias'] == 0 and not auth_row(uid3), stdout + stderr)
    revoked = json.loads(one(f"SELECT json_agg(json_build_object('em', revogada_em IS NOT NULL, 'por', revogada_por)) "
                             f"FROM sgtca.atribuicoes_funcoes WHERE id_usuario = {lit(uid3)}"))
    check('excluir: como a 071, cada atribuição recebe revogada_em e revogada_por',
          revoked and all(r['em'] and r['por'] == uid3 for r in revoked), revoked)
    check('excluir: auditoria conta.excluida e conta.login_excluido',
          events('conta.excluida') == 1 and events('conta.login_excluido') == 1)
    code, stdout, stderr = run_tool(tool, ['criar-lote', '--entrada', write(work / 'lote4.json', json.dumps(
        [{'nome': 'Aluno Tres', 'email': 'aluno.tres@example.test', 'papel': 'aluno', 'etapa': 'EF2', 'turma': '9'}])),
        '--senhas-saida', str(work / 's4.csv'), '--motivo', 'Recriar após exclusão', '--aplicar', '--confirmar'])
    secrets_seen.update(dict(line.split(',', 1) for line in (work / 's4.csv').read_text().splitlines()[1:]).values())
    check('o e-mail excluído pode ser recriado', code == 0 and account('aluno.tres@example.test')['ativo'] is True,
          stdout + stderr)

    # Falha do Auth ao apagar: login bloqueado, cadastro já anonimizado; nova execução retoma.
    uid1 = account('aluna.um@example.test')['id']
    FakeAuth.fail_delete = 1
    code, _, stderr = run_tool(tool, ['excluir', '--email', 'aluna.um@example.test', '--motivo', 'Ensaio de retomada',
                                      '--aplicar', '--confirmar'])
    row = json.loads(auth_row(uid1))
    check('Auth recusou apagar: login bloqueado e mensagem de retomada',
          code == 1 and 'Repita' in stderr and row['banned_until'] is not None, stderr)
    code, stdout, stderr = run_tool(tool, ['excluir', '--email', 'aluna.um@example.test', '--motivo',
                                           'Ensaio de retomada', '--aplicar', '--confirmar'])
    check('retomada: só o login é apagado (cadastro já anonimizado)',
          code == 0 and 'so_login' in stdout and not auth_row(uid1) and events('conta.excluida') == 2, stdout + stderr)

    # Conta real (não sintética), como a 67@gmail.com do servidor de teste.
    real = seed_person('67@gmail.com', 'aluno', 'aluno')
    code, _, stderr = run_tool(tool, ['excluir', '--email', '67@gmail.com', '--motivo', 'Ensaio não sintético',
                                      '--aplicar', '--confirmar'])
    check('não sintético sem a flag: recusado', code == 1 and 'não sintético' in stdout_or(stderr), stderr)
    code, _, stderr = run_tool(tool, ['excluir', '--email', '67@gmail.com', '--permitir-nao-sintetico',
                                      '--motivo', 'Ensaio não sintético', '--aplicar', '--confirmar'])
    check('não sintético com a flag mas sem repetir o e-mail: recusado', code == 1 and auth_row(real), stderr)
    code, _, stderr = run_tool(tool, ['excluir', '--email', '67@gmail.com', '--permitir-nao-sintetico',
                                      '--repetir-email', '68@gmail.com', '--motivo', 'Ensaio não sintético',
                                      '--aplicar', '--confirmar'])
    check('não sintético com o e-mail repetido errado: recusado', code == 2 and auth_row(real), stderr)
    code, stdout, stderr = run_tool(tool, ['excluir', '--email', '67@gmail.com', '--permitir-nao-sintetico',
                                           '--repetir-email', '67@gmail.com', '--motivo', 'Ensaio não sintético',
                                           '--aplicar', '--confirmar'])
    check('não sintético com a flag e o e-mail repetido: excluído', code == 0 and not auth_row(real), stdout + stderr)

    # ------------------------------------------------ travas, guarda de modo e ambiente
    import fcntl
    with open(tool.RESET_LOCK, 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        code, _, stderr = run_tool(tool, ['excluir', '--email', 'prof.um@example.test', '--motivo', 'Ensaio da trava',
                                          '--aplicar', '--confirmar'])
        check('limpeza em andamento (trava exclusiva): alteração recusada', code == 1 and 'limpeza' in stderr, stderr)
        code, _, _ = run_tool(tool, ['excluir', '--email', 'prof.um@example.test', '--motivo', 'Ensaio da trava',
                                     '--simular'])
        check('--simular não depende da trava', code == 0)
    shim.mode = 'production'
    calls = len(sql_log)
    code, _, _ = run_tool(tool, ['excluir', '--email', 'prof.um@example.test', '--motivo', 'Ensaio do modo',
                                 '--simular'])
    check('fora do modo study a guarda de modo interrompe antes do banco', code == 1 and 'modo de teste' in out_log[-1]
          and len(sql_log) == calls)
    shim.mode = 'study'
    psql("UPDATE public.usuarios SET ativo = false WHERE email = 'admin.teste@example.test'")
    code, _, stderr = run_tool(tool, ['excluir', '--email', 'prof.um@example.test', '--motivo', 'Ensaio do ambiente',
                                      '--simular'])
    check('sem a conta admin.teste ativa o banco não é tratado como teste', code == 1 and 'não é o METIS' in stderr)
    psql("UPDATE public.usuarios SET ativo = true WHERE email = 'admin.teste@example.test'")

    # ------------------------------------------------ sgtca-teste aceita os cadastros anonimizados
    reset_checks()

    # ------------------------------------------------ nenhuma senha vazou
    blobs = [' '.join(map(str, a)) for a in argv_log] + sql_log + out_log
    check('nenhuma senha aparece em argumentos de processo, SQL enviado ao banco ou saída do utilitário',
          all(s not in b for s in secrets_seen for b in blobs) and len(secrets_seen) >= 7)



def load_reset_tool():
    """sgtca-teste com o docker exec trocado pelo psql local (só as consultas de inventário de contas)."""
    sys.dont_write_bytecode = True
    path = ROOT / 'deploy' / 'sbin' / 'sgtca-teste'
    loader = importlib.machinery.SourceFileLoader('sgtca_teste', str(path))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    real = subprocess
    base = ['/usr/bin/docker', 'exec', '-i', 'sgtca-db', 'psql', '-XwqAt', '-U', 'supabase_admin', '-d', 'postgres']

    dump = ['/usr/bin/docker', 'exec', 'sgtca-db', 'pg_dump', '-w', '-U', 'supabase_admin', '-d', 'postgres']

    class Shim:
        DEVNULL, PIPE, SubprocessError = real.DEVNULL, real.PIPE, real.SubprocessError

        @staticmethod
        def run(args, **kwargs):
            args = list(args)
            kwargs['env'] = {**kwargs.get('env', {}), **PG_ENV}
            if args == ['/usr/local/sbin/sgtca-mode-guard']:
                return real.CompletedProcess(args, 0)
            if args[:len(base)] == base:
                local = ['psql', '-XwqAt', '-h', HOST, '-p', PORT, '-U', USER, '-d', DATABASE]
                return real.run(local + args[len(base):], **kwargs)
            if args[:len(dump)] == dump:
                return real.run(['pg_dump', '-h', HOST, '-p', PORT, '-U', USER, '-d', DATABASE] + args[len(dump):],
                                **kwargs)
            if args[:2] == ['/usr/local/sbin/sgtca-db', 'restore-app']:
                # Equivalente local do restore-app: o dump exclui os dados das tabelas de uso, então elas voltam vazias.
                tables = module.reset_tables(False)
                psql('BEGIN; SET LOCAL session_replication_role = replica;\n'
                     + ''.join(f'DELETE FROM {t};\n' for t in tables) + 'COMMIT;')
                Shim.restored = True
                return real.CompletedProcess(args, 0)
            raise AssertionError(f'chamada inesperada no ensaio: {args[:3]}')
    module.subprocess = Shim
    return module


def reset_checks():
    reset = load_reset_tool()
    for email in reset.KEPT_ACCOUNTS:
        if account(email) is None:
            seed_person(email, 'admin' if email.split('.')[0] in ('admin', 'auditoria', 'coordenacao', 'gestor',
                                                                  'secretaria') else email.split('.')[0])
    plan = reset.account_plan()
    anon = [e for e in plan['anonimizadas']]
    check('sgtca-teste: os 3 cadastros anonimizados pela exclusão contam à parte (mantidos), fora de remover e de '
          'cadastro_sem_login', len(anon) == 3 and all(e.endswith('@sgtca.invalid') for e in anon)
          and not set(anon) & set(plan['remover'] + plan['cadastro_sem_login']), plan)
    try:
        reset.ensure_plan(plan, False)
        ok = True
    except reset.ResetError:
        ok = False
    check('sgtca-teste: o reset comum não é mais bloqueado pelos anonimizados', ok, plan)

    def blocked(label, sql):
        uid = str(uuid.uuid4())
        psql(sql.format(uid=lit(uid), email=lit('excluida+' + uid.replace('-', '') + '@sgtca.invalid'),
                        other=lit('excluida+' + uuid.uuid4().hex + '@sgtca.invalid')))
        plan = reset.account_plan()
        try:
            reset.ensure_plan(plan, False)
            refused = False
        except reset.ResetError:
            refused = True
        check(f'sgtca-teste: formato imitado {label} não conta como anonimizado e bloqueia',
              refused and len(plan['anonimizadas']) == 3, plan)
        psql(f"DELETE FROM sgtca.contas_acesso WHERE id_usuario = {lit(uid)}; DELETE FROM auth.users WHERE id = {lit(uid)};"
             f" DELETE FROM public.usuarios WHERE id = {lit(uid)};")
    ins = "INSERT INTO public.usuarios (id, nome, email, funcao, ativo) VALUES ({uid}, 'Conta excluída', {email}, 'aluno', {ativo});"
    blocked('(id de outra conta)', ins.replace('{email}', '{other}').replace('{ativo}', 'false'))
    blocked('(ativo)', ins.replace('{ativo}', 'true'))
    blocked('(com login no Auth)', ins.replace('{ativo}', 'false')
            + " INSERT INTO auth.users (id, email) VALUES ({uid}, {email});")
    blocked('(maiúsculas no hexadecimal)', ins.replace('{email}', '{email}::text').replace('{ativo}', 'false')
            .replace("{email}::text", "upper({email})"))
    blocked('(outro domínio)', ins.replace('{ativo}', 'false').replace('{email}', "replace({email}, '.invalid', '.invalid.com')"))
    reset_end_to_end(reset)


def reset_end_to_end(reset):
    """Excluir pela ferramenta e depois sgtca-teste reset --simular e --aplicar (sem systemd, Docker e volumes:
    só essas partes são simuladas; inventário, plano de contas, dump, limpeza e conferências rodam de verdade)."""
    work = Path(tempfile.mkdtemp(prefix='reset-teste-'))
    psql("""CREATE TABLE IF NOT EXISTS storage.objects (id uuid DEFAULT gen_random_uuid(), bucket_id text, name text);
CREATE TABLE IF NOT EXISTS storage.s3_multipart_uploads (id text);
CREATE TABLE IF NOT EXISTS storage.s3_multipart_uploads_parts (id text);
INSERT INTO storage.buckets (id, name) VALUES ('acervo-tca', 'acervo-tca'), ('documentos-tca', 'documentos-tca')
ON CONFLICT (id) DO NOTHING;""")
    reset.BACKUPS = work
    reset.LOCK_FILE = str(work / 'reset.lock')
    for name in ('ensure_layout', 'units', 'pause_jobs', 'ensure_stack_health', 'check_metis'):
        setattr(reset, name, lambda *a, **k: None)
    reset.state = lambda unit: 'active'
    reset.admin_credential = lambda: SERVICE_KEY

    def checkpoint(path, manifest):
        manifest['status'] = 'recuperavel'
        reset.save_manifest(path, manifest)
    reset.create_checkpoint = checkpoint

    def no_rollback(*args, **kwargs):
        raise AssertionError('o ensaio não deveria reverter')
    reset.restore_checkpoint = no_rollback
    psql("INSERT INTO sgtca.guias_vistos (id_usuario, guia) SELECT id, 'aluno' FROM public.usuarios "
         "WHERE email = 'aluno.teste@example.test' ON CONFLICT DO NOTHING")
    anon_before = int(one("SELECT count(*) FROM public.usuarios WHERE email LIKE 'excluida+%@sgtca.invalid'"))

    def run_reset(argv):
        out, err = io.StringIO(), io.StringIO()
        old = sys.argv
        sys.argv = ['sgtca-teste', *argv]
        code = 0
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                try:
                    reset.main()
                except reset.ResetError as error:
                    print(error, file=sys.stderr)
                    code = 1
                except SystemExit as error:
                    code = error.code if isinstance(error.code, int) else 1
        finally:
            sys.argv = old
        return code, out.getvalue(), err.getvalue()

    code, stdout, stderr = run_reset(['reset', '--simular'])
    check('ponta a ponta: depois de excluir, sgtca-teste reset --simular passa e lista guias_vistos a esvaziar',
          code == 0 and 'sgtca.guias_vistos' in stdout, stdout + stderr)
    code, stdout, stderr = run_reset(['reset', '--aplicar', '--confirmar'])
    remaining = int(one("SELECT count(*) FROM public.usuarios WHERE email LIKE 'excluida+%@sgtca.invalid'"))
    check('ponta a ponta: sgtca-teste reset --aplicar conclui, esvazia os dados de uso e mantém os anonimizados',
          code == 0 and 'Limpeza concluída' in stdout and getattr(reset.subprocess, 'restored', False)
          and one('SELECT count(*) FROM sgtca.guias_vistos') == '0' and remaining == anon_before >= 3
          and one("SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao = 'teste.ambiente_limpo'") == '1'
          and one("SELECT count(*) FROM sgtca.eventos_auditoria WHERE acao = 'conta.excluida'") != '0',
          stdout + stderr)
    reset.ensure_plan(reset.account_plan(), False)

def stdout_or(text):
    return text + ''.join(out_log[-1:])


if __name__ == '__main__':
    os.umask(0o077)
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), AuthHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    FakeAuth.port = server.server_address[1]
    try:
        main()
    finally:
        server.shutdown()
