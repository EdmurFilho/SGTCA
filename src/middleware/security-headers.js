'use strict';

const helmet = require('helmet');

function securityHeadersOptions(config) {
    if (!config?.supabaseUrl) throw new TypeError('config.supabaseUrl é obrigatório para os cabeçalhos de segurança.');

    const supabaseOrigin = new URL(config.supabaseUrl).origin;
    return {
        crossOriginResourcePolicy: { policy: 'same-site' },
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                baseUri: ["'self'"],
                connectSrc: ["'self'", supabaseOrigin],
                fontSrc: ["'self'", 'data:'],
                formAction: ["'self'"],
                frameSrc: ["'self'", supabaseOrigin, 'blob:'],
                frameAncestors: ["'none'"],
                imgSrc: ["'self'", 'data:'],
                objectSrc: ["'none'"],
                scriptSrc: ["'self'"],
                styleSrc: ["'self'", "'unsafe-inline'"],
                upgradeInsecureRequests: config.nodeEnv === 'production' ? [] : null,
            },
        },
    };
}

function securityHeaders(config) {
    return helmet(securityHeadersOptions(config));
}

module.exports = { securityHeaders, securityHeadersOptions };
