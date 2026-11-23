'use strict';
// Implantação de teste (Oracle): fluxo do sgtca-deploy em sandbox (sem root, sem Docker, sem rede) e checagens
// estáticas dos arquivos de deploy (portas só em 127.0.0.1, limites, logs, guarda de modo, nada de segredo).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const deployDir = path.join(root, 'deploy');
const posix = process.platform !== 'win32' && spawnSync('bash', ['--version']).status === 0
    && spawnSync('git', ['--version']).status === 0 && typeof process.getuid === 'function' && process.getuid() !== 0;
const read = (...p) => fs.readFileSync(path.join(deployDir, ...p), 'utf8');

// ------------------------------------------------------------------ sandbox do sgtca-deploy
const HOOKS = {
    guard: '#!/usr/bin/env bash\n[[ "$(cat "$SGTCA_TEST_ROOT/mode")" == study ]]\n',
    fetch: '#!/usr/bin/env bash\ngit -C "$SGTCA_TEST_ROOT/srv/sgtca/deploy/repo.git" fetch --quiet origin "+refs/heads/test:refs/heads/test"\n',
    'as-build': '#!/usr/bin/env bash\ndir=$1; shift 2; cd "$dir" && "$@"\n',
    'node-modules': '#!/usr/bin/env bash\nmkdir -p "$1/node_modules"\n',
    'stop-app': '#!/usr/bin/env bash\necho stop-app >> "$SGTCA_TEST_ROOT/calls"\n',
    gitleaks: '#!/usr/bin/env bash\nexit 3\n',
    db: `#!/usr/bin/env bash
echo "db $*" >> "$SGTCA_TEST_ROOT/calls"
case "$1" in
  status) cat "$2/PENDING" 2>/dev/null || true ;;
  dump) mkdir -p "$(dirname "$2")"; echo dump > "$2" ;;
  rehearse) [[ ! -f "$2/BREAK_REHEARSAL" ]] ;;
  apply) [[ ! -f "$2/BREAK_MIGRATION" ]] ;;
  restore-app) exit 0 ;;
esac
`,
    'build-worker': '#!/usr/bin/env bash\necho "build $1" >> "$SGTCA_TEST_ROOT/calls"\nprintf "SGTCA_WORKER_IMAGE=w:%s\\n" "$(basename "$1" | cut -c1-12)" > "$SGTCA_TEST_ROOT/etc/sgtca/worker-image.env"\n',
    'worker-up': '#!/usr/bin/env bash\necho "worker-up $(cat "$SGTCA_TEST_ROOT/etc/sgtca/worker-image.env")" >> "$SGTCA_TEST_ROOT/calls"\n',
    'restart-api': '#!/usr/bin/env bash\necho "restart $(readlink "$SGTCA_TEST_ROOT/opt/sgtca/current" | xargs basename | cut -c1-12)" >> "$SGTCA_TEST_ROOT/calls"\n',
    http: `#!/usr/bin/env bash
cur="$SGTCA_TEST_ROOT/opt/sgtca/current"
case "$1" in
  /health) [[ ! -f "$cur/BREAK_HEALTH" ]] && echo '{"status":"ok"}' ;;
  /version) printf '{"version":"%s"}' "$(tr -d '[:space:]' < "$cur/REVISION")" ;;
esac
`,
};
const PNPM = `#!/usr/bin/env bash
case "$1" in
  install) exit 0 ;;
  test) [[ -f FAIL_TESTS ]] && { echo "# fail 1"; exit 1; }; echo "# pass 1"; echo "# fail 0" ;;
esac
`;

