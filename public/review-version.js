        const API_BASE = window.location.origin;
        const versionId = new URLSearchParams(window.location.search).get('version');
        const projectId = new URLSearchParams(window.location.search).get('project');
        function contextualPath(path) {
            const url = new URL(path, API_BASE);
            if (projectId && url.pathname.startsWith('/api/aluno/')) url.searchParams.set('project', projectId);
            return url.href;
        }
        const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        let supabase;
        // UI-DOCS: correções na margem, alinhadas ao trecho (só no computador; no celular ficam as abas).
        const margemEl = document.getElementById('margem'), mesaEl = document.getElementById('pdf-viewer')?.querySelector?.('.leitor__mesa');
        const margem = window.SgtcaMargem && margemEl && mesaEl ? window.SgtcaMargem.criar({ ws: margemEl.closest?.('.ws'), margem: margemEl, mesa: mesaEl, win: window, vazio: 'Nenhuma correção nesta página.', onFoco: key => { comments?.selecionar?.(key); void pdfViewer.selectMark?.(key, { scroll: false }); } }) : null;
        const pdfViewer = window.SgtcaPdfPreview({ root: document.getElementById('pdf-viewer'), canvas: document.getElementById('student-pdf-canvas'), previous: document.getElementById('student-pdf-previous'), next: document.getElementById('student-pdf-next'), indicator: document.getElementById('student-pdf-indicator'), zoomOut: document.getElementById('student-pdf-zoom-out'), zoomIn: document.getElementById('student-pdf-zoom-in'), fit: document.getElementById('student-pdf-fit'), query: document.getElementById('student-pdf-query'), search: document.getElementById('student-pdf-search'), result: document.getElementById('student-pdf-result'),
            // UI-GRIFOS: tocar ou clicar no grifo abre a correção correspondente (no celular, na aba Correções).
            onMarkActivate: key => { if (!margem?.contem(key)) mostrarAba('correcoes'); comments?.selecionar?.(key); },
            onLayout: info => margem?.setGrifos(info) });
        let sessionOwner = null, sessionEpoch = 0, comments = null, locateEpoch = 0, vigiaParecer = null;
        function invalidateSession() {
            vigiaParecer?.stop(); vigiaParecer = null;
            comments?.clear(); sessionEpoch++;
            limparPrevia(); currentVersion = null;
            for (const id of ['version-title','version-meta','review-status','feedback-content','parecer-data']) document.getElementById(id).textContent = '';
            document.getElementById('feedback-content').replaceChildren();
            document.getElementById('download-button').disabled = true;
            document.getElementById('pdf-viewer').hidden = true;
            const message = document.getElementById('viewer-message');
            message.hidden = false; message.textContent = 'A sessão mudou. Recarregue a página para abrir a revisão.';
        }
        const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;

        function limparPrevia() {
            comments?.setPdfAvailable?.(false); pdfViewer.clear();
        }

        async function buscarDocumento(path, expectedType) {
            const epoch = sessionEpoch;
            const { data: { session } } = await supabase.auth.getSession();
            if (epoch !== sessionEpoch || !sessionOwner || session?.user?.id !== sessionOwner) { invalidateSession(); throw new Error('A sessão mudou. Recarregue a página para continuar.'); }
            if (!session?.access_token || !session.user?.id) throw new Error('Sessão expirada.');
            const response = await fetch(contextualPath(path), {
                headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store',
            });
            if (!response.ok) {
                if (response.status === 401) throw new Error('Sessão expirada. Faça login novamente.');
                if (response.status === 403) throw new Error('Você não tem acesso a este arquivo.');
                if (response.status === 409) throw new Error('Arquivo ainda indisponível para visualização.');
                throw new Error('Arquivo indisponível. Tente novamente.');
            }
            const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
            const length = Number(response.headers.get('content-length'));
            if (type !== expectedType || (Number.isFinite(length) && length > MAX_DOCUMENT_BYTES)) {
                await response.body?.cancel();
                throw new Error('O servidor retornou um arquivo inválido.');
            }
            if (!response.body?.getReader) throw new Error('Este navegador não suporta leitura segura do documento.');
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
            const blob = new Blob(chunks, { type });
            const { data: { session: current } } = await supabase.auth.getSession();
            if (epoch !== sessionEpoch || !current?.access_token || current?.user?.id !== session.user.id) {
                invalidateSession();
                throw new Error('A sessão mudou durante a leitura. Tente novamente.');
            }
            return blob;
        }

        async function sessionToken(expectedEpoch = sessionEpoch, expectedOwner = sessionOwner) {
            const { data: { session } } = await supabase.auth.getSession();
            if (expectedEpoch !== sessionEpoch || !expectedOwner || expectedOwner !== sessionOwner || session?.user?.id !== expectedOwner) {
                invalidateSession();
                throw new Error('A sessão mudou. Recarregue a página para continuar.');
            }
            if (!session?.access_token) {
                window.location.href = '/';
                throw new Error('Sessão expirada.');
            }
            return session.access_token;
        }

        async function downloadOriginal() {
            const type = currentVersion?.tipo_original;
            if (!['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(type)) {
                throw new Error('Tipo de arquivo indisponível.');
            }
            const blob = await buscarDocumento(`/api/aluno/projeto/versoes/${versionId}/arquivo`, type);
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = currentVersion.nome_original || 'versao';
            document.body.appendChild(link);
            try { link.click(); } finally {
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60000);
            }
        }

        let currentVersion = null;

        async function start() {
            const epoch = sessionEpoch;
            if (!UUID.test(versionId || '')) throw new Error('A versão informada é inválida.');
            if (projectId !== null && !UUID.test(projectId)) throw new Error('O projeto informado é inválido.');
            if (projectId) for (const link of document.querySelectorAll('a[href]')) {
                const url = new URL(link.href, API_BASE);
                if (url.pathname === '/project') { url.searchParams.set('project', projectId); link.href = url.href; }
            }
            // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). Quem decide o acesso é o servidor.
            if (!window.metis) throw new Error('Não foi possível iniciar a revisão. Atualize para tentar de novo.');
            let moldura = null;
            try { moldura = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
            if (moldura?.semAcesso) return;
            supabase = window.metis.cliente;
            if (!supabase) throw new Error('Não foi possível iniciar a revisão. Atualize para tentar de novo.');
            supabase.auth.onAuthStateChange((event,session) => {
                if (event === 'SIGNED_OUT' || (sessionOwner && session?.user?.id && session.user.id !== sessionOwner)) invalidateSession();
            });
            const { data: { session: initialSession } } = await supabase.auth.getSession();
            sessionOwner = initialSession?.user?.id;
            const token = await sessionToken();
            const response = await fetch(contextualPath(`/api/aluno/projeto/versoes/${versionId}/revisao`), {
                headers: { Authorization: `Bearer ${token}` },
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error || 'Não foi possível abrir esta versão.');
            const { data: { session: currentSession } } = await supabase.auth.getSession();
            if (epoch !== sessionEpoch || !initialSession?.user?.id || !currentSession?.access_token || currentSession?.user?.id !== initialSession.user.id) { invalidateSession(); throw new Error('A sessão mudou. Recarregue a página para abrir a revisão.'); }

            const version = payload.data?.versao;
            currentVersion = version;
            const reviews = Array.isArray(version?.revisoes) ? version.revisoes : [];
            const review = reviews.at(-1) || null;
            const quando = value => { const d = new Date(value); return Number.isFinite(d.getTime()) ? d.toLocaleString('pt-BR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace('.', '') : ''; };
            document.getElementById('version-title').textContent = `Versão ${version.numero_versao} — ${version.nome_original}`;
            // F4-B: a partir da versão 2, atalho para comparar com a anterior (o servidor decide o acesso).
            const compareLink = document.getElementById('compare-link');
            if (compareLink) {
                const target = new URL('/compare', API_BASE);
                target.searchParams.set('b', versionId);
                if (projectId) target.searchParams.set('project', projectId);
                compareLink.href = `${target.pathname}${target.search}`;
                compareLink.hidden = !(Number(version.numero_versao) > 1);
            }
            document.getElementById('version-meta').textContent = `Enviada em ${quando(version.criado_em)}` + (review?.concluida && review.publicada_em ? ` · parecer publicado em ${quando(review.publicada_em)}` : '');
            const status = document.getElementById('review-status');
            status.textContent = review?.concluida ? 'Parecer publicado' : 'Aguardando o parecer';
            status.classList.toggle('corrected', Boolean(review?.concluida));
            status.classList.toggle('chip--plain', false);
            status.classList.toggle('chip--ok', Boolean(review?.concluida)); status.classList.toggle('chip--warn', !review?.concluida);
            if (review?.parecer) {
                const feedback = document.getElementById('feedback-content');
                feedback.replaceChildren();
                document.getElementById('parecer-data').textContent = review.publicada_em ? quando(review.publicada_em) : '';
                // Parecer atual primeiro; correções anteriores do mesmo parecer ficam abaixo, com o motivo.
                reviews.slice().reverse().forEach((item, index) => {
                    const entry = document.createElement('section');
                    entry.className = 'parecer__hist';
                    if (reviews.length > 1) {
                        const title = document.createElement('h3');
                        const publishedAt = item.publicada_em ? quando(item.publicada_em) : '';
                        title.textContent = `${index === 0 ? 'Parecer atual' : 'Parecer anterior'} · revisão ${item.numero_revisao}${publishedAt ? ` · ${publishedAt}` : ''}`;
                        entry.appendChild(title);
                    }
                    const text = document.createElement('p');
                    text.className = 'parecer__texto';
                    text.textContent = item.parecer;
                    entry.appendChild(text);
                    if (item.justificativa_correcao) {
                        const reason = document.createElement('p');
                        reason.className = 'parecer__motivo';
                        reason.textContent = `Motivo da correção: ${item.justificativa_correcao}`;
                        entry.appendChild(reason);
                    }
                    feedback.appendChild(entry);
                });
            }

            const resolvedProject = projectId || version.id_projeto;
            if (UUID.test(resolvedProject || '')) {
                comments = window.SgtcaStudentCorrections?.({ root: document.getElementById('review-comments'), projectId: resolvedProject, versionId,
                    isSessionValid: async () => { const { data: { session } } = await supabase.auth.getSession(); return !!session?.access_token && !!sessionOwner && session.user?.id === sessionOwner && epoch === sessionEpoch; },
                    request: async (url, options = {}) => { const requestEpoch = sessionEpoch, requestOwner = sessionOwner; const token = await sessionToken(requestEpoch, requestOwner); if (requestEpoch !== sessionEpoch || requestOwner !== sessionOwner) { invalidateSession(); throw new Error('A sessão mudou. Recarregue a página para continuar.'); } const response = await fetch(url, { ...options, cache: 'no-store', headers: { ...options.headers, Authorization: 'Bearer ' + token } }); if (response.status === 401 || response.status === 403) invalidateSession(); return response; },
                    onMarks: marks => pdfViewer.setMarks?.(marks),
                    margem, onSelect: key => { void pdfViewer.selectMark?.(key, { scroll: false }); },
                    // UI-GRIFOS: com grifo, abre a página, destaca o trecho e rola até ele; sem grifo, "Ver na página N" como antes.
                    onLocate: async (anchor, key) => { if (!anchor) return pdfViewer.getCurrentPage(); if (document.getElementById('pdf-viewer').hidden) return false; mostrarAba('documento'); const navigation = ++locateEpoch, stamp = sessionEpoch; document.getElementById('student-pdf-result').textContent = 'Localizando a correção na página ' + anchor.pagina + '…'; /* UI-DOCS: a linha de aviso já ocupa o lugar antes de centralizar */ let modo = key && pdfViewer.selectMark ? await pdfViewer.selectMark(key) : false; const ok = modo === false ? await pdfViewer.goToPage(anchor.pagina) : true; if (modo === false) modo = null; if (navigation !== locateEpoch || stamp !== sessionEpoch) return false; if (ok) { if (!modo) pdfViewer.showRegion(anchor.regiao); document.getElementById('student-pdf-result').textContent = modo === 'texto' ? 'Trecho da correção destacado na página ' + anchor.pagina : modo === 'regiao' ? 'Região da correção destacada na página ' + anchor.pagina : 'Comentário localizado na página ' + anchor.pagina + (anchor.regiao ? ' · Região destacada no documento' : ''); } return ok; }
                });
                await comments?.load();
                // 1.11: a primeira abertura do parecer publicado fica registrada para o orientador e a coordenação.
                // F1-R2: só quando o parecer fica de fato visível (no celular, ao abrir a aba Correções; no computador,
                // com o parecer aberto e na tela), e o aviso aparece antes, junto do parecer.
                if (review?.concluida && epoch === sessionEpoch && comments?.seen) {
                    const aviso = document.getElementById('seen-notice'); if (aviso) aviso.hidden = false;
                    const parecer = document.getElementById('parecer');
                    vigiaParecer?.stop();
                    vigiaParecer = window.SgtcaQuandoVisivel?.({ target: document.getElementById('feedback-content'),
                        pronto: () => parecer?.open !== false,
                        triggers: [[document.getElementById('aba-correcoes'), 'click'], [document.getElementById('aba-documento'), 'keydown'], [parecer, 'toggle']],
                        onVisible: () => { if (epoch === sessionEpoch) comments?.seen?.(); } }) || null;
                }
            }
            const viewerMessage = document.getElementById('viewer-message');
            const viewer = document.getElementById('pdf-viewer');
            const inspected = version.inspecao_estado === 'aprovado' && version.estado === 'pronto';
            const downloadButton = document.getElementById('download-button');
            downloadButton.disabled = !inspected;
            if (!inspected) downloadButton.title = 'Download bloqueado até a inspeção do arquivo.';
            const previewPath = `/api/aluno/projeto/versoes/${versionId}/previa`;
            // O servidor decide (sem autorização no navegador): documentos.previa quando existir (PDF original ou PDF derivado do DOCX);
            // respostas antigas sem `documentos` seguem visualizacao.caminho.
            const documentos = payload.data.versao?.documentos;
            const previewAllowed = documentos ? documentos.previa?.tipo === 'application/pdf' : payload.data.visualizacao?.caminho === previewPath;
            if (documentos && documentos.original?.disponivel === false) { downloadButton.disabled = true; downloadButton.title = 'Download indisponível para esta versão.'; }
            if (inspected && previewAllowed && payload.data.visualizacao?.caminho === previewPath) {
                const previewButton = document.createElement('button'); previewButton.type = 'button'; previewButton.className = 'download btn btn--primary'; previewButton.textContent = 'Visualizar PDF'; viewerMessage.textContent = 'Abra o documento para ler ao lado das correções. '; viewerMessage.appendChild(previewButton);
                previewButton.addEventListener('click', async () => { previewButton.disabled = true;
                try {
                    const blob = await buscarDocumento(previewPath, 'application/pdf');
                    limparPrevia();
                    const bytes = new Uint8Array(await blob.arrayBuffer());
                    const { data: { session: beforeRender } } = await supabase.auth.getSession();
                    if (epoch !== sessionEpoch || !beforeRender?.access_token || beforeRender.user?.id !== sessionOwner) { invalidateSession(); throw new Error('A sessão mudou. Recarregue a página para abrir a revisão.'); }
                    await pdfViewer.open(bytes); comments?.setPdfAvailable?.(true);
                    const { data: { session: afterRender } } = await supabase.auth.getSession();
                    if (epoch !== sessionEpoch || !afterRender?.access_token || afterRender.user?.id !== sessionOwner) { invalidateSession(); throw new Error('A sessão mudou. Recarregue a página para abrir a revisão.'); }
                    viewerMessage.hidden = true;
                } catch (error) {
                    limparPrevia();
                    viewer.hidden = true;
                    viewerMessage.hidden = false;
                    viewerMessage.textContent = error.message;
                }
                });
            } else {
                viewerMessage.textContent = version.inspecao_estado === 'rejeitado'
                    ? 'Arquivo rejeitado na inspeção. Prévia e download indisponíveis.'
                    : inspected ? (version.tipo_original === 'application/pdf' ? 'Prévia indisponível para este formato.' : 'A prévia em PDF deste documento ainda não está disponível. Baixe o arquivo original, se liberado.') : 'Arquivo em quarentena. Prévia e download aguardam inspeção.';
            }
        }

        // Celular: abas Documento / Correções (no computador as duas colunas aparecem juntas e as abas ficam ocultas).
        const abas = { documento: ['aba-documento', 'painel-documento'], correcoes: ['aba-correcoes', 'painel-correcoes'] };
        function mostrarAba(nome) {
            for (const [chave, [aba, painel]] of Object.entries(abas)) {
                const ativa = chave === nome, tab = document.getElementById(aba), panel = document.getElementById(painel);
                tab.setAttribute('aria-selected', String(ativa)); tab.tabIndex = ativa ? 0 : -1;
                if (ativa) panel.removeAttribute('data-aba-oculta'); else panel.setAttribute('data-aba-oculta', '');
            }
        }
        for (const [chave, [aba]] of Object.entries(abas)) {
            const tab = document.getElementById(aba);
            tab.addEventListener('click', () => mostrarAba(chave));
            tab.addEventListener('keydown', event => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                const outra = chave === 'documento' ? 'correcoes' : 'documento';
                mostrarAba(outra); document.getElementById(abas[outra][0]).focus?.();
            });
        }
        mostrarAba('documento');

        window.addEventListener('pagehide', invalidateSession);
        window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
        document.getElementById('download-button').addEventListener('click', () => downloadOriginal().catch((error) => {
            document.getElementById('page-error').textContent = error.message;
        }));
        start().catch((error) => { document.getElementById('page-error').textContent = error.message; });

