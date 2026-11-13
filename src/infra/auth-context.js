'use strict';
// 066: contexto da requisição autenticada que o gateway precisa e que não passa pelos serviços: o instante de
// autenticação da sessão (claim amr do JWT, preservado no refresh). O banco recusa sessões anteriores a uma
// redefinição de acesso, desativação ou troca de senha (sgtca._exigir_sessao_valida_066).
const { AsyncLocalStorage } = require('node:async_hooks');

const storage = new AsyncLocalStorage();

// Lê o claim amr de um JWT JÁ validado pelo Auth (getUser). Retorna segundos Unix ou null.
// 070: vale o instante do PRIMEIRO fator (senha). A verificação TOTP renova o próprio carimbo no amr; usá-lo
// permitiria "ressuscitar" uma sessão revogada cadastrando um fator novo. Sem entrada de senha, vale o menor carimbo.
function sessionAuthTime(token) {
    try {
        const part = String(token).split('.')[1];
        if (!part || part.length > 8192) return null;
        const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
        const entries = (Array.isArray(payload?.amr) ? payload.amr : [])
            .filter(item => Number.isSafeInteger(item?.timestamp) && item.timestamp > 0);
        const password = entries.filter(item => item.method === 'password').map(item => item.timestamp);
        const times = password.length ? password : entries.map(item => item.timestamp);
        return times.length ? Math.min(...times) : null;
    } catch { return null; }
}

// Nível de garantia da sessão (claim aal do JWT já validado): 'aal1' ou 'aal2' (070: MFA de equipe).
function sessionAal(token) {
    try {
        const part = String(token).split('.')[1];
        if (!part || part.length > 8192) return null;
        const aal = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))?.aal;
        return aal === 'aal1' || aal === 'aal2' ? aal : null;
    } catch { return null; }
}

// 071: verificação TOTP feita há no máximo 5 minutos (carimbo 'totp' no amr do JWT já validado) — confirmação forte
// exigida pelas ações de risco do painel.
function recentMfa(token, nowSeconds = Math.floor(Date.now() / 1000)) {
    try {
        const part = String(token).split('.')[1];
        if (!part || part.length > 8192) return false;
        const amr = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))?.amr;
        return (Array.isArray(amr) ? amr : []).some(item => item?.method === 'totp' && Number.isSafeInteger(item.timestamp)
            && item.timestamp <= nowSeconds + 30 && nowSeconds - item.timestamp <= 300);
    } catch { return false; }
}

function runWithAuth(context, callback) {
    return storage.run(Object.freeze({ authTime: context?.authTime ?? null, aal: context?.aal ?? null, mfa: context?.mfa === true,
        mfaRecent: context?.mfaRecent === true }), callback);
}
function currentMfaRecent() { return storage.getStore()?.mfaRecent === true ? '1' : ''; }
function currentMfaEnrolled() { return storage.getStore()?.mfa === true ? '1' : ''; }
function currentAal() { const value = storage.getStore()?.aal; return value === 'aal1' || value === 'aal2' ? value : ''; }
function currentAuthTime() {
    const value = storage.getStore()?.authTime;
    return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
}

module.exports = { sessionAuthTime, sessionAal, recentMfa, runWithAuth, currentAuthTime, currentAal, currentMfaEnrolled, currentMfaRecent };
