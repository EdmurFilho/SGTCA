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
        const pdfViewer = window.SgtcaPdfPreview({ root: document.getElementById('pdf-viewer'), canvas: document.getElementById('student-pdf-canvas'), previous: document.getElementById('student-pdf-previous'), next: document.getElementById('student-pdf-next'), indicator: document.getElementById('student-pdf-indicator'), zoomOut: document.getElementById('student-pdf-zoom-out'), zoomIn: document.getElementById('student-pdf-zoom-in'), fit: document.getElementById('student-pdf-fit'), query: document.getElementById('student-pdf-query'), search: document.getElementById('student-pdf-search'), result: document.getElementById('student-pdf-result') });
        let sessionOwner = null, sessionEpoch = 0, comments = null, locateEpoch = 0;
        function invalidateSession() {
            comments?.clear(); sessionEpoch++;
            limparPrevia(); currentVersion = null;
            for (const id of ['version-title','version-meta','review-status','feedback-content']) document.getElementById(id).textContent = '';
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
            document.getElementById('version-title').textContent = `Versão ${version.numero_versao} — ${version.nome_original}`;
            document.getElementById('version-meta').textContent = new Date(version.criado_em).toLocaleString('pt-BR');
            const status = document.getElementById('review-status');
            status.textContent = review?.concluida ? 'Correção concluída' : 'Aguardando correção';
            status.classList.toggle('corrected', Boolean(review?.concluida));
            status.classList.toggle('chip--ok', Boolean(review?.concluida)); status.classList.toggle('chip--warn', !review?.concluida);
            if (review?.parecer) {
                const feedback = document.getElementById('feedback-content');
                feedback.replaceChildren();
                feedback.className = 'feedback-history';
                reviews.slice().reverse().forEach((item) => {
                    const entry = document.createElement('section');
                    entry.className = 'feedback-entry stack stack--sm';
                    const title = document.createElement('h3');
                    const publishedAt = item.publicada_em ? new Date(item.publicada_em).toLocaleString('pt-BR') : '';
                    title.textContent = `Revisão ${item.numero_revisao}${publishedAt ? ` · ${publishedAt}` : ''}`;
                    const text = document.createElement('div');
                    text.className = 'feedback-text';
                    text.textContent = item.parecer;
                    entry.append(title, text);
                    if (item.justificativa_correcao) {
                        const reason = document.createElement('p');
                        reason.className = 'feedback-reason';
                        reason.textContent = `Motivo da correção: ${item.justificativa_correcao}`;
                        entry.appendChild(reason);
                    }
                    feedback.appendChild(entry);
                });
            }

            const resolvedProject = projectId || version.id_projeto;
            if (UUID.test(resolvedProject || '')) {
                comments = window.SgtcaReviewComments?.({ root: document.getElementById('review-comments'), projectId: resolvedProject, versionId,
                    isSessionValid: async () => { const { data: { session } } = await supabase.auth.getSession(); return !!session?.access_token && !!sessionOwner && session.user?.id === sessionOwner && epoch === sessionEpoch; },
                    request: async (url, options = {}) => { const requestEpoch = sessionEpoch, requestOwner = sessionOwner; const token = await sessionToken(requestEpoch, requestOwner); if (requestEpoch !== sessionEpoch || requestOwner !== sessionOwner) { invalidateSession(); throw new Error('A sessão mudou. Recarregue a página para continuar.'); } const response = await fetch(url, { ...options, cache: 'no-store', headers: { ...options.headers, Authorization: 'Bearer ' + token } }); if (response.status === 401 || response.status === 403) invalidateSession(); return response; },
                    onSelectRegion: async () => { document.getElementById('pdf-viewer').scrollIntoView({ block: 'start' }); return pdfViewer.selectRegion(); }, onLocate: async anchor => { if (!anchor) return pdfViewer.getCurrentPage(); const navigation = ++locateEpoch, stamp = sessionEpoch; const ok = await pdfViewer.goToPage(anchor.pagina); if (navigation !== locateEpoch || stamp !== sessionEpoch) return false; if (ok) { pdfViewer.showRegion(anchor.regiao); document.getElementById('student-pdf-result').textContent = 'Comentário localizado na página ' + anchor.pagina + (anchor.regiao ? ' · Região destacada no documento' : ''); } return ok; }
                });
                await comments?.load();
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
                const previewButton = document.createElement('button'); previewButton.type = 'button'; previewButton.className = 'download btn btn--primary'; previewButton.textContent = 'Visualizar PDF'; viewerMessage.textContent = 'Carregue a prévia para localizar comentários. '; viewerMessage.appendChild(previewButton);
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

        window.addEventListener('pagehide', invalidateSession);
        window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
        document.getElementById('download-button').addEventListener('click', () => downloadOriginal().catch((error) => {
            document.getElementById('page-error').textContent = error.message;
        }));
        start().catch((error) => { document.getElementById('page-error').textContent = error.message; });

