    const createClient = window.supabase?.createClient;

    const API_BASE = window.location.protocol === 'file:'
        ? 'http://localhost:3001'
        : window.location.origin;
    let supabase;

    async function inicializarSupabase() {
        const response = await fetch(`${API_BASE}/api/config`);
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.supabaseUrl || !payload.supabaseAnon) {
            throw new Error(payload.error || 'Configuração de autenticação indisponível.');
        }
        supabase = createClient(payload.supabaseUrl, payload.supabaseAnon, {
            auth: { persistSession: true, autoRefreshToken: true },
        });
    }
    const supabaseReady = inicializarSupabase();

    // ─── 2. REFERÊNCIAS AOS ELEMENTOS DO DOM ─────────────────────────────────
    const loginForm      = document.getElementById('login-form');
    const emailInput     = document.getElementById('email-input');
    const passwordInput  = document.getElementById('password-input');
    const emailField     = document.getElementById('email-field');
    const passwordField  = document.getElementById('password-field');
    const submitBtn      = document.getElementById('submit-btn');
    const alertBox       = document.getElementById('alert-box');
    const alertMessage   = document.getElementById('alert-message');
    const alertIcon      = document.getElementById('alert-icon');
    const togglePwdBtn   = document.getElementById('toggle-password-btn');
    const iconEyeOpen    = document.getElementById('icon-eye-open');
    const iconEyeClosed  = document.getElementById('icon-eye-closed');

    // ─── 3. FUNÇÕES UTILITÁRIAS ───────────────────────────────────────────────

    /**
     * Exibe um alerta visual no card de login.
     * @param {string} mensagem  - Texto a exibir.
     * @param {'error'|'success'} tipo - Tipo de alerta.
     */
    function exibirAlerta(mensagem, tipo = 'error') {
        alertBox.className = `alert visible alert--${tipo}`;

        // Ícone de erro (triângulo) ou sucesso (check)
        if (tipo === 'success') {
            alertIcon.innerHTML = `<path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd"/>`;
        } else {
            alertIcon.innerHTML = `<path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm-1-9v4a1 1 0 002 0V9a1 1 0 00-2 0zm0-4a1 1 0 112 0 1 1 0 01-2 0z" clip-rule="evenodd"/>`;
        }

        alertMessage.textContent = mensagem;
    }

    /** Oculta o alerta visual. */
    function ocultarAlerta() {
        alertBox.className = 'alert';
        alertMessage.textContent = '';
    }

    function marcarCredenciaisInvalidas(invalidas) {
        emailField.classList.toggle('field-group--error', invalidas);
        passwordField.classList.toggle('field-group--error', invalidas);
        emailInput.setAttribute('aria-invalid', String(invalidas));
        passwordInput.setAttribute('aria-invalid', String(invalidas));
    }

    for (const campo of [emailInput, passwordInput]) {
        campo.addEventListener('input', () => {
            marcarCredenciaisInvalidas(false);
            ocultarAlerta();
        });
    }

    /**
     * Alterna o estado de carregamento do botão de submit.
     * @param {boolean} carregando
     */
    function setCarregando(carregando) {
        submitBtn.disabled = carregando;
        submitBtn.classList.toggle('loading', carregando);
    }

    /**
     * Mapa de redirecionamento por função do usuário.
     * Centralizado para facilitar manutenção futura.
     */
    const ROTAS_POR_FUNCAO = {
        aluno:      '/home',
        professor:  '/home',
        admin:      '/home',
        avaliador:  '/home',
    };

    // ─── 4. TOGGLE DE VISIBILIDADE DA SENHA ──────────────────────────────────
    togglePwdBtn.addEventListener('click', () => {
        const isHidden = passwordInput.type === 'password';
        passwordInput.type = isHidden ? 'text' : 'password';
        iconEyeOpen.style.display   = isHidden ? 'none'  : 'block';
        iconEyeClosed.style.display = isHidden ? 'block' : 'none';
        togglePwdBtn.setAttribute('aria-label',   isHidden ? 'Ocultar senha' : 'Mostrar senha');
        togglePwdBtn.setAttribute('aria-pressed',  isHidden ? 'true'         : 'false');
    });

    // ─── 5. VERIFICAÇÃO DE SESSÃO ATIVA AO CARREGAR ───────────────────────────
    // Se o usuário já está logado (sessão válida no localStorage),
    // redireciona imediatamente para o dashboard correto.
    (async () => {
        try {
            await supabaseReady;
            const { data: { session } } = await supabase.auth.getSession();
            if (session?.access_token) {
                await redirecionarPorFuncao(session.access_token);
            }
        } catch {
            exibirAlerta('Não foi possível conectar ao servidor. Tente novamente em alguns instantes.');
        }
    })();

    // ─── 6. HANDLER DO FORMULÁRIO DE LOGIN ───────────────────────────────────
    loginForm.addEventListener('submit', async (evento) => {
        evento.preventDefault();
        ocultarAlerta();
        marcarCredenciaisInvalidas(false);

        const email = emailInput.value.trim();
        const senha = passwordInput.value;

        // Validação mínima no cliente (a validação real ocorre no Supabase).
        if (!email || !senha) {
            exibirAlerta('Preencha o e-mail e a senha para continuar.');
            marcarCredenciaisInvalidas(true);
            return;
        }

        setCarregando(true);

        try {
            await supabaseReady;
            // ── 6.1 Autenticação com Supabase Auth ──────────────────────────
            const { data: authData, error: authError } =
                await supabase.auth.signInWithPassword({ email, password: senha });

            if (authError) {
                // Mensagem genérica — não vaza detalhes internos do servidor.
                exibirAlerta('E-mail ou senha incorretos. Verifique suas credenciais e tente novamente.');
                marcarCredenciaisInvalidas(true);
                passwordInput.focus();
                passwordInput.select();
                setCarregando(false);
                return;
            }

            const accessToken = authData.session?.access_token;

            if (!accessToken) {
                exibirAlerta('Erro inesperado ao identificar o usuário. Tente novamente.');
                setCarregando(false);
                return;
            }

            // O perfil é consultado exclusivamente pela API; o navegador não
            // possui permissão de leitura nas tabelas do domínio.
            await redirecionarPorFuncao(accessToken);

        } catch (erroInesperado) {
            // Captura falhas de rede ou outros erros não tratados.
            console.error('[SGTCA] Erro no login:', erroInesperado);
            exibirAlerta('Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.');
            setCarregando(false);
        }
    });
    submitBtn.disabled = false;
    window.sgtcaLoginReady = true;

    // ─── 7. FUNÇÃO DE REDIRECIONAMENTO POR FUNÇÃO (RBAC) ─────────────────────

    /**
     * Consulta a API para obter o perfil autenticado e redireciona para o
     * dashboard correspondente.
     * @param {string} accessToken - JWT emitido pelo Supabase Auth.
     */
    async function redirecionarPorFuncao(accessToken) {
        const response = await fetch(`${API_BASE}/api/me`, {
            headers: { Authorization: `Bearer ${accessToken}` },
        });
        const payload = await response.json().catch(() => ({}));
        const perfil = payload.data?.perfil;

        if (!response.ok || !perfil) {
            await supabase.auth.signOut();
            exibirAlerta(
                payload.error || 'Seu perfil ainda não foi configurado. Entre em contato com a coordenação.'
            );
            setCarregando(false);
            return;
        }

        // 066: senha temporária precisa ser trocada antes de qualquer outra tela.
        const pendente = payload.data?.trocaSenhaPendente === true ? '/password' : payload.data?.mfaPendente === true ? '/mfa' : null;
        const rota = pendente ? (ROTAS_POR_FUNCAO[perfil.funcao] ? pendente : undefined) : ROTAS_POR_FUNCAO[perfil.funcao];

        if (!rota) {
            // Função desconhecida — sair por segurança.
            await supabase.auth.signOut();
            exibirAlerta('Perfil de acesso não reconhecido. Contate o administrador.');
            setCarregando(false);
            return;
        }

        // Feedback visual antes do redirecionamento.
        exibirAlerta('Login realizado com sucesso! Redirecionando…', 'success');

        // Redireciona após breve delay para que o usuário veja a confirmação.
        setTimeout(() => { window.location.href = rota; }, 900);
    }
