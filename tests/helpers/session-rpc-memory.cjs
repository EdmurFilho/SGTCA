'use strict';

// Adaptador SOMENTE de teste. O serviço de produção não usa `.from`/`.rpc`: aqui, um banco em memória
// legado (tests/helpers/active-accounts-admin.cjs e fixtures equivalentes) responde às RPCs da migração 049
// com o MESMO contrato de retorno (linhas/jsonb e marcadores P0001). A autorização real é provada nos
// harnesses SQL (database/tests/service-role-reduction-local.cjs); isto só verifica tradução e composição.
// Simula, em escala mínima, o que o gateway/RPC reais impõem: sgtca.exigir_ator() (ator ausente/inativo vira
// SGTCA_ATOR_NAO_AUTORIZADO em tudo, exceto no perfil de sessão), permissão contextual revogável
// (client.revokedContextual com chaves `usuario:projeto`) e estado mínimo do projeto (status não nulo).
// O ator ativo é exigido nas RPCs de sessão simuladas (não nas consultas delegadas, cujos fixtures têm seus próprios atores).
//
// O QUE ESTE ADAPTADOR NÃO PROVA (só é provado no SQL real, database/tests/service-role-reduction-local.cjs):
//  * privilégios de papel/coluna/esquema (GRANT/REVOKE, RLS e FORCE RLS), SECURITY DEFINER e search_path;
//  * isolamento por sgtca.actor_id em transação (set_config local), locks consultivos e FOR SHARE/UPDATE;
//  * ordenação/paginação por cursor, contagem exata e formatos de timestamptz/jsonb do PostgreSQL;
//  * erros de domínio além dos marcadores P0001 simulados e a atomicidade de cada RPC.
const { createSgtcaService: createRealService } = require('../../src/services/sgtca-service');

const VERSION_FIELDS = 'id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,estado,inspecao_estado,congelada_banca,criado_em';
const REVIEW_FIELDS = 'id,id_versao,id_professor,numero_revisao,parecer,concluida,publicada_em,justificativa_correcao,id_revisao_anterior,versao_controle,criado_em,atualizado_em';
const marker = text => Object.assign(new Error(text), { code: 'P0001' });
const pick = (row, fields) => Object.fromEntries(fields.split(',').filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]]));

async function profileOf(client, userId) {
    const { data, error } = await client.from('usuarios').select('id,nome,email,funcao,ativo').eq('id', userId).maybeSingle();
    if (error) throw error;
    return data;
}

// Formato de timestamptz dentro de jsonb/to_jsonb com TimeZone UTC: ISO-8601 'T', fração sem zeros finais e +00:00.
function pgTimestamp(value) {
    const iso = new Date(value).toISOString().replace('Z', '+00:00');
    return iso.replace(/\.(\d*?)0*\+00:00$/, (_all, digits) => (digits ? `.${digits}` : '') + '+00:00');
}

// sgtca.exigir_ator(): o ator precisa existir e estar ativo.
async function requireActor(client, userId) {
    const profile = await profileOf(client, userId);
    // Igual a sgtca.exigir_ator(): ator inexistente, inativo OU com função inválida é recusado.
    if (!profile || profile.ativo !== true || !['admin', 'aluno', 'professor', 'avaliador'].includes(profile.funcao)) {
        throw marker('SGTCA_ATOR_NAO_AUTORIZADO');
    }
    return profile;
}

function contextualAllowed(client, userId, project) {
    return Boolean(project) && typeof project.status === 'string' && project.status !== ''
        && !(client.revokedContextual instanceof Set && client.revokedContextual.has(`${userId}:${project.id}`));
}

