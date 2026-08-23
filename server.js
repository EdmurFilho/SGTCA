'use strict';

require('dotenv').config();

const { createApp } = require('./src/app');
const { loadConfig } = require('./src/config');
const { createSupabaseAdmin } = require('./src/infra/supabase');
const { createSgtcaService } = require('./src/services/sgtca-service');

function start(env = process.env) {
    const config = loadConfig(env);
    const supabaseAdmin = createSupabaseAdmin(config);
    const service = createSgtcaService({ supabaseAdmin });
    const app = createApp({ config, service });

    const server = app.listen(config.port, config.host, () => {
        console.log(JSON.stringify({
            level: 'info',
            event: 'server_started',
            host: config.host,
            port: config.port,
            environment: config.nodeEnv,
        }));
    });

    return server;
}

if (require.main === module) {
    try {
        start();
    } catch (error) {
        console.error(JSON.stringify({
            level: 'fatal',
            event: 'server_start_failed',
            message: error.message,
        }));
        process.exitCode = 1;
    }
}

module.exports = { start };
