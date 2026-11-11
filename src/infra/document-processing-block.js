'use strict';
// Bloqueio durável de processamento no temporário privado. Registra apenas
// identificadores técnicos (recurso, componente, estado); nunca caminho de
// documento, hash, saída bruta ou credenciais. Nunca apaga bloqueios sozinho.
const nodeFs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');

const DIR = '.sgtca-blocks';
const RESOLVED_DIR = '.sgtca-blocks-resolved';
const RESOURCE = /^sgtca-(conversion|inspection)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME = /^(sgtca-(?:conversion|inspection)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(pending|blocked)$/;
const COMPONENTS = { conversion: 'conversao_docx', inspection: 'inspecao_pdf' };
const REASONS = ['limpeza_conteiner_incerta', 'permissoes_arquivo_incertas'];
const MAX_BYTES = 1024;

function createProcessingBlockStore({ tempRoot, platform = process.platform, fsImpl = nodeFs } = {}) {
    const paths = platform === 'win32' ? path.win32 : path.posix;
    if (typeof tempRoot !== 'string' || !paths.isAbsolute(tempRoot)) throw Error('invalid_block_store_configuration');
    const dir = paths.join(tempRoot, DIR);
    const resolvedDir = paths.join(tempRoot, RESOLVED_DIR);
    const invalid = () => Error('processing_block_invalid');
    const posix = platform !== 'win32';

    const syncDir = async target => {
        if (!posix) return;
        let handle;
        try { handle = await fsImpl.open(target, constants.O_RDONLY | (constants.O_DIRECTORY || 0)); await handle.sync(); }
        catch (error) { if (!['EISDIR', 'EPERM', 'EINVAL'].includes(error?.code)) throw error; }
        finally { await handle?.close().catch(() => {}); }
    };
    const checkDir = async target => {
        const info = await fsImpl.lstat(target);
        if (!info.isDirectory() || info.isSymbolicLink()) throw invalid();
        if (posix && typeof process.getuid === 'function' && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)) throw invalid();
    };
    const ensureDir = async target => {
        try { await fsImpl.mkdir(target, { mode: 0o700 }); }
        catch (error) { if (error?.code !== 'EEXIST') throw error; }
        await checkDir(target);
    };
    const writeMarker = async (file, content) => {
        const handle = await fsImpl.open(paths.join(dir, file), 'wx', 0o600);
        try { await handle.writeFile(JSON.stringify(content)); await handle.sync(); }
        finally { await handle.close(); }
        await syncDir(dir);
    };
    const assertResource = (resource, component) => {
        const match = typeof resource === 'string' ? RESOURCE.exec(resource) : null;
        if (!match || COMPONENTS[match[1]] !== component) throw Error('invalid_processing_block_request');
    };

    async function readEntry(name) {
        const match = NAME.exec(name);
        if (!match) throw invalid();
        const file = paths.join(dir, name);
        const info = await fsImpl.lstat(file);
        if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > MAX_BYTES) throw invalid();
        const handle = await fsImpl.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        let text;
        try {
            const opened = await handle.stat();
            if (!opened.isFile() || opened.size > MAX_BYTES) throw invalid();
            const buffer = Buffer.alloc(MAX_BYTES + 1);
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            if (bytesRead > MAX_BYTES) throw invalid();
            text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead));
        } finally { await handle.close().catch(() => {}); }
        let data;
        try { data = JSON.parse(text); } catch { throw invalid(); }
        const kind = RESOURCE.exec(match[1])[1], state = match[2];
        const keys = state === 'pending' ? 'component,createdAt,resource,schema,state'
            : 'component,createdAt,reason,resource,schema,state';
        if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).sort().join(',') !== keys
            || data.schema !== 1 || data.resource !== match[1] || data.state !== state
            || data.component !== COMPONENTS[kind] || typeof data.createdAt !== 'string'
            || Number.isNaN(Date.parse(data.createdAt))
            || (state === 'blocked' && !REASONS.includes(data.reason))) throw invalid();
        return { resource: match[1], state, name };
    }

    async function list() {
        let names;
        try {
            try { await fsImpl.lstat(dir); } catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
            await checkDir(dir);
            names = await fsImpl.readdir(dir);
        } catch { throw invalid(); }
        const entries = [];
        for (const name of names.sort()) {
            try { entries.push(await readEntry(name)); } catch { throw invalid(); }
        }
        return entries.map(({ resource, state }) => ({ resource, state }));
    }

    async function assertClear() {
        try {
            try { await fsImpl.lstat(dir); } catch (error) { if (error?.code === 'ENOENT') return; throw error; }
            await checkDir(dir);
            if ((await fsImpl.readdir(dir)).length > 0) throw Error();
        } catch { throw Error('processing_blocked'); }
    }

    async function begin(resource, component) {
        assertResource(resource, component);
        await ensureDir(dir);
        await writeMarker(`${resource}.pending`, { schema: 1, resource, component, state: 'pending', createdAt: new Date().toISOString() });
    }

    async function confirmClean(resource) {
        if (typeof resource !== 'string' || !RESOURCE.test(resource)) throw Error('invalid_processing_block_request');
        await checkDir(dir);
        await fsImpl.unlink(paths.join(dir, `${resource}.pending`));
        await syncDir(dir);
        try { await fsImpl.rmdir(dir); } catch { /* diretório não vazio ou não removível: mantém */ }
    }

    async function markUncertain(resource, reason) {
        try {
            if (typeof resource !== 'string' || !RESOURCE.test(resource) || !REASONS.includes(reason)) return false;
            await ensureDir(dir);
            const component = COMPONENTS[RESOURCE.exec(resource)[1]];
            await writeMarker(`${resource}.blocked`, { schema: 1, resource, component, state: 'blocked', reason, createdAt: new Date().toISOString() });
            return true;
        } catch { return false; } // o .pending permanece e o adaptador mantém o bloqueio em memória
    }

    async function reconcile({ isAbsent, remove, now = () => new Date() } = {}) {
        if (typeof isAbsent !== 'function' || typeof remove !== 'function') throw Error('invalid_processing_block_request');
        const entries = await list(); // qualquer marcador inválido lança sem mover nada
        const byResource = new Map();
        for (const entry of entries) byResource.set(entry.resource, [...(byResource.get(entry.resource) || []), entry]);
        const resolved = [], remaining = [];
        for (const [resource, group] of byResource) {
            let absent = false;
            try { await remove(resource); } catch { /* a ausência é conferida a seguir */ }
            try { absent = (await isAbsent(resource)) === true; } catch { absent = false; }
            if (!absent) { remaining.push(resource); continue; }
            await ensureDir(resolvedDir);
            const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
            for (const entry of group) {
                const name = `${entry.resource}.${entry.state}`;
                await fsImpl.rename(paths.join(dir, name), paths.join(resolvedDir, `${stamp}-${name}`));
            }
            await syncDir(dir); await syncDir(resolvedDir);
            resolved.push(resource);
        }
        try { await fsImpl.rmdir(dir); } catch { /* ainda há marcadores */ }
        return { resolved, remaining };
    }

    return { assertClear, begin, confirmClean, markUncertain, list, reconcile, directory: dir };
}

module.exports = { createProcessingBlockStore, BLOCK_DIRECTORY: DIR, RESOLVED_DIRECTORY: RESOLVED_DIR };