function createSessionHandlers(client) {
    return {
        async consultar_perfil_sessao(userId) {
            const profile = await profileOf(client, userId);
            if (!profile) return { rows: [{ situacao: 'inexistente', id: null, nome: null, email: null, funcao: null }] };
            if (profile.ativo !== true) return { rows: [{ situacao: 'inativo', id: null, nome: null, email: null, funcao: null }] };
            if (typeof profile.funcao !== 'string' || !['admin', 'aluno', 'professor', 'avaliador'].includes(profile.funcao)) {
                return { rows: [{ situacao: 'funcao_invalida', id: null, nome: null, email: null, funcao: null }] };
            }
            return { rows: [{ situacao: 'ativo', id: profile.id, nome: profile.nome, email: profile.email, funcao: profile.funcao }] };
        },
        async resolver_projeto_orientado(userId, [projectId]) {
            const profile = await profileOf(client, userId);
            if (profile?.funcao !== 'professor') throw marker('PERFIL_NAO_AUTORIZADO');
            const { data, error } = await client.from('projetos_tca').select('id,id_professor,status')
                .eq('id', projectId).eq('id_professor', userId).maybeSingle();
            if (error) throw error;
            if (!data || !contextualAllowed(client, userId, data)) throw marker('PROJETO_NAO_ENCONTRADO');
            return { rows: [{ id: data.id, id_professor: data.id_professor, status: data.status }] };
        },
        async listar_versoes_projeto_contextual(userId, [projectId, versionId]) {
            const profile = await profileOf(client, userId);
            if (!['aluno', 'professor'].includes(profile?.funcao)) throw marker('PERFIL_NAO_AUTORIZADO');
            const { data: project } = await client.from('projetos_tca').select('id,id_aluno,id_professor,status').eq('id', projectId).maybeSingle();
            const owner = profile.funcao === 'aluno' ? project?.id_aluno : project?.id_professor;
            if (!project || owner !== userId || !contextualAllowed(client, userId, project)) throw marker('PROJETO_NAO_ENCONTRADO');
            const { data: versions, error } = await client.from('versoes_projeto').select(VERSION_FIELDS)
                .eq('id_projeto', projectId).order('numero_versao', { ascending: false });
            if (error) throw error;
            const chosen = (versions || []).filter(version => versionId == null || version.id === versionId).slice(0, 200);
            if (versionId != null && chosen.length === 0) throw marker('VERSAO_NAO_ENCONTRADA');
            let reviews = [];
            if (chosen.length) {
                const { data, error: reviewError } = await client.from('revisoes_versao').select(REVIEW_FIELDS)
                    .in('id_versao', chosen.map(version => version.id)).order('numero_revisao', { ascending: true });
                if (reviewError) throw reviewError;
                reviews = (data || []).filter(review => review.concluida === true || (profile.funcao === 'professor' && review.id_professor === userId));
            }
            return { rows: [{ versoes: chosen.map(version => ({
                ...pick(version, VERSION_FIELDS), revisao: null,
                revisoes: reviews.filter(review => review.id_versao === version.id).map(review => pick(review, REVIEW_FIELDS)),
            })).map(version => ({ ...version, revisao: version.revisoes.at(-1) || null })) }] };
        },
        async listar_notificacoes(userId, [limit, unread, cursorTime, cursorId]) {
            // Mesma validação da RPC: limite inteiro 1..50, filtro booleano não nulo e cursor completo ou ausente.
            if (!Number.isInteger(limit) || limit < 1 || limit > 50 || typeof unread !== 'boolean'
                || ((cursorTime == null) !== (cursorId == null))) throw marker('NOTIFICACAO_PAGINA_INVALIDA');
            let query = client.from('notificacoes').select('id,tipo,titulo,corpo,link,lida_em,criado_em')
                .eq('id_usuario', userId).order('criado_em', { ascending: false }).order('id', { ascending: false }).limit(limit + 1);
            if (unread) query = query.is('lida_em', null);
            if (cursorTime) query = query.or(`criado_em.lt.${cursorTime},and(criado_em.eq.${cursorTime},id.lt.${cursorId})`);
            const [listed, counted] = await Promise.all([query,
                client.from('notificacoes').select('id', { count: 'exact', head: true }).eq('id_usuario', userId).is('lida_em', null)]);
            const error = listed.error || counted.error;
            if (error) throw error;
            const rows = listed.data || [];
            return { rows: [{ pagina: { itens: rows.slice(0, limit), nao_lidas: counted.count, ha_mais: rows.length > limit } }] };
        },
        async marcar_notificacao_lida_ator(userId, [notificationId]) {
            const { data, error } = await client.rpc('marcar_notificacao_lida', {
                p_id_usuario: userId, p_id_notificacao: notificationId, p_lida_em: new Date().toISOString() });
            if (error) {
                if (/NOTIFICACAO_NAO_ENCONTRADA/.test(error.message)) throw marker('NOTIFICACAO_NAO_ENCONTRADA');
                throw error;
            }
            const row = Array.isArray(data) ? data[0] : data;
            return { rows: [{ id: row.id, lida_em: pgTimestamp(row.lida_em) }] };
        },
    };
}

