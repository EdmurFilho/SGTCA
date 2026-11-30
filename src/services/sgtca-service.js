'use strict';
const { sessionAuthTime, sessionAal, recentMfa } = require('../infra/auth-context');

const { HttpError } = require('../errors');
const { createOfficialDocumentDelivery } = require('./official-document-delivery');
const { PDF_MIME } = require('../validation');
const { documentosDto } = require('./document-delivery-contract');
const { notificationPage, notificationCursor } = require('../notification-pagination');
const { UUID_PATTERN } = require('../validation');
const { createDocumentPreparationService } = require('./document-preparation-service');
const { createProjectContextService } = require('./project-context-service');
const { createMessageChannelService } = require('./message-channel-service');
const { createTeacherProjectService } = require('./teacher-project-service');
const { createAdvisorReviewService } = require('./advisor-review-service');
const { createReviewCommentsService } = require('./review-comments-service');
const { createReviewFollowupService } = require('./review-followup-service');
const { createSavedCommentsService } = require('./saved-comments-service'); // F1-I
const { createFirstAccessService } = require('./first-access-service'); // F4-D
const { createCoordinationNoticesService } = require('./coordination-notices-service'); // F2-G
const { normalizeComparison, COMPARE_ERRORS } = require('./version-compare'); // F4-B

const VERSION_BASE_FIELDS = 'id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,estado,inspecao_estado,congelada_banca,criado_em'.split(',');
const REVIEW_FIELDS = 'id,id_versao,id_professor,numero_revisao,parecer,concluida,publicada_em,justificativa_correcao,id_revisao_anterior,versao_controle,criado_em,atualizado_em'.split(',');
const NAVIGATION_BY_ROLE = Object.freeze({
    aluno: Object.freeze([]),
    professor: Object.freeze([
        { id: 'professor-projects', label: 'Meus orientandos', description: 'Projetos, versões e pareceres sob sua orientação.', href: '/teacher' },
    ]),
    admin: Object.freeze([]),
    avaliador: Object.freeze([]),
});

// DTO público de documentos por versão, calculado no banco (previa_pdf: NULL | {paginas}) e nunca pelo MIME.
// Sem o campo (banco anterior à 052) só o PDF original mantém a prévia pelo estado; DOCX fica sem prévia (falha fechada).
// Sem UUID de execução, hash, chave ou evidência. A abertura do arquivo é sempre reautorizada pela entrega v2.
function versionDocuments(item) {
    const ready = item.estado === 'pronto' && item.inspecao_estado === 'aprovado';
    let derived = null;
    if (Object.hasOwn(item, 'previa_pdf')) {
        const value = item.previa_pdf;
        if (value !== null && (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).join() !== 'paginas'
            || !(value.paginas === null || Number.isInteger(value.paginas)))) throw new Error('DELIVERY_CONTRACT');
        derived = value;
    } else if (item.tipo_original === PDF_MIME) derived = { paginas: null };
    const previa = ready && derived ? { tipo: PDF_MIME, paginas: derived.paginas } : null;
    const size = typeof item.tamanho_original === 'string' && /^[1-9][0-9]*$/.test(item.tamanho_original) ? Number(item.tamanho_original) : item.tamanho_original;
    return documentosDto({ tipo: item.tipo_original, nome: item.nome_original, tamanho: size,
        originalDisponivel: ready && (item.tipo_original === PDF_MIME || previa !== null), previa });
}

function pick(source, fields) {
    return Object.fromEntries(fields.filter(field => Object.hasOwn(source, field)).map(field => [field, source[field]]));
}

