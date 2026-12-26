'use strict';

const express = require('express');
const path = require('node:path');
const cors = require('cors');
const { HttpError } = require('./errors');
const { authentication } = require('./middleware/authentication');
const { generalRateLimit } = require('./middleware/general-rate-limit'); // F1-M
const { errorHandler, notFound, rateLimitHandler } = require('./middleware/error-handler');
const { requestContext, requestLogger } = require('./middleware/request-context');
const { securityHeaders } = require('./middleware/security-headers');
const { healthRouter, deployProbes } = require('./routes/health');
const { professorRouter } = require('./routes/professor');
const { permissionsRouter } = require('./routes/permissions');
const { sessionRouter } = require('./routes/session');
const { meSummaryRouter } = require('./routes/me-summary');
const { documentPreparationsRouter } = require('./routes/document-preparations');
const { studentRouter } = require('./routes/student');
const { campaignsRouter } = require('./routes/campaigns');
const { archiveRouter } = require('./routes/archive');
const { boardRouter } = require('./routes/board');
const { reportsRouter } = require('./routes/reports');
const { coordinationOverviewRouter } = require('./routes/coordination-overview');
const { deadlinesRouter } = require('./routes/deadlines');
const { auditRouter } = require('./routes/audit');
const { privacyRouter } = require('./routes/privacy');
const { panelRouter } = require('./routes/panel');
const { turmasRouter, rolloverPath } = require('./routes/turmas');
const { accountsRouter, IMPORT_PATHS: ACCOUNTS_IMPORT_PATHS } = require('./routes/accounts');
const { messageChannelRouter } = require('./routes/message-channel');
const { reviewCommentsRouter } = require('./routes/review-comments');
const { reviewFollowupRouter } = require('./routes/review-followup'); // F1-G
const { savedCommentsRouter } = require('./routes/saved-comments'); // F1-I
const { firstAccessRouter } = require('./routes/first-access'); // F4-D
const { registerPdfAssets } = require('./routes/pdf-assets');
const { authProxyRouter } = require('./routes/auth-proxy');
const { advisorsRouter } = require('./routes/advisors'); // F1-B
const { pickerSearchRouter } = require('./routes/picker-search'); // F2-A
const { paletteSearchRouter } = require('./routes/palette-search'); // F4-A
const { campaignWizardRouter } = require('./routes/campaign-wizard'); // F2-B
const { projectListRouter, EXPORT_PATH: PROJECT_EXPORT_PATH } = require('./routes/project-list'); // F2-E
const { coordinationNoticesRouter } = require('./routes/coordination-notices'); // F2-G
const { runWithAuth } = require('./infra/auth-context');