const SESSION_SQL = [
    ['consultar_perfil_sessao', /sgtca\.consultar_perfil_sessao/],
    ['resolver_projeto_orientado', /sgtca\.resolver_projeto_orientado/],
    ['listar_versoes_projeto_contextual', /sgtca\.listar_versoes_projeto_contextual/],
    ['listar_notificacoes', /sgtca\.listar_notificacoes/],
    ['marcar_notificacao_lida_ator', /sgtca\.marcar_notificacao_lida_ator/],
];

// Gateway de teste: responde às RPCs de sessão com a memória e delega o restante ao gateway de domínio do teste.
// As RPCs de sessão simuladas exigem ator ativo (exigir_ator); as consultas delegadas ao `base` seguem as regras do próprio teste.
// withSessionProfile só atende o perfil.
function sessionGateway(client, base, { versions = true } = {}) {
    const handlers = createSessionHandlers(client);
    return {
        async ready() { if (base?.ready) return base.ready(); },
        async withActor(actor, operation) {
            if (actor && Object.hasOwn(actor, 'requireActiveActor')) throw new TypeError('Opções de ator inválidas.');
            return operation({ async query(sql, values) {
                if (SESSION_SQL[0][1].test(sql)) throw new Error('consultar_perfil_sessao exige withSessionProfile.');
                const hit = SESSION_SQL.find(([, pattern]) => pattern.test(sql));
                if (hit && (versions || hit[0] !== 'listar_versoes_projeto_contextual')) {
                    await requireActor(client, actor.userId); // sgtca.exigir_ator() dentro de cada RPC de sessão
                    return handlers[hit[0]](actor.userId, values || []);
                }
                if (!base || typeof base.withActor !== 'function') throw new Error('Gateway de domínio ausente neste teste.');
                return base.withActor(actor, tx => tx.query(sql, values));
            } });
        },
        async withSessionProfile(actor, operation) {
            if (actor && Object.hasOwn(actor, 'requireActiveActor')) throw new TypeError('Opções de perfil de sessão inválidas.');
            return operation({ async query(sql, values) {
                if (!SESSION_SQL[0][1].test(sql)) throw new Error('withSessionProfile só atende consultar_perfil_sessao.');
                return handlers.consultar_perfil_sessao(actor.userId, values || []);
            } });
        },
    };
}

function safe(read) { try { return read(); } catch { return undefined; } }

// Mantém a assinatura antiga dos testes (`supabaseAdmin`), mas o serviço real só recebe auth e storage.
function createSgtcaService({ supabaseAdmin, postgresGateway, documentBucket, ...rest }) {
    return createRealService({
        auth: safe(() => supabaseAdmin.auth) ?? {}, storage: safe(() => supabaseAdmin.storage) ?? null,
        documentBucket, postgresGateway: sessionGateway(supabaseAdmin, postgresGateway), ...rest,
    });
}

module.exports = { createSgtcaService, sessionGateway, createSessionHandlers };
