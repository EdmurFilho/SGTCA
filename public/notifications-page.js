        try {
            const response = await fetch('/api/config');
            if (!response.ok) throw new Error('Não foi possível iniciar a consulta. Recarregue esta página.');
            const config = await response.json();
            const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnon, { auth: { persistSession: true, autoRefreshToken: true } });
            await window.SgtcaNotifications.start(client);
        } catch (error) { document.getElementById('notification-error').textContent = error.message; document.getElementById('notification-status').textContent = ''; }

