                // ────────────────────────────────────────────────────────────────────
        // 1. CLIENTE DE AUTENTICAÇÃO
        //    O cliente Supabase é o da moldura (window.metis.cliente).
        //    O Supabase no navegador é usado somente para autenticação.
        //    Dados acadêmicos são acessados exclusivamente pela API.
        // ────────────────────────────────────────────────────────────────────

        const API_BASE = window.location.protocol === 'file:'
            ? 'http://localhost:3001'
            : window.location.origin;

        const selectedProject = new URLSearchParams(window.location.search).get('project');
        function contextualUrl(path) {
            const url = new URL(path, API_BASE);
            if (selectedProject && (url.pathname.startsWith('/api/aluno/') || ['/project','/messages','/review'].includes(url.pathname))) url.searchParams.set('project', selectedProject);
            return url.href;
        }
        let sessionOwner = null, sessionEpoch = 0;
        function invalidateSession() {
            preparations?.clear();
            sessionEpoch++; projetoAtual = null;
            try { archiveConsent?.clear(); advisorChat?.clear(); } catch { /* ainda não inicializado */ }
            for (const node of [projetaTema,projetaOrientador,projetaStatusPill,badgeStatusLabel,repositoryFeedback,temaFeedbackMessage]) node.textContent = '';
            projetaTrilha.replaceChildren(); contextoTrilha.liberado = false; contextoTrilha.publicado = false;
            limparVersaoAtual();
            if (versionFeedback) versionFeedback.textContent = '';
            for (const url of downloadUrls.keys()) liberarDownload(url);
            versionList.replaceChildren(); document.getElementById('select-projeto').replaceChildren();
            inputEditarTema.value = ''; inputTema.value = ''; inputDocumento.value = '';
            formEditarTema.style.display = 'none'; btnUploadDocumento.disabled = true; btnSalvarTema.disabled = true;
            if (btnEnviarVersao) btnEnviarVersao.disabled = true;
            mostrarEstado('estado-erro-sessao');
        }
        async function projectFetch(path, options = {}) {
            if (!supabase) return fetch(contextualUrl(path), options);
            const epoch = sessionEpoch;
            const {data:{session}} = await supabase.auth.getSession();
            if (!session?.access_token || (sessionOwner && session.user?.id !== sessionOwner)) { invalidateSession(); throw new Error('A sessão mudou. Entre novamente.'); }
            const response = await fetch(contextualUrl(path), {...options,headers:{...options.headers,Authorization:`Bearer ${session.access_token}`}});
            const json = response.json.bind(response);
            response.json = async () => {
                const payload = await json();
                const {data:{session:current}} = await supabase.auth.getSession();
                if (epoch !== sessionEpoch || !current?.access_token || current.user?.id !== session.user.id) { invalidateSession(); throw new Error('A sessão mudou. Entre novamente.'); }
                return payload;
            };
            return response;
        }
        let supabase;

        // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis).
        // A página não cria outro cliente Supabase nem busca a configuração. Quem decide o acesso é o servidor.
        // Devolve 'ok', 'sem-acesso' (a moldura já mostra "sem acesso": a página não chama a API) ou 'falha'.
        async function inicializarSupabase() {
            try {
                if (!window.metis) throw new Error('moldura ausente');
                let pronta = null;
                try { pronta = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
                if (pronta?.semAcesso) return 'sem-acesso';
                supabase = window.metis.cliente;
                if (!supabase) throw new Error('cliente ausente');
                supabase.auth.onAuthStateChange?.((event,session) => {
                    if (event === 'SIGNED_OUT' || (sessionOwner && session?.user?.id && session.user.id !== sessionOwner)) invalidateSession();
                });
                return 'ok';
            } catch (err) {
                console.error('[METIS] Falha ao iniciar o painel do aluno:', err);
                return 'falha';
            }
        }

        // ────────────────────────────────────────────────────────────────────
        // 2. REFERÊNCIAS AO DOM
        // ────────────────────────────────────────────────────────────────────
        const loadingState = document.getElementById('loading-state');
        const estadoSemOrientador = document.getElementById('estado-sem-orientador');
        const estadoInscrito = document.getElementById('estado-inscrito');
        const estadoErroSessao = document.getElementById('estado-erro-sessao');

        // Estado A
        const selectOrientador = document.getElementById('select-orientador');
        const inputTema = document.getElementById('input-tema');
        const formInscricao = document.getElementById('form-inscricao');
        const btnInscrever = document.getElementById('btn-inscrever');
        const inscricaoAlert = document.getElementById('inscricao-alert');
        const inscricaoAlertMsg = document.getElementById('inscricao-alert-msg');
        const inscricaoAlertIcon = document.getElementById('inscricao-alert-icon');

        // Estado B
        const projetaTema = document.getElementById('projeto-tema');
        const projetaOrientador = document.getElementById('projeto-orientador');
        const projetaStatusPill = document.getElementById('projeto-status-pill');
        const badgeStatusLabel = document.getElementById('badge-status-label');
        const btnEditarTema = document.getElementById('btn-editar-tema');
        const formEditarTema = document.getElementById('form-editar-tema');
        const inputEditarTema = document.getElementById('input-editar-tema');
        const temaCharacterCount = document.getElementById('tema-character-count');
        const temaFeedback = document.getElementById('tema-feedback');
        const temaFeedbackMessage = document.getElementById('tema-feedback-message');
        const btnCancelarTema = document.getElementById('btn-cancelar-tema');
        const btnSalvarTema = document.getElementById('btn-salvar-tema');
        const formUploadDocumento = document.getElementById('form-upload-documento');
        const inputDocumento = document.getElementById('input-documento');
        const btnUploadDocumento = document.getElementById('btn-upload-documento');

        const repositoryFeedback = document.getElementById('repository-feedback');
        const versionList = document.getElementById('version-list');
        const versionFeedback = document.getElementById('version-feedback');
        const currentVersionLabel = document.getElementById('current-version-label');
        const currentVersionStatus = document.getElementById('current-version-status');
        const currentVersionPreview = document.getElementById('current-version-preview');
        const currentReview = document.getElementById('current-review');
        const currentReviewAction = document.getElementById('current-review-action');
        let currentViewer = null, currentPreviewRequest = null, versionListRequest = 0;
        const downloadUrls = new Map();
        const projetaTrilha = document.getElementById('projeto-trilha');
        const envioZona = document.getElementById('envio-zona');
        const envioArquivo = document.getElementById('envio-arquivo');
        // UI-ENVIO: "Enviar nova versão" abre a janela de 3 passos (montada pelo módulo de preparações, fora da moldura).
        const btnEnviarVersao = document.getElementById('btn-enviar-versao');
        const envioRetomar = document.getElementById('envio-retomar');
        // UI-DOCS: a lista "Envios em preparação" saiu da página; a raiz do módulo fica fora do documento e a retomada
        // (inclusive descartar outra preparação ativa) acontece dentro da janela, pelo botão "Enviar nova versão".
        const preparations = window.SgtcaDocumentPreparations({
            root: document.createElement('div'), form: formUploadDocumento,
            input: inputDocumento, submit: btnUploadDocumento, feedback: repositoryFeedback,
            getSession: async () => (await supabase.auth.getSession()).data.session,
            getOwner: () => sessionOwner, apiBase: API_BASE, help: document.getElementById('preparation-help'),
            onConfirmed: async () => {
                limparVersaoAtual();
                versionList.replaceChildren();
                if (versionFeedback) versionFeedback.textContent = '';
                if (currentVersionStatus) currentVersionStatus.textContent = 'Carregando versão atual…';
                await carregarVersoes();
            },
            onState: (estado) => aoMudarEnvio(estado),
            singleConfirmation: true,
            dialog: {
                opener: btnEnviarVersao, host: document.body, step1: document.getElementById('envio-passo-1'),
                inertRoot: () => document.querySelector?.('metis-shell') || null,
            },
            checklist: true, // F1-J: lista de conferência da campanha antes de confirmar a versão
        });
        const archiveConsent = window.SgtcaArchiveConsent ? window.SgtcaArchiveConsent({
            root: document.getElementById('archive-consent'), uploadForm: formUploadDocumento,
            getSession: async () => (await supabase.auth.getSession()).data.session, getOwner: () => sessionOwner, apiBase: API_BASE,
            onChange: (estado) => { contextoTrilha.publicado = estado?.decisao === 'autorizada' && estado?.publicado_no_acervo === true; atualizarTrilha(); },
        }) : null;
        // UI-CHAT: cartão "Converse com seu orientador" (mesma API da página Mensagens).
        const advisorChat = window.SgtcaAdvisorChatCard ? window.SgtcaAdvisorChatCard({
            root: document.getElementById('advisor-chat'), status: document.getElementById('advisor-chat-status'), retry: document.getElementById('advisor-chat-retry'),
            log: document.getElementById('advisor-chat-log'), form: document.getElementById('advisor-chat-form'), input: document.getElementById('advisor-chat-input'),
            send: document.getElementById('advisor-chat-send'), error: document.getElementById('advisor-chat-error'), open: document.getElementById('advisor-chat-open'),
            getSession: async () => (await supabase.auth.getSession()).data.session, getOwner: () => sessionOwner, apiBase: API_BASE, contextualUrl,
        }) : null;
        let projetoAtual = null;
        const contextoTrilha = { liberado: false, publicado: false };
        window.addEventListener('pagehide', invalidateSession);
        // A restored page has deliberately discarded its private state. A full
        // reload rebuilds every control and validates the current account again.
        window.addEventListener('pageshow', (event) => {
            if (event.persisted) {
                invalidateSession();
                window.location.reload();
            }
        });
        const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;

        async function lerBlobLimitado(response, type) {
            if (!response.body?.getReader) throw new Error('Este navegador não suporta download seguro.');
            const reader = response.body.getReader();
            const chunks = [];
            let total = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    total += value.byteLength;
                    if (total > MAX_DOCUMENT_BYTES) throw new Error('O servidor retornou um arquivo acima do limite.');
                    chunks.push(value);
                }
            } catch (error) {
                await reader.cancel().catch(() => {});
                throw error;
            } finally {
                reader.releaseLock();
            }
            if (!total) throw new Error('O servidor retornou um arquivo vazio.');
            return new Blob(chunks, { type });
        }

        async function lerArquivoAutenticado(path, expectedTypes, signal) {
            const epoch = sessionEpoch;
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token || !session.user?.id) throw new Error('Sua sessão expirou. Faça login novamente.');
            const response = await projectFetch(`${API_BASE}${path}`, {
                headers: { Authorization: `Bearer ${session.access_token}` },
                cache: 'no-store',
                signal,
            });
            if (!response.ok) {
                if (response.status === 401) throw new Error('Sua sessão expirou. Faça login novamente.');
                if (response.status === 403) throw new Error('Você não tem acesso a este arquivo.');
                if (response.status === 409) throw new Error('Arquivo ainda indisponível para download.');
                throw new Error('Não foi possível obter o arquivo. Tente novamente.');
            }
            const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
            const length = Number(response.headers.get('content-length'));
            if (!expectedTypes.includes(type) || (Number.isFinite(length) && length > MAX_DOCUMENT_BYTES)) {
                await response.body?.cancel();
                throw new Error('O servidor retornou um arquivo inválido.');
            }
            const blob = await lerBlobLimitado(response, type);
            const { data: { session: current } } = await supabase.auth.getSession();
            if (epoch !== sessionEpoch || !current?.access_token || current?.user?.id !== session.user.id) {
                invalidateSession();
                throw new Error('A sessão mudou durante o download. Tente novamente.');
            }
            return blob;
        }

        function salvarArquivoLocal(blob, name) {
            const url = URL.createObjectURL(blob);
            downloadUrls.set(url, setTimeout(() => liberarDownload(url), 60000));
            const link = document.createElement('a');
            link.href = url;
            link.download = name;
            document.body.appendChild(link);
            try { link.click(); } finally {
                link.remove();
            }
        }

        function liberarDownload(url) {
            clearTimeout(downloadUrls.get(url));
            downloadUrls.delete(url);
            URL.revokeObjectURL(url);
        }

        // ────────────────────────────────────────────────────────────────────
        // 3. UTILITÁRIOS
        // ────────────────────────────────────────────────────────────────────

        /** Exibe apenas o estado indicado, ocultando os demais. */
        function mostrarEstado(id) {
            loadingState.style.display = 'none';
            estadoSemOrientador.style.display = 'none';
            estadoInscrito.style.display = 'none';
            estadoErroSessao.style.display = 'none';
            document.getElementById(id).style.display = 'block';
        }

        /** Mapeia o status do banco para texto legível e classe CSS. */
        const STATUS_MAP = {
            inscrito: { label: 'Inscrito', classe: 'status-inscrito chip--advance' },
            em_producao: { label: 'Em Produção', classe: 'status-em_producao chip--action' },
            enviado_banca: { label: 'Enviado à Banca', classe: 'status-enviado_banca chip--advance' },
            aprovado: { label: 'Aprovado', classe: 'status-aprovado chip--ok' },
            ajustes_requeridos: { label: 'Ajustes Requeridos', classe: 'status-ajustes_requeridos chip--warn' },
        };

        // Ícones do sprite do METIS e variante de .callout para cada tipo de aviso.
        const ICONE_ALERTA = { error: 'triangle-alert', success: 'circle-check', warn: 'triangle-alert' };
        const CALLOUT = { error: 'callout--danger', success: 'callout--ok', warn: 'callout--warn' };

        /** Exibe alerta inline no formulário de inscrição. */
        function mostrarAlertaInscricao(msg, tipo = 'error') {
            inscricaoAlertIcon.innerHTML = `<use href="/assets/metis-icons.svg#${ICONE_ALERTA[tipo] || ICONE_ALERTA.error}"/>`;
            inscricaoAlert.className = `alert-inline visible alert-inline--${tipo} callout ${CALLOUT[tipo] || CALLOUT.error}`;
            inscricaoAlertMsg.textContent = msg;
        }

        function ocultarAlertaInscricao() {
            inscricaoAlert.className = 'alert-inline callout';
            inscricaoAlertMsg.textContent = '';
        }

        function mostrarFeedbackTema(message, type = 'error') {
            temaFeedback.className = `alert-inline visible alert-inline--${type} callout ${CALLOUT[type] || CALLOUT.error} theme-feedback`;
            temaFeedbackMessage.textContent = message;
        }

        function fecharEditorTema() {
            formEditarTema.classList.remove('visible');
            temaFeedback.className = 'alert-inline callout theme-feedback';
            temaFeedbackMessage.textContent = '';
        }

        function atualizarContadorTema() {
            temaCharacterCount.textContent = `${inputEditarTema.value.length}/300`;
        }

        function formatarTamanho(bytes) {
            if (bytes < 1024) return `${bytes} B`;
            if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
            return `${(bytes / 1048576).toFixed(1)} MB`;
        }

        // Situação da versão em palavra e cor (a cor nunca vai sozinha: o chip traz ponto e texto).
        function situacaoDaVersao(versao) {
            const review = Array.isArray(versao.revisao) ? versao.revisao[0] : versao.revisao;
            const inspected = versao.inspecao_estado === 'aprovado' && versao.estado === 'pronto';
            if (versao.inspecao_estado === 'rejeitado') return { texto: 'Arquivo recusado', classe: 'chip--danger', inspected };
            if (!inspected) return { texto: 'Em inspeção', classe: 'chip--warn', inspected };
            if (review?.concluida === true) return { texto: 'Parecer publicado', classe: 'chip--ok', inspected, corrigida: true };
            return { texto: 'Aguardando parecer', classe: 'chip--action', inspected };
        }

        function limparVersaoAtual() {
            currentPreviewRequest?.abort();
            currentPreviewRequest = null;
            currentViewer?.clear();
            currentViewer = null;
            currentVersionPreview?.replaceChildren();
            currentReviewAction?.replaceChildren();
            for (const node of [currentVersionLabel, currentVersionStatus, currentReview]) {
                if (node) node.textContent = '';
            }
        }

        function criarLeitorDaVersaoAtual() {
            const root = document.createElement('div');
            root.className = 'current-version-viewer';
            const toolbar = document.createElement('div');
            toolbar.className = 'current-version-toolbar pdf-toolbar';
            const indicator = document.createElement('span');
            indicator.className = 'muted num';
            indicator.setAttribute('aria-live', 'polite');
            const buttons = [
                ['Anterior', 'Página anterior'], ['Próxima', 'Próxima página'], ['−', 'Reduzir zoom'], ['+', 'Ampliar zoom'],
                ['Ajustar', 'Ajustar à largura'], ['Buscar', 'Buscar nesta página'],
            ].map(([text, label]) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn btn--sm';
                button.textContent = text;
                button.setAttribute('aria-label', label);
                return button;
            });
            const [previous, next, zoomOut, zoomIn, fit, search] = buttons;
            const query = document.createElement('input');
            query.type = 'search';
            query.className = 'input';
            query.setAttribute('aria-label', 'Buscar nesta página do PDF');
            query.placeholder = 'Buscar nesta página';
            const result = document.createElement('p');
            result.setAttribute('role', 'status');
            toolbar.append(indicator, previous, next, zoomOut, zoomIn, fit, query, search);
            const canvasHost = document.createElement('div');
            canvasHost.className = 'current-version-canvas pdf-canvas-scroll';
            const canvas = document.createElement('canvas');
            canvas.setAttribute('aria-label', 'Página da versão atual em PDF');
            canvasHost.appendChild(canvas);
            root.append(toolbar, result, canvasHost);
            currentVersionPreview.appendChild(root);
            return window.SgtcaPdfPreview({ root, canvas, previous, next, indicator, zoomOut, zoomIn, fit, query, search, result });
        }

        async function abrirPreviaAtual(versao) {
            const request = new AbortController();
            currentPreviewRequest = request;
            currentVersionStatus.textContent = 'Carregando prévia em PDF…';
            const epoch = sessionEpoch;
            try {
                const blob = await lerArquivoAutenticado(`/api/aluno/projeto/versoes/${encodeURIComponent(versao.id)}/previa`, ['application/pdf'], request.signal);
                const bytes = new Uint8Array(await blob.arrayBuffer());
                const { data: { session } } = await supabase.auth.getSession();
                if (request.signal.aborted || epoch !== sessionEpoch) return;
                if (!session?.access_token || session.user?.id !== sessionOwner) return invalidateSession();
                currentViewer = criarLeitorDaVersaoAtual();
                await currentViewer.open(bytes);
                const { data: { session: afterRender } } = await supabase.auth.getSession();
                if (request.signal.aborted || epoch !== sessionEpoch) return;
                if (!afterRender?.access_token || afterRender.user?.id !== sessionOwner) return invalidateSession();
                currentVersionStatus.textContent = '';
            } catch {
                if (request.signal.aborted || epoch !== sessionEpoch) return;
                currentViewer?.clear();
                currentVersionPreview.replaceChildren();
                currentViewer = null;
                currentVersionStatus.textContent = 'Não foi possível carregar a prévia. Abra a versão no histórico para tentar novamente.';
            } finally {
                if (currentPreviewRequest === request) currentPreviewRequest = null;
            }
        }

        function renderizarVersaoAtual(versao) {
            limparVersaoAtual();
            if (!currentVersionLabel || !currentVersionStatus || !currentVersionPreview || !currentReview || !currentReviewAction) return;
            if (!versao) {
                currentVersionStatus.textContent = 'Nenhuma versão enviada ainda.';
                return;
            }
            currentVersionLabel.textContent = `Versão ${versao.numero_versao} · ${versao.nome_original || 'Documento'}`;
            const situacao = situacaoDaVersao(versao);
            currentReview.textContent = situacao.corrigida ? 'Parecer publicado.' : 'Aguardando parecer do orientador.';
            const action = document.createElement(situacao.corrigida ? 'a' : 'button');
            action.className = 'btn';
            action.textContent = 'Abrir parecer';
            if (situacao.corrigida) {
                action.href = contextualUrl(`/review?version=${encodeURIComponent(versao.id)}`);
            } else {
                action.type = 'button';
                action.addEventListener('click', () => {
                    currentReview.textContent = 'O orientador ainda não publicou o parecer desta versão.';
                });
            }
            currentReviewAction.appendChild(action);
            if (!situacao.inspected) {
                currentVersionStatus.textContent = versao.inspecao_estado === 'rejeitado'
                    ? 'Arquivo recusado na inspeção. Prévia indisponível.'
                    : 'Prévia disponível após a aprovação do arquivo na inspeção.';
            } else if (versao.documentos?.previa?.tipo === 'application/pdf' && window.SgtcaPdfPreview) {
                void abrirPreviaAtual(versao);
            } else {
                currentVersionStatus.textContent = 'Prévia indisponível para esta versão.';
            }
        }

        function renderizarVersoes(versoes) {
            versionList.replaceChildren();
            const ordenadas = [...versoes].sort((a, b) => (b.numero_versao || 0) - (a.numero_versao || 0));
            renderizarVersaoAtual(ordenadas[0]);
            if (!versoes?.length) {
                const vazio = document.createElement('div');
                vazio.className = 'empty version-empty';
                const marca = document.createElement('div');
                marca.className = 'empty__mark';
                for (let i = 0; i < 3; i++) marca.appendChild(document.createElement('i'));
                const titulo = document.createElement('h3');
                titulo.textContent = 'Nenhuma versão enviada ainda';
                const texto = document.createElement('p');
                texto.textContent = 'Quando você enviar um PDF e confirmar, a versão aparece aqui, com o parecer do orientador.';
                vazio.appendChild(marca); vazio.appendChild(titulo); vazio.appendChild(texto);
                versionList.appendChild(vazio);
                return;
            }
            // Da mais recente para a mais antiga.
            ordenadas.forEach((versao) => {
                const item = document.createElement('div');
                const situacao = situacaoDaVersao(versao);
                const inspected = situacao.inspected;
                item.className = `version-item list__item${situacao.corrigida ? ' version-item--corrected' : ''}`;
                const details = document.createElement('div');
                details.className = 'version-details';
                const name = document.createElement('div');
                name.className = 'version-name';
                name.textContent = `Versão ${versao.numero_versao}`;
                const chip = document.createElement('span');
                chip.className = `chip ${situacao.classe}`;
                chip.textContent = situacao.texto;
                details.append(name, chip);
                const actions = document.createElement('div');
                actions.className = 'version-actions';
                const open = document.createElement('a');
                open.className = 'btn btn--sm';
                open.href = contextualUrl(`/review?version=${encodeURIComponent(versao.id)}`);
                open.textContent = 'Abrir';
                open.setAttribute('aria-label', `Abrir a versão ${versao.numero_versao}`);
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'version-download btn btn--sm';
                button.textContent = 'Baixar';
                // documentos (calculado no servidor) manda quando existir; sem ele vale a inspeção.
                const downloadable = inspected && versao.documentos?.original?.disponivel !== false;
                button.disabled = !downloadable;
                if (!inspected) button.title = 'Download bloqueado até a inspeção do arquivo.';
                else if (!downloadable) button.title = 'Download indisponível para esta versão.';
                button.addEventListener('click', () => baixarVersao(versao, button));
                actions.append(open, button);
                item.append(details, actions);
                versionList.appendChild(item);
            });
        }

        async function carregarVersoes() {
            const epoch = sessionEpoch;
            const request = ++versionListRequest;
            try {
                const response = await projectFetch('/api/aluno/projeto/versoes', { cache: 'no-store' });
                const payload = await response.json();
                if (epoch !== sessionEpoch || request !== versionListRequest) return;
                if (!response.ok || !Array.isArray(payload.data?.versoes)) throw new Error('Lista de versões indisponível.');
                renderizarVersoes(payload.data.versoes);
            } catch {
                if (epoch !== sessionEpoch || request !== versionListRequest) return;
                const message = 'Não foi possível carregar as versões.';
                if (currentVersionStatus && !currentVersionLabel?.textContent) currentVersionStatus.textContent = message;
                throw new Error(message);
            }
        }

        async function baixarVersao(version, button) {
            const epoch = sessionEpoch;
            if (versionFeedback) versionFeedback.textContent = '';
            button.disabled = true;
            try {
                const type = version.tipo_original;
                if (!['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(type)) {
                    throw new Error('Tipo de arquivo indisponível.');
                }
                const blob = await lerArquivoAutenticado(
                    `/api/aluno/projeto/versoes/${encodeURIComponent(version.id)}/arquivo`, [type]);
                if (epoch !== sessionEpoch) return;
                salvarArquivoLocal(blob, version.nome_original || `versao-${version.numero_versao}.${type === 'application/pdf' ? 'pdf' : 'docx'}`);
            } catch (error) {
                if (epoch === sessionEpoch && versionFeedback) versionFeedback.textContent = error.message;
            } finally {
                button.disabled = false;
            }
        }

        // ────────────────────────────────────────────────────────────────────
        // 3b. ENVIO (zona de arrastar do passo 1, retomada e mensagem em cor) E TRILHA EM MINIATURA
        //     O fluxo, a janela e as validações estão em document-preparations.js; aqui só se mostra o estado.
        // ────────────────────────────────────────────────────────────────────
        function mostrarFeedbackEnvio(texto, tom = 'error') {
            repositoryFeedback.textContent = texto;
            repositoryFeedback.className = `repository-feedback ${texto ? (tom === 'ok' ? 'ok' : 'error') : ''}`.trim();
        }

        function atualizarArquivoEscolhido() {
            const arquivo = inputDocumento.files?.[0];
            envioArquivo.textContent = arquivo ? `${arquivo.name} · ${formatarTamanho(arquivo.size)}` : 'Nenhum arquivo escolhido.';
            if (arquivo) envioZona.classList.add('tem-arquivo'); else envioZona.classList.remove('tem-arquivo');
        }

        // Chamado pelo módulo de preparações a cada mudança de estado: arquivo escolhido, cor da mensagem e retomada.
        // Com a janela fechada, a dica sob "Enviar nova versão" diz que há envio para retomar (e quantos, se mais de um)
        // e repete o último aviso do envio (a janela fechada não mostra mais nada).
        function aoMudarEnvio({ fileName, fileSize, tone, message, dialogOpen, resumable, active = 0 }) {
            repositoryFeedback.className = `repository-feedback${message && (tone === 'ok' || tone === 'error') ? ` ${tone}` : ''}`;
            if (fileName) {
                envioArquivo.textContent = Number.isFinite(fileSize) ? `${fileName} · ${formatarTamanho(fileSize)}` : fileName;
                envioZona.classList.add('tem-arquivo');
            } else atualizarArquivoEscolhido();
            if (envioRetomar) {
                const partes = [];
                if (resumable && !dialogOpen) partes.push(active > 1
                    ? `Você tem ${active} envios em andamento. O botão abre o mais recente de onde parou; na janela, dá para descartar os outros.`
                    : 'Você tem um envio em andamento. O botão abre a janela de onde parou.');
                if (!dialogOpen && message) partes.push(message);
                envioRetomar.hidden = !partes.length;
                envioRetomar.textContent = partes.join(' ');
                envioRetomar.className = `repository-help${!dialogOpen && message && tone === 'error' ? ' repository-feedback error' : ''}`;
            }
        }

        inputDocumento.addEventListener('change', () => {
            if (preparations.selectFile) return;
            mostrarFeedbackEnvio('');
            atualizarArquivoEscolhido();
        });
        // Sem arquivo escolhido o módulo não faz nada; a pessoa precisa saber por quê.
        formUploadDocumento.addEventListener('submit', () => {
            if (!inputDocumento.files?.length && !btnUploadDocumento.disabled) mostrarFeedbackEnvio('Escolha ou arraste um PDF antes de continuar.', 'error');
        });
        envioZona.addEventListener('dragenter', (event) => { event.preventDefault(); });
        envioZona.addEventListener('dragover', (event) => {
            event.preventDefault();
            if (inputDocumento.disabled) return;
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
            envioZona.classList.add('is-sobre');
        });
        envioZona.addEventListener('dragleave', (event) => {
            if (event.relatedTarget && envioZona.contains?.(event.relatedTarget)) return;
            envioZona.classList.remove('is-sobre');
        });
        envioZona.addEventListener('drop', (event) => {
            event.preventDefault();
            envioZona.classList.remove('is-sobre');
            if (inputDocumento.disabled) return;
            const arquivos = event.dataTransfer?.files;
            if (!arquivos?.length) return;
            if (arquivos.length > 1) { mostrarFeedbackEnvio('Envie um arquivo por vez.', 'error'); return; }
            if (preparations.selectFile) {
                void preparations.selectFile(arquivos[0]);
                return;
            }
            try { inputDocumento.files = arquivos; } catch { mostrarFeedbackEnvio('Não foi possível receber o arquivo arrastado. Use "Escolher arquivo".', 'error'); return; }
            mostrarFeedbackEnvio('');
            atualizarArquivoEscolhido();
        });

        // Trilha em miniatura, montada só com o que esta página já recebe (status e tema do projeto, nota liberada e publicação
        // no acervo). Segue a mesma tabela do Início (src/services/student-summary.js, etapaAtual); sem essas leituras
        // a escolha é a conservadora: com a banca, ou no acervo.
        const ETAPAS_TRILHA = [['inscricao', 'Inscrição'], ['tema', 'Tema'], ['producao', 'Produção'], ['banca', 'Banca'], ['resultado', 'Resultado'], ['acervo', 'Acervo']];
        function etapaDoProjeto(projeto) {
            switch (projeto.status) {
                case 'inscrito': return 'tema';
                case 'em_producao': return String(projeto.tema_proposto || '').trim() ? 'producao' : 'tema';
                case 'enviado_banca': return contextoTrilha.liberado ? 'resultado' : 'banca';
                case 'ajustes_requeridos': return 'resultado';
                case 'aprovado': return contextoTrilha.publicado ? null : 'acervo';
                default: return null;
            }
        }
        function atualizarTrilha() {
            if (!projetaTrilha) return;
            projetaTrilha.replaceChildren();
            if (!projetoAtual || !STATUS_MAP[projetoAtual.status]) { projetaTrilha.textContent = '—'; return; }
            const atual = etapaDoProjeto(projetoAtual);
            const posicao = atual === null ? ETAPAS_TRILHA.length : ETAPAS_TRILHA.findIndex(([id]) => id === atual);
            const etapa = document.createElement('span');
            etapa.className = 'etapa';
            const mini = document.createElement('span');
            mini.className = 'trilha--mini';
            mini.setAttribute('aria-hidden', 'true');
            ETAPAS_TRILHA.forEach((_etapa, i) => {
                const barra = document.createElement('i');
                if (i < posicao) barra.className = 'd'; else if (i === posicao) barra.className = 'c';
                mini.appendChild(barra);
            });
            const nome = document.createElement('span');
            nome.textContent = atual === null ? 'Concluído, no acervo' : ETAPAS_TRILHA[posicao][1];
            etapa.appendChild(mini); etapa.appendChild(nome);
            projetaTrilha.appendChild(etapa);
        }

        // ────────────────────────────────────────────────────────────────────
        // 4. RENDERIZAÇÃO DOS ORIENTADORES DISPONÍVEIS RECEBIDOS DA API
        // ────────────────────────────────────────────────────────────────────
        function carregarOrientadores(orientadores) {
            selectOrientador.innerHTML = '<option value="">— Selecione um orientador —</option>';

            if (!orientadores || orientadores.length === 0) {
                selectOrientador.innerHTML = '<option value="" disabled>Nenhum orientador com vagas disponíveis</option>';
                // A inscrição legada foi encerrada (a API responde 410); a escolha de orientador
                // acontece na página Inscrições durante a campanha aberta.
                mostrarAlertaInscricao(
                    'A escolha de orientador agora é feita na página Inscrições (/campaigns), enquanto a campanha estiver aberta. Em caso de dúvida, procure a coordenação.',
                    'warn'
                );
                formInscricao.hidden = true;
                btnInscrever.disabled = true;
                return;
            }

            orientadores.forEach((vaga) => {
                const nomeProfessor = vaga.usuarios?.nome || 'Professor';
                const vagasRestantes = vaga.limite_vagas - vaga.vagas_ocupadas;
                const option = document.createElement('option');
                option.value = vaga.id_professor;
                option.textContent = `${nomeProfessor} — ${vagasRestantes} vaga${vagasRestantes !== 1 ? 's' : ''} restante${vagasRestantes !== 1 ? 's' : ''}`;
                selectOrientador.appendChild(option);
            });
        }

        // ────────────────────────────────────────────────────────────────────
        // 5. SUBMISSÃO DO FORMULÁRIO DE INSCRIÇÃO
        //    Chama o mini-backend /api/aluno/inscrever que executa a RPC
        //    atômica protegida contra Race Condition (Exploit 2).
        // ────────────────────────────────────────────────────────────────────
        formInscricao.addEventListener('submit', async (e) => {
            e.preventDefault();
            ocultarAlertaInscricao();

            const idProfessor = selectOrientador.value.trim();
            const temaProposto = inputTema.value.trim();

            // Validação no cliente (camada extra — a real está no backend)
            if (!idProfessor) {
                mostrarAlertaInscricao('Selecione um orientador para continuar.', 'error');
                selectOrientador.focus();
                return;
            }
            if (!temaProposto || temaProposto.length < 10) {
                mostrarAlertaInscricao('Descreva o tema do seu TCA (mínimo 10 caracteres).', 'error');
                inputTema.focus();
                return;
            }

            // Obtém o JWT da sessão ativa para enviar ao backend
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token) {
                mostrarAlertaInscricao('Sua sessão expirou. Recarregue a página e faça login novamente.', 'error');
                return;
            }

            // Estado de loading
            btnInscrever.disabled = true;
            btnInscrever.classList.add('loading');

            try {
                const res = await projectFetch(`${API_BASE}/api/aluno/inscrever`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${session.access_token}`,
                    },
                    body: JSON.stringify({
                        id_professor: idProfessor,
                        tema_proposto: temaProposto,
                    }),
                });

                const resData = await res.json();

                if (!res.ok) {
                    // O backend retorna mensagens descritivas para o usuário final
                    mostrarAlertaInscricao(resData.error || 'Erro ao processar inscrição.', 'error');
                    btnInscrever.disabled = false;
                    btnInscrever.classList.remove('loading');
                    return;
                }

                // Sucesso! Mostra confirmação e recarrega para o Estado B
                mostrarAlertaInscricao('Inscrição realizada com sucesso! Carregando seu painel…', 'success');

                setTimeout(() => {
                    window.location.reload();
                }, 1500);

            } catch (err) {
                console.error('[SGTCA] Erro na requisição de inscrição:', err);
                mostrarAlertaInscricao('Erro de conexão. Verifique sua internet e tente novamente.', 'error');
                btnInscrever.disabled = false;
                btnInscrever.classList.remove('loading');
            }
        });

        // ────────────────────────────────────────────────────────────────────
        // 6. EDIÇÃO CONTROLADA DO TEMA
        // ────────────────────────────────────────────────────────────────────
        btnEditarTema.addEventListener('click', () => {
            if (!projetoAtual) return;
            inputEditarTema.value = projetoAtual.tema_proposto || '';
            atualizarContadorTema();
            temaFeedback.className = 'alert-inline callout theme-feedback';
            temaFeedbackMessage.textContent = '';
            formEditarTema.classList.add('visible');
            inputEditarTema.focus();
        });

        btnCancelarTema.addEventListener('click', fecharEditorTema);
        inputEditarTema.addEventListener('input', atualizarContadorTema);

        formEditarTema.addEventListener('submit', async (event) => {
            event.preventDefault();
            const theme = inputEditarTema.value.trim().replace(/\s+/g, ' ');

            if (theme.length < 10 || theme.length > 300) {
                mostrarFeedbackTema('O tema deve conter entre 10 e 300 caracteres.');
                inputEditarTema.focus();
                return;
            }

            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token) {
                mostrarFeedbackTema('Sua sessão expirou. Faça login novamente.');
                return;
            }

            btnSalvarTema.disabled = true;
            btnSalvarTema.classList.add('loading');

            try {
                const response = await projectFetch(`${API_BASE}/api/aluno/projeto/tema`, {
                    method: 'PATCH',
                    headers: {
                        'Authorization': `Bearer ${session.access_token}`,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ tema_proposto: theme }),
                });
                const payload = await response.json().catch(() => ({}));

                if (!response.ok || !payload.data?.projeto) {
                    mostrarFeedbackTema(payload.error || 'Não foi possível alterar o tema.');
                    return;
                }

                projetoAtual = { ...projetoAtual, ...payload.data.projeto };
                projetaTema.textContent = projetoAtual.tema_proposto;
                mostrarFeedbackTema('Tema atualizado com sucesso.', 'success');
                setTimeout(fecharEditorTema, 900);
            } catch (error) {
                console.error('[SGTCA] Erro ao alterar o tema:', error);
                mostrarFeedbackTema('Erro de conexão. Tente novamente.');
            } finally {
                btnSalvarTema.disabled = false;
                btnSalvarTema.classList.remove('loading');
            }
        });

        // ────────────────────────────────────────────────────────────────────
        // 7. RENDERIZAÇÃO DO ESTADO B (PROJETO EXISTENTE)
        // ────────────────────────────────────────────────────────────────────
        // Nota da banca (só depois da liberação) e fase pós-banca (061). Falha silenciosa: não bloqueia o painel.
        async function carregarFaseBanca(projeto) {
            const box = document.getElementById('projeto-banca'), text = document.getElementById('projeto-banca-texto');
            if (!box || !text) return;
            box.hidden = true; text.textContent = '';
            if (!['enviado_banca', 'ajustes_requeridos', 'aprovado'].includes(projeto.status)) return;
            try {
                const response = await projectFetch(API_BASE + '/api/board/my-result/' + encodeURIComponent(projeto.id), { cache: 'no-store' });
                const payload = await response.json().catch(() => ({}));
                if (!response.ok || projetoAtual?.id !== projeto.id) return;
                const r = payload.data || {};
                contextoTrilha.liberado = r.liberado === true; atualizarTrilha();
                const partes = [];
                if (!r.liberado) {
                    if (projeto.status !== 'enviado_banca') return;
                    partes.push('Seu TCA está com a banca. A nota aparece aqui quando a coordenação liberar.');
                } else {
                    const casas = Number.isSafeInteger(r.casas_decimais) ? r.casas_decimais : 1;
                    const fmt = v => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
                    if (Number.isFinite(r.nota_final) && Number.isFinite(r.nota_maxima)) partes.push(`Nota final: ${fmt(r.nota_final)} de ${fmt(r.nota_maxima)}.`);
                    if (r.situacao === 'reprovado') partes.push('Situação registrada pela coordenação: reprovado.');
                    else if (r.situacao === 'revogado') partes.push('Situação registrada pela coordenação: revogado.');
                    const k = r.conclusao || {};
                    if (k.estado_projeto === 'aprovado') partes.push(`TCA aprovado. Versão final: versão ${Number.isSafeInteger(k.versao_final_numero) ? k.versao_final_numero : '—'}.`);
                    else if (k.estado_projeto === 'ajustes_requeridos' && k.aprovacao_registrada_em) {
                        partes.push('Aprovação registrada. Faça os ajustes pedidos pela banca e envie a versão corrigida abaixo; o orientador ou a coordenação confirmará a versão final.');
                    }
                }
                if (!partes.length) return;
                text.textContent = partes.join(' ');
                box.hidden = false;
            } catch (_) { /* painel continua sem a fase da banca */ }
        }

        async function renderizarEstadoInscrito(projeto) {
            projetoAtual = projeto;
            const select = document.getElementById('select-projeto');
            if (![...select.options].some(option => option.value === projeto.id)) {
                select.add(new Option(projeto.tema_proposto || 'Tema pendente', projeto.id));
            }
            select.value = projeto.id;
            preparations.setProject(projeto.id);
            void archiveConsent?.setProject(projeto.id);
            void advisorChat?.setProject({ id: projeto.id, status: projeto.status, orientador: Boolean(projeto.usuarios_professor?.nome || projeto.id_professor) });
            projetaTema.textContent = projeto.tema_proposto || 'Tema pendente';

            // Nome do orientador via JOIN
            const nomeOrientador = projeto.usuarios_professor?.nome || '—';
            projetaOrientador.textContent = nomeOrientador;

            // Badge e pill de status
            const statusInfo = STATUS_MAP[projeto.status] || { label: projeto.status, classe: '' };
            projetaStatusPill.textContent = statusInfo.label;
            projetaStatusPill.className = `status-pill chip ${statusInfo.classe || 'chip--plain'}`;
            badgeStatusLabel.textContent = statusInfo.label;

            const themeEditable = ['inscrito', 'em_producao'].includes(projeto.status);
            btnEditarTema.style.display = themeEditable ? 'inline-flex' : 'none';
            atualizarTrilha();

            mostrarEstado('estado-inscrito');
            void carregarFaseBanca(projeto);
            try {
                await carregarVersoes();
            } catch (error) {
                mostrarFeedbackEnvio(error.message, 'error');
            }
        }

        // ────────────────────────────────────────────────────────────────────
        // 8. FLUXO PRINCIPAL DE INICIALIZAÇÃO
        //    - Verifica sessão ativa
        //    - Consulta o dashboard consolidado pela API
        //    - Decide qual estado renderizar (A ou B)
        // ────────────────────────────────────────────────────────────────────
        async function inicializar() {
            // Carrega credenciais do mini-backend
            const inicio = await inicializarSupabase();
            if (inicio === 'sem-acesso') { loadingState.style.display = 'none'; return; }
            if (inicio !== 'ok') {
                mostrarEstado('estado-erro-sessao');
                return;
            }

            // Verifica sessão ativa
            const { data: { session } } = await supabase.auth.getSession();

            if (!session?.user) {
                // Sem sessão válida → redireciona ao login
                window.location.href = '/';
                return;
            }
            sessionOwner = session.user.id;

            const projectsResponse = await projectFetch(API_BASE + '/api/aluno/projetos?limit=20', { cache: 'no-store' });
            const projectsPayload = await projectsResponse.json().catch(() => ({}));
            if (!projectsResponse.ok || !Array.isArray(projectsPayload.data?.projetos)) { mostrarEstado('estado-erro-sessao'); return; }
            const select = document.getElementById('select-projeto');
            select.replaceChildren(new Option('Selecione um projeto', ''));
            function appendProjects(rows) { for (const item of rows) { if (![...select.options].some(option => option.value === item.id_projeto)) select.add(new Option(item.tema || 'Tema pendente', item.id_projeto)); } select.value = projetoAtual?.id || selectedProject || ''; }
            appendProjects(projectsPayload.data.projetos);
            // O seletor só aparece para quem tem mais de um projeto (por exemplo, um arquivado e um atual).
            const projectContext = document.getElementById('project-context');
            function updateProjectContext() { projectContext.hidden = select.options.length <= 2 && !cursor; }
            select.addEventListener('change', () => { const url = new URL(window.location.href); if (select.value) url.searchParams.set('project', select.value); else url.searchParams.delete('project'); window.location.href = url.href; });
            const more = document.getElementById('mais-projetos');
            let cursor = projectsPayload.data.proximo_cursor;
            more.hidden = !cursor;
            updateProjectContext();
            more.addEventListener('click', async () => {
                more.disabled = true;
                try {
                    const page = await projectFetch(API_BASE + '/api/aluno/projetos?limit=20&cursor=' + encodeURIComponent(cursor), { cache: 'no-store' });
                    const payload = await page.json();
                    if (!page.ok || !Array.isArray(payload.data?.projetos)) throw new Error('Projetos indisponíveis');
                    appendProjects(payload.data.projetos); cursor = payload.data.proximo_cursor; more.hidden = !cursor; updateProjectContext();
                } catch (_) { projetoAtual = null; mostrarEstado('estado-erro-sessao'); } finally { more.disabled = false; }
            });
            for (const link of document.querySelectorAll('a[href]')) { if (['/project','/messages'].includes(new URL(link.href).pathname)) link.href = contextualUrl(link.href); }
            const response = await projectFetch(API_BASE + '/api/aluno/dashboard', {
                headers: { Authorization: `Bearer ${session.access_token}` },
            });
            const payload = await response.json();
            const { perfil, projeto, orientadores } = payload.data || {};

            if (!response.ok || !perfil || perfil.funcao !== 'aluno') {
                mostrarEstado('estado-erro-sessao');
                return;
            }

            if (projeto) {
                // ── ESTADO B: Aluno já tem projeto cadastrado ──────────
                await renderizarEstadoInscrito(projeto);
            } else {
                // ── ESTADO A: Aluno sem projeto — exibe formulário ─────
                // A inscrição legada (POST /api/aluno/inscrever) responde 410: a escolha de orientador só existe na página
                // Inscrições. O formulário legado nunca é exibido, mesmo que a API devolva orientadores.
                carregarOrientadores([]);
                mostrarEstado('estado-sem-orientador');
            }
        }

        // ────────────────────────────────────────────────────────────────────
        // Inicializa o painel
        // ────────────────────────────────────────────────────────────────────
        inicializar().catch((err) => {
            console.error('[SGTCA] Erro crítico na inicialização:', err);
            mostrarEstado('estado-erro-sessao');
        });
