'use strict';
// 068: consulta da auditoria. Tudo como texto; o servidor confere a permissão e registra a consulta.
window.sgtcaAuditReady = (async function () {
    const $ = id => document.getElementById(id);
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const error = $('au-error'), status = $('au-status');
    let client, owner, cursor = null, params = null, busy = false;
    const fmt = v => v ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(v)) : '—';
    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) { if (key === 'text') node.textContent = value; else node.setAttribute(key, value); }
        for (const child of children) if (child != null) node.append(child);
        return node;
    }
    function showError(message) { error.textContent = message || ''; if (message) error.focus?.(); }
    async function token() {
        const result = await client.auth.getSession(), value = result.data?.session;
        if (result.error || !value?.access_token || (owner && owner !== value.user?.id)) { window.location.href = '/'; throw new Error('sessão'); }
        owner = value.user.id; return value.access_token;
    }
    async function request(path, raw = false) {
        const response = await fetch(path, { headers: { Authorization: `Bearer ${await token()}` }, cache: 'no-store' });
        if (raw && response.ok) return response;
        let payload = null; try { payload = await response.json(); } catch { /* sem corpo */ }
        if (response.status === 401) { window.location.href = '/'; throw new Error('sessão'); }
        if (response.status === 403 && payload?.code === 'PASSWORD_CHANGE_REQUIRED') { window.location.href = '/password'; throw new Error('sessão'); }
        if (response.status === 403 && payload?.code === 'MFA_REQUIRED') { window.location.href = '/mfa'; throw new Error('sessão'); }
        if (!response.ok) { const f = new Error(typeof payload?.error === 'string' && response.status < 500 ? payload.error : 'O serviço está indisponível. Tente novamente.'); f.status = response.status; throw f; }
        return payload?.data;
    }
    // F2-A: o filtro "Registro" é um seletor (.picker, /assets/metis-picker.js). Busca pessoa, projeto ou campanha pelo nome
    // no servidor (que exige auditoria.consultar) e guarda o id no campo oculto au-id, lido como antes. Um código copiado
    // da tabela de eventos vale direto, sem ir ao servidor.
    async function find(path, signal) {
        const response = await fetch(path, { headers: { Authorization: `Bearer ${await token()}` }, cache: 'no-store', signal });
        let payload = null; try { payload = await response.json(); } catch { /* sem corpo */ }
        if (response.status === 401) { window.location.href = '/'; throw new Error('Sua sessão expirou. Entre novamente.'); }
        if (!response.ok) throw new Error(response.status === 429 ? 'Muitas buscas em pouco tempo. Aguarde um instante e tente de novo.'
            : typeof payload?.error === 'string' && response.status < 500 ? payload.error : 'A busca está indisponível agora. Tente de novo.');
        if (!Array.isArray(payload?.data?.itens)) throw new Error('A busca está indisponível agora. Tente de novo.');
        return payload.data;
    }
    const recordRoot = $('au-id-picker');
    const recordPicker = window.MetisPicker && recordRoot?.querySelector ? window.MetisPicker.attach(recordRoot, {
        label: 'Registro', listLabel: 'Registros encontrados', avatar: false,
        emptyText: text => `Nenhuma pessoa, projeto ou campanha com “${text.trim()}”.`,
        search: (text, { signal }) => {
            const code = text.trim().toLowerCase();
            if (UUID.test(code)) return Promise.resolve({ itens: [{ id: code, rotulo: 'Código copiado', detalhe: code }], mais: false });
            return find(`/api/busca/registros-auditoria?q=${encodeURIComponent(text)}`, signal);
        },
    }) : null;
    // Dias inteiros no horário de Brasília (UTC−3): [de 00:00, até+1 00:00).
    function buildParams() {
        const de = $('au-de').value, ate = $('au-ate').value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) throw new Error('Informe um período válido.');
        const end = new Date(`${ate}T00:00:00-03:00`); end.setUTCDate(end.getUTCDate() + 1);
        const p = new URLSearchParams({ de: new Date(`${de}T00:00:00-03:00`).toISOString(), ate: end.toISOString() });
        const add = (key, value) => { if (value) p.set(key, value); };
        add('acao', $('au-acao').value); add('email', $('au-email').value.trim()); add('requestId', $('au-req').value.trim());
        if (recordPicker && !recordPicker.value() && $('au-id-busca')?.value.trim()) throw new Error('Escolha o registro na lista ou apague o texto do campo Registro.');
        const id = $('au-id').value.trim();
        if (id && !UUID.test(id)) throw new Error('Identificador do registro inválido.');
        add('idRecurso', id);
        return p;
    }
    // F3-F: cada evento vira uma frase (public/audit-phrases.js, a partir do código e de metadados seguros). O código, o
    // registro, a requisição e os metadados continuam à vista em "Detalhes técnicos", como texto, para quem investiga.
    const phrases = window.MetisAuditoria || null;
    function render(eventos) {
        for (const e of eventos) {
            const quem = e.ator_tipo === 'usuario' ? `${e.ator || '—'}${e.ator_email ? ` (${e.ator_email})` : ''}` : `sistema: ${e.ator}`;
            const f = phrases ? phrases.frase(e) : { frase: e.acao, generica: false, area: '' };
            const o = el('td', { 'data-label': 'O que aconteceu' }, el('span', { text: f.frase }));
            if (f.generica) o.append(el('div', {}, el('span', { class: 'chip chip--plain', text: 'Sem descrição própria' })));
            const tecnico = el('td', { 'data-label': 'Detalhes' }, el('details', {}, el('summary', { text: 'Detalhes técnicos' }),
                el('p', { class: 'muted', text: `Código do evento: ${e.acao}` }),
                el('p', { class: 'muted', text: `Registro: ${e.recurso}${e.id_recurso ? ` ${e.id_recurso}` : ''}` }),
                el('code', { text: JSON.stringify(e.metadados) })));
            if (e.request_id) tecnico.append(el('div', { class: 'muted', text: `requisição ${e.request_id}` }));
            $('au-rows').append(el('tr', {}, el('td', { text: fmt(e.ocorrido_em), 'data-label': 'Quando' }), o, el('td', { text: quem, 'data-label': 'Quem' }), tecnico));
        }
    }
    // F3-F: filtros salvos. Ficam NESTE navegador, numa chave por conta (metis.auditoria.filtros.v1.<conta>), e guardam só
    // nome, área e quantos dias olhar para trás. Não guardam e-mail, registro nem datas fixas: nada pessoal vai para o
    // navegador e o filtro continua útil amanhã. Sem servidor, não entram na exportação LGPD (não há dado no servidor).
    // F3-R2 (M-5): a moldura apaga estas chaves no "Sair" (limparFiltrosAuditoria em metis-shell.js).
    const SAVED_PREFIX = 'metis.auditoria.filtros.v1.', SAVED_MAX = 20, DAYS = [1, 7, 30, 90, 366];
    let saved = [];
    function storage() { try { return window.localStorage || null; } catch { return null; } }
    function savedKey() { return `${SAVED_PREFIX}${owner}`; }
    function readSaved() {
        const store = storage(); if (!store || !owner) return [];
        try {
            const list = JSON.parse(store.getItem(savedKey()) || '[]');
            return Array.isArray(list) ? list.filter(f => f && typeof f.nome === 'string' && typeof f.acao === 'string' && DAYS.includes(f.dias)).slice(0, SAVED_MAX) : [];
        } catch { return []; }
    }
    function writeSaved() { const store = storage(); if (!store) throw new Error('Este navegador não permite guardar filtros.'); store.setItem(savedKey(), JSON.stringify(saved)); }
    function drawSaved(selectName) {
        const select = $('au-salvos'); if (!select) return;
        select.replaceChildren(el('option', { value: '', text: saved.length ? 'Escolher um filtro salvo' : 'Nenhum filtro salvo' }),
            ...saved.map(f => el('option', { value: f.nome, text: f.nome })));
        select.value = selectName || '';
        if ($('au-apagar-filtro')) $('au-apagar-filtro').disabled = !select.value;
    }
    function currentDays() {
        const de = $('au-de').value, ate = $('au-ate').value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) throw new Error('Informe um período válido para salvar o filtro.');
        const dias = Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86400000) + 1;
        return DAYS.find(d => d >= dias) || 366;
    }
    function saveCurrent() {
        showError('');
        try {
            const nome = ($('au-nome-filtro').value || '').replace(/\s+/g, ' ').trim();
            if (!nome || Array.from(nome).length > 40 || /[\u0000-\u001f\u007f]/.test(nome)) throw new Error('Dê um nome ao filtro, com até 40 caracteres.');
            const filtro = { nome, acao: $('au-acao').value, dias: currentDays() };
            const at = saved.findIndex(f => f.nome === nome);
            if (at < 0 && saved.length >= SAVED_MAX) throw new Error(`Você já tem ${SAVED_MAX} filtros salvos. Apague um para salvar outro.`);
            const before = saved.slice();
            if (at >= 0) saved[at] = filtro; else saved.push(filtro);
            try { writeSaved(); } catch (failure) { saved = before; throw failure; }
            $('au-nome-filtro').value = ''; drawSaved(nome); status.textContent = `Filtro “${nome}” salvo neste navegador.`;
        } catch (failure) { showError(failure.message); }
    }
    function applySaved() {
        const filtro = saved.find(f => f.nome === $('au-salvos').value);
        if ($('au-apagar-filtro')) $('au-apagar-filtro').disabled = !filtro;
        if (!filtro) return;
        const hoje = new Date(Date.now() - 3 * 3600000);
        $('au-ate').value = hoje.toISOString().slice(0, 10);
        $('au-de').value = new Date(hoje.getTime() - (filtro.dias - 1) * 86400000).toISOString().slice(0, 10);
        $('au-acao').value = filtro.acao; showError('');
        status.textContent = `Filtro “${filtro.nome}” aplicado. Clique em Consultar.`;
    }
    function deleteSaved() {
        const nome = $('au-salvos').value; if (!nome) return;
        const before = saved.slice(); saved = saved.filter(f => f.nome !== nome);
        try { writeSaved(); drawSaved(''); status.textContent = `Filtro “${nome}” apagado.`; } catch (failure) { saved = before; showError(failure.message); }
    }
    if ($('au-salvos')) {
        $('au-salvos').addEventListener('change', applySaved);
        $('au-salvar-filtro')?.addEventListener('click', saveCurrent);
        $('au-apagar-filtro')?.addEventListener('click', deleteSaved);
    }
    async function load(reset) {
        if (busy) return;
        busy = true; showError('');
        try {
            if (reset) { params = buildParams(); cursor = null; $('au-rows').replaceChildren(); }
            const p = new URLSearchParams(params); p.set('limit', '50');
            if (cursor) { p.set('cursorEm', cursor.em); p.set('cursorId', cursor.id); }
            status.textContent = 'Consultando…';
            const data = await request(`/api/audit/events?${p}`);
            render(data.eventos);
            if (reset && !data.eventos.length) $('au-rows').append(el('tr', {}, el('td', { colspan: '4', class: 'muted', text: 'Nenhum evento com esses filtros.' })));
            cursor = data.proximo_cursor || null; $('au-more').hidden = !cursor; status.textContent = '';
        } catch (e) { if (e.message !== 'sessão') { status.textContent = ''; showError(e.message); } }
        finally { busy = false; }
    }
    $('au-form').addEventListener('submit', event => { event.preventDefault(); return load(true); });
    $('au-more').addEventListener('click', () => load(false));
    for (const format of ['csv', 'xlsx']) {
        $(format === 'csv' ? 'au-export' : 'au-export-xlsx').addEventListener('click', async () => {
            if (busy) return;
            busy = true; showError('');
            try {
                const response = await request(`/api/audit/events.${format}?${buildParams()}`, true);
                const url = URL.createObjectURL(await response.blob());
                const link = el('a', { href: url, download: `auditoria.${format}` }); document.body.append(link); link.click(); link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60000);
                status.textContent = 'Exportação baixada (a exportação também foi registrada).';
            } catch (e) { if (e.message !== 'sessão') showError(e.message); }
            finally { busy = false; }
        });
    }

    try {
        // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis).
        // A página não busca /api/config nem cria outro cliente Supabase. Quem decide o acesso é o servidor.
        if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) { status.textContent = ''; return; } // a moldura mostra "sem acesso": não chama a API à toa
        client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        const today = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
        const weekAgo = new Date(Date.now() - 3 * 3600000 - 6 * 86400000).toISOString().slice(0, 10);
        $('au-de').value = weekAgo; $('au-ate').value = today;
        if ($('au-salvos')) { await token(); saved = readSaved(); drawSaved(''); }
        $('au-submit').disabled = false; $('au-export').disabled = false; $('au-export-xlsx').disabled = false;
        status.textContent = 'Escolha os filtros e clique em Consultar.'; // abrir a página não registra consulta
    } catch (e) {
        if (e.message === 'sessão') return;
        status.textContent = ''; showError(e.message);
    }
})();
