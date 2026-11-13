'use strict';

const { UUID_PATTERN } = require('../validation');
const { HttpError } = require('../errors');
const { currentAuthTime, currentAal, currentMfaEnrolled, currentMfaRecent } = require('./auth-context');

const PRINCIPAL_QUERY = `SELECT r.rolcanlogin, r.rolsuper, r.rolcreatedb, r.rolcreaterole,
    r.rolreplication, r.rolbypassrls,
    current_user = session_user AS original_role,
    pg_catalog.pg_has_role(session_user, 'sgtca_api', 'MEMBER') AS api_member,
    pg_catalog.pg_has_role(session_user, 'sgtca_owner', 'MEMBER') AS owner_member,
    EXISTS (
        SELECT 1 FROM pg_catalog.pg_roles inherited
        WHERE inherited.oid <> r.oid
          AND inherited.rolname <> 'sgtca_api'
          AND pg_catalog.pg_has_role(session_user, inherited.oid, 'MEMBER')
    ) AS unexpected_role_member,
    pg_catalog.has_schema_privilege(session_user, 'public', 'CREATE') AS public_create,
    pg_catalog.has_database_privilege(session_user, current_database(), 'CREATE') AS database_create
    FROM pg_catalog.pg_roles r WHERE r.rolname = session_user`;

function isRuntimePrincipal(row) {
    return row?.rolcanlogin === true && row.original_role === true && row.api_member === true
        && ['rolsuper', 'rolcreatedb', 'rolcreaterole', 'rolreplication', 'rolbypassrls',
            'owner_member', 'unexpected_role_member', 'public_create', 'database_create']
            .every(key => row[key] === false);
}

