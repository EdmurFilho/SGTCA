'use strict';

const { createClient } = require('@supabase/supabase-js');
const { createStorageUploadFetch } = require('./storage-upload-fetch');

function createSupabaseAdmin(config) {
    return createClient(config.supabaseInternalUrl, config.supabaseServiceRoleKey, {
        auth: {
            autoRefreshToken: false,
            persistSession: false,
            detectSessionInUrl: false,
        },
        global: {
            fetch: createStorageUploadFetch({ supabaseInternalUrl: config.supabaseInternalUrl, documentBucket: config.documentBucket || 'documentos-tca' }),
            headers: { 'X-Client-Info': 'sgtca-api/1.1.0' },
        },
    });
}

module.exports = { createSupabaseAdmin };

