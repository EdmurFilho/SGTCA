'use strict';

const express = require('express');
const path = require('node:path');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('./errors');
const { authentication } = require('./middleware/authentication');
const { errorHandler, notFound } = require('./middleware/error-handler');
const { requestContext, requestLogger } = require('./middleware/request-context');
const { securityHeaders } = require('./middleware/security-headers');
const { healthRouter, deployProbes } = require('./routes/health');
const { professorRouter } = require('./routes/professor');
const { permissionsRouter } = require('./routes/permissions');
const { sessionRouter } = require('./routes/session');
const { documentPreparationsRouter } = require('./routes/document-preparations');
const { studentRouter } = require('./routes/student');
const { campaignsRouter } = require('./routes/campaigns');
const { archiveRouter } = require('./routes/archive');
const { boardRouter } = require('./routes/board');
const { reportsRouter } = require('./routes/reports');
const { deadlinesRouter } = require('./routes/deadlines');
const { auditRouter } = require('./routes/audit');
const { privacyRouter } = require('./routes/privacy');
const { panelRouter } = require('./routes/panel');
const { accountsRouter } = require('./routes/accounts');
const { messageChannelRouter } = require('./routes/message-channel');
const { reviewCommentsRouter } = require('./routes/review-comments');
const { registerPdfAssets } = require('./routes/pdf-assets');
const { authProxyRouter } = require('./routes/auth-proxy');
const { runWithAuth } = require('./infra/auth-context');

function createApp({ config, service, revision, permissionsService = null, campaignsService = null, archiveService = null, archiveFileService = null, archiveConsentService = null, boardService = null, reportsService = null, accountsService = null, deadlinesService = null, auditService = null, privacyService = null, panelService = null, logger = console }) {
    if (!config || !service) throw new TypeError('config e service são obrigatórios.');

    const app = express();
    app.disable('x-powered-by');
    if (config.trustProxy) app.set('trust proxy', config.trustProxy);

    app.use(requestContext);
    app.use(requestLogger(logger));
    app.use(securityHeaders(config));
    app.use(cors({
        origin(origin, callback) {
            if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
            return callback(new HttpError(403, 'ORIGIN_FORBIDDEN', 'Origem não autorizada.'));
        },
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'OPTIONS'],
        allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id', 'X-File-Name', 'Idempotency-Key'],
        exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy'],
        maxAge: 600,
    }));
    const parseJson = express.json({ limit: '32kb', strict: true });
    // The retired upload protocol must fail before any body parser consumes bytes.
    app.use((req, res, next) => req.method === 'POST' && req.path === '/api/aluno/projeto/versoes'
        ? next() : parseJson(req, res, next));

    app.use(rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 300,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        skip: (req) => req.path === '/api/health/live' || req.path === '/health' || req.path === '/version',
        message: {
            error: 'Muitas requisições. Tente novamente mais tarde.',
            code: 'RATE_LIMITED',
        },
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
    if (config.authProxyEnabled) app.use('/auth/v1', authProxyRouter({ internalUrl: config.supabaseInternalUrl, checkSession }));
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
    app.use('/api', sessionRouter({ service, permissionsService, campaignsService, archiveService, boardService, accountsService, deadlinesService, auditService, authenticate }));
    app.use('/api', permissionsRouter({ permissionsService, authenticate }));
    app.use('/api/campaigns', campaignsRouter({ campaignsService, authenticate }));
    app.use('/api/archive', archiveRouter({ archiveService, archiveFileService, authenticate }));
    app.use('/api/board', boardRouter({ boardService, documentService: service, authenticate }));
    app.use('/api/reports', reportsRouter({ reportsService, authenticate }));
    app.use('/api', accountsRouter({ accountsService, authenticate }));
    app.use('/api', deadlinesRouter({ deadlinesService, authenticate }));
    app.use('/api', auditRouter({ auditService, authenticate }));
    app.use('/api', privacyRouter({ privacyService, authenticate }));
    app.use('/api', panelRouter({ panelService, authenticate }));
    app.use('/api/aluno', documentPreparationsRouter({ service, authenticate, maxUploadBytes: config.maxUploadBytes, docxEnabled: config.docxPreparationEnabled === true, archiveConsent: archiveConsentService }));
    app.use('/api/aluno', studentRouter({
        service,
        authenticate,
        maxUploadBytes: config.maxUploadBytes,
    }));
    app.use('/api/professor', professorRouter({ service, authenticate }));
    app.use('/api/message-channel', messageChannelRouter({ service, authenticate }));
    app.use('/api/review-comments', reviewCommentsRouter({ service, authenticate }));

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
            ['/archive', 'acervo.html'],
            ['/archive-admin', 'catalogo_acervo.html'],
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
            ['/password', 'trocar_senha.html'],
            ['/deadline-admin', 'prazos.html'],
            ['/my-deadlines', 'meus_prazos.html'],
            ['/audit', 'auditoria.html'],
            ['/my-data', 'meus_dados.html'],
            ['/mfa', 'mfa.html'],
            ['/painel', 'painel.html'],
            ['/settings', 'configuracoes.html'],
        ]);

        for (const [route, file] of pages) {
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
            'document-preparations.css',
            'teacher-dashboard.js',
            'review-version.js',
            'advisor-review.js',
            'advisor-review.css',
            'review-comments.js',
            'review-comments.css',
            'pdf-preview.js',
            'messages.js',
            'notifications-page.js',
            'notifications.js',
            'notifications.css',
            'campaigns.js',
            'campaigns.css',
            'campaign-admin.js',
            'campaign-admin.css',
            'archive.js',
            'archive.css',
            'archive-admin.js',
            'archive-admin.css',
            'board-admin.js',
            'board-admin.css',
            'my-boards.js',
            'my-boards.css',
            'board-evaluation.js',
            'board-evaluation.css',
            'evaluation-models.js',
            'evaluation-models.css',
            'board-result.js',
            'archived-messages.js',
            'archived-project.js',
            'my-published.js',
            'reports.js',
            'archive-consent.js',
            'calendar.js',
            'calendar.css',
            'access-admin.js',
            'access-grants.js',
            'accounts.js',
            'password-change.js',
            'deadline-admin.js',
            'my-deadlines.js',
            'audit.js',
            'my-data.js',
            'xlsx-writer.js',
            'mfa.js',
            'panel.js',
            'profile-menu.js',
            'profile-menu.css',
            'settings.js',
        ]) {
            app.get(`/assets/${asset}`, (_req, res) => {
                res.set('Cache-Control', 'no-cache');
                res.sendFile(asset, { root: path.join(publicRoot, 'public'), dotfiles: 'deny' });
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



