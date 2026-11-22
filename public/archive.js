'use strict';

(async function () {
    const $ = id => document.getElementById(id);
    const detail = $('archive-detail');
    const scrim = $('archive-scrim');
    const results = $('archive-results');
    const status = $('archive-status');
    const error = $('archive-error');
    const form = $('archive-search');
    const pagination = $('archive-pagination');
    let client;
    let owner;
    let page = 1;
    let totalPages = 1;
    let sequence = 0;      // pesquisa em andamento: só a última resposta vale
    let detailSequence = 0; // trabalho aberto na gaveta
    let opener = null;
    // Filtros escolhidos. As opções e as contagens vêm do servidor a cada pesquisa; aqui fica só o que a pessoa marcou.
    const filters = { years: new Set(), areas: new Set(), advisor: '', order: 'ano' };
    let typing = null;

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
        sequence++; detailSequence++;
        results.replaceChildren();
        $('archive-detail-content').replaceChildren();
        $('archive-cite').hidden = true;
        closeDrawer(false);
        for (const id of ['archive-filter-years', 'archive-filter-areas']) $(id).replaceChildren();
        $('archive-advisor-field').hidden = true;
        pagination.hidden = true;
        status.textContent = '';
        $('archive-count').textContent = '';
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
    function authorsOf(item) { return Array.isArray(item.authors) ? item.authors.join(', ') : item.authors; }
    function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }
    function showSummary(overall) {
        const total = Number(overall?.total) || 0;
        const first = overall?.firstYear, last = overall?.lastYear;
        $('archive-summary').textContent = !total ? 'Ainda não há trabalhos publicados no acervo.'
            : first && last && first !== last ? `${plural(total, 'trabalho', 'trabalhos')} de ${first} a ${last}`
            : `${plural(total, 'trabalho', 'trabalhos')}${last ? ` de ${last}` : ''}`;
    }
    // Uma opção de filtro: caixa, nome e a contagem calculada no servidor (com os outros filtros aplicados).
    function optionRow(group, value, count, checked) {
        const label = node('label', undefined, 'check filtro__op');
        const input = node('input'); input.type = 'checkbox'; input.name = group; input.value = String(value);
        input.checked = checked; input.disabled = count === 0 && !checked;
        input.addEventListener('change', () => {
            const set = group === 'ano' ? filters.years : filters.areas;
            const key = group === 'ano' ? Number(value) : value;
            if (input.checked) set.add(key); else set.delete(key);
            search(1);
        });
        const note = node('span', count, 'muted num filtro__n');
        label.append(input, node('span', value), note, node('span', count === 1 ? ' trabalho' : ' trabalhos', 'sr-only'));
        return label;
    }
    function showFacets(facets) {
        const years = $('archive-filter-years'), areas = $('archive-filter-areas');
        // As opções são redesenhadas com as contagens novas; quem usa o teclado não pode perder o lugar.
        const active = typeof document.activeElement === 'object' ? document.activeElement : null;
        const keep = active && active.type === 'checkbox' ? `${active.name}|${active.value}` : null;
        years.replaceChildren(); areas.replaceChildren();
        for (const o of Array.isArray(facets?.years) ? facets.years : []) years.append(optionRow('ano', o.value, o.count, filters.years.has(Number(o.value))));
        for (const o of Array.isArray(facets?.areas) ? facets.areas : []) areas.append(optionRow('area', o.value, o.count, filters.areas.has(o.value)));
        if (keep) {
            for (const box of [years, areas]) for (const label of box.children || []) {
                const input = label.children?.[0];
                if (input && `${input.name}|${input.value}` === keep) input.focus?.();
            }
        }
        const advisors = Array.isArray(facets?.advisors) ? facets.advisors : [];
        const select = $('archive-advisor');
        const first = node('option', 'Todos os orientadores'); first.value = '';
        select.replaceChildren(first);
        for (const o of advisors) {
            const option = node('option', `${o.value} (${o.count})`); option.value = o.value; option.selected = o.value === filters.advisor;
            select.append(option);
        }
        select.value = filters.advisor;
        $('archive-advisor-field').hidden = advisors.length === 0;
    }
    function actionButton(label, icon, onClick, plain) {
        const button = node('button', undefined, plain ? 'btn btn--sm btn--ghost' : 'btn btn--sm');
        button.type = 'button';
        const svg = document.createElementNS?.('http://www.w3.org/2000/svg', 'svg');
        if (svg) {
            svg.setAttribute('class', 'i i--sm'); svg.setAttribute('aria-hidden', 'true');
            const use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', `/assets/metis-icons.svg#${icon}`); svg.append(use);
            button.append(svg);
        }
        button.append(node('span', label));
        button.addEventListener('click', onClick);
        return button;
    }
    function emptyState(filtered) {
        const mark = node('div', undefined, 'empty__mark'); mark.append(node('i'), node('i'), node('i'));
        const empty = node('div', undefined, 'empty card');
        empty.append(mark, node('h3', 'Nenhum trabalho encontrado'),
            node('p', filtered ? 'Nenhum trabalho publicado corresponde à pesquisa. Tire algum filtro ou tente outros termos.' : 'Nenhum trabalho publicado corresponde à pesquisa. Tente outros termos.'));
        if (filtered) { const clear = node('button', 'Limpar filtros', 'btn'); clear.type = 'button'; clear.addEventListener('click', clearFilters); empty.append(clear); }
        return empty;
    }
    function hasFilters() { return filters.years.size > 0 || filters.areas.size > 0 || filters.advisor !== ''; }
    function showResults(data) {
        results.replaceChildren();
        const items = Array.isArray(data?.items) ? data.items : [];
        page = Number.isInteger(data?.page) ? data.page : page;
        totalPages = Number.isInteger(data?.totalPages) ? data.totalPages : 1;
        showFacets(data?.facets);
        showSummary(data?.overall);
        for (const item of items) {
            // Trabalho como cartão-linha (.work): lombada com o ano | título, autoria e resumo | ações.
            const card = node('article', undefined, 'card work result');
            const spine = node('div', undefined, 'work__spine'); spine.append(node('i'));
            if (item.year) spine.append(node('span', item.year, 'num'));
            const main = node('div', undefined, 'work__main');
            const heading = node('h3', undefined, 'work__title');
            const open = node('button', item.title || 'Trabalho sem título'); open.type = 'button';
            open.addEventListener('click', () => openDetail(item.id));
            heading.append(open);
            main.append(heading);
            const meta = node('p', undefined, 'work__meta meta');
            const authors = authorsOf(item);
            if (authors) meta.append(node('span', authors));
            if (authors && item.advisor) meta.append(node('span', undefined, 'work__dot'));
            if (item.advisor) meta.append(node('span', `Orientação de ${item.advisor}`));
            if (authors || item.advisor) main.append(meta);
            if (item.abstract) main.append(node('p', item.abstract, 'work__abs abstract'));
            else if (item.theme) main.append(node('p', `Tema: ${item.theme}`, 'work__abs'));
            if (item.area) main.append(node('span', item.area, 'chip chip--plain'));
            const actions = node('div', undefined, 'work__acts');
            actions.append(actionButton('Ler', 'book-open', () => openDetail(item.id)), actionButton('Citar', 'quote', () => openDetail(item.id, true), true));
            card.append(spine, main, actions);
            results.append(card);
        }
        const total = Number(data?.total) || 0;
        if (!items.length) results.append(emptyState(hasFilters()));
        const count = $('archive-count'); count.replaceChildren(node('span', total, 'num'), node('span', ` ${total === 1 ? 'trabalho' : 'trabalhos'}`));
        status.textContent = `${total} ${total === 1 ? 'trabalho encontrado' : 'trabalhos encontrados'}.`;
        pagination.hidden = totalPages <= 1;
        $('archive-page').textContent = `Página ${page} de ${totalPages}`;
        $('archive-prev').disabled = page <= 1;
        $('archive-next').disabled = page >= totalPages;
    }
    function params(targetPage) {
        const query = new URLSearchParams({ page: String(targetPage), order: filters.order });
        const q = $('archive-query').value.trim();
        if (q) query.set('q', q);
        for (const year of filters.years) query.append('year', String(year));
        for (const area of filters.areas) query.append('area', area);
        if (filters.advisor) query.set('advisor', filters.advisor);
        return query;
    }
    async function search(targetPage) {
        const currentSequence = ++sequence;
        report('');
        status.textContent = 'Pesquisando trabalhos…';
        try {
            const data = await request(`/api/archive/search?${params(targetPage)}`);
            if (currentSequence !== sequence) return;
            showResults(data);
        } catch (failure) {
            if (currentSequence !== sequence) return;
            status.textContent = '';
            report(failure.name === 'AbortError' ? 'A pesquisa demorou mais que o esperado. Tente novamente.' : failure.message);
        }
    }
    function clearFilters() {
        filters.years.clear(); filters.areas.clear(); filters.advisor = '';
        search(1);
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
        if (currentSequence !== detailSequence || !access?.disponivel) return;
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
    // Gaveta do trabalho: fundo escurecido, Esc fecha, o foco volta a quem abriu e não escapa enquanto ela está aberta.
    function openDrawer() {
        opener = typeof document.activeElement === 'object' ? document.activeElement : null;
        detail.hidden = false; scrim.hidden = false;
    }
    function closeDrawer(restore = true) {
        if (detail.hidden && scrim.hidden) return;
        detail.hidden = true; scrim.hidden = true;
        if (restore && opener && opener.isConnected !== false) opener.focus?.();
        opener = null;
    }
    function showCitation(item) {
        const cite = $('archive-cite');
        const reference = window.MetisCitacao?.montarReferencia(item);
        cite.hidden = !reference;
        const text = $('archive-cite-text');
        text.replaceChildren();
        if (!reference) return;
        for (const part of reference.partes) text.append(node(part.negrito ? 'strong' : 'span', part.texto));
        citation = reference.texto;
    }
    let citation = '';
    let toastTimer = null;
    function toast(message) {
        const el = $('archive-toast'); el.textContent = message; el.hidden = false;
        clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
    }
    async function copyCitation() {
        if (!citation) return;
        try { await navigator.clipboard.writeText(citation); toast('Referência copiada'); }
        catch {
            // Sem permissão para a área de transferência: deixa o texto selecionado para copiar à mão.
            try { const range = document.createRange(); range.selectNodeContents($('archive-cite-text')); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range); } catch { /* sem seleção */ }
            toast('Selecione o texto e copie.');
        }
    }
    async function openDetail(id, toCitation = false) {
        if (!id) return;
        const currentSequence = ++detailSequence;
        report('');
        status.textContent = 'Carregando trabalho…';
        try {
            const item = await request(`/api/archive/${encodeURIComponent(id)}`);
            if (currentSequence !== detailSequence) return;
            const content = $('archive-detail-content');
            content.replaceChildren();
            $('archive-detail-title').textContent = item.title || 'Trabalho sem título';
            const area = $('archive-detail-area');
            area.textContent = item.area || ''; area.hidden = !item.area;
            // Ficha: só os dados que existem (autoria e orientação podem não estar liberadas ao público).
            const facts = node('dl', undefined, 'ficha');
            for (const [label, value, cls] of [['Autoria', authorsOf(item)], ['Orientação', item.advisor], ['Ano', item.year, 'num'], ['Área', item.area]]) {
                if (!value) continue;
                const row = node('div'); row.append(node('dt', label), node('dd', value, cls)); facts.append(row);
            }
            if (facts.children.length) content.append(facts);
            if (item.theme) content.append(node('h3', 'Tema', 'h-sub'), node('p', item.theme, 'abstract'));
            if (item.abstract) content.append(node('h3', 'Resumo', 'h-sub'), node('p', item.abstract, 'lead abstract'));
            if (Array.isArray(item.keywords) && item.keywords.length) {
                const words = node('div', undefined, 'palavras');
                for (const word of item.keywords) words.append(node('span', word, 'chip chip--plain'));
                content.append(node('h3', 'Palavras-chave', 'h-sub'), words);
            }
            renderEvaluation(content, item.evaluation);
            showCitation(item);
            await showFileAccess(id, currentSequence);
            if (currentSequence !== detailSequence) return;
            openDrawer();
            status.textContent = '';
            const target = toCitation && !$('archive-cite').hidden ? $('archive-cite-title') : $('archive-detail-title');
            target.focus?.();
            if (toCitation) target.scrollIntoView?.({ block: 'nearest' });
        } catch (failure) {
            if (currentSequence !== detailSequence) return;
            status.textContent = '';
            report(failure.name === 'AbortError' ? 'A consulta demorou mais que o esperado. Tente novamente.' : failure.message);
        }
    }
    form.addEventListener('submit', event => { event.preventDefault(); clearTimeout(typing); search(1); });
    // Digitar pesquisa sozinho, sem apertar Enter, depois de uma pausa curta.
    $('archive-query').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => search(1), 350); });
    $('archive-advisor').addEventListener('change', () => { filters.advisor = $('archive-advisor').value; search(1); });
    $('archive-clear').addEventListener('click', clearFilters);
    for (const key of ['ano', 'titulo']) {
        $(`archive-order-${key}`).addEventListener('click', () => {
            if (filters.order === key) return;
            filters.order = key;
            $('archive-order-ano').setAttribute?.('aria-pressed', String(key === 'ano'));
            $('archive-order-titulo').setAttribute?.('aria-pressed', String(key === 'titulo'));
            search(1);
        });
    }
    $('archive-prev').addEventListener('click', () => { if (page > 1) search(page - 1); });
    $('archive-next').addEventListener('click', () => { if (page < totalPages) search(page + 1); });
    $('archive-cite-copy').addEventListener('click', copyCitation);
    const close = () => { clearFile(); detailSequence++; closeDrawer(); };
    $('archive-back').addEventListener('click', close);
    scrim.addEventListener('click', close);
    detail.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.preventDefault(); close(); return; }
        if (event.key !== 'Tab' || typeof detail.querySelectorAll !== 'function') return;
        const inside = [...detail.querySelectorAll('button, a[href], input, [tabindex]:not([tabindex="-1"])')].filter(e => !e.disabled && !e.closest?.('[hidden]'));
        if (!inside.length) return;
        const first = inside[0], last = inside[inside.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    // No celular os filtros começam recolhidos; no computador, abertos.
    try {
        const small = window.matchMedia('(max-width: 860px)');
        const adjust = () => { $('archive-filters').open = !small.matches; };
        adjust(); small.addEventListener('change', adjust);
    } catch { /* sem matchMedia: ficam como a página veio */ }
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