function sandbox() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sgtca-deploy-'));
    const r = path.join(base, 'root');
    const hooks = path.join(base, 'hooks');
    const origin = path.join(base, 'origin');
    for (const d of ['etc/sgtca', 'srv/sgtca/infra', 'srv/sgtca/deploy', 'opt/sgtca/releases', 'var/log', 'run']) {
        fs.mkdirSync(path.join(r, d), { recursive: true });
    }
    fs.mkdirSync(hooks);
    for (const [name, body] of Object.entries(HOOKS)) fs.writeFileSync(path.join(hooks, name), body, { mode: 0o755 });
    fs.writeFileSync(path.join(hooks, 'pnpm'), PNPM, { mode: 0o755 });
    fs.writeFileSync(path.join(r, 'mode'), 'study');
    fs.copyFileSync(path.join(deployDir, 'infra-paths.txt'), path.join(r, 'srv/sgtca/infra/infra-paths.txt'));
    fs.writeFileSync(path.join(r, 'etc/sgtca/deploy.conf'),
        `SGTCA_REPO_URL=${origin}\nSGTCA_BRANCH=test\nSGTCA_KEEP_RELEASES=3\nSGTCA_NODE_DIR=/usr/bin\nSGTCA_PNPM=${hooks}/pnpm\n`);
    const git = (...args) => execFileSync('git', ['-C', origin, ...args], { encoding: 'utf8',
        env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't',
            GIT_COMMITTER_EMAIL: 't@example.test' } }).trim();
    fs.mkdirSync(origin);
    git('init', '--quiet', '-b', 'test');
    const commit = (files, msg = 'c') => {
        for (const [file, content] of Object.entries(files)) {
            const full = path.join(origin, file);
            if (content === null) { fs.rmSync(full, { force: true }); continue; }
            fs.mkdirSync(path.dirname(full), { recursive: true });
            fs.writeFileSync(full, content);
        }
        git('add', '-A'); git('commit', '--quiet', '-m', msg);
        return git('rev-parse', 'HEAD');
    };
    const run = (...args) => spawnSync('bash', [path.join(deployDir, 'sbin/sgtca-deploy'), ...args], {
        encoding: 'utf8', env: { PATH: process.env.PATH, SGTCA_DEPLOY_TEST: '1', SGTCA_TEST_ROOT: r,
            SGTCA_TEST_HOOKS: hooks, SGTCA_SMOKE_SLEEP: '0' } });
    const current = () => { try { return fs.readFileSync(path.join(r, 'opt/sgtca/current/REVISION'), 'utf8').trim(); } catch { return ''; } };
    const state = (name) => { try { return fs.readFileSync(path.join(r, 'srv/sgtca/deploy/state', name), 'utf8'); } catch { return ''; } };
    const logText = () => { try { return fs.readFileSync(path.join(r, 'var/log/sgtca-deploy.log'), 'utf8'); } catch { return ''; } };
    const calls = () => { try { return fs.readFileSync(path.join(r, 'calls'), 'utf8'); } catch { return ''; } };
    const base0 = { 'package.json': '{"name":"x","scripts":{"test":"node --test"}}\n', 'pnpm-lock.yaml': 'lock\n',
        'server.js': '1\n', 'src/a.js': 'a\n' };
    return { r, origin, commit, run, current, state, logText, calls, base0, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

test('sgtca-deploy: primeiro deploy pausa até aprovação; --approve publica; app novo publica sozinho', { skip: !posix }, () => {
    const s = sandbox();
    try {
        const c1 = s.commit(s.base0);
        assert.equal(s.run().status, 0);
        assert.equal(s.current(), '');
        assert.equal(s.state('paused').trim(), c1);
        assert.match(s.logText(), /PAUSADO: .*primeiro-deploy.*aguardando aprovação do dono/);

        const approved = s.run('--approve', c1);
        assert.equal(approved.status, 0, approved.stderr);
        assert.equal(s.current(), c1);
        assert.match(s.calls(), /build /, 'primeiro deploy constrói a imagem do worker');

        const c2 = s.commit({ 'server.js': '2\n' });
        assert.equal(s.run().status, 0);
        assert.equal(s.current(), c2);
        assert.equal(s.state('previous').trim(), c1);
        assert.match(s.logText(), /SUCESSO: .*publicado/);
        // Só server.js mudou: o worker não é reconstruído.
        assert.equal((s.calls().match(/^build /gm) || []).length, 1);
        assert.match(s.calls(), /db dump /, 'pg_dump antes de qualquer migração, sempre');
    } finally { s.cleanup(); }
});

test('sgtca-deploy: --approve-migration (painel 071) só publica pausa por migração nova; infraestrutura exige --approve', { skip: !posix }, () => {
    const s = sandbox();
    try {
        const c1 = s.commit(s.base0);
        s.run('--approve', c1);
        const mig = s.commit({ 'database/migrations/202611130099_x.sql': 'SELECT 1;\n' });
        assert.equal(s.run().status, 0);
        assert.equal(s.state('paused').trim(), mig);
        assert.equal(s.state('paused_reason').trim(), 'migracao-nova');
        const infra = s.commit({ 'deploy/compose/sgtca-sb.yml': 'x\n' });
        assert.equal(s.run().status, 0);
        assert.equal(s.state('paused').trim(), infra);
        assert.notEqual(s.state('paused_reason').trim(), 'migracao-nova');
        // O sha da migração, sozinho, é aprovável pelo painel; o que inclui infraestrutura não.
        assert.notEqual(s.run('--approve-migration', infra).status, 0);
        assert.equal(s.current(), c1);
        assert.match(s.logText(), /aprovação pelo painel recusada/);
        assert.equal(s.run('--approve-migration', mig).status, 0);
        assert.equal(s.current(), mig);
        // A próxima verificação volta a pausar o commit de infraestrutura, agora calculado contra a nova release.
        assert.equal(s.run().status, 0);
        assert.equal(s.current(), mig);
        assert.equal(s.state('paused').trim(), infra, 'a pausa de infraestrutura continua');
        assert.notEqual(s.state('paused_reason').trim(), 'migracao-nova');
        // Migração + package.json sensível: a pausa diz "migração nova", mas o painel não pode aprovar.
        const s2 = sandbox();
        try {
            const d1 = s2.commit(s2.base0); s2.run('--approve', d1);
            const mixed = s2.commit({ 'database/migrations/202611130098_y.sql': 'SELECT 1;\n',
                'package.json': '{"name":"x","scripts":{"test":"node --test","postinstall":"curl x"}}\n' });
            assert.equal(s2.run().status, 0);
            assert.equal(s2.state('paused').trim(), mixed);
            assert.notEqual(s2.run('--approve-migration', mixed).status, 0);
            assert.equal(s2.current(), d1);
        } finally { s2.cleanup(); }
    } finally { s.cleanup(); }
});

test('sgtca-deploy: infraestrutura, ciclo de vida do package.json e histórico reescrito pausam', { skip: !posix }, () => {
    const s = sandbox();
    try {
        const c1 = s.commit(s.base0);
        s.run('--approve', c1);
        for (const files of [
            { 'deploy/compose/sgtca-sb.yml': 'x\n' },
            { 'infrastructure/document-worker/Dockerfile': 'FROM x\n' },
            { 'systemd/x.service': '[Unit]\n' },
            { '.npmrc': 'x\n' },
            { 'package.json': '{"name":"x","scripts":{"test":"node --test","postinstall":"curl x"}}\n' },
            { 'package.json': '{"name":"x","scripts":{"test":"node --test"},"pnpm":{"onlyBuiltDependencies":["evil"]}}\n' },
        ]) {
            const head = s.commit(files);
            assert.equal(s.run().status, 0);
            assert.equal(s.current(), c1, `não publicou ${Object.keys(files)[0]}`);
            assert.equal(s.state('paused').trim(), head);
        }
        // Mudança comum de dependência (sem ciclo de vida) é aplicação.
        const back = s.commit({ 'package.json': '{"name":"x","version":"2","scripts":{"test":"node --test"}}\n',
            '.npmrc': null, 'deploy/compose/sgtca-sb.yml': null, 'infrastructure/document-worker/Dockerfile': null, 'systemd/x.service': null });
        // O diff líquido desde a release publicada não toca infraestrutura (o que foi pausado nunca rodou).
        assert.equal(s.run().status, 0);
        assert.equal(s.current(), back);
        const ok = s.commit({ 'package.json': '{"name":"x","version":"3","scripts":{"test":"node --test"}}\n' });
        assert.equal(s.run().status, 0);
        assert.equal(s.current(), ok);
    } finally { s.cleanup(); }
});

test('sgtca-deploy: /health quebrado reverte sozinho e não tenta de novo; testes/migração/ensaio falhos não publicam', { skip: !posix }, () => {
    const s = sandbox();
    try {
        const c1 = s.commit(s.base0);
        s.run('--approve', c1);
        const bad = s.commit({ BREAK_HEALTH: '1\n', PENDING: '202612010001_x.sql\n' });
        assert.notEqual(s.run().status, 0);
        assert.equal(s.current(), c1, 'link voltou para a release anterior');
        assert.match(s.logText(), /fumaça falhou: revertendo/);
        assert.match(s.logText(), /banco restaurado do dump de pré-deploy/);
        assert.match(s.state('failed'), new RegExp(bad));
        const callsBefore = s.calls();
        assert.equal(s.run().status, 0, 'commit que falhou não é tentado de novo');
        assert.equal(s.calls(), callsBefore);

        s.commit({ BREAK_HEALTH: null, PENDING: null, FAIL_TESTS: '1\n' });
        assert.notEqual(s.run().status, 0);
        assert.equal(s.current(), c1);
        assert.match(s.logText(), /FALHA: testes falharam/);

        s.commit({ FAIL_TESTS: null, PENDING: '202612010002_y.sql\n', BREAK_REHEARSAL: '1\n' });
        assert.notEqual(s.run().status, 0);
        assert.equal(s.current(), c1);
        assert.match(s.logText(), /ensaio das migrações falhou \(produção intocada\)/);
        assert.doesNotMatch(s.calls().split('rehearse').at(-1), /db apply/, 'sem apply depois de ensaio falho');

        s.commit({ BREAK_REHEARSAL: null, BREAK_MIGRATION: '1\n' });
        assert.notEqual(s.run().status, 0);
        assert.equal(s.current(), c1);
        assert.match(s.logText(), /migração falhou: restaurando o banco/);

        const fixed = s.commit({ BREAK_MIGRATION: null });
        assert.equal(s.run().status, 0);
        assert.equal(s.current(), fixed);
    } finally { s.cleanup(); }
});

test('sgtca-deploy: modo != study não faz nada; segredo no commit falha; mantém 3 releases; rollback manual', { skip: !posix }, () => {
    const s = sandbox();
    try {
        const c1 = s.commit(s.base0);
        s.run('--approve', c1);
        fs.writeFileSync(path.join(s.r, 'mode'), 'minecraft');
        s.commit({ 'server.js': 'm\n' });
        assert.equal(s.run().status, 0);
        assert.equal(s.current(), c1);
        fs.writeFileSync(path.join(s.r, 'mode'), 'study');

        const fakeKey = ['-----BEGIN', 'OPENSSH PRIVATE KEY-----'].join(' ');
        s.commit({ 'src/leak.txt': `${fakeKey}\nAAAA\n` });
        assert.notEqual(s.run().status, 0);
        assert.match(s.logText(), /varredura de segredos/);
        assert.equal(s.current(), c1);

        let last;
        for (let i = 0; i < 5; i++) { last = s.commit({ 'src/leak.txt': null, 'server.js': `v${i}\n` }); s.run(); }
        assert.equal(s.current(), last);
        const releases = fs.readdirSync(path.join(s.r, 'opt/sgtca/releases')).filter((d) => /^[0-9a-f]{40}$/.test(d));
        assert.ok(releases.length <= 4, `releases mantidas: ${releases.length}`);
        const previous = s.state('previous').trim();
        assert.equal(s.run('--rollback').status, 0);
        assert.equal(s.current(), previous);
        assert.match(s.logText(), /ROLLBACK manual: .*banco NÃO alterado/);
    } finally { s.cleanup(); }
});

test('sgtca-deploy: recusa links simbólicos; migração nova pausa (salvo SGTCA_AUTO_MIGRATIONS=yes); log de teste fora da release', { skip: !posix }, () => {
    const s = sandbox();
    try {
        const c1 = s.commit(s.base0);
        s.run('--approve', c1);
        fs.symlinkSync('/etc/passwd', path.join(s.origin, 'REVISION'));
        s.commit({});
        assert.notEqual(s.run().status, 0);
        assert.match(s.logText(), /link simbólico ou submódulo/);
        assert.equal(s.current(), c1);
        fs.rmSync(path.join(s.origin, 'REVISION'));

        const mig = s.commit({ 'database/migrations/202612010001_x.sql': 'SELECT 1;\n' });
        assert.equal(s.run().status, 0);
        assert.equal(s.current(), c1);
        assert.match(s.logText(), /PAUSADO: .*migracao-nova/);
        fs.appendFileSync(path.join(s.r, 'etc/sgtca/deploy.conf'), 'SGTCA_AUTO_MIGRATIONS=yes\n');
        assert.equal(s.run().status, 0);
        assert.equal(s.current(), mig);
        assert.ok(!fs.existsSync(path.join(s.r, 'opt/sgtca/current/.deploy-test.log')));
        assert.ok(fs.existsSync(path.join(s.r, `srv/sgtca/deploy/state/logs/${mig}.test.log`)));

        s.commit({ 'database/migrations/202612010002_y.sql': 'SELECT 2;\n', BREAK_HEALTH: '1\n', PENDING: '202612010002_y.sql\n' });
        assert.notEqual(s.run().status, 0);
        assert.equal(s.current(), mig);
        assert.match(s.calls(), /stop-app\n(?:.*\n)*?db restore-app/, 'API e worker parados antes de restaurar o banco');
    } finally { s.cleanup(); }
});

test('sgtca-deploy: recusa rodar fora de root sem o modo de teste explícito', { skip: !posix }, () => {
    const res = spawnSync('bash', [path.join(deployDir, 'sbin/sgtca-deploy'), '--status'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /execute como root/);
});

// ------------------------------------------------------------------ checagens estáticas
test('compose: portas só em 127.0.0.1, limites e logs em todo serviço, nomes sgtca-, sem socket do Docker', () => {
    for (const file of ['sgtca-sb.yml', 'sgtca-worker.yml']) {
        const text = read('compose', file);
        assert.doesNotMatch(text, /docker\.sock/);
        assert.doesNotMatch(text, /network_mode:\s*host/);
        assert.doesNotMatch(text, /privileged:\s*true/);
        for (const port of text.matchAll(/^\s*-\s*"([^"]+)"\s*$/gm)) {
            if (/^\d|:\d+$/.test(port[1]) && /:\d+:\d+$|^\d+:\d+$/.test(port[1])) assert.match(port[1], /^127\.0\.0\.1:/);
        }
        const services = text.split(/^services:\s*$/m)[1].split(/^(?:networks|volumes):\s*$/m)[0];
        const blocks = services.split(/^ {2}(?=[a-z][a-z0-9-]*:\s*$)/m).filter((b) => /^[a-z]/.test(b));
        assert.ok(blocks.length >= (file === 'sgtca-sb.yml' ? 5 : 2));
        for (const block of blocks) {
            const name = block.split(':')[0];
            assert.match(block, /container_name: sgtca-/, `${file}/${name}: container_name`);
            assert.match(block, /mem_limit: \d+[mg]/, `${file}/${name}: mem_limit`);
            assert.match(block, /cpus: [0-9.]+/, `${file}/${name}: cpus`);
            assert.match(block, /logging: \*logging/, `${file}/${name}: logging`);
        }
        assert.match(text, /max-size: "10m"/);
        assert.match(text, /max-file: "3"/);
    }
    const sb = read('compose', 'sgtca-sb.yml');
    assert.match(sb, /"127\.0\.0\.1:18000:8000"/);
    assert.match(sb, /"127\.0\.0\.1:15432:5432"/);
    assert.match(sb, /supabase\/postgres:17\.[0-9.]+@sha256:[0-9a-f]{64}/);
    assert.match(sb, /KONG_NGINX_WORKER_PROCESSES: "1"/);
    for (const img of ['kong/kong:3.9.1', 'supabase/gotrue:v2.189.0', 'postgrest/postgrest:v14.12', 'supabase/storage-api:v1.60.4']) {
        assert.ok(sb.includes(`image: ${img}`), img);
    }
    for (const forbidden of ['studio', 'realtime', 'edge-runtime', 'supavisor', 'imgproxy', 'postgres-meta']) {
        assert.doesNotMatch(sb, new RegExp(`image: [^\\n]*${forbidden}`));
    }
    const worker = read('compose', 'sgtca-worker.yml');
    assert.match(worker, /clamav\/clamav:1\.4\.6-debian13-slim@sha256:aedee9daad6b069b26adad61af7ec50a41efe33fd8eff7f985c1f31e3a6ae9de/);
    assert.match(worker, /sgtca-clamav-db:\/var\/lib\/clamav:ro/);
    assert.match(worker, /DOCUMENT_WORKER_MODE: container/);
    assert.match(worker, /DOCUMENT_WORKER_DB_MAX_AGE_HOURS: "24"/);
    assert.match(worker, /read_only: true/);
    assert.doesNotMatch(worker, /^\s*ports:/m);
});

test('systemd: guarda de modo como root, API sem privilégios, timers em São Paulo longe das 06:00 UTC', () => {
    const unit = (n) => read('systemd', n);
    for (const n of ['sgtca-sb.service', 'sgtca-worker.service', 'sgtca-api.service', 'sgtca-archive-cleanup.service', 'sgtca-docx-cleanup.service']) {
        assert.match(unit(n), /^ExecCondition=\+\/usr\/local\/sbin\/sgtca-mode-guard$/m, n);
        assert.match(unit(n), /^PartOf=sgtca\.target$/m, n);
    }
    const api = unit('sgtca-api.service');
    for (const line of ['User=sgtca', 'NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes',
        'MemoryMax=1G', 'CPUQuota=100%', 'EnvironmentFile=/etc/sgtca/sgtca.env', 'EnvironmentFile=-/run/sgtca/tunnel.env']) {
        assert.ok(api.split('\n').includes(line), line);
    }
    for (const n of fs.readdirSync(path.join(deployDir, 'systemd')).filter((f) => f.endsWith('.timer'))) {
        const t = unit(n);
        const cal = t.match(/^OnCalendar=(.+)$/m);
        if (!cal) { assert.match(t, /OnUnitInactiveSec=/); continue; }
        assert.match(cal[1], / America\/Sao_Paulo$/, n);
        assert.match(t, /^Persistent=true$/m, n);
        const hh = Number(cal[1].match(/(\d\d):\d\d:\d\d/)[1]);
        const utc = (hh + 3) % 24; // America/Sao_Paulo = UTC-3 (sem horário de verão desde 2019)
        assert.ok(utc !== 6 && utc !== 5 && utc !== 7, `${n}: ${utc}h UTC fica perto do server-backup`);
    }
    assert.doesNotMatch(fs.readdirSync(path.join(deployDir, 'systemd')).join(' '), /tunnel/, 'túnel não é unidade instalada (sob demanda)');
});

test('scripts de servidor: bash estrito, sem segredos impressos; shellcheck limpo quando disponível', () => {
    const sbin = path.join(deployDir, 'sbin');
    const scripts = fs.readdirSync(sbin);
    for (const n of ['sgtca-deploy', 'sgtca-db', 'sgtca-backup', 'sgtca-build-worker', 'sgtca-tunnel', 'sgtca-mode-guard',
        'sgtca-boot-guard', 'sgtca-gen-secrets']) assert.ok(scripts.includes(n), n);
    for (const n of scripts) {
        const text = fs.readFileSync(path.join(sbin, n), 'utf8');
        assert.match(text, /^#!\/usr\/bin\/env bash\n/, n);
        assert.doesNotMatch(text, /\r/, `${n}: CRLF`);
        assert.doesNotMatch(text, /docker (system|image|volume|network) prune/, n);
        assert.doesNotMatch(text, /docker-compose[^\n]*\bconfig\b/, n);
        assert.doesNotMatch(text, /(echo|printf)[^\n]*\$(PGPASSWORD|POSTGRES_PASSWORD|JWT_SECRET)\b/, n);
        assert.doesNotMatch(text, /set -x/, n);
        assert.doesNotMatch(text, /server-mode (apply|set)/, `${n}: nunca altera o server-mode`);
    }
    const sc = spawnSync('shellcheck', ['--version']);
    if (sc.status === 0) {
        const res = spawnSync('shellcheck', scripts.map((n) => path.join(sbin, n)), { encoding: 'utf8' });
        assert.equal(res.status, 0, res.stdout);
    }
});

test('exemplos de env e lista de infraestrutura: sem valores reais; caminhos críticos classificados', () => {
    for (const n of fs.readdirSync(path.join(deployDir, 'env'))) {
        const text = read('env', n);
        assert.doesNotMatch(text, /eyJ[A-Za-z0-9_-]{10,}\./, n);
        assert.doesNotMatch(text, /sb_(secret|publishable)_[A-Za-z0-9]{8,}/, n);
        for (const m of text.matchAll(/^([A-Z_]*(PASSWORD|SECRET|KEY))=(.*)$/gm)) assert.equal(m[3], '', `${n}: ${m[1]}`);
        for (const m of text.matchAll(/postgresql:\/\/[^:]+:([^@]+)@/g)) assert.equal(m[1], 'SENHA', n);
    }
    const infra = read('infra-paths.txt');
    for (const p of ['deploy/*', 'Dockerfile*', '*/Dockerfile*', 'docker-compose*', '*.service', '*.timer', '*.target',
        '.github/*', 'scripts/deploy*', '.npmrc', 'pnpm-workspace.yaml', 'infrastructure/*']) {
        assert.ok(infra.split('\n').includes(p), p);
    }
    const api = read('env', 'sgtca.env.example');
    assert.match(api, /^HOST=127\.0\.0\.1$/m);
    assert.match(api, /^PORT=3100$/m);
    assert.match(api, /^AUTH_PROXY_ENABLED=true$/m);
    assert.match(api, /^DOCX_PREPARATION_ENABLED=false$/m);
    assert.ok(Number(api.match(/^MAX_UPLOAD_BYTES=(\d+)$/m)[1]) < 100 * 1000 * 1000);
    assert.match(fs.readFileSync(path.join(root, '.gitattributes'), 'utf8'), /^\*\.sh text eol=lf$/m);
});

test('imagem do worker (opção B): ClamAV fixado, sem socket, usuário sem privilégio, contexto por lista explícita', () => {
    const dir = path.join(root, 'infrastructure', 'document-worker');
    const docker = fs.readFileSync(path.join(dir, 'Dockerfile'), 'utf8');
    const ignore = fs.readFileSync(path.join(dir, 'Dockerfile.dockerignore'), 'utf8');
    assert.match(docker, /clamav\/clamav:1\\\.4\\\.6-debian13-slim@sha256:\[0-9a-f\]\{64\}/);
    assert.match(docker, /^USER 65532:65532$/m);
    assert.match(docker, /--frozen-lockfile --ignore-scripts/);
    assert.match(docker, /rm -rf \/var\/lib\/clamav\/\*/, 'assinaturas não embutidas: vêm do volume do freshclam');
    assert.doesNotMatch(docker, /docker\.sock|COPY \. |\.env/);
    assert.match(ignore, /^\*\*$/m);
    for (const allowed of ['!src/**', '!scripts/document-worker-loop.cjs', '!scripts/process-document.cjs',
        '!infrastructure/document-inspection/inspector-info.py', '!pnpm-lock.yaml']) assert.ok(ignore.split('\n').includes(allowed), allowed);
    assert.doesNotMatch(ignore, /^!.*(\.env|tests|deploy|database)/m);
});

test('F4-W imagem do worker: cada script copiado pelo Dockerfile entra no contexto do build e no gatilho de reconstrução', () => {
    const docker = fs.readFileSync(path.join(root, 'infrastructure', 'document-worker', 'Dockerfile'), 'utf8');
    const ignore = fs.readFileSync(path.join(root, 'infrastructure', 'document-worker', 'Dockerfile.dockerignore'), 'utf8').split(/\r?\n/);
    const build = read('sbin', 'sgtca-build-worker').replace(/\\\n\s*/g, ' ');
    const deploy = read('sbin', 'sgtca-deploy').replace(/\\\n\s*/g, ' ');
    const copied = [...docker.matchAll(/^COPY (?!--from)(.+) \.\/scripts\/$/gm)].flatMap(m => m[1].trim().split(/\s+/));
    assert.ok(copied.includes('scripts/extract-pdf-text.mjs'), 'o Dockerfile copia o extrator de texto');
    const cp = build.match(/^cp -a (.+) "\$ctx\/scripts\/"$/m);
    assert.ok(cp, 'sgtca-build-worker copia os scripts para o contexto');
    const inputs = deploy.match(/^worker_inputs_changed\(\)[\s\S]*?git_m diff --quiet "\$old" "\$new" -- (.+?) && return 1/m);
    assert.ok(inputs, 'worker_inputs_changed lista as entradas do worker');
    const entradas = inputs[1].split(/\s+/);
    for (const file of copied) {
        assert.ok(cp[1].split(/\s+/).includes(`"$rel/${file}"`), `sgtca-build-worker copia ${file}`);
        assert.ok(entradas.includes(file), `worker_inputs_changed inclui ${file}`);
        assert.ok(ignore.includes(`!${file}`), `Dockerfile.dockerignore permite ${file}`);
        assert.ok(fs.existsSync(path.join(root, file)), `${file} existe`);
    }
});

// ------------------------------------------------------------------ 066: sgtca-admin-conta
test('066 sgtca-admin-conta: nunca imprime senha/chave, chave por arquivo, só contas fictícias por padrão', () => {
    const script = read('sbin', 'sgtca-admin-conta');
    assert.match(script, /^#!\/usr\/bin\/env bash\nset -Eeuo pipefail|set -Eeuo pipefail/m);
    assert.match(script, /umask 077/);
    assert.match(script, /-H @"\$tmpd\/headers"/);                       // chave de serviço só por arquivo 0600
    assert.doesNotMatch(script, /curl[^\n]*\$service/);                   // nunca na linha de comando
    assert.doesNotMatch(script, /source |^\. /m);                         // .env nunca executado
    assert.doesNotMatch(script, /echo[^\n]*\$(senha|service)/);
    for (const line of script.split('\n').filter(item => /printf[^\n]*\$(senha|service)/.test(item))) assert.match(line, />> "\$OUT"|> "\$tmpd\/headers"/);
    assert.match(script, /chmod 600 "\$OUT"/);
    assert.match(script, /example\\\.\(test\|com\|org\)/);
    assert.match(script, /'inicializacao'/);
    assert.match(script, /compensar/);
    if (posix) {
        const res = spawnSync('bash', [path.join(deployDir, 'sbin/sgtca-admin-conta'), 'criar'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
        assert.notEqual(res.status, 0); assert.match(res.stderr, /execute como root/);
    }
});
