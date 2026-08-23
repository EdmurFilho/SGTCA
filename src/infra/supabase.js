'use strict';

const { createClient } = require('@supabase/supabase-js');

function createSupabaseAdmin(config) {
    return createClient(config.supabaseInternalUrl, config.supabaseServiceRoleKey, {
        auth: {
            autoRefreshToken: false,
            persistSession: false,
            detectSessionInUrl: false,
        },
        global: {
            headers: { 'X-Client-Info': 'sgtca-api/1.1.0' },
        },
    });
}

module.exports = { createSupabaseAdmin };
