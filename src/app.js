'use strict';

const express = require('express');
const path = require('node:path');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('./errors');
const { authentication } = require('./middleware/authentication');
const { errorHandler, notFound } = require('./middleware/error-handler');
const { requestContext, requestLogger } = require('./middleware/request-context');
const { healthRouter } = require('./routes/health');
const { professorRouter } = require('./routes/professor');
const { sessionRouter } = require('./routes/session');
const { studentRouter } = require('./routes/student');

function createApp({ config, service, logger = console }) {
    if (!config || !service) throw new TypeError('config e service são obrigatórios.');

    const app = express();
    app.disable('x-powered-by');
    if (config.trustProxy) app.set('trust proxy', config.trustProxy);

    app.use(requestContext);
    app.use(requestLogger(logger));
    app.use(helmet({
        crossOriginResourcePolicy: { policy: 'same-site' },
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                baseUri: ["'self'"],
                connectSrc: ["'self'", new URL(config.supabaseUrl).origin],
                fontSrc: ["'self'", 'data:'],
                frameAncestors: ["'none'"],
                imgSrc: ["'self'", 'data:'],
                objectSrc: ["'none'"],
                scriptSrc: ["'self'", "'unsafe-inline'"],
                styleSrc: ["'self'", "'unsafe-inline'"],
                upgradeInsecureRequests: config.nodeEnv === 'production' ? [] : null,
            },
        },
    }));
    app.use(cors({
        origin(origin, callback) {
            if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
            return callback(new HttpError(403, 'ORIGIN_FORBIDDEN', 'Origem não autorizada.'));
        },
        methods: ['GET', 'POST', 'OPTIONS'],
        allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id'],
        exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy'],
        maxAge: 600,
    }));
    app.use(express.json({ limit: '32kb', strict: true }));

    app.use(rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 300,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        skip: (req) => req.path === '/api/health/live',
        message: {
            error: 'Muitas requisições. Tente novamente mais tarde.',
            code: 'RATE_LIMITED',
        },
    }));

    const authenticate = authentication(service);

    app.use('/api/health', healthRouter(service));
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
    app.use('/api', sessionRouter({ service, authenticate }));
    app.use('/api/aluno', studentRouter({ service, authenticate }));
    app.use('/api/professor', professorRouter({ service, authenticate }));

    if (config.serveStatic) {
        const publicRoot = path.resolve(__dirname, '..');
        const supabaseBrowserBundle = require.resolve('@supabase/supabase-js/dist/umd/supabase.js');

        app.get('/vendor/supabase.js', (_req, res) => {
            res.set('Cache-Control', 'public, max-age=86400, immutable');
            res.sendFile(supabaseBrowserBundle);
        });

        const pages = new Map([
            ['/', 'index.html'],
            ['/index.html', 'index.html'],
            ['/dashboard_aluno.html', 'dashboard_aluno.html'],
            ['/dashboard_professor.html', 'dashboard_professor.html'],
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
    }

    app.use(notFound);
    app.use(errorHandler(logger));

    return app;
}

module.exports = { createApp };