function createPostgresGateway({ pool }) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('Pool PostgreSQL é obrigatório.');

    // mode: 'active' (ator ativo e sem troca de senha pendente), 'session' (perfil de sessão, sem ator)
    // ou 'pending' (ator ativo mesmo com troca pendente: só estado da conta e conclusão da troca).
    async function run({ userId, requestId = '' }, mode, operation) {
        if (typeof userId !== 'string' || !UUID_PATTERN.test(userId)) {
            throw new HttpError(401, 'AUTH_REQUIRED', 'Identidade autenticada válida é obrigatória.');
        }
        if (typeof requestId !== 'string' || !/^[A-Za-z0-9._-]{0,100}$/.test(requestId)) {
            throw new TypeError('Identificador de requisição inválido.');
        }
        if (typeof operation !== 'function') throw new TypeError('Operação transacional é obrigatória.');
        let client;
        try {
            client = await pool.connect();
        } catch (cause) {
            const unavailable = new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'O contexto de acesso está temporariamente indisponível.');
            Object.defineProperty(unavailable, 'cause', { value: cause });
            throw unavailable;
        }
        let begun = false, destroy = false;
        try {
            const principal = await client.query(PRINCIPAL_QUERY);
            if (principal.rows.length !== 1 || !isRuntimePrincipal(principal.rows[0])) {
                destroy = true;
                throw new HttpError(503, 'DATABASE_PRINCIPAL_UNSAFE', 'O acesso comum ao banco ainda não está configurado com os privilégios exigidos.');
            }
            await client.query('BEGIN'); begun = true;
            await client.query('SET LOCAL ROLE sgtca_api');
            await client.query(`SELECT pg_catalog.set_config('sgtca.actor_id', $1, true),
                pg_catalog.set_config('sgtca.request_id', $2, true),
                pg_catalog.set_config('statement_timeout', '10000', true),
                pg_catalog.set_config('lock_timeout', '5000', true),
                pg_catalog.set_config('idle_in_transaction_session_timeout', '15000', true),
                pg_catalog.set_config('TimeZone', 'UTC', true),
                pg_catalog.set_config('sgtca.auth_time', $3, true),
                pg_catalog.set_config('sgtca.auth_aal', $4, true),
                pg_catalog.set_config('sgtca.auth_mfa', $5, true),
                pg_catalog.set_config('sgtca.mfa_recente', $6, true)`, [userId.toLowerCase(), requestId, currentAuthTime(), currentAal(), currentMfaEnrolled(), currentMfaRecent()]);
            // withSessionProfile é exclusivo do serviço de perfil de sessão, que precisa distinguir
            // inexistente/inativo/função inválida; toda outra operação (withActor) exige o ator ativo.
            if (mode === 'active' || mode === 'pending') {
                let actor;
                try {
                    actor = await client.query(mode === 'active' ? 'SELECT sgtca.exigir_ator() AS id' : 'SELECT sgtca.exigir_ator_troca_senha() AS id');
                } catch (error) {
                    // 066: conta com senha temporária não opera até trocá-la; resposta única para todas as rotas.
                    if (error?.code === 'P0001' && typeof error.message === 'string' && error.message.includes('SGTCA_TROCA_SENHA_PENDENTE')) {
                        throw new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', 'Troque a senha temporária para continuar.');
                    }
                    // 070: conta de equipe sem verificação em duas etapas nesta sessão.
                    if (error?.code === 'P0001' && typeof error.message === 'string' && error.message.includes('SGTCA_MFA_OBRIGATORIO')) {
                        throw new HttpError(403, 'MFA_REQUIRED', 'Confirme a verificação em duas etapas para continuar.');
                    }
                    // 066: sessão anterior a redefinição/desativação/troca de senha: precisa entrar de novo.
                    if (error?.code === 'P0001' && typeof error.message === 'string' && error.message.includes('SGTCA_SESSAO_REVOGADA')) {
                        throw new HttpError(401, 'SESSION_REVOKED', 'Sua sessão foi encerrada. Entre novamente.');
                    }
                    throw error;
                }
                if (actor.rows[0]?.id !== userId.toLowerCase()) {
                    throw new HttpError(403, 'PROFILE_FORBIDDEN', 'A identidade da operação não foi confirmada.');
                }
            }
            if (mode === 'session') {
                try { await client.query('SELECT sgtca.conferir_sessao()'); }
                catch (error) {
                    if (error?.code === 'P0001' && typeof error.message === 'string' && error.message.includes('SGTCA_SESSAO_REVOGADA')) {
                        throw new HttpError(401, 'SESSION_REVOKED', 'Sua sessão foi encerrada. Entre novamente.');
                    }
                    throw error;
                }
            }
            // Only trusted service code receives this interface, never an HTTP-supplied query.
            const result = await operation(Object.freeze({ query: (text, values) => client.query(text, values) }));
            try { await client.query('COMMIT'); }
            catch (error) {
                // A lost COMMIT response may mean the write committed. Never retry the callback.
                destroy = true;
                throw error;
            }
            begun = false;
            return result;
        } catch (error) {
            if (begun) {
                try { await client.query('ROLLBACK'); }
                catch { destroy = true; }
            } else {
                // Discard connections rejected or lost before BEGIN as well.
                destroy = true;
            }
            throw error;
        } finally {
            client.release(destroy);
        }
    }

    // Não há opção para dispensar o ator ativo: qualquer tentativa é recusada.
    function withActor(options, operation) {
        if (!options || typeof options !== 'object' || Object.hasOwn(options, 'requireActiveActor')) {
            return Promise.reject(new TypeError('Opções de ator inválidas.'));
        }
        return run(options, 'active', operation);
    }

    // Único caminho que NÃO exige ator ativo: usado só por sgtca-service.getProfile (sgtca.consultar_perfil_sessao).
    function withSessionProfile(options, operation) {
        if (!options || typeof options !== 'object' || Object.hasOwn(options, 'requireActiveActor')) {
            return Promise.reject(new TypeError('Opções de perfil de sessão inválidas.'));
        }
        return run(options, 'session', operation);
    }

    // 066: único caminho para uma conta com troca de senha pendente (estado da conta e conclusão da troca).
    function withPendingPasswordActor(options, operation) {
        if (!options || typeof options !== 'object' || Object.hasOwn(options, 'requireActiveActor')) {
            return Promise.reject(new TypeError('Opções de ator inválidas.'));
        }
        return run(options, 'pending', operation);
    }

    // Prontidão: conecta, confirma o principal de runtime e executa SELECT 1, sem tocar em tabelas.
    async function ready() {
        let client, destroy = false;
        try {
            client = await pool.connect();
            const principal = await client.query(PRINCIPAL_QUERY);
            if (principal.rows.length !== 1 || !isRuntimePrincipal(principal.rows[0])) {
                destroy = true;
                throw new HttpError(503, 'DATABASE_PRINCIPAL_UNSAFE', 'O acesso comum ao banco ainda não está configurado com os privilégios exigidos.');
            }
            const probe = await client.query('SELECT 1 AS ok');
            if (probe.rows[0]?.ok !== 1) { destroy = true; throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'O banco está indisponível.'); }
        } catch (error) {
            destroy = true;
            throw error;
        } finally {
            if (client) client.release(destroy);
        }
    }

    return Object.freeze({ withActor, withSessionProfile, withPendingPasswordActor, ready });
}

module.exports = { createPostgresGateway };
