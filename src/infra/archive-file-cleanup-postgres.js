'use strict';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const PRINCIPAL_QUERY = `SELECT r.rolcanlogin, r.rolsuper, r.rolcreatedb, r.rolcreaterole,
    r.rolreplication, r.rolbypassrls,
    current_user = session_user AS original_role,
    session_user <> 'sgtca_upload_maintenance' AS distinct_login,
    pg_catalog.pg_has_role(session_user, 'sgtca_upload_maintenance', 'MEMBER') AS maintenance_member,
    pg_catalog.pg_has_role(session_user, 'sgtca_api', 'MEMBER') AS api_member,
    pg_catalog.pg_has_role(session_user, 'sgtca_owner', 'MEMBER') AS owner_member,
    pg_catalog.pg_has_role(session_user, 'service_role', 'MEMBER') AS service_member,
    pg_catalog.pg_has_role(session_user, 'sgtca_document_worker', 'MEMBER') AS worker_member,
    EXISTS (SELECT 1 FROM pg_catalog.pg_roles inherited
        WHERE inherited.oid <> r.oid AND inherited.rolname <> 'sgtca_upload_maintenance'
          AND pg_catalog.pg_has_role(session_user, inherited.oid, 'MEMBER')) AS unexpected_role_member,
    pg_catalog.has_schema_privilege(session_user, 'public', 'CREATE') AS public_create,
    pg_catalog.has_database_privilege(session_user, current_database(), 'CREATE') AS database_create
    FROM pg_catalog.pg_roles r WHERE r.rolname = session_user`;

function safePrincipal(row) {
    return row?.rolcanlogin === true && row.original_role === true
        && row.distinct_login === true && row.maintenance_member === true
        && ['rolsuper', 'rolcreatedb', 'rolcreaterole', 'rolreplication', 'rolbypassrls',
            'api_member', 'owner_member', 'service_member', 'worker_member',
            'unexpected_role_member', 'public_create', 'database_create']
            .every(key => row[key] === false);
}

// Maintenance queue for never-approved archive files (migration 059 RPCs).
function createArchiveFileCleanupPostgresQueue({ pool }) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('cleanup_pool_required');

    async function run(query, params = []) {
        const client = await pool.connect();
        let begun = false;
        let destroy = false;
        try {
            const principal = await client.query(PRINCIPAL_QUERY);
            if (principal.rows?.length !== 1 || !safePrincipal(principal.rows[0])) {
                destroy = true;
                throw new Error('upload_maintenance_principal_unsafe');
            }
            await client.query('BEGIN'); begun = true;
            await client.query('SET LOCAL ROLE sgtca_upload_maintenance');
            const identity = await client.query(`SELECT current_user = 'sgtca_upload_maintenance' AS active,
                session_user <> current_user AS separate`);
            if (identity.rows?.length !== 1 || identity.rows[0].active !== true
                || identity.rows[0].separate !== true) throw new Error('upload_maintenance_role_unavailable');
            await client.query(`SELECT pg_catalog.set_config('statement_timeout', '10000', true),
                pg_catalog.set_config('lock_timeout', '5000', true),
                pg_catalog.set_config('idle_in_transaction_session_timeout', '15000', true)`);
            const result = await client.query(query, params);
            try { await client.query('COMMIT'); }
            catch (error) { destroy = true; throw error; }
            begun = false;
            return result;
        } catch (error) {
            if (begun) {
                try { await client.query('ROLLBACK'); }
                catch { destroy = true; }
            } else destroy = true;
            throw error;
        } finally {
            client.release(destroy);
        }
    }

    async function claim() {
        const result = await run('SELECT * FROM sgtca.reivindicar_limpeza_arquivo_acervo()');
        if (!Array.isArray(result.rows) || result.rows.length > 1) throw new Error('archive_cleanup_claim_invalid');
        return result.rows[0] || null;
    }

    // Only a confirmed absence may be reported; the database never accepts removido=false.
    async function finish({ id_arquivo, posse, removido } = {}) {
        if (typeof id_arquivo !== 'string' || typeof posse !== 'string'
            || !UUID.test(id_arquivo) || !UUID.test(posse) || removido !== true) {
            throw new TypeError('archive_cleanup_completion_invalid');
        }
        const result = await run(`SELECT 1 AS confirmado FROM
            (SELECT sgtca.concluir_limpeza_arquivo_acervo($1::uuid,$2::uuid,$3::boolean)) AS operacao`,
            [id_arquivo, posse, true]);
        if (result.rows?.length !== 1 || result.rows[0].confirmado !== 1) {
            throw new Error('archive_cleanup_completion_unconfirmed');
        }
    }

    // 063: aplica pedidos de retirada do acervo já vencidos (retira o item e registra a revogação). Devolve a contagem.
    async function applyDueWithdrawals() {
        const result = await run('SELECT sgtca.aplicar_retiradas_acervo_vencidas() AS aplicadas');
        const n = result.rows?.[0]?.aplicadas;
        if (result.rows?.length !== 1 || !Number.isSafeInteger(n) || n < 0) throw new Error('archive_withdrawal_result_invalid');
        return n;
    }

    return Object.freeze({ claim, finish, applyDueWithdrawals });
}

module.exports = { createArchiveFileCleanupPostgresQueue };
