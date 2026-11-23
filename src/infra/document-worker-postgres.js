'use strict';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const TOOL = /^[A-Za-z0-9][A-Za-z0-9._ -]{1,79}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/;

const PRINCIPAL_QUERY = `SELECT r.rolcanlogin, r.rolsuper, r.rolcreatedb, r.rolcreaterole,
    r.rolreplication, r.rolbypassrls,
    current_user = session_user AS original_role,
    session_user <> 'sgtca_document_worker' AS distinct_login,
    pg_catalog.pg_has_role(session_user, 'sgtca_document_worker', 'MEMBER') AS worker_member,
    pg_catalog.pg_has_role(session_user, 'sgtca_api', 'MEMBER') AS api_member,
    pg_catalog.pg_has_role(session_user, 'sgtca_owner', 'MEMBER') AS owner_member,
    pg_catalog.pg_has_role(session_user, 'service_role', 'MEMBER') AS service_member,
    EXISTS (SELECT 1 FROM pg_catalog.pg_roles inherited
        WHERE inherited.oid <> r.oid AND inherited.rolname <> 'sgtca_document_worker'
          AND pg_catalog.pg_has_role(session_user, inherited.oid, 'MEMBER')) AS unexpected_role_member,
    pg_catalog.has_schema_privilege(session_user, 'public', 'CREATE') AS public_create,
    pg_catalog.has_database_privilege(session_user, current_database(), 'CREATE') AS database_create
    FROM pg_catalog.pg_roles r WHERE r.rolname = session_user`;

function safePrincipal(row) {
    return row?.rolcanlogin === true && row.original_role === true
        && row.distinct_login === true && row.worker_member === true
        && ['rolsuper', 'rolcreatedb', 'rolcreaterole', 'rolreplication', 'rolbypassrls',
            'api_member', 'owner_member', 'service_member', 'unexpected_role_member',
            'public_create', 'database_create'].every(key => row[key] === false);
}

function validCompletion(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !UUID.test(value.id_tarefa || '') || !UUID.test(value.posse || '')
        || !['limpo', 'rejeitado', 'falha_transitoria'].includes(value.resultado)
        || !(value.sha256_observado === null || HASH.test(value.sha256_observado || ''))
        || !TOOL.test(value.ferramenta || '') || !VERSION.test(value.versao_ferramenta || '')) return false;
    const evidence = value.evidencia;
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)
        || Object.keys(evidence).some(key => !['estrutura_pdf', 'antimalware', 'motivo'].includes(key))
        || Buffer.byteLength(JSON.stringify(evidence)) > 1024) return false;
    if (value.resultado === 'limpo') return value.sha256_observado !== null
        && evidence.estrutura_pdf === true && evidence.antimalware === 'limpo';
    if (value.resultado === 'rejeitado') return ['estrutura_invalida', 'malware', 'hash_divergente', 'tipo_invalido'].includes(evidence.motivo);
    return ['scanner_indisponivel', 'timeout', 'erro_leitura', 'erro_interno'].includes(evidence.motivo);
}

const REJECTION = ['estrutura_invalida', 'malware', 'hash_divergente', 'conteudo_ativo', 'limite_documento'];
const TRANSIENT = ['scanner_indisponivel', 'timeout', 'erro_leitura', 'conversor_indisponivel', 'saida_invalida',
    'erro_armazenamento', 'erro_interno'];
const CLEAN_KEYS = ['original_antimalware', 'ooxml_valido', 'pdf_estrutura', 'pdf_antimalware', 'imagem_sha256',
    'libreoffice', 'qpdf', 'clamav', 'base_versao', 'base_em'];
const BASE_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?Z$/;

function toolText(value) {
    return typeof value === 'string' && value.length >= 1 && value.length <= 80 && !/[\x00-\x1f\x7f]/.test(value);
}

