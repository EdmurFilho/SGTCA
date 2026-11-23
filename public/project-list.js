'use strict';
// F2-E: lista de projetos da coordenação, cada linha com a Trilha em miniatura. Uma chamada por página
// (GET /api/coordination/projects traz a página, o total e a contagem por etapa). Nada é consultado por linha.
// O servidor decide a permissão; aqui só pedidos e exibição em texto (nada de innerHTML).
window.sgtcaProjectListReady = (async function () {
    const $ = id => document.getElementById(id);
    const ORDEM = ['inscricao', 'tema', 'producao', 'banca', 'resultado', 'acervo'];
    const NOME = { inscricao: 'Inscrição', tema: 'Tema', producao: 'Produção', banca: 'Banca', resultado: 'Resultado', acervo: 'Acervo', concluido: 'Concluído' };
    const ESTADO = { inscrito: 'Inscrito', em_producao: 'Em produção', enviado_banca: 'Enviado à banca', aprovado: 'Aprovado', ajustes_requeridos: 'Ajustes pedidos pela banca' };
    const LIMITE = 20, DIAS_SEM_ENVIO = 14, ESPERA_BUSCA = 300;
    const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

    // ───────────── funções puras (testadas em tests/project-list-ui.test.js) ─────────────
    // Quantas barras da miniatura já estão concluídas: a etapa atual é a barra inclinada; "concluído" = todas.
    function posicao(etapa) { return etapa === 'concluido' ? ORDEM.length : Math.max(0, ORDEM.indexOf(etapa)); }
    function instante(value) { const t = Date.parse(value); return Number.isFinite(t) ? t : null; }
    function dataCurta(value) {
        const t = instante(value); if (t === null) return '';
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', day: 'numeric', month: 'numeric' }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
        return `${Number(p.day)} ${MESES[Number(p.month) - 1]}`;
    }
    // Dias inteiros entre o último envio e "agora" (relógio do servidor); null sem envio.
    function diasDesde(ultimo, agora) {
        const a = instante(ultimo), b = instante(agora); if (a === null || b === null) return null;
        return Math.max(0, Math.floor((b - a) / 86400000));
    }
    function textoEnvio(dias) { return dias === null ? 'Nenhum envio' : dias === 0 ? 'Hoje' : dias === 1 ? 'Ontem' : `Há ${dias} dias`; }
    // Só a etapa de Produção precisa de envio; ali, "nenhum envio" ou 14 dias parados pedem atenção.
    function atencao(item, agora) {
        if (item.etapa !== 'producao') return null;
        const dias = diasDesde(item.ultimo_envio, agora);
        if (dias === null) return 'Sem envio ainda';
        return dias >= DIAS_SEM_ENVIO ? `Sem envio há ${dias} dias` : null;
    }
    function csvCell(value) {
        const v = value == null ? '' : String(value);
        const safe = /^\s*[=+\-@]|^[\t\r\n]/.test(v) ? `'${v}` : v; // texto nunca vira fórmula na planilha
        return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    }
    function csv(itens, agora) {
        const cab = ['aluno', 'turma', 'orientador', 'etapa_da_trilha', 'situacao', 'versoes_enviadas', 'ultimo_envio', 'tema'];
        const linhas = itens.map(i => [i.aluno, i.turma, i.orientador, NOME[i.etapa] || i.etapa, ESTADO[i.estado_projeto] || i.estado_projeto, i.versoes,
            i.ultimo_envio ? dataCurta(i.ultimo_envio) : '', i.tema]);
        void agora;
        return '﻿' + [cab, ...linhas].map(l => l.map(csvCell).join(';')).join('\r\n') + '\r\n';
    }
    window.sgtcaProjectListHelpers = Object.freeze({ posicao, diasDesde, textoEnvio, atencao, csv, csvCell, dataCurta });

    // ───────────── página ─────────────
    const erro = $('pj-erro'), status = $('pj-status');
    let client, owner, busy = false, seq = 0, opener = null, timer = null;
    const state = { campanha: null, cicloId: null, q: '', etapa: '', turma: '', orientador: '', projeto: '', pagina: 1, dados: null, selecionados: new Map() };
    const pickers = {};

    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (value == null) continue;
            if (key === 'className') node.className = value; else if (key === 'text') node.textContent = value; else node.setAttribute(key, value);
        }
        for (const child of children) if (child != null) node.append(child);
        return node;
    }
    function showError(message) {
        $('pj-erro-t').textContent = message || ''; erro.hidden = !message;
        if (message) erro.focus?.();
    }
    function carregando(on) { $('pj-carregando').hidden = !on; if (on) { $('pj-tabela').hidden = true; $('pj-vazio').hidden = true; } }

    async function token() {
        const result = await client.auth.getSession(), value = result.data?.session;
        if (result.error || !value?.access_token || (owner && owner !== value.user?.id)) { window.location.href = '/'; throw new Error('sessão'); }
        owner = value.user.id; return value.access_token;
    }
    async function request(path, { signal, method = 'GET', body } = {}) {
        const headers = { Authorization: `Bearer ${await token()}` };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(path, { method, headers, cache: 'no-store', signal, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        let payload = null; try { payload = await response.json(); } catch { /* sem corpo */ }
        if (response.status === 401) { window.location.href = '/'; throw new Error('sessão'); }
        if (response.status === 403 && payload?.code === 'PASSWORD_CHANGE_REQUIRED') { window.location.href = '/password'; throw new Error('sessão'); }
        if (response.status === 403 && payload?.code === 'MFA_REQUIRED') { window.location.href = '/mfa'; throw new Error('sessão'); }
        if (!response.ok) {
            const failure = new Error(typeof payload?.error === 'string' && response.status < 500 ? payload.error : 'O serviço está indisponível. Tente novamente.');
            failure.status = response.status; failure.code = payload?.code; throw failure;
        }
        return payload?.data;
    }

    // ───────────── Trilha ─────────────
    function trilhaMini(etapa) {
        const pos = posicao(etapa), mini = el('span', { className: 'trilha--mini', 'aria-hidden': 'true' });
        ORDEM.forEach((_id, i) => mini.append(el('i', { className: i < pos ? 'd' : i === pos ? 'c' : null })));
        return mini;
    }
    function etapaCelula(item) {
        const texto = el('span', { text: NOME[item.etapa] || '—' });
        const extra = item.estado_projeto === 'ajustes_requeridos' ? el('small', { text: 'Ajustes pedidos' }) : null;
        return el('span', { className: 'etapa' }, trilhaMini(item.etapa), el('span', {}, texto, extra ? el('br') : null, extra));
    }
    function trilhaCompleta(item) {
        const pos = posicao(item.etapa), lista = $('pj-g-trilha'); lista.replaceChildren();
        ORDEM.forEach((id, i) => {
            const feita = i < pos, atual = i === pos;
            const li = el('li', { className: `trilha__step${feita ? ' is-done' : atual ? ' is-current' : ''}`, ...(atual ? { 'aria-current': 'step' } : {}) },
                el('span', { className: 'trilha__bar', 'aria-hidden': 'true' }),
                el('div', {}, el('p', { className: 'trilha__name' }, document.createTextNode(NOME[id]), el('span', { className: 'sr-only', text: feita ? ', concluída' : atual ? ', etapa atual' : ', a fazer' }))),
                el('span', { className: 'trilha__meta', text: feita ? 'Concluída' : atual ? 'Etapa atual' : '' }));
            lista.append(li);
        });
    }

    // ───────────── gaveta ─────────────
    function abrirGaveta(item, origem) {
        opener = origem || null;
        $('pj-g-nome').textContent = item.aluno;
        $('pj-g-sub').textContent = [item.turma, item.orientador && `Orientação: ${item.orientador}`].filter(Boolean).join(' · ');
        trilhaCompleta(item);
        const dias = diasDesde(item.ultimo_envio, state.dados?.agora), aviso = atencao(item, state.dados?.agora);
        const dados = $('pj-g-dados'); dados.replaceChildren();
        const par = (rotulo, valor) => { dados.append(el('dt', { text: rotulo }), el('dd', { text: valor })); };
        par('Etapa da Trilha', NOME[item.etapa] || '—'); par('Situação', ESTADO[item.estado_projeto] || '—');
        par('Orientador', item.orientador || '—'); par('Turma', item.turma || '—');
        par('Versões enviadas', String(item.versoes));
        par('Último envio', item.ultimo_envio ? `${dataCurta(item.ultimo_envio)} (${textoEnvio(dias).toLowerCase()})` : 'Nenhum envio');
        if (aviso) par('Atenção', aviso);
        $('pj-g-tema').textContent = item.tema || 'O aluno ainda não propôs um tema.';
        $('pj-gaveta').hidden = false; $('pj-g-fechar').focus?.();
    }
    function fecharGaveta() {
        if ($('pj-gaveta').hidden) return;
        $('pj-gaveta').hidden = true;
        const o = opener; opener = null; if (o && o.isConnected !== false) o.focus?.();
    }
    $('pj-g-fechar').addEventListener('click', fecharGaveta);
    $('pj-gaveta').addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); fecharGaveta(); } });

    // ───────────── seleção em massa ─────────────
    function atualizarSelecao() {
        const n = state.selecionados.size;
        $('pj-bulk').hidden = n === 0;
        $('pj-bulk-n').textContent = n === 1 ? '1 selecionado' : `${n} selecionados`;
        const caixas = [...($('pj-linhas').querySelectorAll?.('input[type=checkbox]') || [])];
        $('pj-marcar').checked = caixas.length > 0 && caixas.every(c => c.checked);
    }
    $('pj-marcar').addEventListener('change', () => {
        const marcar = $('pj-marcar').checked, itens = state.dados?.itens || [];
        for (const caixa of $('pj-linhas').querySelectorAll?.('input[type=checkbox]') || []) {
            caixa.checked = marcar;
            const item = itens.find(i => i.id_projeto === caixa.dataset.id);
            if (item) { if (marcar) state.selecionados.set(item.id_projeto, item); else state.selecionados.delete(item.id_projeto); }
            caixa.parentNode?.parentNode?.parentNode?.setAttribute?.('aria-selected', String(marcar));
        }
        atualizarSelecao();
    });
    $('pj-limpar-selecao').addEventListener('click', () => {
        state.selecionados.clear();
        for (const caixa of $('pj-linhas').querySelectorAll?.('input[type=checkbox]') || []) { caixa.checked = false; caixa.parentNode?.parentNode?.parentNode?.setAttribute?.('aria-selected', 'false'); }
        atualizarSelecao();
    });
    // F2-R2 (I-4): as linhas do arquivo vêm do servidor, que registra a exportação na Auditoria. Sem essa resposta, nada é baixado.
    let exportando = false;
    $('pj-exportar').addEventListener('click', async () => {
        const selecionados = [...state.selecionados.values()], campanha = state.dados?.campanha;
        if (!selecionados.length || !campanha || exportando) return;
        exportando = true; $('pj-exportar').disabled = true; showError('');
        status.textContent = 'Preparando o arquivo…';
        try {
            const dados = await request('/api/coordination/projects/export', { method: 'POST', body: { campanha: campanha.id, ids: selecionados.map(i => i.id_projeto) } });
            const itens = Array.isArray(dados?.itens) ? dados.itens : [];
            if (!itens.length) { status.textContent = 'Nenhum dos projetos selecionados está mais nesta campanha. Atualize a página.'; return; }
            const url = URL.createObjectURL(new Blob([csv(itens, dados.agora)], { type: 'text/csv;charset=utf-8' }));
            const link = el('a', { href: url, download: `projetos-${(dados.campanha?.codigo || campanha.codigo || 'campanha').toLowerCase().replace(/[^a-z0-9-]+/g, '-')}.csv` });
            document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
            status.textContent = `${itens.length === 1 ? '1 projeto baixado' : `${itens.length} projetos baixados`} em CSV.`;
        } catch (error) {
            if (error?.message === 'sessão') return;
            status.textContent = '';
            showError(error?.message ? `O arquivo não foi gerado. ${error.message}` : 'O arquivo não foi gerado. Tente de novo.');
        } finally { exportando = false; $('pj-exportar').disabled = false; }
    });

    // ───────────── tabela ─────────────
    function linha(item, agora) {
        const marcado = state.selecionados.has(item.id_projeto);
        const caixa = el('input', { type: 'checkbox', 'aria-label': `Selecionar ${item.aluno}` }); caixa.dataset.id = item.id_projeto; caixa.checked = marcado;
        caixa.addEventListener('change', () => {
            if (caixa.checked) state.selecionados.set(item.id_projeto, item); else state.selecionados.delete(item.id_projeto);
            tr.setAttribute('aria-selected', String(caixa.checked)); atualizarSelecao();
        });
        const nome = el('button', { className: 'link', type: 'button', text: item.aluno, 'aria-haspopup': 'dialog' });
        nome.addEventListener('click', () => abrirGaveta(item, nome));
        const dias = diasDesde(item.ultimo_envio, agora), aviso = atencao(item, agora);
        const envio = el('td', { className: 'c-envio' }, el('span', { text: textoEnvio(dias) }));
        if (item.ultimo_envio) envio.append(el('small', { text: dataCurta(item.ultimo_envio) }));
        if (aviso) envio.append(el('span', { className: 'chip chip--warn', text: aviso }));
        const tr = el('tr', { 'aria-selected': String(marcado) },
            el('td', { className: 't-min c-check' }, el('label', { className: 'check' }, caixa)),
            el('td', { className: 'c-aluno' }, nome, item.tema ? el('small', { text: item.tema }) : null),
            el('td', { className: 'c-etapa' }, etapaCelula(item)),
            el('td', { className: 'c-orient', text: item.orientador || '—' }), el('td', { className: 'c-turma', text: item.turma || '—' }), envio);
        return tr;
    }
    function filtrando() { return Boolean(state.q || state.etapa || state.turma || state.orientador || state.projeto); }
    function render() {
        const d = state.dados, total = d.total, paginas = Math.max(1, Math.ceil(total / LIMITE));
        const n = d.contagens.todas;
        $('pj-resumo').textContent = state.projeto ? `Trabalho escolhido na busca · ${d.campanha.nome}`
            : `${n === 1 ? '1 trabalho' : `${n} trabalhos`} · ${d.campanha.nome}`;
        const botoes = $('pj-etapas').querySelectorAll?.('button') || [];
        for (const b of botoes) {
            b.setAttribute('aria-pressed', String((b.dataset.etapa || '') === state.etapa));
            const num = b.querySelector?.('.num'); if (num) num.textContent = String(d.contagens[b.dataset.etapa || 'todas'] ?? 0);
        }
        $('pj-limpar-filtros').hidden = !filtrando();
        carregando(false);
        const corpo = $('pj-linhas'); corpo.replaceChildren();
        if (!d.itens.length) {
            $('pj-tabela').hidden = true; $('pj-vazio').hidden = false;
            const com = filtrando();
            $('pj-vazio-t').textContent = com ? 'Nenhum projeto com esses filtros' : 'Esta campanha ainda não tem projetos';
            $('pj-vazio-p').textContent = com ? 'Confira a grafia ou tire algum filtro.' : 'Os trabalhos aparecem aqui depois que os alunos se inscrevem.';
            $('pj-vazio-limpar').hidden = !com;
        } else {
            $('pj-vazio').hidden = true; $('pj-tabela').hidden = false;
            for (const item of d.itens) corpo.append(linha(item, d.agora));
            const ini = (d.pagina - 1) * LIMITE + 1;
            $('pj-faixa').textContent = `${ini}–${ini + d.itens.length - 1} de ${total}`;
            $('pj-pagina').textContent = `Página ${d.pagina} de ${paginas}`;
        }
        $('pj-anterior').disabled = d.pagina <= 1; $('pj-proxima').disabled = d.pagina >= paginas;
        atualizarSelecao();
    }

    async function carregar({ anunciar = false } = {}) {
        const minha = ++seq; busy = true; showError(''); carregando(true);
        try {
            const p = new URLSearchParams({ pagina: String(state.pagina), limite: String(LIMITE) });
            if (state.campanha) p.set('campanha', state.campanha);
            if (state.q) p.set('q', state.q); if (state.etapa) p.set('etapa', state.etapa);
            if (state.turma) p.set('turma', state.turma); if (state.orientador) p.set('orientador', state.orientador);
            // F4-R2 (I-1): o trabalho escolhido na paleta vai só pelo id; o nome do aluno nunca entra no endereço.
            if (state.projeto) p.set('projeto', state.projeto);
            const dados = await request(`/api/coordination/projects?${p}`);
            if (minha !== seq) return; // outra consulta mais nova já saiu: só a última vale
            const ultima = Math.max(1, Math.ceil(dados.total / LIMITE));
            if (!dados.itens.length && dados.total > 0 && state.pagina > ultima) { state.pagina = ultima; busy = false; return carregar({ anunciar }); }
            const trocou = state.campanha !== dados.campanha.id;
            state.dados = dados; state.campanha = dados.campanha.id; state.cicloId = dados.campanha.id_ciclo;
            if (trocou) state.selecionados.clear();
            const escolha = $('pj-campanha');
            if (dados.campanhas.length > 1) {
                escolha.replaceChildren(...dados.campanhas.map(c => el('option', { value: c.id, text: `${c.nome} (${c.codigo || ''})` })));
                escolha.value = state.campanha; escolha.hidden = false;
            } else escolha.hidden = true;
            render();
            if (anunciar) status.textContent = dados.total === 1 ? '1 projeto encontrado.' : `${dados.total} projetos encontrados.`;
        } catch (e) {
            if (minha !== seq || e.message === 'sessão') return;
            carregando(false); $('pj-tabela').hidden = true; $('pj-vazio').hidden = true;
            if (state.dados === null) $('pj-resumo').textContent = '';
            showError(e.status === 403 ? 'Sua conta não pode ver os projetos desta campanha.' : e.status === 404 ? 'A campanha não foi encontrada. Atualize a página.' : e.message);
        } finally { if (minha === seq) busy = false; }
    }
    function refiltrar(opcoes) { state.pagina = 1; return carregar(opcoes); }

    // ───────────── filtros ─────────────
    $('pj-busca').addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => { const q = $('pj-busca').value.trim(); if (q !== state.q) { state.q = q; state.projeto = ''; refiltrar({ anunciar: true }); } }, ESPERA_BUSCA);
    });
    $('pj-etapas').addEventListener('click', event => {
        const botao = event.target?.closest ? event.target.closest('button') : event.target;
        if (!botao || botao.dataset?.etapa === undefined) return;
        if ((botao.dataset.etapa || '') === state.etapa) return;
        state.etapa = botao.dataset.etapa || ''; refiltrar({ anunciar: true });
    });
    $('pj-campanha').addEventListener('change', () => {
        state.campanha = $('pj-campanha').value || null; state.turma = ''; state.orientador = ''; state.projeto = '';
        pickers.turma?.clear(); pickers.orientador?.clear(); state.selecionados.clear(); refiltrar({ anunciar: true });
    });
    $('pj-anterior').addEventListener('click', () => { if (state.pagina > 1) { state.pagina -= 1; carregar(); } });
    $('pj-proxima').addEventListener('click', () => { state.pagina += 1; carregar(); });
    function limparFiltros() {
        clearTimeout(timer); $('pj-busca').value = ''; state.q = ''; state.etapa = ''; state.turma = ''; state.orientador = ''; state.projeto = '';
        pickers.turma?.clear(); pickers.orientador?.clear(); refiltrar({ anunciar: true });
    }
    $('pj-limpar-filtros').addEventListener('click', limparFiltros);
    $('pj-vazio-limpar').addEventListener('click', limparFiltros);

    // Seletores (F2-A): turma do ciclo e orientador da campanha. O que aparece quem decide é o servidor.
    async function buscar(path, signal) {
        const itens = await request(path, { signal }); return itens;
    }
    function ligarSeletores() {
        if (!window.MetisPicker) return;
        const q = texto => `q=${encodeURIComponent(texto)}`;
        const turma = $('pj-turma-picker'), orient = $('pj-orient-picker');
        if (turma?.querySelector) pickers.turma = window.MetisPicker.attach(turma, { label: 'Turma', listLabel: 'Turmas do ciclo', avatar: false, minChars: 0,
            search: (texto, { signal }) => buscar(`/api/busca/catalogo/turmas?ciclo=${encodeURIComponent(state.cicloId || '')}&${q(texto)}`, signal),
            onSelect: item => { state.turma = item.id; refiltrar({ anunciar: true }); }, onClear: () => { if (state.turma) { state.turma = ''; refiltrar({ anunciar: true }); } } });
        if (orient?.querySelector) pickers.orientador = window.MetisPicker.attach(orient, { label: 'Orientador', listLabel: 'Orientadores encontrados',
            search: (texto, { signal }) => buscar(`/api/busca/professores?campanha=${encodeURIComponent(state.campanha || '')}&${q(texto)}`, signal),
            onSelect: item => { state.orientador = item.id; refiltrar({ anunciar: true }); }, onClear: () => { if (state.orientador) { state.orientador = ''; refiltrar({ anunciar: true }); } } });
    }

    // F4-A: a busca da paleta abre /projects-admin?campanha=<id>&projeto=<id> (só ids no endereço).
    // F4-R2 (I-1/M-4): a lista filtra pelo id do projeto (GET …?projeto=<id>, migração 109); o nome do aluno não vai ao
    // endereço da API nem fica guardado na aba. A chave antiga da aba é apagada se ainda existir. O servidor decide o que
    // a conta vê: um id de outra campanha ou sem acesso dá a lista vazia, com "Limpar filtros".
    function alvoDaBusca() {
        const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        let params;
        try { const aba = window.sessionStorage; if (aba) aba.removeItem('metis.paleta.alvo'); } catch { /* sem aba */ }
        try { params = new URLSearchParams(window.location.search || ''); } catch { return null; }
        const campanha = params.get('campanha'), projeto = params.get('projeto');
        if (campanha && UUID.test(campanha)) state.campanha = campanha.toLowerCase();
        if (!projeto || !UUID.test(projeto)) return null;
        const alvo = projeto.toLowerCase();
        state.projeto = alvo;
        return alvo;
    }

    try {
        // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis).
        if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) { $('pj-resumo').textContent = ''; carregando(false); return; }
        client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        ligarSeletores();
        const alvo = alvoDaBusca();
        await carregar();
        // F4-A: o trabalho escolhido na busca da paleta abre na gaveta, se está na página carregada.
        if (alvo) { const item = state.dados?.itens?.find(i => i.id_projeto === alvo); if (item) abrirGaveta(item, $('pj-busca')); }
    } catch (e) {
        if (e.message === 'sessão') return;
        carregando(false); $('pj-resumo').textContent = ''; showError(e.message);
    }
    void busy;
})();
