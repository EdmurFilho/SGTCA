        const createClient = window.supabase?.createClient;

        // ────────────────────────────────────────────────────────────────────
        // 1. CARREGAMENTO SEGURO DAS CREDENCIAIS
        //    O frontend nunca armazena a SUPABASE_URL ou ANON_KEY em código.
        //    Elas são buscadas do mini-backend Node.js em runtime.
        //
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
            try { archiveConsent?.clear(); } catch { /* ainda não inicializado */ }
            for (const node of [userDisplayName,projetaTema,projetaOrientador,projetaStatusPill,badgeStatusLabel,repositoryFeedback,temaFeedbackMessage]) node.textContent = '';
            versionList.replaceChildren(); document.getElementById('select-projeto').replaceChildren();
            inputEditarTema.value = ''; inputTema.value = ''; inputDocumento.value = '';
            formEditarTema.style.display = 'none'; btnUploadDocumento.disabled = true; btnSalvarTema.disabled = true;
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

        async function inicializarSupabase() {
            try {
                const res = await projectFetch(`${API_BASE}/api/config`);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const { supabaseUrl, supabaseAnon } = await res.json();

                supabase = createClient(supabaseUrl, supabaseAnon, {
                    auth: { persistSession: true, autoRefreshToken: true },
                });
                supabase.auth.onAuthStateChange?.((event,session) => {
                    if (event === 'SIGNED_OUT' || (sessionOwner && session?.user?.id && session.user.id !== sessionOwner)) invalidateSession();
                });

                return true;
            } catch (err) {
                console.error('[SGTCA] Falha ao carregar configuração do servidor:', err);
                return false;
            }
        }

        // ────────────────────────────────────────────────────────────────────
        // 2. REFERÊNCIAS AO DOM
        // ────────────────────────────────────────────────────────────────────
        const loadingState = document.getElementById('loading-state');
        const estadoSemOrientador = document.getElementById('estado-sem-orientador');
        const estadoInscrito = document.getElementById('estado-inscrito');
        const estadoErroSessao = document.getElementById('estado-erro-sessao');

        const userDisplayName = document.getElementById('user-display-name');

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
        const preparations = window.SgtcaDocumentPreparations({
            root: document.getElementById('document-preparations'), form: formUploadDocumento,
            input: inputDocumento, submit: btnUploadDocumento, feedback: repositoryFeedback,
            getSession: async () => (await supabase.auth.getSession()).data.session,
            getOwner: () => sessionOwner, apiBase: API_BASE, help: document.getElementById('preparation-help'),
            onConfirmed: async () => { await carregarVersoes(); },
        });
        const archiveConsent = window.SgtcaArchiveConsent ? window.SgtcaArchiveConsent({
            root: document.getElementById('archive-consent'), uploadForm: formUploadDocumento,
            getSession: async () => (await supabase.auth.getSession()).data.session, getOwner: () => sessionOwner, apiBase: API_BASE,
        }) : null;
        let projetoAtual = null;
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

        async function lerArquivoAutenticado(path, expectedTypes) {
            const epoch = sessionEpoch;
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token || !session.user?.id) throw new Error('Sua sessão expirou. Faça login novamente.');
            const response = await projectFetch(`${API_BASE}${path}`, {
                headers: { Authorization: `Bearer ${session.access_token}` },
                cache: 'no-store',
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
            const link = document.createElement('a');
            link.href = url;
            link.download = name;
            document.body.appendChild(link);
            try { link.click(); } finally {
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60000);
            }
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
            inscrito: { label: 'Inscrito', classe: 'status-inscrito' },
            em_producao: { label: 'Em Produção', classe: 'status-em_producao' },
            enviado_banca: { label: 'Enviado à Banca', classe: 'status-enviado_banca' },
            aprovado: { label: 'Aprovado', classe: 'status-aprovado' },
            ajustes_requeridos: { label: 'Ajustes Requeridos', classe: 'status-ajustes_requeridos' },
        };

        /** Exibe alerta inline no formulário de inscrição. */
        function mostrarAlertaInscricao(msg, tipo = 'error') {
            const iconPaths = {
                error: `<path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm-1-9v4a1 1 0 002 0V9a1 1 0 00-2 0zm0-4a1 1 0 112 0 1 1 0 01-2 0z" clip-rule="evenodd"/>`,
                success: `<path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd"/>`,
                warn: `<path fill-rule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clip-rule="evenodd"/>`,
            };
            inscricaoAlertIcon.innerHTML = iconPaths[tipo] || iconPaths.error;
            inscricaoAlert.className = `alert-inline visible alert-inline--${tipo}`;
            inscricaoAlertMsg.textContent = msg;
        }

        function ocultarAlertaInscricao() {
            inscricaoAlert.className = 'alert-inline';
            inscricaoAlertMsg.textContent = '';
        }

        function mostrarFeedbackTema(message, type = 'error') {
            temaFeedback.className = `alert-inline visible alert-inline--${type} theme-feedback`;
            temaFeedbackMessage.textContent = message;
        }

        function fecharEditorTema() {
            formEditarTema.classList.remove('visible');
            temaFeedback.className = 'alert-inline theme-feedback';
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

        function renderizarVersoes(versoes) {
            versionList.replaceChildren();
            if (!versoes?.length) {
                const empty = document.createElement('p');
                empty.className = 'version-empty';
                empty.textContent = 'Nenhuma versão enviada ainda.';
                versionList.appendChild(empty);
                return;
            }
            versoes.forEach((versao) => {
                const item = document.createElement('div');
                const review = Array.isArray(versao.revisao) ? versao.revisao[0] : versao.revisao;
                const inspected = versao.inspecao_estado === 'aprovado' && versao.estado === 'pronto';
                item.className = `version-item${review?.concluida ? ' version-item--corrected' : ''}`;
                item.tabIndex = 0;
                item.setAttribute('role', 'link');
                item.setAttribute('aria-label', `Abrir revisão da versão ${versao.numero_versao}`);
                const openReview = () => {
                    window.location.href = contextualUrl(`/review?version=${encodeURIComponent(versao.id)}`);
                };
                item.addEventListener('click', openReview);
                item.addEventListener('keydown', (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        openReview();
                    }
                });
                const details = document.createElement('div');
                const name = document.createElement('div');
                name.className = 'version-name';
                name.textContent = `v${versao.numero_versao} — ${versao.nome_original}`;
                const meta = document.createElement('div');
                meta.className = 'version-meta';
                const estado = versao.inspecao_estado === 'rejeitado' ? 'Arquivo rejeitado' :
                    inspected ? 'Disponível' : 'Em quarentena — aguardando inspeção';
                const previaPdf = versao.documentos?.previa ? ' · Prévia em PDF' : '';
                meta.textContent = `${formatarTamanho(versao.tamanho_original)} · ${estado}${previaPdf} · ${new Date(versao.criado_em).toLocaleString('pt-BR')}`;
                details.append(name, meta);
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'version-download';
                button.textContent = 'Baixar';
                // documentos (calculado no servidor) manda quando existir; sem ele vale a inspeção.
                const downloadable = inspected && versao.documentos?.original?.disponivel !== false;
                button.disabled = !downloadable;
                if (!inspected) button.title = 'Download bloqueado até a inspeção do arquivo.';
                else if (!downloadable) button.title = 'Download indisponível para esta versão.';
                button.addEventListener('click', (event) => {
                    event.stopPropagation();
                    baixarVersao(versao, button);
                });
                item.append(details, button);
                versionList.appendChild(item);
            });
        }

        async function carregarVersoes() {
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token) return;
            const response = await projectFetch(`${API_BASE}/api/aluno/projeto/versoes`, {
                headers: { Authorization: `Bearer ${session.access_token}` },
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error || 'Não foi possível carregar as versões.');
            renderizarVersoes(payload.data?.versoes || []);
        }

        async function baixarVersao(version, button) {
            button.disabled = true;
            try {
                const type = version.tipo_original;
                if (!['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(type)) {
                    throw new Error('Tipo de arquivo indisponível.');
                }
                const blob = await lerArquivoAutenticado(
                    `/api/aluno/projeto/versoes/${encodeURIComponent(version.id)}/arquivo`, [type]);
                salvarArquivoLocal(blob, version.nome_original || `versao-${version.numero_versao}.${type === 'application/pdf' ? 'pdf' : 'docx'}`);
            } catch (error) {
                repositoryFeedback.className = 'repository-feedback error';
                repositoryFeedback.textContent = error.message;
            } finally {
                button.disabled = false;
            }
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
            temaFeedback.className = 'alert-inline theme-feedback';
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
            projetaTema.textContent = projeto.tema_proposto || 'Tema pendente';

            // Nome do orientador via JOIN
            const nomeOrientador = projeto.usuarios_professor?.nome || '—';
            projetaOrientador.textContent = nomeOrientador;

            // Badge e pill de status
            const statusInfo = STATUS_MAP[projeto.status] || { label: projeto.status, classe: '' };
            projetaStatusPill.textContent = statusInfo.label;
            projetaStatusPill.className = `status-pill ${statusInfo.classe}`;
            badgeStatusLabel.textContent = statusInfo.label;

            const themeEditable = ['inscrito', 'em_producao'].includes(projeto.status);
            btnEditarTema.style.display = themeEditable ? 'inline-flex' : 'none';

            mostrarEstado('estado-inscrito');
            void carregarFaseBanca(projeto);
            try {
                await carregarVersoes();
            } catch (error) {
                repositoryFeedback.className = 'repository-feedback error';
                repositoryFeedback.textContent = error.message;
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
            const ok = await inicializarSupabase();
            if (!ok) {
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
            select.addEventListener('change', () => { const url = new URL(window.location.href); if (select.value) url.searchParams.set('project', select.value); else url.searchParams.delete('project'); window.location.href = url.href; });
            const more = document.getElementById('mais-projetos');
            let cursor = projectsPayload.data.proximo_cursor;
            more.hidden = !cursor;
            more.addEventListener('click', async () => {
                more.disabled = true;
                try {
                    const page = await projectFetch(API_BASE + '/api/aluno/projetos?limit=20&cursor=' + encodeURIComponent(cursor), { cache: 'no-store' });
                    const payload = await page.json();
                    if (!page.ok || !Array.isArray(payload.data?.projetos)) throw new Error('Projetos indisponíveis');
                    appendProjects(payload.data.projetos); cursor = payload.data.proximo_cursor; more.hidden = !cursor;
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

            userDisplayName.textContent = perfil.nome || session.user.email;
            window.SgtcaProfileMenu?.mount(document.getElementById('profile-menu'), {
                nome: perfil.nome, email: session.user.email,
                itens: [{ label: 'Meus TCAs no acervo', href: '/my-published' }], onLogout: sair,
            });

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
        // 9. LOGOUT
        // ────────────────────────────────────────────────────────────────────
        // O menu de perfil chama sair() e depois leva à página de entrada.
        async function sair() {
            preparations.clear();
            archiveConsent?.clear();
            await supabase.auth.signOut();
        }

        // ────────────────────────────────────────────────────────────────────
        // Inicializa o painel
        // ────────────────────────────────────────────────────────────────────
        inicializar().catch((err) => {
            console.error('[SGTCA] Erro crítico na inicialização:', err);
            mostrarEstado('estado-erro-sessao');
        });