// Mirrors the SQL contract of concluir_conversao_documento; the database remains authoritative.
function validConversionCompletion(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !UUID.test(value.id_tarefa || '') || !UUID.test(value.posse || '') || !UUID.test(value.id_execucao || '')
        || !['limpo', 'rejeitado', 'falha_transitoria'].includes(value.resultado)
        || !(value.sha256_original_observado === null || HASH.test(value.sha256_original_observado || ''))) return false;
    const evidence = value.evidencia;
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)
        || Buffer.byteLength(JSON.stringify(evidence)) > 2048) return false;
    if (value.resultado === 'limpo') {
        return value.sha256_original_observado !== null && HASH.test(value.sha256_pdf || '')
            && Number.isSafeInteger(value.tamanho_pdf) && value.tamanho_pdf >= 1 && value.tamanho_pdf <= 15728640
            && Number.isSafeInteger(value.paginas_pdf) && value.paginas_pdf >= 1 && value.paginas_pdf <= 300
            && Object.keys(evidence).sort().join(',') === [...CLEAN_KEYS].sort().join(',')
            && evidence.original_antimalware === 'limpo' && evidence.ooxml_valido === true
            && evidence.pdf_estrutura === true && evidence.pdf_antimalware === 'limpo'
            && HASH.test(evidence.imagem_sha256 || '') && toolText(evidence.libreoffice) && toolText(evidence.qpdf)
            && toolText(evidence.clamav) && Number.isSafeInteger(evidence.base_versao) && evidence.base_versao > 0
            && evidence.base_versao <= 999999999 && typeof evidence.base_em === 'string' && BASE_TIME.test(evidence.base_em);
    }
    if (value.sha256_pdf !== null || value.tamanho_pdf !== null || value.paginas_pdf !== null
        || Object.keys(evidence).join(',') !== 'motivo') return false;
    return (value.resultado === 'rejeitado' ? REJECTION : TRANSIENT).includes(evidence.motivo)
        && (evidence.motivo !== 'hash_divergente'
            || (value.sha256_original_observado !== null));
}

