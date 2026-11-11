    const BOARD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    function isBoardVersionId(value) { return typeof value === 'string' && BOARD_UUID.test(value); }
    function latestValidVersion(versions) {
        if (!Array.isArray(versions)) return null;
        return versions.filter((version) => isBoardVersionId(String(version?.id || '')) &&
            Number.isSafeInteger(Number(version?.numero_versao)) && Number(version.numero_versao) > 0)
            .sort((a, b) => Number(b.numero_versao) - Number(a.numero_versao))[0] || null;
    }
    function selectLatestApprovedVersion(versions) {
        const newest = latestValidVersion(versions);
        return newest?.estado === 'pronto' && newest?.inspecao_estado === 'aprovado' ? newest : null;
    }
    function isModalGenerationCurrent(generation, currentGeneration, isOpen) {
        return generation === currentGeneration && isOpen === true;
    }

    const createClient = window.supabase?.createClient;

    // ────────────────────────────────────────────────────────────────────
    // 1. CARREGAMENTO SEGURO DAS CREDENCIAIS
    //    O frontend nunca armazena SUPABASE_URL ou ANON_KEY em código.
    //    Elas são buscadas do mini-backend Node.js em runtime.
    // ────────────────────────────────────────────────────────────────────
    const API_BASE = window.location.protocol === 'file:'
        ? 'http://localhost:3001'
        : window.location.origin;

    let supabase;
    let professorId = null;      // auth.uid() do professor logado — SOMENTE lido do JWT
    let projetoParaEnviar = null; // Guarda temporariamente o projeto pendente de confirmação
    let modalBancaGeneration = 0;
    let dashboardGeneration = 0;
    let dashboardToken = null;
    let dashboardProjects = [];
    let dashboardCursor = null;
    let dashboardBusy = false;

    async function inicializarSupabase() {
        try {
            const res = await fetch(`${API_BASE}/api/config`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const { supabaseUrl, supabaseAnon } = await res.json();

            supabase = createClient(supabaseUrl, supabaseAnon, {
                auth: { persistSession: true, autoRefreshToken: true },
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
    const loadingState       = document.getElementById('loading-state');
    const painelProfessor    = document.getElementById('painel-professor');
    const estadoErroSessao   = document.getElementById('estado-erro-sessao');
    const userDisplayName    = document.getElementById('user-display-name');
    const nomeProfHeader     = document.getElementById('nome-professor-header');
    const btnLogout          = document.getElementById('btn-logout');

    // Stats
    const statTotal          = document.getElementById('stat-total');
    const statOcupadas       = document.getElementById('stat-ocupadas');
    const statLivres         = document.getElementById('stat-livres');
    const vagasPct           = document.getElementById('vagas-pct');
    const vagasBarFill       = document.getElementById('vagas-bar-fill');
    const vagasProgressbar   = document.getElementById('vagas-progressbar');

    // Alunos
    const alunosGrid         = document.getElementById('alunos-grid');
    const emptyState         = document.getElementById('empty-state');
    const alunosCountNum     = document.getElementById('alunos-count-num');
    const btnMaisProjetos    = document.getElementById('btn-mais-projetos');
    const btnAtualizarProjetos = document.getElementById('btn-atualizar-projetos');

    // Modal
    const modalBanca         = document.getElementById('modal-banca');
    const modalAlunoNome     = document.getElementById('modal-aluno-nome');
    const modalVersaoSelect  = document.getElementById('modal-versao-select');
    const modalVersaoStatus  = document.getElementById('modal-versao-status');
    const btnModalCancel     = document.getElementById('btn-modal-cancel');
    const btnModalConfirm    = document.getElementById('btn-modal-confirm');
    const toastContainer     = document.getElementById('toast-container');

    // ────────────────────────────────────────────────────────────────────
    // 3. UTILITÁRIOS
    // ────────────────────────────────────────────────────────────────────

    /** Exibe apenas o estado indicado, ocultando os demais. */
    function mostrarEstado(id) {
        loadingState.style.display      = 'none';
        painelProfessor.style.display   = 'none';
        estadoErroSessao.style.display  = 'none';
        document.getElementById(id).style.display = 'block';
        if (id === 'painel-professor') painelProfessor.style.display = 'block';
    }

    /** Mapeia o status do banco para texto legível e classe CSS. */
    const STATUS_MAP = {
        inscrito:            { label: 'Inscrito',           classe: 'status-inscrito' },
        em_producao:         { label: 'Em Produção',        classe: 'status-em_producao' },
        enviado_banca:       { label: 'Enviado à Banca',    classe: 'status-enviado_banca' },
        aprovado:            { label: 'Aprovado',           classe: 'status-aprovado' },
        ajustes_requeridos:  { label: 'Ajustes Requeridos', classe: 'status-ajustes_requeridos' },
    };

    /** Gera as iniciais do nome para o avatar. */
    function getInitials(nome) {
        if (!nome) return '?';
        const partes = nome.trim().split(/\s+/);
        if (partes.length === 1) return partes[0].charAt(0).toUpperCase();
        return (partes[0].charAt(0) + partes[partes.length - 1].charAt(0)).toUpperCase();
    }

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>'"]/g, (character) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
        })[character]);
    }

    /** Exibe um toast notification. */
    function mostrarToast(msg, tipo = 'success') {
        const iconMap = {
            success: `<path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd"/>`,
            error:   `<path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm-1-9v4a1 1 0 002 0V9a1 1 0 00-2 0zm0-4a1 1 0 112 0 1 1 0 01-2 0z" clip-rule="evenodd"/>`,
            warn:    `<path fill-rule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clip-rule="evenodd"/>`,
        };
        const toast = document.createElement('div');
        toast.className = `toast toast--${tipo}`;
        toast.setAttribute('role', 'status');
        toast.innerHTML = `
            <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">${iconMap[tipo] || iconMap.success}</svg>
            <span></span>
        `;
        toast.querySelector('span').textContent = String(msg);
        toastContainer.appendChild(toast);

        setTimeout(() => {
            toast.classList.add('removing');
            toast.addEventListener('animationend', () => toast.remove(), { once: true });
        }, 4500);
    }

    // ────────────────────────────────────────────────────────────────────
    // 4. RENDERIZAÇÃO DOS STATS DE VAGAS
    // ────────────────────────────────────────────────────────────────────
    function renderizarStatsVagas(vaga) {
        statTotal.textContent = '—';
        statOcupadas.textContent = '—';
        statLivres.textContent = '—';
        vagasPct.textContent = 'Lotação legada indisponível';
        vagasBarFill.style.width = '';
        vagasProgressbar.hidden = true;
        vagasProgressbar.removeAttribute('aria-valuenow');
    }

    // ────────────────────────────────────────────────────────────────────
    // 5. RENDERIZAÇÃO DO CARD DE ALUNO
    // ────────────────────────────────────────────────────────────────────
    function criarCardAluno(projeto) {
        const aluno   = projeto.aluno_info   || {};
        const nomeAluno  = aluno.nome  || 'Aluno sem nome';
        const status     = projeto.status || 'inscrito';
        const statusInfo = STATUS_MAP[status] || { label: status, classe: '' };
        const podeEnviar = status === 'em_producao';
        const jaEnviado  = status === 'enviado_banca';
        const projetoIdSeguro = escapeHtml(projeto.id);
        const nomeAlunoSeguro = escapeHtml(nomeAluno);
        const temaSeguro = escapeHtml(projeto.tema_proposto ?? 'Tema pendente');
        const statusLabelSeguro = escapeHtml(statusInfo.label);
        const iniciaisSeguras = escapeHtml(getInitials(nomeAluno));

        const card = document.createElement('article');
        card.className = 'aluno-card';
        card.setAttribute('role', 'listitem');
        card.setAttribute('data-projeto-id', projeto.id);

        card.innerHTML = `
            <div class="aluno-card-header">
                <div class="aluno-avatar" aria-hidden="true">${iniciaisSeguras}</div>
                <div class="aluno-info">
                    <div class="aluno-nome" title="${nomeAlunoSeguro}">${nomeAlunoSeguro}</div>
                </div>
                <span class="status-pill ${statusInfo.classe}" aria-label="Status: ${statusLabelSeguro}">${statusLabelSeguro}</span>
            </div>

            <div>
                <div class="aluno-tema-label">Tema do Projeto</div>
                <div class="aluno-tema-value" title="${temaSeguro}">${temaSeguro}</div>
            </div>

            <div class="aluno-card-actions">
                <button
                    type="button"
                    class="btn-files-sm"
                    id="btn-files-${projetoIdSeguro}"
                    aria-label="Ver arquivos de ${nomeAlunoSeguro}"
                >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                        <polyline points="14 2 14 8 20 8"/>
                    </svg>
                    Ver arquivos
                </button>

                <a class="btn-files-sm" href="/messages?project=${encodeURIComponent(projeto.id)}" aria-label="Abrir mensagens de ${nomeAlunoSeguro}">
                    Mensagens
                </a>

                ${jaEnviado
                    ? `<button
                            class="btn-banca btn-banca--enviado"
                            id="btn-banca-${projetoIdSeguro}"
                            disabled
                            aria-label="Trabalho de ${nomeAlunoSeguro} já enviado à banca"
                            aria-disabled="true"
                        >
                            <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                                <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd"/>
                            </svg>
                            Enviado à Banca
                        </button>`
                    : `<button
                            class="btn-banca"
                            id="btn-banca-${projetoIdSeguro}"
                            ${!podeEnviar ? 'disabled' : ''}
                            aria-label="${podeEnviar ? `Enviar trabalho de ${nomeAlunoSeguro} para a banca` : `Envio indisponível para status ${statusLabelSeguro}`}"
                            ${!podeEnviar ? 'title="Disponível apenas para projetos com status Em Produção"' : ''}
                            data-projeto-id="${projetoIdSeguro}"
                            data-aluno-nome="${nomeAlunoSeguro}"
                        >
                            <span class="btn-spinner-sm" aria-hidden="true"></span>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="btn-label-sm">
                                <line x1="22" y1="2" x2="11" y2="13"/>
                                <polygon points="22 2 15 22 11 13 2 9 22 2"/>
                            </svg>
                            <span class="btn-label-sm">Enviar para a Banca</span>
                        </button>`
                }
            </div>
            <div class="professor-version-list" id="versions-${projetoIdSeguro}" hidden></div>
        `;

        card.querySelector(`#btn-files-${projeto.id}`).addEventListener('click', (event) => {
            carregarVersoesProfessor(projeto.id, card.querySelector(`#versions-${projeto.id}`), event.currentTarget);
        });

        // Vincula evento do botão "Enviar para a Banca"
        if (podeEnviar) {
            const btnBanca = card.querySelector(`#btn-banca-${projeto.id}`);
            btnBanca.addEventListener('click', () => abrirModalConfirmacao(projeto));
        }

        return card;
    }

    async function carregarVersoesProfessor(projectId, container, trigger) {
        const generation = dashboardGeneration;
        if (!container.hidden) {
            container.hidden = true;
            trigger.textContent = 'Ver arquivos';
            return;
        }
        trigger.disabled = true;
        try {
            const { data: { session } } = await supabase.auth.getSession();
            const response = await fetch(`${API_BASE}/api/professor/projetos/${projectId}/versoes`, {
                headers: { Authorization: `Bearer ${session?.access_token || ''}` },
            });
            const payload = await response.json().catch(() => ({}));
            if (generation !== dashboardGeneration || session?.access_token !== dashboardToken) return;
            if (!response.ok) throw new Error(payload.error || 'Não foi possível carregar os arquivos.');
            const versions = payload.data?.versoes || [];
            container.replaceChildren();
            if (!versions.length) {
                container.textContent = 'Nenhum arquivo enviado.';
            } else {
                versions.forEach((version) => {
                    const inspected = version.inspecao_estado === 'aprovado' && version.estado === 'pronto';
                    const row = document.createElement('div');
                    row.className = 'professor-version-item';
                    const name = document.createElement('span');
                    name.className = 'professor-version-name';
                    const inspectionStatus = version.inspecao_estado === 'rejeitado' ? 'Arquivo rejeitado' :
                        inspected ? 'Disponível' : 'Em quarentena — aguardando inspeção';
                    name.textContent = `v${version.numero_versao} — ${version.nome_original} · ${inspectionStatus}${version.documentos?.previa ? ' · Prévia em PDF' : ''}`;
                    const download = document.createElement('button');
                    download.type = 'button';
                    download.className = 'professor-version-download';
                    download.textContent = 'Baixar PDF';
                    const downloadable = inspected && version.documentos?.original?.disponivel !== false;
                    download.disabled = !downloadable;
                    if (!inspected) download.title = 'Download bloqueado até a inspeção do arquivo.';
                    else if (!downloadable) download.title = 'Download indisponível para esta versão.';
                    download.addEventListener('click', () => baixarVersaoProfessor(projectId, version, download));
                    const reviewButton = document.createElement('button');
                    reviewButton.type = 'button';
                    reviewButton.className = 'professor-version-review';
                    const currentReview = Array.isArray(version.revisao) ? version.revisao[0] : version.revisao;
                    reviewButton.textContent = currentReview?.concluida ? 'Corrigir parecer' : (currentReview ? 'Continuar rascunho' : 'Criar parecer');
                    reviewButton.addEventListener('click', () => { window.location.href = `/advisor-review?project=${encodeURIComponent(projectId)}&version=${encodeURIComponent(version.id)}`; });
                    const actions = document.createElement('span');
                    actions.className = 'professor-version-actions';
                    actions.append(download, reviewButton);
                    row.append(name, actions);
                    container.appendChild(row);
                });
            }
            container.hidden = false;
            trigger.textContent = 'Ocultar arquivos';
        } catch (error) {
            if (generation === dashboardGeneration) mostrarToast(error.message, 'error');
        } finally {
            trigger.disabled = false;
        }
    }

    async function baixarVersaoProfessor(projectId, version, button) {
        button.disabled = true;
        try {
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token || !session.user?.id) throw new Error('Sua sessão expirou. Faça login novamente.');
            // O orientador sempre recebe PDF: o original PDF legado ou o PDF derivado inspecionado do DOCX.
            // O DOCX bruto só é baixado pelo próprio aluno.
            const type = 'application/pdf';
            if (!['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(version.tipo_original)) {
                throw new Error('Tipo de arquivo indisponível.');
            }
            const response = await fetch(`${API_BASE}/api/professor/projetos/${encodeURIComponent(projectId)}/versoes/${encodeURIComponent(version.id)}/arquivo`, {
                headers: { Authorization: `Bearer ${session.access_token}` },
                cache: 'no-store',
            });
            if (!response.ok) {
                if (response.status === 401) throw new Error('Sua sessão expirou. Faça login novamente.');
                if (response.status === 403) throw new Error('Você não tem acesso a este arquivo.');
                if (response.status === 409) throw new Error('Arquivo ainda indisponível para download.');
                throw new Error('Não foi possível obter o arquivo. Tente novamente.');
            }
            const returnedType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
            const length = Number(response.headers.get('content-length'));
            if (returnedType !== type || (Number.isFinite(length) && length > 15 * 1024 * 1024)) {
                await response.body?.cancel();
                throw new Error('O servidor retornou um arquivo inválido.');
            }
            if (!response.body?.getReader) throw new Error('Este navegador não suporta download seguro.');
            const reader = response.body.getReader();
            const chunks = [];
            let total = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    total += value.byteLength;
                    if (total > 15 * 1024 * 1024) throw new Error('O servidor retornou um arquivo acima do limite.');
                    chunks.push(value);
                }
            } catch (error) {
                await reader.cancel().catch(() => {});
                throw error;
            } finally {
                reader.releaseLock();
            }
            if (!total) throw new Error('O servidor retornou um arquivo vazio.');
            const blob = new Blob(chunks, { type });
            const { data: { session: current } } = await supabase.auth.getSession();
            if (current?.user?.id !== session.user.id || current?.access_token !== session.access_token) {
                throw new Error('A sessão mudou durante o download. Tente novamente.');
            }
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = (version.nome_original ? version.nome_original.replace(/\.(?:docx|pdf)$/i, '') : `versao-${version.numero_versao}`) + '.pdf';
            document.body.appendChild(link);
            try { link.click(); } finally {
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60000);
            }
        } catch (error) {
            mostrarToast(error.message, 'error');
        } finally {
            button.disabled = false;
        }
    }

    function abrirEditorRevisao(projectId, version, row, trigger) {
        const existing = row.querySelector('.review-editor');
        if (existing) { existing.remove(); return; }
        const review = Array.isArray(version.revisao) ? version.revisao[0] : version.revisao;
        const editor = document.createElement('form');
        editor.className = 'review-editor';
        const textarea = document.createElement('textarea');
        textarea.required = true;
        textarea.minLength = 5;
        textarea.maxLength = 5000;
        textarea.placeholder = 'Descreva as correções e orientações para esta versão…';
        textarea.value = review?.parecer || '';
        const published = Boolean(review?.concluida);
        if (published) {
            const note = document.createElement('p');
            note.className = 'review-editor-note';
            note.textContent = 'O parecer atual já foi publicado. Ao salvar, uma nova revisão concluída será criada e o texto anterior permanecerá no histórico.';
            editor.appendChild(note);
        }
        let justification = null;
        if (published) {
            const field = document.createElement('label');
            field.className = 'review-editor-field';
            field.textContent = 'Justificativa da correção';
            justification = document.createElement('textarea');
            justification.required = true;
            justification.minLength = 10;
            justification.maxLength = 1000;
            justification.placeholder = 'Explique por que o parecer publicado precisa ser corrigido.';
            field.appendChild(justification);
            editor.appendChild(field);
        }
        const footer = document.createElement('div');
        footer.className = 'review-editor-footer';
        const label = document.createElement('label');
        const completed = document.createElement('input');
        completed.type = 'checkbox';
        completed.checked = published;
        completed.disabled = published;
        label.append(completed, document.createTextNode(published ? ' Publicar como nova revisão concluída' : ' Publicar parecer para o aluno'));
        const save = document.createElement('button');
        save.type = 'submit';
        save.className = 'review-editor-save';
        save.textContent = 'Salvar parecer';
        footer.append(label, save);
        editor.append(textarea, footer);
        editor.addEventListener('submit', async (event) => {
            const generation = dashboardGeneration;
            event.preventDefault();
            save.disabled = true;
            try {
                const requestId = editor.dataset.requestId || crypto.randomUUID();
                editor.dataset.requestId = requestId;
                const { data: { session } } = await supabase.auth.getSession();
                const response = await fetch(`${API_BASE}/api/professor/projetos/${projectId}/versoes/${version.id}/revisao`, {
                    method: 'PUT',
                    headers: { Authorization: `Bearer ${session?.access_token || ''}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        parecer: textarea.value,
                        concluida: published ? true : completed.checked,
                        versao_esperada: review?.versao_controle || 0,
                        requisicao_cliente: requestId,
                        justificativa_correcao: justification?.value || null,
                    }),
                });
                const payload = await response.json().catch(() => ({}));
                if (generation !== dashboardGeneration || session?.access_token !== dashboardToken) return;
                if (!response.ok) throw new Error(payload.error || 'Não foi possível salvar a correção.');
                const savedReview = payload.data.revisao;
                const history = Array.isArray(version.revisoes) ? version.revisoes : [];
                const existingIndex = history.findIndex((item) => item.id === savedReview.id);
                if (existingIndex >= 0) history[existingIndex] = savedReview;
                else history.push(savedReview);
                version.revisoes = history;
                version.revisao = savedReview;
                trigger.textContent = savedReview.concluida ? 'Corrigir parecer' : 'Continuar rascunho';
                editor.remove();
                mostrarToast(payload.message || 'Parecer salvo.', 'success');
            } catch (error) {
                if (generation === dashboardGeneration) mostrarToast(error.message, 'error');
            } finally {
                save.disabled = false;
            }
        });
        row.appendChild(editor);
        textarea.focus();
    }

    // ────────────────────────────────────────────────────────────────────
    // 6. RENDERIZAÇÃO DA LISTA DE ALUNOS
    // ────────────────────────────────────────────────────────────────────
    function renderizarAlunos(projetos) {
        alunosGrid.innerHTML = '';
        alunosCountNum.textContent = projetos.length;

        if (projetos.length === 0) {
            emptyState.style.display = 'flex';
            alunosGrid.style.display = 'none';
            return;
        }

        emptyState.style.display = 'none';
        alunosGrid.style.display = 'grid';

        projetos.forEach((projeto) => {
            const card = criarCardAluno(projeto);
            alunosGrid.appendChild(card);
        });
    }

    // ────────────────────────────────────────────────────────────────────
    // 7. MODAL DE CONFIRMAÇÃO — ENVIAR PARA A BANCA
    // ────────────────────────────────────────────────────────────────────
    async function abrirModalConfirmacao(projeto) {
        const generation = ++modalBancaGeneration;
        const requestIsCurrent = () => isModalGenerationCurrent(generation, modalBancaGeneration, modalBanca.classList.contains('open'));
        projetoParaEnviar = null;
        modalAlunoNome.textContent = projeto.aluno_info?.nome || 'este aluno';
        modalVersaoSelect.replaceChildren(new Option('Carregando versões…', ''));
        modalVersaoSelect.disabled = true;
        modalVersaoStatus.textContent = 'O envio depende de uma composição de banca válida preparada pela coordenação. Ele não libera acesso ao documento nem a avaliação.';
        btnModalConfirm.disabled = true;
        modalBanca.classList.add('open');
        try {
            const { data: { session } } = await supabase.auth.getSession();
            if (!requestIsCurrent()) return;
            if (!session?.access_token) throw new Error('SESSION_EXPIRED');
            const response = await fetch(`${API_BASE}/api/professor/projetos/${encodeURIComponent(projeto.id)}/versoes`, {
                headers: { Authorization: `Bearer ${session.access_token}` },
                cache: 'no-store',
            });
            if (!requestIsCurrent()) return;
            const payload = await response.json().catch(() => ({}));
            if (!requestIsCurrent()) return;
            if (response.status === 401) throw new Error('SESSION_EXPIRED');
            if (!response.ok) throw new Error('VERSIONS_UNAVAILABLE');
            const versions = Array.isArray(payload.data?.versoes) ? payload.data.versoes : [];
            const latest = latestValidVersion(versions);
            const newest = selectLatestApprovedVersion(versions);
            modalVersaoSelect.replaceChildren(new Option('Selecione a versão', ''));
            if (!latest) {
                modalVersaoStatus.textContent = 'Este projeto ainda não possui uma versão disponível para envio.';
                return;
            }
            if (!newest) {
                modalVersaoStatus.textContent = `A versão mais recente (v${Number(latest.numero_versao)}) ainda não está liberada pela inspeção. Aguarde a conclusão antes de enviar.`;
                return;
            }
            const option = new Option(`v${Number(newest.numero_versao)} — ${String(newest.nome_original || 'Documento sem nome')}`, newest.id);
            modalVersaoSelect.append(option);
            modalVersaoSelect.disabled = false;
            modalVersaoStatus.textContent = 'A versão selecionada será congelada para esta etapa. A composição da banca deve estar preparada pela coordenação; este envio não libera leitura ou avaliação.';
            projetoParaEnviar = projeto;
        } catch (error) {
            if (!requestIsCurrent()) return;
            if (error.message === 'SESSION_EXPIRED') {
                modalVersaoStatus.textContent = 'Sua sessão expirou. Faça login novamente para carregar as versões.';
            } else {
                modalVersaoStatus.textContent = 'Não foi possível carregar as versões. Verifique a conexão e tente novamente.';
            }
            modalVersaoSelect.replaceChildren(new Option('Versões indisponíveis', ''));
        } finally {
            if (requestIsCurrent()) {
                btnModalConfirm.disabled = modalVersaoSelect.disabled || !modalVersaoSelect.value;
                btnModalConfirm.focus();
            }
        }
    }

    function fecharModal() {
        modalBancaGeneration += 1;
        modalBanca.classList.remove('open');
        projetoParaEnviar = null;
        modalVersaoSelect.replaceChildren(new Option('Selecione a versão', ''));
        modalVersaoSelect.disabled = true;
        modalVersaoStatus.textContent = '';
        // Reseta o estado do botão de confirmação
        btnModalConfirm.disabled = true;
        btnModalConfirm.classList.remove('loading');
    }

    // Fecha modal ao clicar no overlay (fora do modal-box)
    modalBanca.addEventListener('click', (e) => {
        if (e.target === modalBanca) fecharModal();
    });

    // Fecha modal ao pressionar Escape
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modalBanca.classList.contains('open')) fecharModal();
    });

    btnModalCancel.addEventListener('click', fecharModal);
    modalVersaoSelect.addEventListener('change', () => {
        btnModalConfirm.disabled = !projetoParaEnviar || !isBoardVersionId(modalVersaoSelect.value);
    });

    // ────────────────────────────────────────────────────────────────────
    // 8. LÓGICA DE GATILHO — ENVIAR PARA A BANCA (EXPLOIT 3 MITIGADO)
    //
    //    AUTORIZAÇÃO:
    //    ① Verificações client-side servem somente para a experiência da tela.
    //    ② A API revalida JWT, perfil ativo, vínculo, estado, versão e composição.
    //    ③ O navegador não possui privilégios de escrita nas tabelas do domínio.
    //    ④ A variável `professorId` é lida EXCLUSIVAMENTE do JWT validado pelo
    //       Supabase Auth — nunca do corpo da requisição ou de parâmetro de URL.
    //       Essa comparação é apenas uma checagem de consistência; não autoriza a ação.
    // ────────────────────────────────────────────────────────────────────
    btnModalConfirm.addEventListener('click', async () => {
        const generation = dashboardGeneration;
        if (!projetoParaEnviar || !isBoardVersionId(modalVersaoSelect.value)) return;

        const projeto = projetoParaEnviar;

        // ── Validação client-side extra (Linha de defesa 1) ──────────
        // Verifica se o status ainda é 'em_producao' no momento do clique
        if (projeto.status !== 'em_producao') {
            mostrarToast('Ação inválida: este projeto não está em produção.', 'error');
            fecharModal();
            return;
        }

        // Confere a seleção na lista atual; o backend revalida a autorização.
        if (!dashboardProjects.some(item => item.id === projeto.id)) {
            console.warn('[SGTCA] O projeto não corresponde à lista de orientação carregada.');
            mostrarToast('Acesso negado: este projeto não pertence à sua lista de orientação.', 'error');
            fecharModal();
            return;
        }

        // Estado de loading
        btnModalConfirm.disabled = true;
        btnModalConfirm.classList.add('loading');

        try {
            // Obtém o token de acesso da sessão atual do Supabase
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token) {
                mostrarToast('Sua sessão expirou. Faça login novamente.', 'error');
                fecharModal();
                return;
            }

            const selectedVersionId = modalVersaoSelect.value;
            const res = await fetch(`${API_BASE}/api/professor/enviar-banca`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({
                    id_projeto: projeto.id,
                    id_versao: selectedVersionId,
                }),
            });

            const resData = await res.json().catch(() => ({}));
            if (generation !== dashboardGeneration || session.access_token !== dashboardToken) return;

            if (!res.ok) {
                if (res.status === 401) {
                    modalVersaoStatus.textContent = 'Sua sessão expirou. Faça login novamente.';
                    mostrarToast('Sua sessão expirou. Faça login novamente.', 'error');
                    fecharModal();
                    return;
                }
                if (resData.code === 'BOARD_NOT_READY') {
                    modalVersaoStatus.textContent = 'A coordenação ainda precisa preparar uma composição válida para esta banca. Nenhuma leitura ou avaliação foi liberada.';
                } else if (resData.code === 'BOARD_VERSION_INVALID') {
                    modalVersaoStatus.textContent = 'A versão mudou ou deixou de atender aos critérios. Feche e abra o diálogo para recarregar a versão mais recente aprovada.';
                }
                mostrarToast(resData.error || 'Erro ao enviar para a banca.', 'error');
                btnModalConfirm.disabled = true;
                btnModalConfirm.classList.remove('loading');
                return;
            }

            // ── Sucesso: atualiza a UI sem recarregar a página ─────
            fecharModal();
            mostrarToast(resData.message || `Trabalho de ${projeto.aluno_info?.nome || 'aluno'} enviado para a banca com sucesso!`, 'success');

            // Atualiza o card do aluno na UI
            atualizarCardAluno(projeto.id, 'enviado_banca');

        } catch (err) {
            if (generation !== dashboardGeneration) return;
            console.error('[SGTCA] Erro inesperado ao enviar para a banca:', err);
            mostrarToast('Erro de conexão. Verifique sua internet e tente novamente.', 'error');
            fecharModal();
        }
    });

    // ────────────────────────────────────────────────────────────────────
    // 9. ATUALIZAÇÃO REATIVA DO CARD (SEM RELOAD DA PÁGINA)
    // ────────────────────────────────────────────────────────────────────
    function atualizarCardAluno(projetoId, novoStatus) {
        const card = alunosGrid.querySelector(`[data-projeto-id="${projetoId}"]`);
        if (!card) return;

        // Atualiza pill de status
        const statusInfo = STATUS_MAP[novoStatus] || { label: novoStatus, classe: '' };
        const pill = card.querySelector('.status-pill');
        if (pill) {
            pill.textContent = statusInfo.label;
            pill.className = `status-pill ${statusInfo.classe}`;
        }

        // Substitui o botão "Enviar para a Banca" pelo estado "Enviado"
        const btnBanca = card.querySelector(`#btn-banca-${projetoId}`);
        if (btnBanca) {
            const novo = document.createElement('button');
            novo.id = `btn-banca-${projetoId}`;
            novo.className = 'btn-banca btn-banca--enviado';
            novo.disabled = true;
            novo.setAttribute('aria-disabled', 'true');
            novo.innerHTML = `
                <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd"/>
                </svg>
                Enviado à Banca
            `;
            btnBanca.replaceWith(novo);
        }

        // Animação sutil de confirmação no card
        card.style.transition = 'box-shadow 0.4s ease';
        card.style.boxShadow  = '0 0 0 2px rgba(52, 211, 153, 0.40), 0 24px 64px rgba(0,0,0,0.55)';
        setTimeout(() => { card.style.boxShadow = ''; }, 2000);
    }

    // ────────────────────────────────────────────────────────────────────
    // 10. CARREGAMENTO CONSOLIDADO DOS DADOS PELA API
    // ────────────────────────────────────────────────────────────────────
    function limparPainelProfessor() {
        dashboardGeneration++;
        dashboardToken = null;
        professorId = null;
        dashboardProjects = [];
        dashboardCursor = null;
        dashboardBusy = false;
        alunosGrid.replaceChildren();
        alunosCountNum.textContent = '0';
        userDisplayName.textContent = '';
        nomeProfHeader.textContent = '';
        toastContainer.replaceChildren();
        fecharModal();
        btnMaisProjetos.hidden = true;
        btnMaisProjetos.disabled = true;
        btnAtualizarProjetos.disabled = true;
        renderizarStatsVagas(null);
        mostrarEstado('loading-state');
    }
    async function carregarDadosProfessor(accessToken, append = false) {
        if (dashboardBusy) return null;
        dashboardBusy = true;
        const generation = append ? dashboardGeneration : ++dashboardGeneration;
        const cursor = append ? dashboardCursor : null;
        if (!append) {
            dashboardProjects = [];
            dashboardCursor = null;
            alunosGrid.replaceChildren();
            alunosCountNum.textContent = '0';
            fecharModal();
        }
        dashboardToken = accessToken;
        btnMaisProjetos.disabled = true;
        btnAtualizarProjetos.disabled = true;
        try {
        const query = new URLSearchParams({ limit: '20' });
        if (cursor) query.set('cursor', cursor);
        const response = await fetch(`${API_BASE}/api/professor/dashboard?${query}`, {
            headers: { Authorization: `Bearer ${accessToken}` },
        });
        const payload = await response.json().catch(() => ({}));
        const { data: { session: current } } = await supabase.auth.getSession();
        if (generation !== dashboardGeneration || current?.user?.id !== professorId || current?.access_token !== accessToken) return null;
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                await supabase.auth.signOut();
                window.location.href = '/';
                return null;
            }
            throw new Error(payload.error || 'Não foi possível carregar o painel.');
        }

        const { perfil, vaga, projetos, paginacao } = payload.data || {};
        if (!perfil || typeof perfil.nome !== 'string' || !Array.isArray(projetos) || !paginacao
            || paginacao.limite !== 20 || (paginacao.proximo_cursor !== null && !isBoardVersionId(paginacao.proximo_cursor))) throw new Error('Resposta inválida do painel.');
        const ids = new Set(dashboardProjects.map(project => project.id));
        let previous = cursor;
        for (const project of projetos) {
            if (!isBoardVersionId(project?.id) || ids.has(project.id) || (previous && project.id <= previous)) throw new Error('Resposta inválida do painel.');
            ids.add(project.id);
            previous = project.id;
        }
        if (paginacao.proximo_cursor !== null && (projetos.length !== 20 || paginacao.proximo_cursor !== previous)) throw new Error('Resposta inválida do painel.');
        dashboardProjects = append ? dashboardProjects.concat(projetos) : projetos;
        dashboardCursor = paginacao.proximo_cursor;
        renderizarStatsVagas(vaga);
        if (append) {
            projetos.forEach(project => alunosGrid.appendChild(criarCardAluno(project)));
            alunosCountNum.textContent = dashboardProjects.length;
        } else renderizarAlunos(dashboardProjects);
        btnMaisProjetos.hidden = dashboardCursor === null;
        userDisplayName.textContent = perfil.nome;
        nomeProfHeader.textContent = perfil.nome.split(' ')[0] || 'Orientador';
        mostrarEstado('painel-professor');
        return perfil;
        } catch(error) {
            if (generation === dashboardGeneration) {
                if (append) mostrarToast(error.message, 'error');
                else mostrarEstado('estado-erro-sessao');
            }
            return null;
        } finally {
            if (generation === dashboardGeneration) {
                dashboardBusy = false;
                btnMaisProjetos.disabled = false;
                btnAtualizarProjetos.disabled = false;
            }
        }
    }

    // ────────────────────────────────────────────────────────────────────
    // 11. FLUXO PRINCIPAL DE INICIALIZAÇÃO
    // ────────────────────────────────────────────────────────────────────
    async function inicializar() {
        // Carrega credenciais do mini-backend
        const ok = await inicializarSupabase();
        if (!ok) {
            mostrarEstado('estado-erro-sessao');
            return;
        }

        supabase.auth.onAuthStateChange((_event, session) => {
            if (session?.user?.id !== professorId || (dashboardToken !== null && session?.access_token !== dashboardToken)) {
                limparPainelProfessor();
                if (session?.user?.id && session.access_token) {
                    professorId = session.user.id;
                    void carregarDadosProfessor(session.access_token);
                } else window.location.href = '/';
            }
        });
        // Verifica sessão ativa
        const { data: { session } } = await supabase.auth.getSession();

        if (!session?.user) {
            // Sem sessão válida → redireciona ao login
            window.location.href = '/';
            return;
        }

        // Armazena o ID do professor a partir do JWT (auth.uid())
        // Esta é a única fonte confiável de identidade — nunca use parâmetros de URL
        professorId = session.user.id;

        await carregarDadosProfessor(session.access_token);
    }

    // ────────────────────────────────────────────────────────────────────
    // 12. LOGOUT
    // ────────────────────────────────────────────────────────────────────
    btnLogout.addEventListener('click', async () => {
        limparPainelProfessor();
        btnLogout.disabled = true;
        btnLogout.textContent = 'Saindo…';
        try {
            await supabase.auth.signOut();
        } finally {
            window.location.href = '/';
        }
    });
    btnMaisProjetos.addEventListener('click', () => {
        if (dashboardCursor && dashboardToken) void carregarDadosProfessor(dashboardToken, true);
    });
    btnAtualizarProjetos.addEventListener('click', () => {
        if (dashboardToken) void carregarDadosProfessor(dashboardToken);
    });
    window.addEventListener('pagehide', limparPainelProfessor);
    window.addEventListener('pageshow', async event => {
        if (event.persisted) {
            limparPainelProfessor();
            const { data: { session } } = await supabase.auth.getSession();
            if (session?.user?.id && session.access_token) {
                professorId = session.user.id;
                await carregarDadosProfessor(session.access_token);
            } else window.location.href = '/';
        }
    });

    // ────────────────────────────────────────────────────────────────────
    // Inicializa o painel
    // ────────────────────────────────────────────────────────────────────
    inicializar().catch((err) => {
        console.error('[SGTCA] Erro crítico na inicialização:', err);
        mostrarEstado('estado-erro-sessao');
    });
