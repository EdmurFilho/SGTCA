'use strict';
// 066: superfície administrativa MÍNIMA do Supabase Auth para a gestão de contas. O cliente administrativo inteiro
// nunca chega aos serviços: só criar, trocar senha/e-mail, bloquear/desbloquear, excluir (compensação de criação)
// e conferir a senha atual. Nenhuma senha ou token é registrado em log.
const { HttpError } = require('../errors');

const BAN_FOREVER = '876000h';

function authUnavailable() {
    return new HttpError(503, 'AUTH_ADMIN_UNAVAILABLE', 'O serviço de login está temporariamente indisponível.');
}

function createAuthAdmin({ admin, internalUrl, anonKey, fetchImpl = globalThis.fetch, timeoutMs = 10000 }) {
    if (!admin || typeof admin.createUser !== 'function' || typeof admin.updateUserById !== 'function'
        || typeof admin.deleteUser !== 'function') throw new TypeError('Cliente administrativo do Auth é obrigatório.');
    if (typeof internalUrl !== 'string' || typeof anonKey !== 'string' || !anonKey) throw new TypeError('Configuração do Auth inválida.');
    const base = new URL(internalUrl).origin + new URL(internalUrl).pathname.replace(/\/$/, '');

    async function call(promise) {
        let result;
        try { result = await promise; } catch { throw authUnavailable(); }
        if (result?.error) {
            const code = String(result.error.code || '');
            const status = Number(result.error.status) || 0;
            if (code === 'email_exists' || code === 'user_already_exists' || (status === 422 && /already/i.test(String(result.error.message || '')))) {
                throw new HttpError(409, 'CONTA_EMAIL_EM_USO', 'Este e-mail já está cadastrado no login.');
            }
            if (code === 'user_not_found' || status === 404) throw new HttpError(404, 'CONTA_NAO_ENCONTRADA', 'Conta não encontrada no login.');
            if (code === 'weak_password' || (status === 422 && /password/i.test(String(result.error.message || '')))) {
                throw new HttpError(400, 'SENHA_FRACA', 'A senha não atende às regras do login.');
            }
            throw authUnavailable();
        }
        return result?.data;
    }

    async function createUser({ email, password, nome }) {
        const data = await call(admin.createUser({ email, password, email_confirm: true, user_metadata: { nome } }));
        const id = data?.user?.id;
        if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw authUnavailable();
        return id.toLowerCase();
    }
    async function setPassword(id, password) { await call(admin.updateUserById(id, { password })); }
    async function setEmail(id, email) { await call(admin.updateUserById(id, { email, email_confirm: true })); }
    async function setBanned(id, banned) { await call(admin.updateUserById(id, { ban_duration: banned ? BAN_FOREVER : 'none' })); }
    async function deleteUser(id) { await call(admin.deleteUser(id)); }
    // 070: apaga todos os fatores de MFA da conta (perda do celular). Exige o cliente administrativo com mfa.
    async function resetMfa(id) {
        if (typeof admin.mfa?.listFactors !== 'function' || typeof admin.mfa?.deleteFactor !== 'function') throw authUnavailable();
        const data = await call(admin.mfa.listFactors({ userId: id }));
        const factors = Array.isArray(data?.factors) ? data.factors : [];
        for (const factor of factors) await call(admin.mfa.deleteFactor({ userId: id, id: factor.id }));
        return factors.length;
    }

    // Confere a senha atual com o próprio Auth e encerra na hora a sessão criada só para a conferência.
    async function verifyPassword(email, password) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            let response;
            try {
                response = await fetchImpl(`${base}/auth/v1/token?grant_type=password`, {
                    method: 'POST', redirect: 'manual', signal: controller.signal,
                    headers: { apikey: anonKey, 'content-type': 'application/json' },
                    body: JSON.stringify({ email, password }),
                });
            } catch { throw authUnavailable(); }
            if (response.status === 400 || response.status === 401) { await response.body?.cancel?.(); return false; }
            if (!response.ok) { await response.body?.cancel?.(); throw authUnavailable(); }
            let token = null;
            try { token = (await response.json())?.access_token || null; } catch { throw authUnavailable(); }
            if (typeof token !== 'string' || !token) throw authUnavailable();
            try {
                const out = await fetchImpl(`${base}/auth/v1/logout?scope=local`, {
                    method: 'POST', redirect: 'manual', signal: controller.signal,
                    headers: { apikey: anonKey, authorization: `Bearer ${token}` },
                });
                await out.body?.cancel?.();
            } catch { /* a sessão de conferência expira sozinha */ }
            return true;
        } finally { clearTimeout(timer); }
    }

    return Object.freeze({ createUser, setPassword, setEmail, setBanned, deleteUser, verifyPassword, resetMfa });
}

module.exports = { createAuthAdmin, BAN_FOREVER };