function createRunner(pool) {
    return async function run(query, params = [], { timeoutMs = 10000 } = {}) {
    const client = await pool.connect();
    let begun = false;
    let destroy = false;
    try {
        const principal = await client.query(PRINCIPAL_QUERY);
        if (principal.rows?.length !== 1 || !safePrincipal(principal.rows[0])) {
            destroy = true;
            throw new Error('document_worker_principal_unsafe');
        }
        await client.query('BEGIN'); begun = true;
        await client.query('SET LOCAL ROLE sgtca_document_worker');
        const identity = await client.query(`SELECT current_user = 'sgtca_document_worker' AS active,
            session_user <> current_user AS separate`);
        if (identity.rows?.length !== 1 || identity.rows[0].active !== true
            || identity.rows[0].separate !== true) {
            throw new Error('document_worker_role_unavailable');
        }
        const statementMs = Math.max(1000, Math.min(10000, Math.floor(timeoutMs)));
        await client.query(`SELECT pg_catalog.set_config('statement_timeout', '${statementMs}', true),
            pg_catalog.set_config('lock_timeout', '${Math.min(5000, statementMs)}', true),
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
}

function createDocumentWorkerPostgresQueue({ pool }) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('worker_pool_required');

    const run = createRunner(pool);

    // aceitaDocx must be an explicit boolean: true only when the runtime proved a usable converter.
    async function claim({ aceitaDocx = false } = {}) {
        if (typeof aceitaDocx !== 'boolean') throw new TypeError('document_worker_claim_invalid');
        const result = await run('SELECT * FROM sgtca.reivindicar_inspecao_documento_v3($1::boolean)', [aceitaDocx]);
        if (!Array.isArray(result.rows) || result.rows.length > 1) throw new Error('document_worker_claim_invalid');
        return result.rows[0] || null;
    }

    async function finish(completion) {
        if (!validCompletion(completion)) throw new TypeError('document_worker_completion_invalid');
        const result = await run(`SELECT sgtca.concluir_inspecao_documento($1::uuid,$2::uuid,$3::text,
            $4::text,$5::text,$6::text,$7::jsonb) AS resultado`, [
            completion.id_tarefa, completion.posse, completion.resultado,
            completion.sha256_observado, completion.ferramenta, completion.versao_ferramenta,
            JSON.stringify(completion.evidencia),
        ]);
        if (result.rows?.length !== 1 || result.rows[0].resultado !== completion.resultado) {
            throw new Error('document_worker_completion_unconfirmed');
        }
        return result.rows[0].resultado;
    }

    // DOCX conversion RPCs. Every call is a separate transaction under the worker role.
    async function reserveConversion({ id_tarefa, posse } = {}) {
        if (!UUID.test(id_tarefa || '') || !UUID.test(posse || '')) throw new TypeError('document_worker_reservation_invalid');
        const result = await run('SELECT * FROM sgtca.reservar_conversao_documento($1::uuid,$2::uuid)', [id_tarefa, posse]);
        if (!Array.isArray(result.rows) || result.rows.length !== 1) throw new Error('document_worker_reservation_unconfirmed');
        return result.rows[0];
    }

    async function finishConversion(completion, options) {
        if (!validConversionCompletion(completion)) throw new TypeError('document_worker_conversion_completion_invalid');
        const result = await run(`SELECT sgtca.concluir_conversao_documento($1::uuid,$2::uuid,$3::uuid,$4::text,$5::text,
            $6::text,$7::bigint,$8::integer,$9::jsonb) AS resultado`, [
            completion.id_tarefa, completion.posse, completion.id_execucao, completion.resultado,
            completion.sha256_original_observado, completion.sha256_pdf, completion.tamanho_pdf,
            completion.paginas_pdf, JSON.stringify(completion.evidencia)], options);
        const value = result.rows?.length === 1 ? result.rows[0].resultado : null;
        if (!value || typeof value !== 'object' || value.id_execucao !== completion.id_execucao
            || value.resultado !== completion.resultado) throw new Error('document_worker_conversion_unconfirmed');
        return value;
    }

    // Idempotent state after an ambiguous commit; grants no write ownership.
    async function queryConversion({ id_tarefa, posse, id_execucao } = {}, options) {
        if (!UUID.test(id_tarefa || '') || !UUID.test(posse || '') || !UUID.test(id_execucao || '')) {
            throw new TypeError('document_worker_conversion_query_invalid');
        }
        const result = await run('SELECT sgtca.consultar_resultado_conversao($1::uuid,$2::uuid,$3::uuid) AS resultado',
            [id_tarefa, posse, id_execucao], options);
        const value = result.rows?.length === 1 ? result.rows[0].resultado : null;
        if (!value || typeof value !== 'object' || value.id_execucao !== id_execucao
            || !['pendente', 'concluida', 'invalidada'].includes(value.situacao)) throw new Error('document_worker_conversion_query_unconfirmed');
        return value;
    }

    return Object.freeze({ claim, finish, reserveConversion, finishConversion, queryConversion });
}


// J04/A2: fila própria do acervo (054). Mesmo formato de reivindicação da fila de projetos, somente PDF, sem DOCX.
// O worker usa a mesma credencial restrita; o banco continua decidindo posse, transições e vínculo com o item.
function createArchiveWorkerPostgresQueue({ pool }) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('worker_pool_required');
    const run = createRunner(pool);
    async function claim({ aceitaDocx = false } = {}) {
        if (aceitaDocx !== false && aceitaDocx !== true) throw new TypeError('document_worker_claim_invalid');
        const result = await run('SELECT * FROM sgtca.reivindicar_inspecao_acervo()');
        if (!Array.isArray(result.rows) || result.rows.length > 1) throw new Error('document_worker_claim_invalid');
        const row = result.rows[0] || null;
        if (row && (row.id_versao !== null || row.tipo_original !== 'application/pdf')) throw new Error('document_worker_claim_invalid');
        return row;
    }
    async function finish(completion) {
        if (!validCompletion(completion)) throw new TypeError('document_worker_completion_invalid');
        const result = await run(`SELECT sgtca.concluir_inspecao_acervo($1::uuid,$2::uuid,$3::text,
            $4::text,$5::text,$6::text,$7::jsonb) AS resultado`, [
            completion.id_tarefa, completion.posse, completion.resultado,
            completion.sha256_observado, completion.ferramenta, completion.versao_ferramenta,
            JSON.stringify(completion.evidencia),
        ]);
        const value = result.rows?.length === 1 ? result.rows[0].resultado : null;
        // 'descartado': o item deixou de ser rascunho durante a inspeção (o banco não vinculou o arquivo).
        if (value !== completion.resultado && !(completion.resultado === 'limpo' && value === 'descartado')) {
            throw new Error('document_worker_completion_unconfirmed');
        }
        return value;
    }
    return Object.freeze({ claim, finish });
}

// F1-B (074): fila das fotos de orientador. Mesma credencial restrita e o mesmo executor (papel conferido,
// transação curta); o banco decide posse e transições. O conteúdo (até 400 KB) vem na própria reivindicação.
function createAdvisorPhotoWorkerPostgresQueue({ pool }) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('worker_pool_required');
    const run = createRunner(pool);
    async function claim() {
        const result = await run('SELECT * FROM sgtca.reivindicar_inspecao_foto_orientador()');
        if (!Array.isArray(result.rows) || result.rows.length > 1) throw new Error('advisor_photo_claim_invalid');
        return result.rows[0] || null;
    }
    async function finish(completion) {
        const c = completion;
        if (!c || !UUID.test(c.id_foto || '') || !UUID.test(c.posse || '') || !['limpo', 'rejeitado', 'falha_transitoria'].includes(c.resultado)
            || !(c.sha256_observado === null || HASH.test(c.sha256_observado || '')) || !TOOL.test(c.ferramenta || '')
            || !VERSION.test(c.versao_ferramenta || '') || !(c.motivo === null || /^[a-z_]{3,40}$/.test(c.motivo || ''))) {
            throw new TypeError('advisor_photo_completion_invalid');
        }
        const result = await run(`SELECT sgtca.concluir_inspecao_foto_orientador($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::text) AS resultado`,
            [c.id_foto, c.posse, c.resultado, c.sha256_observado, c.ferramenta, c.versao_ferramenta, c.motivo]);
        const value = result.rows?.length === 1 ? result.rows[0].resultado : null;
        if (value !== c.resultado) throw new Error('advisor_photo_completion_unconfirmed');
        return value;
    }
    return Object.freeze({ claim, finish });
}

// F4-B (102): fila do texto das versões. Mesma credencial restrita e o mesmo executor; o banco decide posse, aptidão
// (só versão PDF já aprovada pela quarentena) e transições. O texto vai só na conclusão, nunca em log.
const TEXT_RESULTS = ['extraido', 'sem_texto', 'grande_demais', 'falhou', 'falha_transitoria'];
const TEXT_REASONS = { falhou: ['estrutura_invalida', 'hash_divergente'], falha_transitoria: ['timeout', 'erro_leitura', 'erro_interno', 'extrator_indisponivel'] };
function validTextCompletion(c) {
    if (!c || typeof c !== 'object' || !UUID.test(c.id_versao || '') || !UUID.test(c.posse || '') || !TEXT_RESULTS.includes(c.resultado)
        || !(c.sha256_observado === null || HASH.test(c.sha256_observado || ''))
        || !(c.paginas === null || (Number.isSafeInteger(c.paginas) && c.paginas >= 1 && c.paginas <= 5000))) return false;
    if (c.resultado === 'extraido') return typeof c.texto === 'string' && c.texto.length >= 1 && c.texto.length <= 400000
        && c.paginas !== null && c.sha256_observado !== null && c.motivo === null;
    if (c.texto !== null) return false;
    if (c.resultado === 'sem_texto') return c.paginas !== null && c.sha256_observado !== null && c.motivo === null;
    if (c.resultado === 'grande_demais') return c.sha256_observado !== null && c.motivo === null;
    return TEXT_REASONS[c.resultado].includes(c.motivo);
}
function createVersionTextWorkerPostgresQueue({ pool }) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('worker_pool_required');
    const run = createRunner(pool);
    async function claim() {
        const result = await run('SELECT * FROM sgtca.reivindicar_extracao_texto_versao()');
        if (!Array.isArray(result.rows) || result.rows.length > 1) throw new Error('version_text_claim_invalid');
        return result.rows[0] || null;
    }
    async function finish(completion) {
        const c = completion;
        if (!validTextCompletion(c)) throw new TypeError('version_text_completion_invalid');
        const result = await run(`SELECT sgtca.concluir_extracao_texto_versao($1::uuid,$2::uuid,$3::text,$4::text,$5::integer,$6::text,$7::text) AS resultado`,
            [c.id_versao, c.posse, c.resultado, c.sha256_observado, c.paginas, c.texto, c.motivo]);
        const value = result.rows?.length === 1 ? result.rows[0].resultado : null;
        if (value !== c.resultado) throw new Error('version_text_completion_unconfirmed');
        return value;
    }
    return Object.freeze({ claim, finish });
}

module.exports = { createDocumentWorkerPostgresQueue, createArchiveWorkerPostgresQueue, createAdvisorPhotoWorkerPostgresQueue, createVersionTextWorkerPostgresQueue };

