'use strict';
// 066: contexto da requisição autenticada que o gateway precisa e que não passa pelos serviços: o instante de
// autenticação da sessão (claim amr do JWT, preservado no refresh). O banco recusa sessões anteriores a uma
// redefinição de acesso, desativação ou troca de senha (sgtca._exigir_sessao_valida_066).
const { AsyncLocalStorage } = require('node:async_hooks');

const storage = new AsyncLocalStorage();

// Lê o claim amr de um JWT JÁ validado pelo Auth (getUser). Retorna segundos Unix ou null.
function sessionAuthTime(token) {
    try {
        const part = String(token).split('.')[1];
        if (!part || part.length > 8192) return null;
        const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
        const times = (Array.isArray(payload?.amr) ? payload.amr : [])
            .map(item => item?.timestamp).filter(value => Number.isSafeInteger(value) && value > 0);
        return times.length ? Math.max(...times) : null;
    } catch { return null; }
}

function runWithAuth(context, callback) { return storage.run(Object.freeze({ authTime: context?.authTime ?? null }), callback); }
function currentAuthTime() {
    const value = storage.getStore()?.authTime;
    return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
}

module.exports = { sessionAuthTime, runWithAuth, currentAuthTime };
