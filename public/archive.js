'use strict';

(async function () {
    const $ = id => document.getElementById(id);
    const browser = $('archive-browser');
    const detail = $('archive-detail');
    const results = $('archive-results');
    const status = $('archive-status');
    const error = $('archive-error');
    const form = $('archive-search');
    const pagination = $('archive-pagination');
    let client;
    let owner;
    let page = 1;
    let totalPages = 1;
    let sequence = 0;

    function node(tag, value, className) {
        const element = document.createElement(tag);
        if (value !== undefined && value !== null) element.textContent = String(value);
        if (className) element.className = className;
        return element;
    }
    function report(message) { error.textContent = message; error.hidden = !message; if (message) error.focus(); }
    const fileBox = $('archive-file');
    const fileStatus = $('archive-file-status');
    const viewer = window.SgtcaPdfPreview ? window.SgtcaPdfPreview({ root: $('archive-pdf-viewer'), canvas: $('archive-pdf-canvas'),
        previous: $('archive-pdf-previous'), next: $('archive-pdf-next'), indicator: $('archive-pdf-indicator'), zoomOut: $('archive-pdf-zoom-out'),
        zoomIn: $('archive-pdf-zoom-in'), fit: $('archive-pdf-fit'), query: $('archive-pdf-query'), search: $('archive-pdf-search'),
        result: $('archive-pdf-result') }) : null;
    let fileItem = null;
    function clearFile() {
        fileItem = null; viewer?.clear(); fileBox.hidden = true; fileStatus.textContent = '';
        $('archive-file-download').hidden = true; $('archive-file-open').disabled = false; $('archive-file-download').disabled = false;
    }
    function resetPrivate(message) {
        clearFile();
        sequence++;
        results.replaceChildren();
        $('archive-detail-content').replaceChildren();
        detail.hidden = true;
        browser.hidden = false;
        pagination.hidden = true;
        status.textContent = '';
        report(message);
    }
    async function request(path) {
        const sessionResult = await client.auth.getSession();
        const session = sessionResult.data?.session;
        if (sessionResult.error || !session?.access_token || !session?.user?.id || (owner && owner !== session.user.id)) {
            resetPrivate('Sua sessão mudou ou expirou. Entre novamente para consultar o acervo.');
            throw new Error('Sessão indisponível');
        }
        owner = session.user.id;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
            const response = await fetch(path, { headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store', signal: controller.signal });
            if (response.status === 401 || response.status === 403) {
                resetPrivate('Sua conta não pode consultar o acervo. Entre novamente ou procure a coordenação.');
                throw new Error('Acesso indisponível');
            }
            if (!response.ok) throw new Error('Não foi possível consultar o acervo. Tente novamente.');
            const payload = await response.json();
            const current = await client.auth.getSession();
            if (current.error || current.data?.session?.user?.id !== owner) {
                resetPrivate('Sua sessão mudou. Entre novamente para consultar o acervo.');
                throw new Error('Sessão alterada');
            }
            return payload.data;
        } finally { clearTimeout(timeout); }
    }
    function summary(item) {
        const bits = [item.area, Array.isArray(item.authors) ? item.authors.join(', ') : item.authors].filter(Boolean);
        return bits.join(' · ');
    }
    function showResults(data) {
        results.replaceChildren();
        const items = Array.isArray(data?.items) ? data.items : [];
        page = Number.isInteger(data?.page) ? data.page : page;
        totalPages = Number.isInteger(data?.totalPages) ? data.totalPages : 1;
        for (const item of items) {
            // Trabalho como cartão-linha (.work): lombada com o ano | título, autoria e resumo | ação.
            const card = node('article', undefined, 'card work result');
            const spine = node('div', undefined, 'work__spine'); spine.append(node('i'));
            if (item.year) spine.append(node('span', item.year));
            const main = node('div', undefined, 'work__main');
            main.append(node('h3', item.title || 'Trabalho sem título', 'work__title'), node('p', summary(item), 'work__meta meta'));
            if (item.theme) main.append(node('p', `Tema: ${item.theme}`));
            if (item.abstract) main.append(node('p', item.abstract, 'work__abs abstract'));
            const actions = node('div', undefined, 'work__acts');
            const button = node('button', 'Ver detalhes', 'btn btn--sm');
            button.type = 'button';
            button.addEventListener('click', () => openDetail(item.id));
            actions.append(button);
            card.append(spine, main, actions);
            results.append(card);
        }
        if (!items.length) {
            const mark = node('div', undefined, 'empty__mark'); mark.append(node('i'), node('i'), node('i'));
            const empty = node('div', undefined, 'empty card');
            empty.append(mark, node('h3', 'Nenhum trabalho encontrado'), node('p', 'Nenhum trabalho publicado corresponde à pesquisa. Tente outros termos ou filtros.'));
            results.append(empty);
        }
        status.textContent = `${Number(data?.total) || 0} ${Number(data?.total) === 1 ? 'trabalho encontrado' : 'trabalhos encontrados'}.`;
        pagination.hidden = totalPages <= 1;
        $('archive-page').textContent = `Página ${page} de ${totalPages}`;
        $('archive-prev').disabled = page <= 1;
        $('archive-next').disabled = page >= totalPages;
    }
    async function search(targetPage) {
        const currentSequence = ++sequence;
        report('');
        status.textContent = 'Pesquisando trabalhos…';
        form.querySelector('button[type="submit"]').disabled = true;
        try {
            const params = new URLSearchParams({ page: String(targetPage) });
            const q = $('archive-query').value.trim();
            const year = $('archive-year').value.trim();
            const area = $('archive-area').value.trim();
            if (q) params.set('q', q);
            if (year) params.set('year', year);
            if (area) params.set('area', area);
            const data = await request(`/api/archive?${params}`);
            if (currentSequence !== sequence) return;
            showResults(data);
        } catch (failure) {
            if (currentSequence !== sequence) return;
            status.textContent = '';
            report(failure.name === 'AbortError' ? 'A pesquisa demorou mais que o esperado. Tente novamente.' : failure.message);
        } finally { if (currentSequence === sequence) form.querySelector('button[type="submit"]').disabled = false; }
    }
    function detailRow(label, value) {
        if (!value || (Array.isArray(value) && !value.length)) return null;
        const row = node('p', undefined, 'detail-row');
        row.append(node('strong', label), node('span', Array.isArray(value) ? value.join(', ') : value));
        return row;
    }
    // J04/A3: bytes só via fetch autenticado; a prévia é desenhada em canvas (sem link direto para o PDF).
    async function fetchFile(id, use) {
        const sessionResult = await client.auth.getSession();
        const session = sessionResult.data?.session;
        if (sessionResult.error || !session?.access_token || session.user?.id !== owner) {
            resetPrivate('Sua sessão mudou ou expirou. Entre novamente para consultar o acervo.'); throw new Error('Sessão indisponível');
        }
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60000);
        try {
            const response = await fetch(`/api/archive/${encodeURIComponent(id)}/file?uso=${use}`,
                { headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store', signal: controller.signal });
            if (response.status === 401) { resetPrivate('Sua sessão expirou. Entre novamente.'); throw new Error('Sessão expirada'); }
            if (response.status === 403) throw new Error(use === 'download' ? 'Sua conta pode ver o trabalho, mas não baixar o PDF.' : 'Sua conta não pode abrir este arquivo.');
            if (response.status === 404) throw new Error('O arquivo deste trabalho não está mais disponível.');
            if (response.status === 429) throw new Error('Muitas aberturas em pouco tempo. Aguarde um minuto.');
            if (!response.ok || response.headers.get('content-type') !== 'application/pdf') throw new Error('Não foi possível abrir o arquivo. Tente novamente.');
            const bytes = new Uint8Array(await response.arrayBuffer());
            const current = await client.auth.getSession();
            if (current.error || current.data?.session?.user?.id !== owner || fileItem !== id) throw new Error('Sessão alterada');
            return { bytes, disposition: response.headers.get('content-disposition') || '' };
        } finally { clearTimeout(timeout); }
    }
    async function showFileAccess(id, currentSequence) {
        clearFile();
        let access;
        try { access = await request(`/api/archive/${encodeURIComponent(id)}/file-access`); } catch { return; }
        if (currentSequence !== sequence || !access?.disponivel) return;
        fileItem = id; fileBox.hidden = false;
        $('archive-file-download').hidden = access.pode_baixar !== true;
        fileStatus.textContent = 'O trabalho completo pode ser lido aqui.';
    }
    $('archive-file-open').addEventListener('click', async () => {
        const id = fileItem; if (!id || !viewer) return;
        $('archive-file-open').disabled = true; fileStatus.textContent = 'Abrindo o trabalho…';
        try {
            const { bytes } = await fetchFile(id, 'previa');
            if (fileItem !== id) return;
            await viewer.open(bytes); fileStatus.textContent = '';
        } catch (failure) { if (fileItem === id) fileStatus.textContent = failure.name === 'AbortError' ? 'O arquivo demorou mais que o esperado.' : failure.message; }
        finally { if (fileItem === id) $('archive-file-open').disabled = false; }
    });
    $('archive-file-download').addEventListener('click', async () => {
        const id = fileItem; if (!id) return;
        $('archive-file-download').disabled = true; fileStatus.textContent = 'Preparando o download…';
        try {
            const { bytes, disposition } = await fetchFile(id, 'download');
            if (fileItem !== id) return;
            const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
            let name = 'trabalho.pdf'; try { if (match) name = decodeURIComponent(match[1]); } catch { /* nome padrão */ }
            const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
            const link = document.createElement('a'); link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            fileStatus.textContent = 'Download iniciado.';
        } catch (failure) { if (fileItem === id) fileStatus.textContent = failure.name === 'AbortError' ? 'O download demorou mais que o esperado.' : failure.message; }
        finally { if (fileItem === id) $('archive-file-download').disabled = false; }
    });
    // 064: avaliação da banca publicada com o TCA — nota final, pareceres e comentários por critério; membros só pela função.
    const ROLE = { orientador: 'Orientador', especialista: 'Especialista', terceiro: 'Terceiro membro' };
    function renderEvaluation(content, ev) {
        if (!ev || typeof ev !== 'object' || !Number.isFinite(ev.nota_final)) return;
        const places = Number.isSafeInteger(ev.casas_decimais) && ev.casas_decimais >= 0 && ev.casas_decimais <= 4 ? ev.casas_decimais : 1;
        const fmt = v => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: places, maximumFractionDigits: places });
        const box = node('section', undefined, 'evaluation');
        box.append(node('h3', 'Avaliação da banca', 'h-sub'));
        box.append(node('p', Number.isFinite(ev.nota_maxima) ? `Nota final: ${fmt(ev.nota_final)} de ${fmt(ev.nota_maxima)}` : `Nota final: ${fmt(ev.nota_final)}`, 'detail-row'));
        for (const m of Array.isArray(ev.membros) ? ev.membros : []) {
            if (!m || typeof m !== 'object') continue;
            box.append(node('h4', `${ROLE[m.funcao] || 'Membro da banca'}${m.alterado_pela_coordenacao === true ? ' (texto alterado pela coordenação)' : ''}`, 'h-sub'));
            if (typeof m.parecer === 'string' && m.parecer) box.append(node('p', m.parecer, 'abstract'));
            const notes = (Array.isArray(m.comentarios) ? m.comentarios : []).filter(c => c && typeof c.comentario === 'string' && c.comentario);
            if (notes.length) {
                const list = node('ul');
                for (const c of notes) list.append(node('li', `${typeof c.criterio === 'string' ? c.criterio : 'Critério'}: ${c.comentario}`));
                box.append(list);
            }
        }
        content.append(box);
    }
    async function openDetail(id) {
        if (!id) return;
        const currentSequence = ++sequence;
        report('');
        status.textContent = 'Carregando trabalho…';
        try {
            const item = await request(`/api/archive/${encodeURIComponent(id)}`);
            if (currentSequence !== sequence) return;
            const content = $('archive-detail-content');
            content.replaceChildren();
            content.append(node('h2', item.title || 'Trabalho sem título', 'h-page'));
            for (const [label, value] of [['Tema', item.theme], ['Ano', item.year], ['Área', item.area], ['Autoria', item.authors], ['Orientação', item.advisor], ['Palavras-chave', item.keywords]]) {
                const row = detailRow(label, value);
                if (row) content.append(row);
            }
            if (item.abstract) content.append(node('h3', 'Resumo', 'h-sub'), node('p', item.abstract, 'abstract'));
            renderEvaluation(content, item.evaluation);
            await showFileAccess(id, currentSequence);
            if (currentSequence !== sequence) return;
            browser.hidden = true;
            detail.hidden = false;
            status.textContent = '';
            $('archive-back').focus();
        } catch (failure) {
            if (currentSequence !== sequence) return;
            status.textContent = '';
            report(failure.name === 'AbortError' ? 'A consulta demorou mais que o esperado. Tente novamente.' : failure.message);
        }
    }
    form.addEventListener('submit', event => { event.preventDefault(); search(1); });
    $('archive-prev').addEventListener('click', () => { if (page > 1) search(page - 1); });
    $('archive-next').addEventListener('click', () => { if (page < totalPages) search(page + 1); });
    $('archive-back').addEventListener('click', () => { clearFile(); sequence++; detail.hidden = true; browser.hidden = false; $('archive-detail-content').replaceChildren(); $('archive-search-title').focus?.(); });
    try {
        // Dentro da moldura: cliente, sessão, menu da conta e Sair são da <metis-shell> (window.metis). Quem decide o acesso é o servidor.
        if (!window.metis) throw new Error('Não foi possível iniciar o acervo. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) { status.textContent = ''; return; } // a moldura mostra "sem acesso": não chama a API à toa
        client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar o acervo. Atualize para tentar de novo.');
        client.auth.onAuthStateChange?.((event, session) => {
            if (owner && (event === 'SIGNED_OUT' || session?.user?.id !== owner)) resetPrivate('Sua sessão mudou ou terminou. Entre novamente.');
        });
        await search(1);
    } catch (failure) { status.textContent = ''; report(failure.message); }
})();
