        const API_BASE = window.location.origin;
        let supabase;
        let refreshing = false;
        let stopped = false;
        let mountedProfile = null;

        function renderItems(items) {
            const grid = document.getElementById('access-grid');
            grid.replaceChildren();
            const safeItems = (Array.isArray(items) ? items : []).filter((item) => item && (item.enabled === false || (typeof item.href === 'string' && /^\/(?!\/)[a-z0-9_./#-]+$/i.test(item.href))));
            if (!safeItems.length) {
                const empty = document.createElement('p');
                empty.className = 'state';
                empty.textContent = 'Ainda não há áreas liberadas para esta função. Entre em contato com a coordenação se isso parecer incorreto.';
                grid.appendChild(empty);
                return;
            }
            safeItems.forEach((item) => {
                const disabled = item.enabled === false;
                const card = document.createElement(disabled ? 'article' : 'a');
                card.className = `access-card${disabled ? ' access-card-disabled' : ''}`;
                if (disabled) card.setAttribute('aria-disabled', 'true');
                else card.href = item.href;
                const content = document.createElement('div');
                const title = document.createElement('h2');
                title.textContent = item.label;
                const description = document.createElement('p');
                description.textContent = item.description;
                const open = document.createElement('span');
                open.className = 'open';
                open.textContent = disabled ? (item.state === 'locked' ? '🔒 Aguardando inscrição' : '🔒 Indisponível') : 'Abrir →';
                content.append(title, description);
                card.append(content, open);
                grid.appendChild(card);
            });
        }

        async function start() {
            const configResponse = await fetch(`${API_BASE}/api/config`);
            if (!configResponse.ok) throw new Error('Não foi possível carregar a configuração.');
            const config = await configResponse.json();
            supabase = window.supabase.createClient(config.supabaseUrl, config.supabaseAnon, { auth:{persistSession:true,autoRefreshToken:true} });
            supabase.auth.onAuthStateChange((event) => {
                if (event === 'SIGNED_OUT' || event === 'USER_DELETED') {
                    stopped = true;
                    document.getElementById('access-grid').replaceChildren();
                    window.location.href = '/';
                }
            });
            await refreshNavigation();
            if (stopped) return;
            await window.SgtcaNotifications.start(supabase);
            window.setInterval(() => { if (document.visibilityState === 'visible') refreshNavigation(); }, 30000);
            document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshNavigation(); });
            window.addEventListener('pageshow', (event) => { if (event.persisted) refreshNavigation(); });
        }

        async function refreshNavigation() {
            if (refreshing || stopped) return;
            refreshing = true;
            try {
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token) { stopped = true; document.getElementById('access-grid').replaceChildren(); window.location.href = '/'; return; }
            const response = await fetch(`${API_BASE}/api/navigation`, { headers:{Authorization:`Bearer ${session.access_token}`} });
            const payload = await response.json().catch(() => ({}));
            const { data: { session: current } } = await supabase.auth.getSession();
            if (stopped || current?.access_token !== session.access_token || current?.user?.id !== session.user?.id) {
                document.getElementById('access-grid').replaceChildren();
                return;
            }
            if (response.ok && payload.data?.trocaSenhaPendente === true) { stopped = true; window.location.href = '/password'; return; }
            if (response.ok && payload.data?.mfaPendente === true) { stopped = true; window.location.href = '/mfa'; return; }
            if (!response.ok || !payload.data?.perfil) throw new Error(payload.error || 'Não foi possível consultar suas permissões.');
            const profile = payload.data.perfil;
            document.getElementById('user-name').textContent = profile.nome || profile.email || 'Usuário';
            const profileKey = `${profile.nome || ''}|${profile.email || ''}`;
            if (mountedProfile !== profileKey) {
                mountedProfile = profileKey;
                window.SgtcaProfileMenu?.mount(document.getElementById('profile-menu'), {
                    nome: profile.nome, email: profile.email, onLogout: async () => { if (supabase) await supabase.auth.signOut(); },
                });
            }
            document.getElementById('welcome').textContent = `Olá, ${(profile.nome || 'usuário').split(' ')[0]}`;
            renderItems(payload.data.itens);
            document.getElementById('error').textContent = '';
            } catch (error) {
                document.getElementById('access-grid').replaceChildren();
                document.getElementById('error').textContent = 'Não foi possível atualizar os acessos. Tente atualizar a página.';
            } finally { refreshing = false; }
        }

        start().catch((error) => { document.getElementById('error').textContent = error.message; });