// P6: o serviço recebe somente Auth (validação de token) e Storage (bytes de documentos).
// Nenhum acesso a tabelas ou RPCs passa por esses clientes: todo dado usa o gateway PostgreSQL com ator.
function createSgtcaService({ auth, storage = null, documentBucket = 'documentos-tca', postgresGateway = null, docxEnabled = false }) {
    if (!auth) throw new TypeError('auth é obrigatório.');

    const preparations = createDocumentPreparationService({ gateway: postgresGateway, storage, documentBucket, docxEnabled: docxEnabled === true });
    const projectContext = createProjectContextService({ gateway: postgresGateway });
    const messageChannel = createMessageChannelService({ gateway: postgresGateway });
    const teacherProjects = createTeacherProjectService({ gateway: postgresGateway });
    const advisorReviews = createAdvisorReviewService({ gateway: postgresGateway });
    const reviewComments = createReviewCommentsService({ gateway: postgresGateway });
    const reviewFollowup = createReviewFollowupService({ gateway: postgresGateway });
    const savedComments = createSavedCommentsService({ gateway: postgresGateway }); // F1-I
    const firstAccess = createFirstAccessService({ gateway: postgresGateway }); // F4-D
    const coordinationNotices = createCoordinationNoticesService({ gateway: postgresGateway }); // F2-G

    function requireGateway() {
        if (!postgresGateway || typeof postgresGateway.withActor !== 'function') {
            throw new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'O contexto de acesso está temporariamente indisponível.');
        }
        return postgresGateway;
    }

    // 42883/42P01 só indicam "RPC não instalada" quando a mensagem cita a PRÓPRIA função chamada; qualquer outra
    // função/relação ausente (dentro da RPC ou em dependência) vira indisponibilidade genérica, sem detalhes do banco.
    function failure(error, map = {}, rpc = null) {
        if (error instanceof HttpError) return error;
        if (error?.code === '42883' || error?.code === '42P01') {
            const message = typeof error.message === 'string' ? error.message : '';
            if (rpc && error.code === '42883' && message.includes(`${rpc}(`)) return null;
            return new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'O contexto de acesso está temporariamente indisponível.');
        }
        const marker = error?.code === 'P0001' && typeof error.message === 'string' ? error.message : null;
        if (marker === 'SGTCA_ATOR_NAO_AUTORIZADO') {
            return new HttpError(403, 'PROFILE_FORBIDDEN', 'Sua conta não possui acesso ativo a esta operação.');
        }
        if (marker && Object.hasOwn(map, marker)) return map[marker]();
        return error;
    }

    // Executa uma leitura transacional com o ator e traduz marcadores SQL conhecidos.
    async function asActor(actor, sql, values, map, missing) {
        const rpc = /\bsgtca\.([a-z_0-9]+)\s*\(/.exec(sql)?.[1] ?? null;
        try {
            return await requireGateway().withActor(actor, async ({ query }) => (await query(sql, values)).rows);
        } catch (error) {
            const translated = failure(error, map, rpc && `sgtca.${rpc}`);
            if (translated === null) throw missing();
            throw translated;
        }
    }

    // Perfil da sessão (sgtca.consultar_perfil_sessao): único uso de gateway.withSessionProfile.
    async function getProfile(userId, expectedRole, requestId = '') {
        if (!userId) throw new HttpError(403, 'PROFILE_NOT_FOUND', 'Perfil de usuário não encontrado.');
        const gateway = requireGateway();
        if (typeof gateway.withSessionProfile !== 'function') {
            throw new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'O contexto de acesso está temporariamente indisponível.');
        }
        const rows = await gateway.withSessionProfile({ userId, requestId },
            async ({ query }) => (await query('SELECT * FROM sgtca.consultar_perfil_sessao()', [])).rows);
        if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0]?.situacao !== 'string') {
            throw new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'O contexto de acesso está temporariamente indisponível.');
        }
        const profile = rows[0];
        if (profile.situacao === 'inexistente') {
            throw new HttpError(403, 'PROFILE_NOT_FOUND', 'Perfil de usuário não encontrado.');
        }
        if (profile.situacao === 'inativo') {
            throw new HttpError(403, 'PROFILE_INACTIVE', 'Sua conta está inativa. Procure a administração da escola.');
        }
        if (profile.situacao === 'funcao_invalida') {
            throw new HttpError(403, 'ROLE_FORBIDDEN', 'Seu perfil não possui acesso a este recurso.');
        }
        if (profile.situacao !== 'ativo' || typeof profile.funcao !== 'string' || !Object.hasOwn(NAVIGATION_BY_ROLE, profile.funcao)) {
            throw new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'O contexto de acesso está temporariamente indisponível.');
        }
        if (expectedRole && profile.funcao !== expectedRole) {
            throw new HttpError(403, 'ROLE_FORBIDDEN', 'Seu perfil não possui acesso a este recurso.');
        }
        return { id: profile.id, nome: profile.nome, email: profile.email, funcao: profile.funcao };
    }

    async function getStudentProject(studentId, projectId, requestId) {
        return projectContext.resolve({ studentId, projectId, requestId });
    }

    async function requireProfessorProject(professorId, projectId, requestId = '') {
        await getProfile(professorId, 'professor', requestId);
        const rows = await asActor({ userId: professorId, requestId }, 'SELECT * FROM sgtca.resolver_projeto_orientado($1::uuid)', [projectId], {
            PERFIL_NAO_AUTORIZADO: () => new HttpError(403, 'ROLE_FORBIDDEN', 'Seu perfil não possui acesso a este recurso.'),
            PROJETO_NAO_ENCONTRADO: () => new HttpError(404, 'PROJECT_NOT_FOUND', 'Projeto não encontrado ou não vinculado à sua orientação.'),
        }, () => new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'O contexto de acesso está temporariamente indisponível.'));
        if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== projectId || rows[0]?.id_professor !== professorId) {
            throw new HttpError(404, 'PROJECT_NOT_FOUND', 'Projeto não encontrado ou não vinculado à sua orientação.');
        }
        return rows[0];
    }

    // sgtca.listar_versoes_projeto_contextual autoriza (dono + permissão contextual) e já filtra as revisões:
    // aluno só vê concluídas; professor vê concluídas e as próprias.
    async function listVersions(actorId, projectId, { versionId = null, requestId = '', concludedOnly = false } = {}) {
        const rows = await asActor({ userId: actorId, requestId },
            'SELECT sgtca.listar_versoes_projeto_contextual($1::uuid,$2::uuid) AS versoes', [projectId, versionId], {
                PERFIL_NAO_AUTORIZADO: () => new HttpError(403, 'ROLE_FORBIDDEN', 'Seu perfil não possui acesso a este recurso.'),
                PROJETO_NAO_ENCONTRADO: () => new HttpError(404, 'PROJECT_NOT_FOUND', 'Projeto não encontrado ou não vinculado à sua orientação.'),
                VERSAO_NAO_ENCONTRADA: () => new HttpError(404, 'VERSION_NOT_FOUND', 'Versão não encontrada neste projeto.'),
            }, () => new HttpError(503, 'REPOSITORY_NOT_CONFIGURED', 'O banco do repositório ainda não foi configurado. Contate a administração.'));
        const list = rows?.[0]?.versoes;
        if (!Array.isArray(rows) || rows.length !== 1 || !Array.isArray(list)
            || list.some(item => !item || typeof item !== 'object' || !Array.isArray(item.revisoes))) {
            throw new HttpError(503, 'REPOSITORY_UNAVAILABLE', 'Não foi possível consultar as versões. Tente novamente.');
        }
        return list.map(item => {
            const version = pick(item, VERSION_BASE_FIELDS);
            try { version.documentos = versionDocuments(item); }
            catch { throw new HttpError(503, 'REPOSITORY_UNAVAILABLE', 'Não foi possível consultar as versões. Tente novamente.'); }
            // Defesa em profundidade: a visão do aluno nunca inclui rascunho, mesmo se a RPC o devolvesse.
            const history = item.revisoes.filter(review => !concludedOnly || review?.concluida === true)
                .map(review => pick(review, REVIEW_FIELDS));
            return { ...version, revisao: history.at(-1) || null, revisoes: history };
        });
    }

    const openPrivateDocument = createOfficialDocumentDelivery({ gateway: postgresGateway, storage, documentBucket });

    // F4-B (102): texto das duas versões. O banco passa CADA versão pela autorização da prévia (dono/orientador,
    // versão do projeto, quarentena liberada) e audita; RPC ausente (102 não aplicada) = comparação indisponível.
    async function compareVersionTexts(actorId, projectId, a, b, requestId, maxChars) {
        if (!UUID_PATTERN.test(a || '') || !UUID_PATTERN.test(b || '') || a.toLowerCase() === b.toLowerCase()) {
            throw new HttpError(400, 'INVALID_VERSION_PAIR', 'Escolha duas versões diferentes para comparar.');
        }
        const rows = await asActor({ userId: actorId, requestId },
            'SELECT * FROM sgtca.comparar_textos_versoes($1::uuid,$2::uuid,$3::uuid)', [projectId, a, b], COMPARE_ERRORS,
            () => new HttpError(503, 'VERSION_COMPARE_UNAVAILABLE', 'A comparação de versões ainda não está disponível.'));
        return normalizeComparison(rows, { a, b, maxChars });
    }

    async function getVersionReview(actorId, versionId, projectId, requestId) {
        const [version] = await listVersions(actorId, projectId, { versionId, requestId, concludedOnly: true });
        if (!version) throw new HttpError(404, 'VERSION_NOT_FOUND', 'Versão não encontrada neste projeto.');
        let previewPath = null;
        // A prévia vem do banco: PDF original ou PDF derivado de DOCX com conversão aprovada (entrega v2 `previa`).
        if (version.documentos?.previa) {
            previewPath = `/api/aluno/projeto/versoes/${versionId}/previa`;
        }
        return { versao: version, visualizacao: { caminho: previewPath } };
    }

    return {
        ...preparations,
        getMessageChannelModel: input => messageChannel.model(input),
        listMessageChannels: input => messageChannel.channels(input), // UI-MENSAGENS-2 (124)
        listMessageChannelMessages: input => messageChannel.list(input),
        sendMessageChannelMessage: input => messageChannel.send(input),
        markMessageChannelRead: input => messageChannel.mark(input),
        async authenticate(token) {
            const { data, error } = await auth.getUser(token);
            if (error || !data?.user) {
                throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido ou expirado.');
            }
            // 070: fatores verificados na conta (o Auth devolve junto com o usuário): quem cadastrou a verificação passa a precisar dela.
            const factors = Array.isArray(data.user.factors) ? data.user.factors : [];
            return { userId: data.user.id, email: data.user.email || null, authTime: sessionAuthTime(token), aal: sessionAal(token),
                mfaEnrolled: factors.some(f => f?.status === 'verified'), mfaRecent: recentMfa(token), factors: factors.map(f => ({ id: f?.id, status: f?.status })) };
        },

        async getMyProfile({ userId, requestId }) {
            return getProfile(userId, undefined, requestId);
        },

        async getMyNavigation({ userId, requestId }) {
            const profile = await getProfile(userId, undefined, requestId);
            if (profile.funcao === 'aluno') {
                let enabled=false, state='locked';
                try {
                    await projectContext.resolve({studentId:userId,requestId});
                    enabled=true; state='active';
                } catch(error) {
                    if (error.status===409 && error.code==='PROJETO_CONTEXTO_AMBIGUO') { enabled=true; state='active'; }
                    else if (error.status===503) state='unavailable';
                    else if (error.status===403) state='restricted';
                    else if (error.status!==404) throw error;
                }
                return {perfil:profile,itens:[
                    {id:'student-project',label:'Meu TCA',enabled,state,href:enabled?'/project':null,
                        description:enabled?'Acompanhe seu projeto, tema, orientador e arquivos.':state==='locked'?'Disponível após a confirmação da sua inscrição.':state==='unavailable'?'Não foi possível verificar seu projeto. Atualize a página.':'Seu projeto não está disponível para acesso neste momento.'},
                    {id:'institutional-archive',label:'Acervo',enabled:true,href:'/archive',
                        description:'Pesquise TCAs de turmas anteriores por título, tema e ano.'},
                ]};
            }
            return {
                perfil: profile,
                itens: NAVIGATION_BY_ROLE[profile.funcao] || [],
            };
        },

        async checkReadiness() {
            if (!postgresGateway || typeof postgresGateway.ready !== 'function') {
                throw new HttpError(503, 'DEPENDENCY_UNAVAILABLE', 'O serviço ainda não está pronto.');
            }
            await postgresGateway.ready();
        },

        async getStudentDashboard({ projectId, studentId, requestId }) {
            const profile = await getProfile(studentId, 'aluno', requestId);
            let selected;
            try { selected = await projectContext.dashboard({ studentId, projectId, requestId }); }
            catch (error) { if (!(error instanceof HttpError) || error.status !== 404) throw error; }
            // A inscrição legada foi encerrada: sem projeto, não há lista de orientadores neste painel.
            return { perfil: profile, projeto: selected || null, orientadores: [] };
        },

        async listStudentProjects({ studentId, limit, cursor, requestId }) {
            await getProfile(studentId, 'aluno', requestId);
            return projectContext.list({ studentId, limit, cursor, requestId });
        },

        async updateStudentTheme({ projectId, studentId, requestId, theme }) {
            await getProfile(studentId, 'aluno', requestId);
            const selected = await getStudentProject(studentId, projectId, requestId);
            return projectContext.updateTheme({ studentId, projectId: selected.id, requestId, theme });
        },

        async listStudentVersions({ projectId, studentId, requestId }) {
            await getProfile(studentId, 'aluno', requestId);
            const project = await getStudentProject(studentId, projectId, requestId);
            return listVersions(studentId, project.id, { requestId, concludedOnly: true });
        },

        async uploadStudentVersion({ studentId, requestId }) {
            await getProfile(studentId, 'aluno', requestId);
            throw new HttpError(409, 'DOCUMENT_PREPARATION_REQUIRED', 'Atualize a página e prepare o documento antes de confirmar uma versão.');
        },

        async createStudentVersionDownload({ projectId, studentId, requestId, versionId }) {
            await getProfile(studentId, 'aluno', requestId);
            const project = await getStudentProject(studentId, projectId, requestId);
            return openPrivateDocument(studentId, versionId, project.id, { requestId });
        },

        async createStudentVersionPreview({ projectId, studentId, requestId, versionId }) {
            await getProfile(studentId, 'aluno', requestId);
            const project = await getStudentProject(studentId, projectId, requestId);
            return openPrivateDocument(studentId, versionId, project.id, { preview: true, requestId });
        },

        async compareStudentVersions({ projectId, studentId, requestId, a, b, maxChars }) {
            await getProfile(studentId, 'aluno', requestId);
            const project = await getStudentProject(studentId, projectId, requestId);
            return compareVersionTexts(studentId, project.id, a, b, requestId, maxChars);
        },

        async getStudentVersionReview({ projectId, studentId, requestId, versionId }) {
            await getProfile(studentId, 'aluno', requestId);
            const project = await getStudentProject(studentId, projectId, requestId);
            return getVersionReview(studentId, versionId, project.id, requestId);
        },

        async listStudentMessages({ projectId, studentId, requestId, limit, antes, apos }) {
            await getProfile(studentId, 'aluno', requestId);
            const model = await messageChannel.model({ userId: studentId, requestId, projectId });
            return messageChannel.list({ userId: studentId, requestId, projectId: model.projeto.id, limit, antes, apos });
        },

        async sendStudentMessage({ projectId, studentId, requestId, versionId, clientRequestId, content }) {
            await getProfile(studentId, 'aluno', requestId);
            const model = await messageChannel.model({ userId: studentId, requestId, projectId });
            return messageChannel.send({ userId: studentId, requestId, projectId: model.projeto.id, versionId, clientRequestId, content });
        },

        async markStudentMessagesRead({ projectId, studentId, requestId, messageIds }) {
            await getProfile(studentId, 'aluno', requestId);
            const model = await messageChannel.model({ userId: studentId, requestId, projectId });
            return messageChannel.mark({ userId: studentId, requestId, projectId: model.projeto.id, messageIds });
        },

        async getProfessorDashboard(input) {
            return teacherProjects.dashboard(input);
        },
        async getProfessorVersionReview(input) {
            return advisorReviews.get(input);
        },

        async listProfessorProjectVersions({ professorId, projectId, requestId }) {
            await getProfile(professorId, 'professor', requestId);
            return listVersions(professorId, projectId, { requestId });
        },

        async createProfessorVersionDownload({ professorId, projectId, versionId, requestId }) {
            await requireProfessorProject(professorId, projectId, requestId);
            return openPrivateDocument(professorId, versionId, projectId, { requestId, restrictOriginal: true });
        },

        async compareProfessorVersions({ professorId, projectId, requestId, a, b, maxChars }) {
            await requireProfessorProject(professorId, projectId, requestId);
            return compareVersionTexts(professorId, projectId, a, b, requestId, maxChars);
        },

        async createProfessorVersionPreview({ professorId, projectId, versionId, requestId }) {
            await requireProfessorProject(professorId, projectId, requestId);
            return openPrivateDocument(professorId, versionId, projectId, { preview: true, requestId, restrictOriginal: true });
        },

        async createBoardVersionDownload({ memberId, boardId, versionId, requestId }) {
            return openPrivateDocument(memberId, versionId, null, { boardId, requestId, restrictOriginal: true });
        },

        async createBoardVersionPreview({ memberId, boardId, versionId, requestId }) {
            return openPrivateDocument(memberId, versionId, null, { boardId, preview: true, requestId, restrictOriginal: true });
        },

        async saveProfessorVersionReview(input) {
            return advisorReviews.save(input);
        },

        async listVersionComments(input) { return reviewComments.list(input); },
        async getVersionComment(input) { return reviewComments.get(input); },
        async saveVersionComment(input) { return reviewComments.save(input); },
        // F1-G (076): marca do aluno por correção e "visto pelo aluno" no parecer.
        async getReviewFollowup(input) { return reviewFollowup.get(input); },
        async markReviewCorrection(input) { return reviewFollowup.mark(input); },
        async markReviewSeen(input) { return reviewFollowup.seen(input); },
        // F1-I (080): comentários salvos do orientador (sempre os do próprio ator).
        async listSavedComments(input) { return savedComments.list(input); },
        async saveSavedComment(input) { return savedComments.save(input); },
        async removeSavedComment(input) { return savedComments.remove(input); },
        async listSeenGuides(input) { return firstAccess.list(input); }, // F4-D
        async markGuideSeen(input) { return firstAccess.markSeen(input); }, // F4-D
        // F2-G (088): comunicado da coordenação (Início) e lembrete a quem não se inscreveu.
        async listMyNotices(input) { return coordinationNotices.mine(input); },
        async listCoordinationNotices(input) { return coordinationNotices.list(input); },
        async publishCoordinationNotice(input) { return coordinationNotices.publish(input); },
        async closeCoordinationNotice(input) { return coordinationNotices.close(input); },
        async getEnrollmentReminder(input) { return coordinationNotices.reminderStatus(input); },
        async sendEnrollmentReminder(input) { return coordinationNotices.sendReminder(input); },

        async listProfessorProjectMessages({ professorId, projectId, requestId, limit, antes, apos }) {
            await requireProfessorProject(professorId, projectId, requestId);
            return messageChannel.list({ userId: professorId, requestId, projectId, limit, antes, apos });
        },

        async sendProfessorProjectMessage({ professorId, projectId, requestId, versionId, clientRequestId, content }) {
            await requireProfessorProject(professorId, projectId, requestId);
            return messageChannel.send({ userId: professorId, projectId, requestId, versionId, clientRequestId, content });
        },

        async markProfessorProjectMessagesRead({ professorId, projectId, requestId, messageIds }) {
            await requireProfessorProject(professorId, projectId, requestId);
            return messageChannel.mark({ userId: professorId, requestId, projectId, messageIds });
        },

        async listNotifications({ userId, requestId, limit, cursor, unread }) {
            await getProfile(userId, undefined, requestId);
            const page = notificationPage({ limit, cursor, unread });
            const rows = await asActor({ userId, requestId },
                'SELECT sgtca.listar_notificacoes($1::integer,$2::boolean,$3::timestamptz,$4::uuid) AS pagina',
                [page.limit, page.unread, page.boundary?.time ?? null, page.boundary?.id ?? null], {
                    NOTIFICACAO_PAGINA_INVALIDA: () => new HttpError(400, 'INVALID_NOTIFICATION_PAGE', 'A página de notificações é inválida. Atualize a lista.'),
                }, () => new HttpError(503, 'NOTIFICATIONS_NOT_CONFIGURED', 'As notificações ainda não foram configuradas.'));
            const result = rows?.[0]?.pagina;
            if (!Array.isArray(rows) || rows.length !== 1 || !result || !Array.isArray(result.itens)
                || result.itens.length > page.limit || typeof result.ha_mais !== 'boolean'
                || !Number.isSafeInteger(result.nao_lidas) || result.nao_lidas < 0) {
                throw new HttpError(503, 'NOTIFICATIONS_UNAVAILABLE', 'Não foi possível consultar as notificações. Tente novamente.');
            }
            const items = result.itens.map(item => pick(item, ['id', 'tipo', 'titulo', 'corpo', 'link', 'lida_em', 'criado_em']));
            if (result.ha_mais && items.length === 0) {
                throw new HttpError(503, 'NOTIFICATIONS_UNAVAILABLE', 'Não foi possível consultar as notificações. Tente novamente.');
            }
            return {
                itens: items,
                naoLidas: result.nao_lidas,
                proximoCursor: result.ha_mais ? notificationCursor(items.at(-1)) : null,
            };
        },

        async markNotificationRead({ userId, requestId, notificationId }) {
            await getProfile(userId, undefined, requestId);
            const rows = await asActor({ userId, requestId }, 'SELECT * FROM sgtca.marcar_notificacao_lida_ator($1::uuid)', [notificationId], {
                NOTIFICACAO_NAO_ENCONTRADA: () => new HttpError(404, 'NOTIFICATION_NOT_FOUND', 'Notificação não encontrada.'),
            }, () => new HttpError(503, 'NOTIFICATIONS_NOT_CONFIGURED', 'As notificações ainda não foram configuradas.'));
            const notification = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
            if (!notification?.id || !notification.lida_em) {
                throw new HttpError(503, 'NOTIFICATIONS_UNAVAILABLE', 'Não foi possível confirmar a leitura. Tente novamente.');
            }
            const readAt = notification.lida_em instanceof Date ? notification.lida_em.toISOString() : notification.lida_em;
            return { id: notification.id, lida_em: readAt };
        },

        async sendProjectToBoard({ professorId, projectId, versionId, requestId }) {
            await requireProfessorProject(professorId, projectId, requestId);
            if (typeof versionId !== 'string' || !UUID_PATTERN.test(versionId)) {
                throw new HttpError(400, 'INVALID_FIELD', 'A versão deve ser um UUID válido.');
            }
            if (!postgresGateway || typeof postgresGateway.withActor !== 'function') {
                throw new HttpError(503, 'BOARD_UNAVAILABLE', 'O envio à banca está temporariamente indisponível.');
            }
            let rows;
            try {
                rows = await postgresGateway.withActor({ userId: professorId, ...(requestId === undefined ? {} : { requestId }) }, async ({ query }) => {
                    const result = await query('SELECT * FROM sgtca.enviar_banca_com_versao($1,$2)', [projectId, versionId]);
                    return result.rows;
                });
            } catch (error) {
                if (error?.code === 'P0001') {
                    if (error.message === 'PERFIL_NAO_AUTORIZADO' || error.message === 'BANCA_NAO_AUTORIZADA') {
                        throw new HttpError(403, 'BOARD_FORBIDDEN', 'Você não pode enviar este projeto à banca.');
                    }
                    if (error.message === 'BANCA_VERSAO_INVALIDA') {
                        throw new HttpError(409, 'BOARD_VERSION_INVALID', 'A versão selecionada não está liberada para a banca.');
                    }
                    if (error.message === 'BANCA_NAO_PREPARADA' || error.message === 'BANCA_COMPOSICAO_INVALIDA'
                        || error.message === 'BANCA_MEMBRO_INATIVO' || error.message === 'BANCA_MEMBRO_NAO_HABILITADO') {
                        throw new HttpError(409, 'BOARD_NOT_READY', 'A composição da banca precisa ser confirmada pela coordenação.');
                    }
                    if (error.message === 'BANCA_ESTADO_ALTERADO') {
                        throw new HttpError(409, 'PROJECT_STATE_CHANGED', 'O projeto foi alterado por outra operação. Atualize a página e tente novamente.');
                    }
                }
                throw new HttpError(503, 'BOARD_UNAVAILABLE', 'O envio à banca está temporariamente indisponível.');
            }
            if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id_projeto !== projectId
                || rows[0]?.id_versao_congelada !== versionId || rows[0]?.estado !== 'enviada') {
                throw new HttpError(503, 'BOARD_UNAVAILABLE', 'O envio à banca está temporariamente indisponível.');
            }
            return { id: projectId, status: 'enviado_banca', id_versao_congelada: versionId };
        },
    };
}

module.exports = { createSgtcaService };


