'use strict';

const { startDemoServer } = require('../tests/helpers/site-preview.cjs');

const { server } = startDemoServer({ reviewDemo: process.argv.includes('--review') });
function stop() { server.close(() => process.exit(0)); }
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