function createApp({ config, service, revision, permissionsService = null, campaignsService = null, archiveService = null, archiveFileService = null, archiveConsentService = null, boardService = null, reportsService = null, accountsService = null, turmasService = null, deadlinesService = null, auditService = null, privacyService = null, panelService = null, advisorPhotosService = null, pickerSearchService = null, paletteSearchService = null, projectListService = null, campaignWizardService = null, rateLimitClock = Date.now, logger = console }) {
    if (!config || !service) throw new TypeError('config e service são obrigatórios.');

    const app = express();
    app.disable('x-powered-by');
    // F4-B: comparação de versões (limites por variável de ambiente; padrões quando a configuração não os traz).
    const versionCompare = { perMinute: config.versionComparePerMinute ?? 20, maxChars: config.versionCompareMaxChars ?? 300000 };
    if (config.trustProxy) app.set('trust proxy', config.trustProxy);

    app.use(requestContext);
    app.use(requestLogger(logger));
    app.use(securityHeaders(config));
    app.use(cors({
        origin(origin, callback) {
            if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
            return callback(new HttpError(403, 'ORIGIN_FORBIDDEN', 'Origem não autorizada.'));
        },
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id', 'X-File-Name', 'Idempotency-Key'],
        exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy'],
        maxAge: 600,
    }));
    const parseJson = express.json({ limit: '32kb', strict: true });
    // The retired upload protocol must fail before any body parser consumes bytes.
    // F2-R2: a exportação de Projetos lê o próprio corpo, com limite calculado de PROJECT_EXPORT_MAX_ROWS (rota).
    // F3-B: a importação de contas também (limite calculado de ACCOUNTS_IMPORT_MAX_KB, lido depois da autenticação).
    app.use((req, res, next) => req.method === 'POST' && (req.path === '/api/aluno/projeto/versoes' || req.path === PROJECT_EXPORT_PATH || ACCOUNTS_IMPORT_PATHS.includes(req.path) || rolloverPath.test(req.path))
        ? next() : parseJson(req, res, next));

    // F0-J (16/11/2026): páginas, /assets e /vendor são arquivos estáticos (não tocam o banco e o navegador
    // guarda em cache) e ficam fora da contagem do limite geral. Uma escola inteira sai por um endereço só; contar
    // estilo, fonte e ícone esgotava o limite sem ninguém clicar em nada. A API e o /auth continuam contados.
    const staticPagePaths = new Set();
    const isStaticRead = (req) => (req.method === 'GET' || req.method === 'HEAD')
        && (req.path.startsWith('/assets/') || req.path.startsWith('/vendor/') || staticPagePaths.has(req.path));
    // F1-M: limite geral em camadas (teto por endereço; API logada por conta; o resto por endereço). Ver o módulo.
    app.use(generalRateLimit({
        service,
        ipCeiling: config.rateLimitIpCeiling,
        now: rateLimitClock,
        skip: (req) => req.path === '/api/health/live' || req.path === '/health' || req.path === '/version' || isStaticRead(req),
        alsoByAddress: (req) => req.method === 'POST' && req.path.toLowerCase().replace(/\/+$/, '') === '/api/account/password',
        onLimited: rateLimitHandler({
            error: 'Muitas requisições. Tente novamente mais tarde.',
            code: 'RATE_LIMITED',
        }),
    }));

    const authenticate = authentication(service);

    // 070: as rotas de fator conferem a sessão no SGTCA (revogada → 401) antes de chegar ao Auth.
    const checkSession = async token => {
        const auth = await service.authenticate(token);
        if (typeof accountsService?.state === 'function') {
            await runWithAuth({ authTime: auth.authTime ?? null, aal: auth.aal ?? null, mfa: auth.mfaEnrolled === true },
                () => accountsService.state({ userId: auth.userId, requestId: '' }));
        }
        return { factors: auth.factors || [] };
    };
    if (config.authProxyEnabled) app.use('/auth/v1', authProxyRouter({ internalUrl: config.supabaseInternalUrl, checkSession, now: rateLimitClock }));
    app.use('/api/health', healthRouter(service));
    app.use(deployProbes(service, revision === undefined ? undefined : { revision }));
    app.get('/api/config', (_req, res) => {
        res.set('Cache-Control', 'no-store').json({
            supabaseUrl: config.supabaseUrl,
            supabaseAnon: config.supabaseAnonKey,
            data: {
                supabaseUrl: config.supabaseUrl,
                supabaseAnon: config.supabaseAnonKey,
            },
        });
    });
    app.use('/api', meSummaryRouter({ service, deadlinesService, boardService, campaignsService, archiveConsentService, reportsService, authenticate }));
    app.use('/api', sessionRouter({ service, permissionsService, campaignsService, archiveService, boardService, accountsService, turmasService, deadlinesService, auditService, authenticate }));
    app.use('/api', permissionsRouter({ permissionsService, authenticate }));
    app.use('/api/campaigns', campaignsRouter({ campaignsService, authenticate, openingPerMinute: config.campaignOpeningPerMinute }));
    app.use('/api/archive', archiveRouter({ archiveService, archiveFileService, authenticate }));
    app.use('/api/board', boardRouter({ boardService, documentService: service, authenticate, coordinationPerMinute: config.boardCoordinationPerMinute, evaluationCalcPerMinute: config.boardEvaluationCalcPerMinute }));
    app.use('/api/reports', reportsRouter({ reportsService, authenticate }));
    app.use('/api/coordenacao', coordinationOverviewRouter({ reportsService, authenticate, perMinute: config.coordinationOverviewPerMinute })); // F2-D: Início da coordenação
    app.use('/api', turmasRouter({ turmasService, authenticate }));
    app.use('/api', accountsRouter({ accountsService, authenticate, logger, listPerMinute: config.accountsListPerMinute, bulkMax: config.accountsBulkMax,
        importMaxRows: config.accountsImportMaxRows, importMaxBytes: config.accountsImportMaxKb ? config.accountsImportMaxKb * 1024 : undefined, importBatch: config.accountsImportBatch })); // F3-A: Contas
    app.use('/api', deadlinesRouter({ deadlinesService, authenticate }));
    app.use('/api', auditRouter({ auditService, authenticate }));
    app.use('/api', privacyRouter({ privacyService, authenticate }));
    app.use('/api', panelRouter({ panelService, authenticate }));
    app.use('/api', advisorsRouter({ advisorPhotosService, authenticate })); // F1-B: orientadores (foto e linha de interesse)
    app.use('/api', projectListRouter({ projectListService, authenticate, perMinute: config.projectListPerMinute, exportMaxRows: config.projectExportMaxRows })); // F2-E: lista de projetos da coordenação
    app.use('/api/busca', pickerSearchRouter({ pickerSearchService, authenticate, perMinute: config.pickerSearchPerMinute })); // F2-A: seletor (.picker)
    app.use('/api/paleta', paletteSearchRouter({ paletteSearchService, authenticate, perMinute: config.paletteSearchPerMinute, perHour: config.paletteSearchPerHour,
        minChars: config.paletteSearchMinChars, maxResults: config.paletteSearchMaxResults })); // F4-A: busca da paleta "Ir para…"
    app.use('/api/campaign-wizard', campaignWizardRouter({ campaignWizardService, authenticate })); // F2-B: assistente de nova campanha
    app.use('/api/aluno', documentPreparationsRouter({ service, authenticate, maxUploadBytes: config.maxUploadBytes, docxEnabled: config.docxPreparationEnabled === true, archiveConsent: archiveConsentService }));
    app.use('/api/aluno', studentRouter({
        service,
        authenticate,
        maxUploadBytes: config.maxUploadBytes,
        compare: versionCompare, // F4-B
    }));
    app.use('/api/professor', professorRouter({ service, authenticate, compare: versionCompare }));
    app.use('/api/message-channel', messageChannelRouter({ service, authenticate, listPerMinute: config.messageChannelListPerMinute ?? 60 }));
    app.use('/api/review-comments', reviewCommentsRouter({ service, authenticate }));
    app.use('/api/review-followup', reviewFollowupRouter({ service, authenticate })); // F1-G
    app.use('/api/saved-comments', savedCommentsRouter({ service, authenticate })); // F1-I
    app.use('/api/me/guides', firstAccessRouter({ service, authenticate })); // F4-D: primeiro acesso guiado
    app.use('/api', coordinationNoticesRouter({ service, authenticate, perHour: config.coordinationNoticesPerHour })); // F2-G: comunicado e lembrete

    if (config.serveStatic) {
        registerPdfAssets(app);
        const publicRoot = path.resolve(__dirname, '..');
        const supabaseBrowserBundle = require.resolve('@supabase/supabase-js/dist/umd/supabase.js');

        app.get('/vendor/supabase.js', (_req, res) => {
            res.set('Cache-Control', 'public, max-age=86400, immutable');
            res.sendFile(supabaseBrowserBundle);
        });

        const pages = new Map([
            ['/', 'index.html'],
            ['/index.html', 'index.html'],
            ['/home', 'inicio.html'],
            ['/project', 'dashboard_aluno.html'],
            ['/teacher', 'dashboard_professor.html'],
            ['/review', 'revisao_versao.html'],
            ['/advisor-review', 'revisao_orientador.html'],
            ['/messages', 'mensagens.html'],
            ['/notifications', 'notificacoes.html'],
            ['/campaigns', 'campanhas.html'],
            ['/campaign-admin', 'coordenacao_campanhas.html'],
            ['/campaign-new', 'coordenacao_nova_campanha.html'], // F2-B
            ['/archive', 'acervo.html'],
            ['/archive-admin', 'acervo.html'], // F3-E: a catalogação é a aba "Catalogar" do Acervo
            ['/board-admin', 'coordenacao_bancas.html'],
            ['/my-boards', 'minhas_bancas.html'],
            ['/board-evaluation', 'avaliacao_banca.html'],
            ['/evaluation-models', 'modelos_avaliacao.html'],
            ['/board-result', 'resultado_banca.html'],
            ['/archived-messages', 'mensagens_arquivadas.html'],
            ['/archived-project', 'projeto_arquivado.html'],
            ['/my-published', 'meus_tcas_publicados.html'],
            ['/reports', 'relatorios.html'],
            ['/calendar', 'calendario.html'],
            ['/access-admin', 'gestao_acessos.html'],
            ['/accounts', 'contas.html'],
            ['/turmas', 'turmas.html'],
            ['/password', 'trocar_senha.html'],
            ['/deadline-admin', 'prazos.html'],
            ['/projects-admin', 'projetos.html'], // F2-E
            ['/my-deadlines', 'meus_prazos.html'],
            ['/audit', 'auditoria.html'],
            ['/my-data', 'meus_dados.html'],
            ['/mfa', 'mfa.html'],
            ['/painel', 'painel.html'],
            ['/settings', 'configuracoes.html'],
            ['/orientadores', 'orientadores.html'], // F1-B
            ['/campaign-live', 'abertura_ao_vivo.html'], // F2-H
            ['/comunicados', 'comunicados.html'], // F2-G
            ['/compare', 'comparar_versoes.html'], // F4-B
        ]);

        for (const [route, file] of pages) {
            staticPagePaths.add(route);
            app.get(route, (_req, res, next) => {
                res.set('Cache-Control', 'no-store');
                res.sendFile(file, {
                    root: publicRoot,
                    dotfiles: 'deny',
                    cacheControl: false,
                }, (error) => error ? next(error) : undefined);
            });
        }

        for (const asset of [
            'login-guard.js',
            'login.js',
            'home.js',
            'student-dashboard.js',
            'document-preparations.js',
            'advisor-chat-card.js', // UI-CHAT: conversa com o orientador no Meu TCA
            'teacher-dashboard.js',
            'review-version.js',
            'advisor-review.js',
            'review-comments.js',
            'review-corrections.js', // F1-G
            'saved-comments.js', // F1-I
            'metis-guia.js', // F4-D: primeiro acesso guiado
            'metis-motion.js', // F4-G: passagem da Trilha e números que contam
            'pdf-preview.js',
            'pdf-grifos.js', // UI-GRIFOS: trechos comentados grifados no PDF
            'pdf-margem.js', // UI-DOCS: comentários na margem, alinhados ao trecho
            'messages.js',
            'notifications-page.js',
            'notifications.js',
            'campaigns.js',
            'campaign-admin.js',
            'campaign-tabs.js', // F2-C
            'campaign-live.js', // F2-H
            'archive.js',
            'archive-cite.js', // F3-E
            'archive-tabs.js', // F3-E
            'archive-admin.js',
            'board-admin.js',
            'my-boards.js',
            'board-evaluation.js',
            'evaluation-models.js',
            'board-result.js',
            'archived-messages.js',
            'archived-project.js',
            'my-published.js',
            'reports.js',
            'visao-geral.js', // F2-D: Início da coordenação
            'archive-consent.js',
            'calendar.js',
            'access-admin.js',
            'access-grants.js',
            'accounts.js',
            'turmas.js',
            'password-change.js',
            'deadline-admin.js',
            'project-list.js', // F2-E
            'my-deadlines.js',
            'audit.js',
            'audit-phrases.js', // F3-F: frases legíveis da auditoria
            'my-data.js',
            'xlsx-writer.js',
            'mfa.js',
            'panel.js',
            'server-state.js', // F3-F: estado do sistema (/health e /version) na tela Servidor
            'settings.js',
            'orientadores.js', // F1-B
            'metis-recorte.js', // F1-B: recorte de foto (canvas)
            'metis-retrato.js', // F1-B: componente .retrato (foto ou iniciais)
            'metis-picker.js', // F2-A: componente .picker (seletor no lugar de identificador)
            'coordination-notices.js', // F2-G: página Comunicados
            'notices-home.js', // F2-G: comunicado fixado no Início
            'enrollment-reminder.js', // F2-G: lembrete em Relatórios
            'campaign-wizard.js', // F2-B: assistente de nova campanha
            'version-diff.js', // F4-B: diff de texto no navegador (com limite)
            'version-compare.js', // F4-B: página Comparar versões
            // METIS (reforma da interface): sistema de design, moldura e página de erro.
            'metis.css',
            'metis-icons.svg',
            'metis-shell.js',
            'metis-theme.js',
            'fonts/inter-latin-wght-normal.woff2',
            'fonts/inter-latin-ext-wght-normal.woff2',
            'fonts/poppins-latin-600-normal.woff2',
            'fonts/poppins-latin-700-normal.woff2',
            'brand/favicon.svg',
            'brand/icone-app.svg',
            'brand/colegio-shunji-nishimura.svg',
            'brand/colegio-shunji-nishimura-escuro.svg',
            'brand/metis-horizontal-claro.svg',
            'brand/metis-horizontal-escuro.svg',
            'brand/metis-horizontal-branco.svg',
            'brand/metis-simbolo-claro.svg',
            'brand/metis-simbolo-escuro.svg',
            'brand/metis-simbolo-branco.svg',
        ]) {
            // Fontes e logotipos não mudam entre versões: cache de 7 dias. CSS e JS seguem revalidando sempre.
            const cacheControl = /^(?:fonts|brand)\//.test(asset) ? 'public, max-age=604800' : 'no-cache';
            app.get(`/assets/${asset}`, (_req, res, next) => {
                res.sendFile(asset, {
                    root: path.join(publicRoot, 'public'),
                    dotfiles: 'deny',
                    cacheControl: false,
                    headers: { 'Cache-Control': cacheControl },
                }, (error) => {
                    if (!error || res.headersSent) return;
                    // Arquivo da lista que ainda não existe no disco: mesmo 404 de rota desconhecida, sem expor caminho.
                    if (error.code === 'ENOENT' || error.status === 404 || error.statusCode === 404) return next();
                    next(error);
                });
            });
        }

        const legacyRoutes = new Map([
            ['/inicio.html', '/home'],
            ['/dashboard_aluno.html', '/project'],
            ['/dashboard_professor.html', '/teacher'],
            ['/revisao_versao.html', '/review'],
            ['/mensagens.html', '/messages'],
            ['/notificacoes.html', '/notifications'],
            ['/campanhas.html', '/campaigns'],
            ['/coordenacao_campanhas.html', '/campaign-admin'],
            ['/coordenacao_bancas.html', '/board-admin'],
            ['/minhas_bancas.html', '/my-boards'],
            ['/calendario.html', '/calendar'],
        ]);
        for (const [legacyRoute, cleanRoute] of legacyRoutes) {
            app.get(legacyRoute, (req, res) => {
                const queryIndex = req.originalUrl.indexOf('?');
                const query = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
                res.redirect(308, `${cleanRoute}${query}`);
            });
        }
    }

    app.use(notFound);
    app.use(errorHandler(logger));

    return app;
}

module.exports = { createApp };



