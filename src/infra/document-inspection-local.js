'use strict';
// Inspetor LOCAL (implantação de teste, 11/11/2026 — opção B aprovada pelo dono): o worker roda dentro do próprio
// contêiner do inspetor (ClamAV + qpdf), sem acesso ao Docker. Mesmo contrato do adaptador Docker:
//   preflight()  -> evidência do sgtca-inspector-info, ClamAV revisado e assinaturas dentro do prazo (24 h);
//   runCommand() -> só qpdf/clamscan, com os mesmos argumentos fixos e o mesmo filtro de arquivo;
//   version      -> id da imagem (informado na criação do contêiner pelo timer de atualização).
// Isolamento por varredura: subprocesso sem shell, ambiente mínimo, limites de CPU/processos (prlimit),
// tempo e saída limitados. O contêiner em si roda read-only, sem capacidades e como usuário sem privilégio.
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseInspectorEvidence, assertInspectableFile, executeBounded } = require('./document-inspection-container');

const TOOLS = Object.freeze({ qpdf: '/usr/bin/qpdf', clamscan: '/usr/bin/clamscan' });
const INFO = '/usr/local/bin/sgtca-inspector-info';
const PRLIMIT = '/usr/bin/prlimit';
// Limites por varredura: 60 s de CPU, 64 processos, sem core dump. A memória é limitada pelo contêiner
// (mem_limit), porque o ClamAV reserva muita memória virtual ao carregar as assinaturas (--as quebraria a varredura).
const LIMITS = ['--cpu=60', '--nproc=64', '--core=0'];

function createLocalDocumentInspection({ imageId, tempRoot, maxDatabaseAgeHours = 24, execute = executeBounded,
    platform = process.platform, tools = TOOLS, infoPath = INFO, prlimitPath = PRLIMIT } = {}) {
    if (platform !== 'linux' || !/^sha256:[a-f0-9]{64}$/.test(imageId || '') || typeof tempRoot !== 'string' || !path.isAbsolute(tempRoot)
        || !Number.isFinite(maxDatabaseAgeHours) || maxDatabaseAgeHours <= 0 || maxDatabaseAgeHours > 48) {
        throw new Error('invalid_local_inspector_configuration');
    }
    const env = { LANG: 'C', LC_ALL: 'C', TZ: 'UTC', PATH: '/usr/bin:/bin' };
    let evidence;
    const fresh = () => evidence && Date.now() >= evidence.timestamp
        && Date.now() - evidence.timestamp <= maxDatabaseAgeHours * 3600000;
    const run = async (executable, args, options = {}) => {
        try {
            return await execute(prlimitPath, [...LIMITS, '--', executable, ...args], {
                timeoutMs: Math.min(options.timeoutMs || 30000, 30000),
                maxOutputBytes: Math.min(options.maxOutputBytes || 65536, 8 * 1024 * 1024),
                shell: false, windowsHide: true, env: { ...env },
            });
        } catch { return { error: 'local_inspector_failure' }; }
    };
    async function preflight() {
        evidence = undefined;
        const result = await run(infoPath, [], { timeoutMs: 20000 });
        if (!result || result.error || result.code !== 0) return { error: 'local_preflight_failure' };
        try {
            const { info, timestamp } = parseInspectorEvidence(result.stdout, maxDatabaseAgeHours);
            evidence = { timestamp };
            return { ...info };
        } catch { evidence = undefined; return { error: 'invalid_inspector_evidence' }; }
    }
    async function runCommand(tool, args, options) {
        if (!fresh()) return { error: 'preflight_required' };
        const prefix = tool === 'qpdf' ? ['--json=2', '--json-stream-data=none', '--json-key=qpdf']
            : tool === 'clamscan' ? ['--no-summary', '--infected'] : null;
        if (!prefix || !Array.isArray(args) || args.length !== prefix.length + 1
            || !prefix.every((arg, i) => args[i] === arg)) return { error: 'invalid_inspector_command' };
        const file = args.at(-1);
        let changed = false;
        let result;
        try {
            const real = await assertInspectableFile(file, tempRoot, platform);
            await fs.chmod(file, 0o444); changed = true;
            const scanArgs = tool === 'qpdf' ? [...prefix, real] : [...prefix,
                `--fail-if-cvd-older-than=${Math.ceil(maxDatabaseAgeHours / 24)}`, '--max-filesize=15M',
                '--max-scansize=60M', '--max-recursion=16', '--max-files=1000', '--alert-exceeds-max=yes', real];
            result = !fresh() ? { error: 'preflight_required' } : await run(tools[tool], scanArgs, options);
            // Só os códigos semânticos documentados chegam ao classificador; sinal/estouro = inspeção interrompida.
            const semantic = tool === 'qpdf' ? [0, 2, 3] : [0, 1];
            if (!result || result.error || result.signal || !semantic.includes(result.code)) result = { error: result?.error || 'local_inspector_failure' };
        } catch { result = { error: 'invalid_inspector_file' }; }
        finally { if (changed) { try { await fs.chmod(file, 0o600); } catch { result = { error: 'file_permissions_restore_failure' }; } } }
        return result;
    }
    return { preflight, runCommand, version: imageId.slice(7) };
}

module.exports = { createLocalDocumentInspection, LIMITS };
