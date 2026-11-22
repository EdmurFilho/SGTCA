'use strict';
window.sgtcaAccessAdminReady = (async function () {
    const el = id => document.getElementById(`access-${id}`);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const situations = { vigente: 'Vigente', futura: 'Ainda não iniciada', expirada: 'Expirada', revogada: 'Revogada', catalogo_inativo: 'Função ou permissão inativa no catálogo' };
    let client, owner = null, suspendedOwner = null, epoch = 0, searchEpoch = 0, detailEpoch = 0, stopped = false, model = null;
    let people = [], search = '', peopleCursor = null, selected = null, functions = [], blocks = [], functionCursor = null, blockCursor = null;
    let searching = false, loading = false;
    const controllers = new Set();
    // 066: avisa o painel de concessão (access-grants.js) sobre a pessoa exibida; não transporta motivo nem e-mail.
    function announce(detail) { if (typeof CustomEvent === 'function') window.dispatchEvent?.(new CustomEvent('sgtca:access-person', { detail })); }
    function node(tag, value, className) { const result = document.createElement(tag); result.textContent = value; if (className) result.className = className; return result; }
    function error(message) { el('error').textContent = message; el('error').hidden = !message; }
    function controls() {
        el('search-button').disabled = stopped || !model || searching;
        el('people-more').disabled = stopped || searching;
        el('refresh').disabled = stopped || loading;
        el('functions-more').disabled = el('blocks-more').disabled = stopped || loading;
        el('people-more').hidden = !peopleCursor; el('functions-more').hidden = !functionCursor; el('blocks-more').hidden = !blockCursor;
    }
    function clearDetail() {
        detailEpoch++; selected = null; functions = []; blocks = []; functionCursor = blockCursor = null; loading = false;
        el('detail').hidden = true; el('person-name').textContent = el('person-state').textContent = '';
        el('functions').replaceChildren(); el('blocks').replaceChildren(); controls(); announce(null);
    }
    function clearPrivate(message) {
        epoch++; searchEpoch++; stopped = true; owner = null; suspendedOwner = null; model = null; search = ''; people = []; peopleCursor = null; searching = false;
        for (const controller of controllers) controller.abort(); controllers.clear();
        el('search').value = ''; el('people').replaceChildren(); el('status').textContent = ''; clearDetail(); error(message); controls();
        el('retry').disabled = true;
    }
    async function session(generation) {
        const result = await client.auth.getSession(), value = result.data?.session;
        if (generation !== epoch || stopped) throw new Error('STALE');
        if (result.error || !value?.access_token || !value.user?.id || (owner && owner !== value.user.id)) {
            clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); throw new Error('STALE');
        }
        owner = value.user.id; return value;
    }
    async function request(url, generation) {
        const auth = await session(generation), controller = new AbortController(); controllers.add(controller);
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
            const response = await fetch(url, { headers: { Authorization: `Bearer ${auth.access_token}` }, cache: 'no-store', signal: controller.signal });
            await session(generation);
            if (response.status === 401 || response.status === 403) { clearPrivate('Sua sessão expirou ou a consulta de acessos não está autorizada.'); throw new Error('STALE'); }
            if (!response.ok) throw new Error(response.status === 404 ? 'Esta pessoa não está mais disponível.' : 'Não foi possível concluir a consulta. Tente novamente.');
            const body = await response.json(); await session(generation); return body.data;
        } finally { clearTimeout(timer); controllers.delete(controller); }
    }
    function validatePerson(person) { if (!person || !uuid.test(person.id) || typeof person.nome !== 'string' || !person.nome.trim() || typeof person.ativo !== 'boolean') throw new Error('A consulta recebida está incompleta.'); }
    function pageCursor(cursor, rows, previous) { if (cursor !== null && (!uuid.test(cursor) || cursor === previous || cursor !== rows.at(-1)?.id)) throw new Error('A consulta recebida está incompleta.'); }
    // F3-F: tabelas (linhas <tr> dentro dos <tbody> da página). Rótulos em data-label para o celular; tudo como texto.
    function cell(label, content, className) {
        const td = document.createElement('td'); td.setAttribute('data-label', label); if (className) td.className = className;
        if (typeof content === 'string') td.textContent = content; else if (content) td.append(content);
        return td;
    }
    function emptyRow(columns, message) { const tr = document.createElement('tr'), td = node('td', message, 'muted'); td.colSpan = columns; tr.append(td); return tr; }
    function renderPeople() {
        el('people').replaceChildren();
        for (const person of people) {
            const row = document.createElement('tr'), button = node('button', 'Consultar acessos', 'btn btn--sm'); button.type = 'button';
            button.addEventListener('click', () => selectPerson(person));
            row.append(cell('Pessoa', person.nome), cell('Situação', node('span', person.ativo ? 'Conta ativa' : 'Conta inativa', person.ativo ? 'chip chip--ok' : 'chip chip--plain')), cell('Ação', button, 't-right'));
            el('people').append(row);
        }
        if (!people.length) el('people').append(emptyRow(3, 'Nenhuma pessoa encontrada.'));
        controls();
    }
    function formattedDate(value) {
        if (value === null) return 'Não informada';
        if (value === 'infinity' || value === '-infinity') return 'Sem data finita';
        if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('A consulta recebida está incompleta.');
        return new Date(value).toLocaleString('pt-BR');
    }
    function renderEntries(container, rows, type) {
        container.replaceChildren();
        for (const row of rows) {
            const name = type === 'funcao' ? model.funcoes.find(item => item.codigo === row.funcao)?.nome || row.funcao : row.permissao;
            const chip = node('span', situations[row.situacao], `chip ${row.situacao === 'vigente' ? 'chip--ok' : row.situacao === 'revogada' ? 'chip--danger' : row.situacao === 'futura' ? 'chip--action' : 'chip--plain'}`);
            const end = cell('Término', row.termina_em === null ? 'Sem término definido' : formattedDate(row.termina_em), 'num');
            if (row.revogada_em !== null) end.append(node('div', `Revogação: ${formattedDate(row.revogada_em)}`, 'muted'));
            const tr = document.createElement('tr');
            tr.append(cell(type === 'funcao' ? 'Função' : 'Permissão', node('strong', name)), cell('Abrangência', row.escopo_rotulo), cell('Situação', chip), cell('Início', formattedDate(row.inicia_em), 'num'), end);
            container.append(tr);
        }
        if (!rows.length) container.append(emptyRow(5, type === 'funcao' ? 'Nenhuma função concedida registrada.' : 'Nenhum bloqueio registrado.'));
    }
    async function loadPeople(reset) {
        if (stopped || !model || (!reset && (searching || !peopleCursor))) return;
        if (reset) { searchEpoch++; search = el('search').value.replace(/^ +| +$/g, ''); people = []; peopleCursor = null; el('people').replaceChildren(); clearDetail(); }
        const generation = epoch, operation = searchEpoch, previous = peopleCursor; searching = true; controls(); error('');
        try {
            if (Array.from(search).length > 120 || /[\u0000-\u001f\u007f]/.test(search)) throw new Error('Use um nome de até 120 caracteres, sem caracteres de controle.');
            const data = await request(`/api/access-admin/people?search=${encodeURIComponent(search)}&limit=20${previous ? `&cursor=${encodeURIComponent(previous)}` : ''}`, generation);
            if (generation !== epoch || operation !== searchEpoch) return;
            if (!Array.isArray(data?.pessoas) || data.pessoas.length > 20) throw new Error('A consulta recebida está incompleta.');
            data.pessoas.forEach(validatePerson); pageCursor(data.proximo_cursor, data.pessoas, previous);
            const known = new Set(people.map(person => person.id));
            for (const person of data.pessoas) { if (known.has(person.id) || person.id === previous) throw new Error('A consulta recebida contém pessoas repetidas.'); known.add(person.id); }
            people.push(...data.pessoas); peopleCursor = data.proximo_cursor; renderPeople(); el('status').textContent = `${people.length} pessoas carregadas.`;
        } catch (failure) { if (generation === epoch && operation === searchEpoch && failure.message !== 'STALE') error(failure.name === 'AbortError' ? 'A consulta demorou. Tente novamente.' : failure.message); }
        finally { if (generation === epoch && operation === searchEpoch) { searching = false; controls(); } }
    }
    function validateEntries(rows, type, known) {
        if (!Array.isArray(rows) || rows.length > 20) throw new Error('A consulta recebida está incompleta.');
        const seen = new Set(known.map(row => row.id));
        for (const row of rows) {
            if (!uuid.test(row?.id) || row.tipo !== type || typeof row.escopo_rotulo !== 'string' || !row.escopo_rotulo.trim() || !Object.hasOwn(situations, row.situacao) || typeof row[type === 'funcao' ? 'funcao' : 'permissao'] !== 'string' || seen.has(row.id)) throw new Error('A consulta recebida está incompleta.');
            seen.add(row.id); formattedDate(row.inicia_em); formattedDate(row.termina_em); formattedDate(row.revogada_em);
        }
    }
    async function selectPerson(person) { clearDetail(); selected = person; el('detail').hidden = false; el('person-name').textContent = person.nome; await loadAccess('reset'); }
    async function loadAccess(direction) {
        if (stopped || !selected || loading || (direction === 'functions' && !functionCursor) || (direction === 'blocks' && !blockCursor)) return;
        const generation = epoch, operation = detailEpoch, personId = selected.id;
        const oldFunction = direction === 'reset' ? null : functionCursor, oldBlock = direction === 'reset' ? null : blockCursor;
        loading = true; controls(); error('');
        try {
            const data = await request(`/api/access-admin/people/${encodeURIComponent(personId)}/access?limit=20${oldFunction ? `&function_cursor=${encodeURIComponent(oldFunction)}` : ''}${oldBlock ? `&block_cursor=${encodeURIComponent(oldBlock)}` : ''}`, generation);
            if (generation !== epoch || operation !== detailEpoch || selected?.id !== personId) return;
            validatePerson(data?.pessoa); if (data.pessoa.id !== personId) throw new Error('A consulta recebida pertence a outra pessoa.');
            const includeFunctions = direction !== 'blocks', includeBlocks = direction !== 'functions';
            if (includeFunctions) { validateEntries(data.atribuicoes, 'funcao', direction === 'reset' ? [] : functions); pageCursor(data.proximo_cursor_funcao, data.atribuicoes, oldFunction); }
            if (includeBlocks) { validateEntries(data.bloqueios, 'bloqueio', direction === 'reset' ? [] : blocks); pageCursor(data.proximo_cursor_bloqueio, data.bloqueios, oldBlock); }
            if (includeFunctions) { functions = direction === 'reset' ? data.atribuicoes : [...functions, ...data.atribuicoes]; functionCursor = data.proximo_cursor_funcao; }
            if (includeBlocks) { blocks = direction === 'reset' ? data.bloqueios : [...blocks, ...data.bloqueios]; blockCursor = data.proximo_cursor_bloqueio; }
            selected = data.pessoa; el('person-name').textContent = selected.nome; el('person-state').textContent = selected.ativo ? 'Conta ativa' : 'Conta inativa';
            renderEntries(el('functions'), functions, 'funcao'); renderEntries(el('blocks'), blocks, 'bloqueio'); controls();
            announce({ pessoa: { id: selected.id, nome: selected.nome, ativo: selected.ativo }, atribuicoes: functions.map(item => ({ id: item.id, funcao: item.funcao, escopo_rotulo: item.escopo_rotulo, situacao: item.situacao })) });
        } catch (failure) { if (generation === epoch && operation === detailEpoch && failure.message !== 'STALE') error(failure.name === 'AbortError' ? 'A consulta demorou. Tente novamente.' : failure.message); }
        finally { if (generation === epoch && operation === detailEpoch) { loading = false; controls(); } }
    }
    async function loadModel() {
        if (stopped) return; const generation = epoch; el('retry').disabled = true; error('');
        try {
            const data = await request('/api/access-admin/model', generation);
            if (generation !== epoch) return;
            if (!Array.isArray(data?.acoes) || data.acoes.length !== 2 || !data.acoes.includes('pesquisar_pessoas') || !data.acoes.includes('consultar_acessos') || !Array.isArray(data.funcoes)) throw new Error('A consulta recebida está incompleta.');
            model = data; el('status').textContent = 'Pesquise uma pessoa para consultar o histórico.'; controls();
        } catch (failure) { if (generation === epoch && failure.message !== 'STALE') { error(failure.message); el('status').textContent = ''; } }
        finally { if (generation === epoch) el('retry').disabled = false; }
    }
    el('search-form').addEventListener('submit', event => { event.preventDefault(); return loadPeople(true); });
    el('people-more').addEventListener('click', () => loadPeople(false)); el('functions-more').addEventListener('click', () => loadAccess('functions')); el('blocks-more').addEventListener('click', () => loadAccess('blocks'));
    el('refresh').addEventListener('click', () => loadAccess('reset')); el('retry').addEventListener('click', loadModel);
    window.addEventListener?.('sgtca:access-refresh', () => loadAccess('reset'));
    window.addEventListener?.('pagehide', () => {
        const previousOwner = stopped ? null : owner;
        clearPrivate(''); suspendedOwner = previousOwner;
    });
    window.addEventListener?.('pageshow', async event => {
        if (!event.persisted || !suspendedOwner || !client) return;
        const previousOwner = suspendedOwner, generation = epoch;
        try {
            const auth = await client.auth.getSession(), value = auth.data?.session;
            if (generation !== epoch || suspendedOwner !== previousOwner) return;
            if (auth.error || !value?.access_token || value.user?.id !== previousOwner) { clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); return; }
            suspendedOwner = null; owner = previousOwner; stopped = false;
            await loadModel();
        } catch (_) { if (generation === epoch) clearPrivate('Não foi possível validar sua sessão. Entre novamente.'); }
    });
    try {
        // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). Quem decide o acesso é o servidor.
        if (!window.metis) throw new Error('Não foi possível iniciar a consulta. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) { stopped = true; el('status').textContent = ''; el('retry').disabled = true; return; } // a moldura mostra "sem acesso": não chama a API à toa
        client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a consulta. Atualize para tentar de novo.');
        client.auth.onAuthStateChange?.((event, auth) => { if (event === 'SIGNED_OUT' || ((owner || suspendedOwner) && auth?.user?.id !== (owner || suspendedOwner))) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
        await loadModel();
    } catch (failure) { error(failure.message); }
})();
