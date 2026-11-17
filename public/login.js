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

    // ─── 3. FUNÇÕES UTILITÁRIAS ───────────────────────────────────────────────

    /**
     * Exibe um alerta visual no card de login.
     * @param {string} mensagem  - Texto a exibir.
     * @param {'error'|'success'} tipo - Tipo de alerta.
     */
    function exibirAlerta(mensagem, tipo = 'error') {
        alertBox.className = tipo === 'success' ? 'field__ok' : 'field__error';
        // Ícone do sprite METIS: triângulo de alerta (erro) ou confirmação.
        alertIcon.querySelector?.('use')?.setAttribute('href',
            `/assets/metis-icons.svg#${tipo === 'success' ? 'circle-check' : 'triangle-alert'}`);
        alertMessage.textContent = mensagem;
        alertBox.hidden = false;
    }

    /** Oculta o alerta visual. */
    function ocultarAlerta() {
        alertBox.className = 'field__error';
        alertBox.hidden = true;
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
    let enviando = false;
    function setCarregando(carregando) {
        enviando = carregando;
        submitBtn.disabled = carregando;
        submitBtn.classList.toggle('loading', carregando);
        submitBtn.setAttribute('aria-busy', String(carregando));
        const rotulo = document.getElementById('submit-label');
        if (rotulo) rotulo.textContent = carregando ? 'Entrando…' : 'Entrar';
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
    // Botão com texto visível ("mostrar"/"ocultar" + "a senha" só para leitor de tela) e aria-pressed.
    // A senha nunca sai do campo: só muda o tipo do <input>.
    togglePwdBtn.addEventListener('click', () => {
        const isHidden = passwordInput.type === 'password';
        passwordInput.type = isHidden ? 'text' : 'password';
        togglePwdBtn.setAttribute('aria-pressed', isHidden ? 'true' : 'false');
        const texto = document.getElementById('toggle-password-text');
        if (texto) texto.textContent = isHidden ? 'ocultar' : 'mostrar';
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
            exibirAlerta('Não foi possível falar com o servidor agora. Atualize a página em alguns instantes.');
        }
    })();

    // ─── 6. HANDLER DO FORMULÁRIO DE LOGIN ───────────────────────────────────
    loginForm.addEventListener('submit', async (evento) => {
        evento.preventDefault();
        if (enviando) return; // sem duplo envio enquanto a entrada anterior não terminou
        ocultarAlerta();
        marcarCredenciaisInvalidas(false);

        const email = emailInput.value.trim();
        const senha = passwordInput.value;

        // Validação mínima no cliente (a validação real ocorre no Supabase).
        if (!email || !senha) {
            exibirAlerta('Digite o e-mail e a senha para entrar.');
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
                // Mensagem genérica — não vaza detalhes internos do servidor nem diz se o e-mail existe.
                // 429 = limite de tentativas por endereço (proxy/Auth): também não depende da conta.
                exibirAlerta(authError.status === 429
                    ? 'Muitas tentativas de entrada seguidas. Aguarde alguns minutos e tente de novo.'
                    : 'E-mail ou senha incorretos. Confira os dois e tente de novo.');
                marcarCredenciaisInvalidas(true);
                passwordInput.focus();
                passwordInput.select();
                setCarregando(false);
                return;
            }

            const accessToken = authData.session?.access_token;

            if (!accessToken) {
                exibirAlerta('Não foi possível concluir a entrada. Tente de novo.');
                setCarregando(false);
                return;
            }

            // O perfil é consultado exclusivamente pela API; o navegador não
            // possui permissão de leitura nas tabelas do domínio.
            await redirecionarPorFuncao(accessToken);

        } catch (erroInesperado) {
            // Captura falhas de rede ou outros erros não tratados.
            console.error('[SGTCA] Erro no login:', erroInesperado);
            exibirAlerta('Não foi possível falar com o servidor. Confira a sua conexão e tente de novo.');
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
                payload.error || 'O seu cadastro na escola ainda não está pronto. Procure a secretaria.'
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
            exibirAlerta('O seu perfil de acesso não foi reconhecido. Procure a secretaria da escola.');
            setCarregando(false);
            return;
        }

        // Feedback visual antes do redirecionamento.
        exibirAlerta('Entrada confirmada. Abrindo o METIS…', 'success');

        // Redireciona após breve delay para que o usuário veja a confirmação.
        setTimeout(() => { window.location.href = rota; }, 900);
    }
