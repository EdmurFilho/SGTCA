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

    // ────────────────────────────────────────────────────────────────────
    // 1. CLIENTE DE AUTENTICAÇÃO
    //    O cliente Supabase é o da moldura (window.metis.cliente).
    // ────────────────────────────────────────────────────────────────────
    const API_BASE = window.location.protocol === 'file:'
        ? 'http://localhost:3001'
        : window.location.origin;

    let supabase;
    let modalAnterior = null;     // botão que abriu o diálogo: recebe o foco de volta ao fechar
    let professorId = null;      // auth.uid() do professor logado — SOMENTE lido do JWT
    let projetoParaEnviar = null; // Guarda temporariamente o projeto pendente de confirmação
    let modalBancaGeneration = 0;
    let dashboardGeneration = 0;
    let dashboardToken = null;
    let dashboardProjects = [];
    let dashboardCursor = null;
    let dashboardBusy = false;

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
            return 'ok';
        } catch (err) {
            console.error('[METIS] Falha ao iniciar o painel do orientador:', err);
            return 'falha';
        }
    }

    // ────────────────────────────────────────────────────────────────────
    // 2. REFERÊNCIAS AO DOM
    // ────────────────────────────────────────────────────────────────────
    const loadingState       = document.getElementById('loading-state');
    const painelProfessor    = document.getElementById('painel-professor');
    const estadoErroSessao   = document.getElementById('estado-erro-sessao');
    const nomeProfHeader     = document.getElementById('nome-professor-header');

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
        inscrito:            { label: 'Inscrito',           classe: 'status-inscrito chip--advance' },
        em_producao:         { label: 'Em Produção',        classe: 'status-em_producao chip--action' },
        enviado_banca:       { label: 'Enviado à Banca',    classe: 'status-enviado_banca chip--advance' },
        aprovado:            { label: 'Aprovado',           classe: 'status-aprovado chip--ok' },
        ajustes_requeridos:  { label: 'Ajustes Requeridos', classe: 'status-ajustes_requeridos chip--warn' },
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
        const iconMap = { success: 'circle-check', error: 'triangle-alert', warn: 'triangle-alert' };
        const toast = document.createElement('div');
        toast.className = `toast toast--${tipo}`; // .toast é do metis.css
        toast.setAttribute('role', 'status');
        toast.innerHTML = `
            <svg class="i" aria-hidden="true"><use href="/assets/metis-icons.svg#${iconMap[tipo] || iconMap.success}"/></svg>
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
        card.className = 'aluno-card card card__body';
        card.setAttribute('role', 'listitem');
        card.setAttribute('data-projeto-id', projeto.id);

        card.innerHTML = `
            <div class="aluno-card-header">
                <div class="aluno-avatar avatar" aria-hidden="true">${iniciaisSeguras}</div>
                <div class="aluno-info">
                    <div class="aluno-nome" title="${nomeAlunoSeguro}">${nomeAlunoSeguro}</div>
                </div>
                <span class="status-pill chip ${statusInfo.classe || 'chip--plain'}" aria-label="Status: ${statusLabelSeguro}">${statusLabelSeguro}</span>
            </div>

            <div>
                <div class="aluno-tema-label label">Tema do projeto</div>
                <div class="aluno-tema-value" title="${temaSeguro}">${temaSeguro}</div>
            </div>

            <div class="aluno-card-actions">
                <button
                    type="button"
                    class="btn btn--sm btn-files-sm"
                    id="btn-files-${projetoIdSeguro}"
                    aria-label="Ver arquivos de ${nomeAlunoSeguro}"
                >
                    <svg class="i i--sm" aria-hidden="true"><use href="/assets/metis-icons.svg#file-text"/></svg>
                    Ver arquivos
                </button>

                <a class="btn btn--sm btn-files-sm" href="/messages?project=${encodeURIComponent(projeto.id)}" aria-label="Abrir mensagens de ${nomeAlunoSeguro}">
                    Mensagens
                </a>

                ${jaEnviado
                    ? `<button
                            class="btn btn--sm btn-banca btn-banca--enviado"
                            id="btn-banca-${projetoIdSeguro}"
                            disabled
                            aria-label="Trabalho de ${nomeAlunoSeguro} já enviado à banca"
                            aria-disabled="true"
                        >
                            <svg class="i i--sm" aria-hidden="true"><use href="/assets/metis-icons.svg#circle-check"/></svg>
                            Enviado à Banca
                        </button>`
                    : `<button
                            class="btn btn--sm btn-banca"
                            id="btn-banca-${projetoIdSeguro}"
                            ${!podeEnviar ? 'disabled' : ''}
                            aria-label="${podeEnviar ? `Enviar trabalho de ${nomeAlunoSeguro} para a banca` : `Envio indisponível para status ${statusLabelSeguro}`}"
                            ${!podeEnviar ? 'title="Disponível apenas para projetos com status Em Produção"' : ''}
                            data-projeto-id="${projetoIdSeguro}"
                            data-aluno-nome="${nomeAlunoSeguro}"
                        >
                            <span class="btn-spinner" aria-hidden="true"></span>
                            <svg class="i i--sm btn-label-sm" aria-hidden="true"><use href="/assets/metis-icons.svg#send"/></svg>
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
                container.textContent = 'Nenhum arquivo enviado.'; // texto simples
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
                    download.className = 'professor-version-download btn btn--sm';
                    download.textContent = 'Baixar PDF';
                    const downloadable = inspected && version.documentos?.original?.disponivel !== false;
                    download.disabled = !downloadable;
                    if (!inspected) download.title = 'Download bloqueado até a inspeção do arquivo.';
                    else if (!downloadable) download.title = 'Download indisponível para esta versão.';
                    download.addEventListener('click', () => baixarVersaoProfessor(projectId, version, download));
                    const reviewButton = document.createElement('button');
                    reviewButton.type = 'button';
                    reviewButton.className = 'professor-version-review btn btn--sm';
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
        modalAnterior = document.activeElement;
        modalBanca.classList.add('open');
        modalBanca.querySelector?.('.dialog')?.focus?.();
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
        const estavaAberto = modalBanca.classList.contains('open');
        modalBanca.classList.remove('open');
        if (estavaAberto) { modalAnterior?.focus?.(); modalAnterior = null; }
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
        // Tab preso no diálogo enquanto aberto.
        if (e.key === 'Tab' && modalBanca.classList.contains('open') && modalBanca.querySelectorAll) {
            const itens = [...modalBanca.querySelectorAll('button, select, a[href]')].filter(item => !item.disabled && !item.hidden);
            if (!itens.length) return;
            const primeiro = itens[0], ultimo = itens[itens.length - 1];
            if (e.shiftKey && (document.activeElement === primeiro || document.activeElement === modalBanca.querySelector('.dialog'))) { e.preventDefault(); ultimo.focus(); }
            else if (!e.shiftKey && document.activeElement === ultimo) { e.preventDefault(); primeiro.focus(); }
        }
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
            console.warn('[METIS] O projeto não corresponde à lista de orientação carregada.');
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
            console.error('[METIS] Erro inesperado ao enviar para a banca:', err);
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
            pill.className = `status-pill chip ${statusInfo.classe || 'chip--plain'}`;
        }

        // Substitui o botão "Enviar para a Banca" pelo estado "Enviado"
        const btnBanca = card.querySelector(`#btn-banca-${projetoId}`);
        if (btnBanca) {
            const novo = document.createElement('button');
            novo.id = `btn-banca-${projetoId}`;
            novo.className = 'btn btn--sm btn-banca btn-banca--enviado';
            novo.disabled = true;
            novo.setAttribute('aria-disabled', 'true');
            novo.innerHTML = `
                <svg class="i i--sm" aria-hidden="true"><use href="/assets/metis-icons.svg#circle-check"/></svg>
                Enviado à Banca
            `;
            btnBanca.replaceWith(novo);
        }

        // Animação sutil de confirmação no card
        card.style.transition = 'box-shadow 0.4s ease';
        card.style.boxShadow  = '0 0 0 2px var(--ok)';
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
        const inicio = await inicializarSupabase();
        if (inicio === 'sem-acesso') { loadingState.style.display = 'none'; return; }
        if (inicio !== 'ok') {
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

        const perfil = await carregarDadosProfessor(session.access_token);
        if (perfil) await mostrarProjetoDaBusca();
    }

    // F4-A: a busca da paleta abre /teacher?projeto=<id> (só o id no endereço). O cartão do orientando ganha o foco; se
    // ele ainda não está na tela, carrega as próximas páginas da mesma lista (até 10). Quem decide o que aparece continua
    // sendo o servidor: um id que não é da lista dele simplesmente não é achado.
    async function mostrarProjetoDaBusca() {
        let alvo = null;
        try { alvo = new URLSearchParams(window.location.search || '').get('projeto'); } catch { alvo = null; }
        if (!isBoardVersionId(alvo)) return;
        alvo = alvo.toLowerCase();
        const achar = () => [...(alunosGrid.children || [])].find(card => card.getAttribute?.('data-projeto-id') === alvo) || null;
        for (let pagina = 0; !achar() && dashboardCursor && dashboardToken && pagina < 10; pagina++) {
            if (!await carregarDadosProfessor(dashboardToken, true)) break;
        }
        const card = achar();
        if (!card) { mostrarToast('Este orientando não está mais na sua lista.', 'error'); return; }
        card.setAttribute('tabindex', '-1');
        card.scrollIntoView?.({ block: 'center' });
        card.focus?.();
    }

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
        console.error('[METIS] Erro crítico na inicialização:', err);
        mostrarEstado('estado-erro-sessao');
    });
