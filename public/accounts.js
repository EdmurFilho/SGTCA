'use strict';
// 066 + F3-A: contas de usuários (secretaria). Todo o controle de permissão é do servidor; esta página só monta pedidos.
// Lista paginada no servidor (GET /api/accounts/list: página, total e contagens numa consulta), gaveta com o histórico
// da conta em frases, seleção em massa (repete as ações de uma conta, uma a uma; cada uma fica na Auditoria) e
// criação em diálogo. Senhas temporárias são mostradas uma única vez e nunca são gravadas no navegador.
window.sgtcaAccountsReady = (async function () {
    const $ = id => document.getElementById(id);
    const TYPE_LABEL = { aluno: 'Aluno', professor: 'Professor', avaliador: 'Avaliador externo', admin: 'Equipe de gestão' };
    const ORIGEM = { cadastro: 'Cadastro individual', importacao: 'Importação de planilha', redefinicao: 'Cadastro anterior', inicializacao: 'Cadastro anterior', legado: 'Cadastro anterior' };
    const LIMITE = 20, ESPERA_BUSCA = 300, MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    const error = $('acc-error'), status = $('acc-status');

    // ───────────── funções puras (testadas em tests/accounts-ui.test.js) ─────────────
    function dataHora(value) {
        const t = Date.parse(value); if (!Number.isFinite(t)) return '';
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' })
            .formatToParts(new Date(t)).map(x => [x.type, x.value]));
        const hora = Number(p.minute) === 0 ? `${Number(p.hour)}h` : `${Number(p.hour)}h${p.minute}`;
        return `${Number(p.day)} ${MESES[Number(p.month) - 1]}, ${hora}`;
    }
    // O histórico vem do servidor como código + dados; aqui vira uma frase. Código desconhecido não some: vira frase genérica.
    // Devolve { texto, destaque, motivo, icone, tom }: o nome de quem fez vai em destaque (<strong>) e a justificativa em linha própria.
    function frase(item) {
        const ator = item.ator || 'uma conta que não existe mais', por = item.atorEhAConta ? 'pela própria pessoa' : `por ${ator}`;
        const campos = Array.isArray(item.campos) ? item.campos : [];
        const campo = campos.includes('nome') && campos.includes('email') ? 'Nome e e-mail alterados' : campos.includes('email') ? 'E-mail alterado' : campos.includes('nome') ? 'Nome alterado' : 'Dados da conta alterados';
        const funcao = item.funcao ? ` “${item.funcao}”` : '';
        switch (item.acao) {
            case 'conta.criada': return { antes: `Conta criada${item.tipo && TYPE_LABEL[item.tipo] ? ` (${TYPE_LABEL[item.tipo].toLowerCase()})` : ''}${item.origem === 'importacao' ? ', por planilha,' : ''} `, ator: por, icone: 'user-plus', tom: '' };
            case 'conta.atualizada': return { antes: `${campo} `, ator: por, icone: 'pencil', tom: '' };
            case 'conta.desativada': return { antes: 'Conta desativada ', ator: por, icone: 'lock', tom: 'danger', motivo: item.motivo };
            case 'conta.reativada': return { antes: 'Conta reativada ', ator: por, icone: 'rotate-ccw', tom: 'ok', motivo: item.motivo };
            case 'conta.acesso_redefinido': return { antes: 'Acesso redefinido, com nova senha temporária, ', ator: por, icone: 'key-round', tom: 'advance' };
            case 'conta.senha_alterada': return item.senhaObrigatoria
                ? { antes: 'Primeiro acesso: a senha temporária foi trocada', ator: '', icone: 'badge-check', tom: 'ok' }
                : { antes: 'Senha trocada', ator: item.atorEhAConta ? ' pela própria pessoa' : ` ${por}`, icone: 'key-round', tom: '' };
            case 'conta.mfa_redefinida': return { antes: 'Verificação em duas etapas redefinida ', ator: por, icone: 'shield-check', tom: 'advance' };
            case 'conta.sessoes_encerradas': return { antes: 'Sessões abertas encerradas ', ator: por, icone: 'log-out', tom: '' };
            case 'conta.excluida': return { antes: 'Conta excluída ', ator: por, icone: 'trash-2', tom: 'danger' };
            case 'funcao.concedida': return { antes: `Função${funcao} concedida `, ator: por, icone: 'badge-check', tom: 'action' };
            case 'funcao.revogada': return { antes: `Função${funcao} retirada `, ator: por, icone: 'circle', tom: '' };
            default: return { antes: 'Outra alteração registrada na conta ', ator: por, icone: 'circle', tom: '' };
        }
    }
    function textoFrase(f) { return `${f.antes}${f.ator}`.replace(/\s+/g, ' ').trim(); }
    // F3-R2 (M-3): como em reports.js, tabulação e retorno de carro no início também são neutralizados (nunca viram fórmula).
    function csvCell(value) { const v = String(value ?? ''); return /[";\n\r\t]/.test(v) || /^[=+\-@\t\r]/.test(v) ? `"${v.replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""')}"` : v; }
    function iniciais(nome) {
        const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
        return ((partes[0]?.[0] || '') + (partes.length > 1 ? partes[partes.length - 1][0] : '')).toUpperCase() || '?';
    }
    // Quais contas a ação em massa alcança e por que as outras ficam de fora (o servidor ainda decide cada uma).
    function aplicavel(acao, conta) {
        if (!conta.gerenciavel) return 'Só o gestor de permissões altera esta conta.';
        if (acao === 'on' && conta.ativo) return 'A conta já está ativa.';
        if ((acao === 'off' || acao === 'reset') && !conta.ativo) return acao === 'off' ? 'A conta já está desativada.' : 'Reative a conta antes de redefinir o acesso.';
        return null;
    }
    const helpersExtra = {};
    window.sgtcaAccountsHelpers = Object.freeze({ frase, textoFrase, dataHora, csvCell, iniciais, aplicavel, extra: helpersExtra });

    // ───────────── estado e utilidades ─────────────
    let client, owner, editing = null, reasonAction = null, importacao = null, importSeq = 0, importRodando = false;
    let openDialogId = null, dialogOpener = null, confirmAnswer = null, seq = 0, timer = null, drawerOpener = null, reabrir = null, drawerSeq = 0;
    let lote = { rodando: false, senhas: [] };
    // F3-R2 (M-4): o endereço temporário (Blob) do arquivo de senhas só existe durante o download: é criado no clique e
    // revogado logo depois. Entre um clique e outro, e depois de fechar, nenhum endereço com as senhas fica vivo.
    const REVOGAR_MS = 1000; // tempo para o navegador começar a ler o arquivo
    function baixarAoClicar(link, conteudo) {
        link.setAttribute('href', '#');
        link.addEventListener('click', event => {
            const texto = conteudo();
            if (!texto) { event?.preventDefault?.(); return; }
            const url = URL.createObjectURL(new Blob(['﻿' + texto], { type: 'text/csv;charset=utf-8' }));
            link.setAttribute('href', url);
            setTimeout(() => { URL.revokeObjectURL(url); link.setAttribute('href', '#'); }, REVOGAR_MS);
        });
    }
    let loteCsv = null;
    const state = { search: '', tipo: '', situacao: '', pagina: 1, dados: null, selecionados: new Map(), limiteLote: 50, limiteImportacao: { linhas: 500, kb: 1024 }, gaveta: null };

    // Diálogos (.scrim > .dialog, o id fica no .scrim): um por vez; Esc e clique no fundo cancelam;
    // Tab circula dentro; ao fechar, o foco volta para quem abriu. A gaveta fica escondida enquanto há diálogo
    // (ela é mais alta que o fundo escurecido) e volta, com os dados atualizados, quando o diálogo fecha.
    function openDialog(id, focusTarget) {
        if (openDialogId && openDialogId !== id) closeDialog(openDialogId, false);
        if (openDialogId !== id) dialogOpener = document.activeElement || null;
        if (!$('acc-gaveta').hidden) { reabrir = state.gaveta?.id || null; hideDrawer(false, true); }
        openDialogId = id;
        const dialogError = $(`${id}-error`); if (dialogError) dialogError.textContent = '';
        $(id).hidden = false;
        (focusTarget || $(id).querySelector?.('.dialog'))?.focus?.();
    }
    function closeDialog(id, restoreFocus = true) {
        $(id).hidden = true;
        if (openDialogId !== id) return;
        openDialogId = null;
        const opener = dialogOpener; dialogOpener = null;
        if (restoreFocus && reabrir) { const alvo = reabrir; reabrir = null; showDrawer(alvo, null); return; }
        if (restoreFocus && opener && opener.isConnected !== false) opener.focus?.();
    }
    function focusables(scrim) {
        return [...(scrim.querySelectorAll?.('button, input, select, textarea, a[href]') || [])].filter(node => !node.disabled && !node.hidden && !node.closest?.('[hidden]'));
    }
    const cancelDialog = {
        'acc-create': () => { if (!creatingAccount) closeDialog('acc-create'); },
        'acc-importar': () => { if (importRodando) return; limparImportacao(); closeDialog('acc-importar'); }, // não fecha no meio da importação
        'acc-edit': () => { editing = null; closeDialog('acc-edit'); },
        'acc-reason': () => { reasonAction = null; closeDialog('acc-reason'); },
        'acc-confirm': () => answerConfirm(false),
        'acc-lote': () => { if (!lote.rodando) fecharLote(); },
    };
    for (const id of Object.keys(cancelDialog)) {
        const scrim = $(id);
        scrim.addEventListener('click', event => { if (event.target === scrim) cancelDialog[id](); });
        scrim.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); cancelDialog[id](); return; }
            if (event.key !== 'Tab') return;
            const list = focusables(scrim); if (!list.length) return;
            const first = list[0], last = list[list.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        });
    }
    // Confirmação (substitui window.confirm): devolve true só com o botão de confirmar.
    function confirmAction(title, message, okLabel) {
        if (confirmAnswer) confirmAnswer(false);
        $('acc-confirm-title').textContent = title;
        $('acc-confirm-text').textContent = message;
        $('acc-confirm-ok').textContent = okLabel;
        return new Promise(resolve => { confirmAnswer = resolve; openDialog('acc-confirm', $('acc-confirm-cancel')); });
    }
    function answerConfirm(value) {
        const resolve = confirmAnswer; confirmAnswer = null;
        closeDialog('acc-confirm');
        if (resolve) resolve(value);
    }
    $('acc-confirm-ok').addEventListener('click', () => answerConfirm(true));
    $('acc-confirm-cancel').addEventListener('click', () => answerConfirm(false));

    // Com um diálogo aberto, o erro aparece dentro dele (o aviso da página fica atrás do fundo escurecido).
    function showError(message) {
        const target = (openDialogId && $(`${openDialogId}-error`)) || error;
        if (target !== error) error.textContent = '';
        target.textContent = message || ''; if (message) target.focus?.();
    }
    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (value == null) continue;
            if (key === 'className') node.className = value; else if (key === 'text') node.textContent = value; else node.setAttribute(key, value);
        }
        for (const child of children) if (child != null) node.append(child);
        return node;
    }
    function icone(nome, small = true) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS ? document.createElementNS(ns, 'svg') : document.createElement('svg');
        svg.setAttribute('class', small ? 'i i--sm' : 'i'); svg.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS ? document.createElementNS(ns, 'use') : document.createElement('use');
        use.setAttribute('href', `/assets/metis-icons.svg#${nome}`); svg.append(use); return svg;
    }
    async function session() {
        const result = await client.auth.getSession(), value = result.data?.session;
        if (result.error || !value?.access_token || (owner && owner !== value.user?.id)) { window.location.href = '/'; throw new Error('sessão'); }
        owner = value.user.id; return value;
    }
    async function api(path, { method = 'GET', body } = {}) {
        const auth = await session();
        const headers = { Authorization: `Bearer ${auth.access_token}` };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(path, { method, headers, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body) });
        let payload = null; try { payload = await response.json(); } catch { /* sem corpo */ }
        if (response.status === 401) { window.location.href = '/'; throw new Error('sessão'); }
        if (response.status === 403 && payload?.code === 'PASSWORD_CHANGE_REQUIRED') { window.location.href = '/password'; throw new Error('sessão'); }
        if (response.status === 403 && payload?.code === 'MFA_REQUIRED') { window.location.href = '/mfa'; throw new Error('sessão'); }
        if (!response.ok) {
            const message = payload?.code === 'CONTA_REGISTRO_INCERTO'
                ? 'Confira se a conta aparece na lista antes de tentar criar novamente. Se estiver cadastrada, redefina o acesso.'
                : typeof payload?.error === 'string' && response.status < 500 ? payload.error : 'O serviço está indisponível. Tente novamente.';
            const failure = new Error(message); failure.status = response.status; failure.code = payload?.code; throw failure;
        }
        return payload?.data;
    }
    function guard(task) {
        return async (...args) => {
            showError('');
            try { await task(...args); } catch (e) { if (e.message !== 'sessão') { status.textContent = ''; showError(e.message); } }
        };
    }

    // Senha temporária: exibida uma vez, apagada da tela quando a pessoa confirma.
    function showSecret(description, value) {
        $('acc-secret-text').textContent = description;
        $('acc-secret-value').textContent = value;
        $('acc-secret').hidden = false;
        $('acc-secret').scrollIntoView?.({ block: 'center' });
    }
    function hideSecret() { $('acc-secret-value').textContent = ''; $('acc-secret-text').textContent = ''; $('acc-secret').hidden = true; }
    $('acc-secret-hide').addEventListener('click', hideSecret);
    $('acc-secret-copy').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText($('acc-secret-value').textContent); status.textContent = 'Senha copiada.'; }
        catch { status.textContent = 'Não foi possível copiar; selecione e copie manualmente.'; }
    });

    // ───────────── lista ─────────────
    function chips(conta) {
        return el('div', { className: 'chips chips--tight' },
            el('span', { className: conta.ativo ? 'chip chip--ok' : 'chip chip--danger', text: conta.ativo ? 'Ativa' : 'Desativada' }),
            conta.trocaSenhaPendente ? el('span', { className: 'chip chip--warn', text: 'Senha temporária' }) : null,
            conta.privilegiada ? el('span', { className: 'chip chip--action', text: 'Conta de gestão' }) : null);
    }
    function linha(conta) {
        const marcado = state.selecionados.has(conta.id);
        const caixa = el('input', { type: 'checkbox', 'aria-label': conta.gerenciavel ? `Selecionar ${conta.nome}` : `${conta.nome}: só o gestor de permissões altera esta conta` });
        caixa.setAttribute('data-id', conta.id); caixa.checked = marcado; caixa.disabled = !conta.gerenciavel;
        const nome = el('button', { className: 'link', type: 'button', text: conta.nome, 'aria-haspopup': 'dialog' });
        nome.addEventListener('click', () => showDrawer(conta.id, nome));
        const detalhes = el('button', { className: 'iconbtn', type: 'button', 'aria-label': `Abrir os detalhes de ${conta.nome}`, 'aria-haspopup': 'dialog' }, icone('chevron-right', false));
        detalhes.addEventListener('click', () => showDrawer(conta.id, detalhes));
        const tr = el('tr', { 'aria-selected': String(marcado) },
            el('td', { className: 't-min c-check', 'data-label': 'Selecionar' }, el('label', { className: 'check' }, caixa)),
            el('td', { className: 'c-pessoa', 'data-label': 'Pessoa' }, nome, el('span', { className: 'acc-email', text: conta.email })),
            el('td', { className: 'c-tipo', 'data-label': 'Tipo', text: TYPE_LABEL[conta.tipo] || conta.tipo }),
            el('td', { className: 'c-turma', 'data-label': 'Turma', text: conta.turma || '—' }),
            el('td', { className: 'c-situ', 'data-label': 'Situação' }, chips(conta)),
            el('td', { className: 't-min t-right c-menu', 'data-label': 'Detalhes' }, detalhes));
        caixa.addEventListener('change', () => {
            if (caixa.checked) {
                if (state.selecionados.size >= state.limiteLote) { caixa.checked = false; status.textContent = `Selecione até ${state.limiteLote} contas por vez.`; return; }
                state.selecionados.set(conta.id, conta);
            } else state.selecionados.delete(conta.id);
            tr.setAttribute('aria-selected', String(caixa.checked)); atualizarSelecao();
        });
        return tr;
    }
    function caixasDaPagina() { return [...($('acc-list').querySelectorAll?.('input[type=checkbox]') || [])]; }
    function atualizarSelecao() {
        const n = state.selecionados.size;
        $('acc-bulk-bar').hidden = n === 0;
        $('acc-bulk-n').textContent = n === 1 ? '1 selecionada' : `${n} selecionadas`;
        const habilitadas = caixasDaPagina().filter(c => !c.disabled);
        $('acc-marcar').checked = habilitadas.length > 0 && habilitadas.every(c => c.checked);
    }
    $('acc-marcar').addEventListener('change', () => {
        const marcar = $('acc-marcar').checked, contas = state.dados?.contas || [];
        let cheio = false;
        for (const caixa of caixasDaPagina()) {
            const conta = contas.find(c => c.id === caixa.getAttribute('data-id')); if (!conta || caixa.disabled) continue;
            if (marcar && !state.selecionados.has(conta.id) && state.selecionados.size >= state.limiteLote) { cheio = true; caixa.checked = false; continue; }
            caixa.checked = marcar;
            if (marcar) state.selecionados.set(conta.id, conta); else state.selecionados.delete(conta.id);
            caixa.parentNode?.parentNode?.parentNode?.setAttribute?.('aria-selected', String(marcar));
        }
        if (cheio) status.textContent = `Selecione até ${state.limiteLote} contas por vez.`;
        atualizarSelecao();
    });
    function limparSelecao() {
        state.selecionados.clear();
        for (const caixa of caixasDaPagina()) { caixa.checked = false; caixa.parentNode?.parentNode?.parentNode?.setAttribute?.('aria-selected', 'false'); }
        atualizarSelecao();
    }
    $('acc-bulk-clear').addEventListener('click', limparSelecao);

    function filtrando() { return Boolean(state.search || state.tipo || state.situacao); }
    function carregando(on) { $('acc-carregando').hidden = !on; if (on) { $('acc-tabela').hidden = true; $('acc-vazio').hidden = true; } }
    function render() {
        const d = state.dados, paginas = Math.max(1, Math.ceil(d.total / LIMITE));
        $('acc-resumo').textContent = `${d.resumo.contas === 1 ? '1 conta' : `${d.resumo.contas} contas`}${d.resumo.pendentes ? ` · ${d.resumo.pendentes === 1 ? '1 aguardando' : `${d.resumo.pendentes} aguardando`} a troca da senha temporária` : ''}`;
        for (const b of $('acc-tipos').querySelectorAll?.('button') || []) {
            b.setAttribute('aria-pressed', String((b.dataset?.tipo || '') === state.tipo));
            const num = b.querySelector?.('.num'); if (num) num.textContent = String(d.contagens.tipo[b.dataset?.tipo || 'todas'] ?? 0);
        }
        const nomes = { '': 'Todas as situações', ativa: 'Ativa', pendente: 'Com senha temporária', desativada: 'Desativada' };
        for (const option of $('acc-situacao').querySelectorAll?.('option') || []) {
            const chave = option.getAttribute?.('value') ?? option.value;
            option.textContent = `${nomes[chave]} (${d.contagens.situacao[chave || 'todas'] ?? 0})`;
        }
        $('acc-limpar-filtros').hidden = !filtrando();
        carregando(false);
        const corpo = $('acc-list'); corpo.replaceChildren();
        if (!d.contas.length) {
            $('acc-tabela').hidden = true; $('acc-vazio').hidden = false;
            const com = filtrando();
            $('acc-vazio-t').textContent = state.search ? `Nenhuma conta com “${state.search}”` : com ? 'Nenhuma conta com esses filtros' : 'Nenhuma conta cadastrada';
            $('acc-vazio-p').textContent = com ? 'Confira a grafia do nome ou do e-mail, ou tire algum filtro.' : 'Use “Nova conta” no alto da página para criar a primeira.';
            $('acc-vazio-limpar').hidden = !com;
        } else {
            $('acc-vazio').hidden = true; $('acc-tabela').hidden = false;
            for (const conta of d.contas) { if (state.selecionados.has(conta.id)) state.selecionados.set(conta.id, conta); corpo.append(linha(conta)); }
            const ini = (d.pagina - 1) * LIMITE + 1;
            $('acc-faixa').textContent = `${ini}–${ini + d.contas.length - 1} de ${d.total}`;
            $('acc-pagina').textContent = `Página ${d.pagina} de ${paginas}`;
        }
        $('acc-anterior').disabled = d.pagina <= 1; $('acc-proxima').disabled = d.pagina >= paginas;
        if (d.podeCriarEquipe && !$('acc-new-type').querySelector?.('option[value="admin"]')) $('acc-new-type').append(el('option', { value: 'admin', text: TYPE_LABEL.admin }));
        atualizarSelecao();
    }
    async function load({ anunciar = false } = {}) {
        const minha = ++seq; carregando(true);
        status.textContent = 'Carregando…';
        try {
            const params = new URLSearchParams({ pagina: String(state.pagina), limite: String(LIMITE) });
            if (state.search) params.set('search', state.search);
            if (state.tipo) params.set('tipo', state.tipo);
            if (state.situacao) params.set('situacao', state.situacao);
            const dados = await api(`/api/accounts/list?${params}`);
            if (minha !== seq) return; // outra consulta mais nova já saiu: só a última vale
            const ultima = Math.max(1, Math.ceil(dados.total / LIMITE));
            if (!dados.contas.length && dados.total > 0 && state.pagina > ultima) { state.pagina = ultima; return load({ anunciar }); }
            state.dados = dados; state.limiteLote = Number.isInteger(dados.limiteLote) && dados.limiteLote > 0 ? dados.limiteLote : 50;
            if (Number.isInteger(dados.limiteImportacao?.linhas) && Number.isInteger(dados.limiteImportacao?.kb)) { state.limiteImportacao = dados.limiteImportacao; $('acc-import-limites').textContent = `${dados.limiteImportacao.linhas} linhas e ${tamanho(dados.limiteImportacao.kb)}`; }
            render();
            status.textContent = anunciar ? (dados.total === 1 ? '1 conta encontrada.' : `${dados.total} contas encontradas.`) : '';
        } catch (e) {
            if (minha !== seq) return;
            carregando(false); throw e;
        }
    }
    const recarregar = opcoes => load(opcoes);
    function refiltrar(opcoes) { state.pagina = 1; return guard(() => load(opcoes))(); }

    $('acc-search-form').addEventListener('submit', guard(async event => {
        event.preventDefault(); clearTimeout(timer);
        state.search = $('acc-search').value.trim(); state.pagina = 1; await load({ anunciar: true });
    }));
    $('acc-search').addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => { const q = $('acc-search').value.trim(); if (q !== state.search) { state.search = q; refiltrar({ anunciar: true }); } }, ESPERA_BUSCA);
    });
    $('acc-tipos').addEventListener('click', event => {
        const botao = event.target?.closest ? event.target.closest('button') : event.target;
        if (!botao || botao.dataset?.tipo === undefined || (botao.dataset.tipo || '') === state.tipo) return;
        state.tipo = botao.dataset.tipo || ''; refiltrar({ anunciar: true });
    });
    $('acc-situacao').addEventListener('change', () => { state.situacao = $('acc-situacao').value || ''; refiltrar({ anunciar: true }); });
    $('acc-anterior').addEventListener('click', () => { if (state.pagina > 1) { state.pagina -= 1; guard(() => load())(); } });
    $('acc-proxima').addEventListener('click', () => { state.pagina += 1; guard(() => load())(); });
    function limparFiltros() {
        clearTimeout(timer); $('acc-search').value = ''; $('acc-situacao').value = '';
        state.search = ''; state.tipo = ''; state.situacao = ''; refiltrar({ anunciar: true });
    }
    $('acc-limpar-filtros').addEventListener('click', limparFiltros);
    $('acc-vazio-limpar').addEventListener('click', limparFiltros);

    // ───────────── gaveta ─────────────
    let enrollmentEdit = null, savingEnrollment = false, enrollmentRequest = 0;
    function resetEnrollmentEditor(account = null) {
        enrollmentRequest++;
        enrollmentEdit = null;
        $('acc-g-edit-class').hidden = !(account?.gerenciavel && account.ativo && account.tipo === 'aluno');
        $('acc-g-class-form').hidden = true;
        $('acc-g-class').replaceChildren();
        $('acc-g-class-status').textContent = '';
    }
    // temporaria: a gaveta só sai da frente de um diálogo e volta depois (mantém quem a abriu, para devolver o foco no fim).
    function hideDrawer(restoreFocus = true, temporaria = false) {
        if ($('acc-gaveta').hidden) return;
        $('acc-gaveta').hidden = true; drawerSeq++;
        resetEnrollmentEditor();
        if (temporaria) return;
        const o = drawerOpener; drawerOpener = null; if (restoreFocus && o && o.isConnected !== false) o.focus?.();
    }
    function par(lista, rotulo, valor) { lista.append(el('dt', { text: rotulo }), typeof valor === 'string' ? el('dd', { text: valor }) : el('dd', {}, valor)); }
    function desenharGaveta(d) {
        state.gaveta = d;
        $('acc-g-nome').textContent = d.nome; $('acc-g-email').textContent = d.email; $('acc-g-avatar').textContent = iniciais(d.nome);
        const dados = $('acc-g-dados'); dados.replaceChildren();
        par(dados, 'Tipo', TYPE_LABEL[d.tipo] || d.tipo);
        if (d.turma) par(dados, 'Turma', d.turma);
        par(dados, 'Situação', chips(d));
        if (d.origem) par(dados, 'Como foi criada', ORIGEM[d.origem] || 'Cadastro anterior');
        const hist = $('acc-g-hist'); hist.replaceChildren();
        $('acc-g-hist-vazio').hidden = d.historico.length > 0;
        for (const item of d.historico) {
            const f = frase(item);
            const texto = el('p', {}, document.createTextNode(f.antes), f.ator ? el('strong', { text: f.ator }) : null);
            if (f.motivo) texto.append(el('span', { className: 'acc-g-motivo', text: `Justificativa: ${f.motivo}` }));
            hist.append(el('div', { className: 'feed__item' },
                el('span', { className: `feed__icon${f.tom ? ` feed__icon--${f.tom}` : ''}` }, icone(f.icone)), texto,
                el('span', { className: 'feed__time', text: dataHora(item.quando) })));
        }
        const pode = d.gerenciavel;
        $('acc-g-nota').hidden = pode;
        for (const id of ['acc-g-edit', 'acc-g-reset', 'acc-g-mfa', 'acc-g-toggle']) $(id).hidden = !pode;
        $('acc-g-reset').hidden = !pode || !d.ativo; $('acc-g-mfa').hidden = !pode || !d.ativo;
        $('acc-g-toggle-t').textContent = d.ativo ? 'Desativar conta' : 'Reativar conta';
        $('acc-g-toggle').className = d.ativo ? 'btn btn--wide btn--danger-soft' : 'btn btn--wide';
    }
    async function showDrawer(id, origem) {
        if (origem) drawerOpener = origem;
        const minha = ++drawerSeq, atual = state.dados?.contas?.find(c => c.id === id) || state.selecionados.get(id);
        $('acc-g-erro').hidden = true;
        if (atual) desenharGaveta({ ...atual, historico: [], origem: null, gerenciavel: false });
        else {
            $('acc-g-nome').textContent = 'Detalhes da conta';
            for (const field of ['acc-g-email', 'acc-g-avatar']) $(field).textContent = '';
            for (const field of ['acc-g-dados', 'acc-g-hist']) $(field).replaceChildren();
            for (const action of ['acc-g-nota', 'acc-g-edit', 'acc-g-reset', 'acc-g-mfa', 'acc-g-toggle']) $(action).hidden = true;
        }
        $('acc-g-nota').hidden = true;
        state.gaveta = null;
        resetEnrollmentEditor();
        $('acc-g-hist-vazio').hidden = true;
        $('acc-gaveta').hidden = false; $('acc-g-fechar').focus?.();
        try {
            const d = await api(`/api/accounts/${encodeURIComponent(id)}/detail`);
            if (minha !== drawerSeq) return;
            desenharGaveta(d);
            resetEnrollmentEditor(d);
        } catch (e) {
            if (minha !== drawerSeq || e.message === 'sessão') return;
            $('acc-g-erro').textContent = e.status === 404 ? 'Esta conta não existe mais. Atualize a lista.' : `Não foi possível carregar o histórico. ${e.message}`; $('acc-g-erro').hidden = false;
        }
    }
    $('acc-g-fechar').addEventListener('click', () => { state.gaveta = null; hideDrawer(); });
    $('acc-gaveta').addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); state.gaveta = null; hideDrawer(); } });
    const daGaveta = acao => guard(() => { const conta = state.gaveta; if (conta) return acao(conta); });
    $('acc-g-edit').addEventListener('click', daGaveta(conta => openEdit(conta)));
    $('acc-g-reset').addEventListener('click', daGaveta(conta => resetAccess(conta)));
    $('acc-g-mfa').addEventListener('click', daGaveta(conta => resetMfa(conta)));
    $('acc-g-toggle').addEventListener('click', daGaveta(conta => openReason(conta, !conta.ativo)));
    const enrollmentSelect = $('acc-g-class');
    const enrollmentSave = $('acc-g-class-save');
    const enrollmentStatus = $('acc-g-class-status');
    function syncEnrollmentSave() {
        enrollmentSave.disabled = savingEnrollment || !enrollmentEdit || !enrollmentSelect.value
            || enrollmentSelect.value === enrollmentEdit.idTurma;
    }
    $('acc-g-edit-class').addEventListener('click', async () => {
        const account = state.gaveta;
        if (!account?.gerenciavel || account.tipo !== 'aluno' || !account.ativo) return;
        const seq = ++enrollmentRequest;
        $('acc-g-edit-class').hidden = true;
        $('acc-g-class-form').hidden = false;
        enrollmentSelect.disabled = true;
        enrollmentStatus.textContent = 'Carregando turmas…';
        syncEnrollmentSave();
        $('acc-g-class-cancel').focus?.();
        try {
            const data = await api(`/api/accounts/${encodeURIComponent(account.id)}/turma`);
            if (seq !== enrollmentRequest) return;
            enrollmentEdit = data;
            enrollmentSelect.replaceChildren(el('option', { text: 'Selecione a turma', value: '' }));
            for (const turma of data.turmas) enrollmentSelect.append(el('option', { text: turma.rotulo, value: turma.id }));
            enrollmentSelect.value = data.turmas.some(turma => turma.id === data.idTurma) ? data.idTurma : '';
            enrollmentSelect.disabled = !data.turmas.length;
            enrollmentStatus.textContent = data.turmas.length ? '' : 'Nenhuma turma disponível.';
            if (!enrollmentSelect.disabled) enrollmentSelect.focus?.();
        } catch (e) {
            if (seq === enrollmentRequest && e.message !== 'sessão') enrollmentStatus.textContent = e.message;
        }
    });
    enrollmentSelect.addEventListener('change', syncEnrollmentSave);
    $('acc-g-class-cancel').addEventListener('click', () => {
        if (savingEnrollment) return;
        resetEnrollmentEditor(state.gaveta);
        $('acc-g-edit-class').focus?.();
    });
    $('acc-g-class-form').addEventListener('submit', async event => {
        event.preventDefault();
        const account = state.gaveta;
        if (savingEnrollment || !account || !enrollmentEdit || enrollmentSave.disabled) return;
        const seq = drawerSeq;
        const idTurma = enrollmentSelect.value;
        savingEnrollment = true;
        enrollmentSelect.disabled = true;
        $('acc-g-class-cancel').disabled = true;
        enrollmentStatus.textContent = 'Salvando turma…';
        syncEnrollmentSave();
        try {
            await api(`/api/accounts/${encodeURIComponent(account.id)}/turma`, {
                method: 'PATCH', body: { idTurma, idVinculo: enrollmentEdit.idVinculo }
            });
            if (seq === drawerSeq) await showDrawer(account.id, null);
            await load();
            status.textContent = 'Turma atualizada.';
        } catch (e) {
            if (seq !== drawerSeq || e.message === 'sessão') return;
            enrollmentStatus.textContent = e.message;
            if (['TURMAS_MATRICULA_ALTERADA', 'TURMAS_NAO_VIGENTE', 'TURMAS_DESTINO_INVALIDO'].includes(e.code)) {
                enrollmentEdit = null;
            }
        } finally {
            savingEnrollment = false;
            $('acc-g-class-cancel').disabled = false;
            if (seq === drawerSeq) enrollmentSelect.disabled = !enrollmentEdit;
            syncEnrollmentSave();
        }
    });

    // ───────────── criação (diálogo) ─────────────
    let creatingAccount = false, classRequest = 0, loadingClasses = false;
    const classSelect = $('acc-new-class');
    function syncCreateForm() {
        const student = $('acc-new-type').value === 'aluno';
        $('acc-new-class-field').hidden = !student;
        classSelect.required = student;
        classSelect.disabled = creatingAccount || !student || loadingClasses || classSelect.options.length < 2;
        $('acc-new-submit').disabled = creatingAccount || (student && (classSelect.disabled || !classSelect.value));
        $('acc-new-cancel').disabled = creatingAccount;
        $('acc-new-type').disabled = creatingAccount;
    }
    async function loadEnrollmentClasses() {
        const request = ++classRequest;
        const hint = $('acc-new-class-status'), retry = $('acc-new-class-retry');
        loadingClasses = true;
        classSelect.replaceChildren(el('option', { text: 'Selecione a turma', value: '' }));
        retry.hidden = true;
        hint.textContent = 'Carregando turmas…';
        syncCreateForm();
        try {
            const data = await api('/api/accounts/turmas');
            if (request !== classRequest || openDialogId !== 'acc-create') return;
            for (const turma of data.turmas) classSelect.append(el('option', { text: turma.rotulo, value: turma.id }));
            hint.textContent = data.turmas.length ? '' : 'Nenhuma turma disponível. Verifique o cadastro em Turmas.';
            retry.hidden = data.turmas.length > 0;
        } catch (e) {
            if (request !== classRequest || openDialogId !== 'acc-create') return;
            hint.textContent = 'Não foi possível carregar as turmas.';
            retry.hidden = false;
        } finally {
            if (request === classRequest) { loadingClasses = false; syncCreateForm(); }
        }
    }
    $('acc-open-new').addEventListener('click', () => {
        $('acc-new-name').value = ''; $('acc-new-email').value = ''; $('acc-new-type').value = 'aluno';
        openDialog('acc-create', $('acc-new-name'));
        return loadEnrollmentClasses();
    });
    $('acc-new-type').addEventListener('change', syncCreateForm);
    classSelect.addEventListener('change', syncCreateForm);
    $('acc-new-class-retry').addEventListener('click', loadEnrollmentClasses);
    $('acc-new-cancel').addEventListener('click', cancelDialog['acc-create']);
    $('acc-new').addEventListener('submit', guard(async event => {
        event.preventDefault();
        const nome = $('acc-new-name').value.trim(), email = $('acc-new-email').value.trim(), tipo = $('acc-new-type').value;
        if (creatingAccount) return;
        if (nome.length < 2 || !email.includes('@')) { showError('Informe nome e e-mail válidos.'); return; }
        const idTurma = tipo === 'aluno' ? classSelect.value : null;
        if (tipo === 'aluno' && (!idTurma || classSelect.disabled)) { showError('Selecione a turma do aluno.'); return; }
        creatingAccount = true; syncCreateForm();
        try {
            const data = await api('/api/accounts', { method: 'POST', body: { nome, email, tipo, idTurma } });
            $('acc-new-name').value = ''; $('acc-new-email').value = '';
            closeDialog('acc-create');
            showSecret(`Conta criada para ${data.conta.nome} (${data.conta.email}). Senha temporária:`, data.senhaTemporaria);
            await load();
            status.textContent = 'Conta criada.';
        } catch (e) {
            if (e.code === 'TURMAS_NAO_VIGENTE') void loadEnrollmentClasses();
            throw e;
        } finally { creatingAccount = false; syncCreateForm(); }
    }));

    // ───────────── importação por planilha (F3-B) ─────────────
    // 1) Ao escolher o arquivo, ele vai ao servidor para CONFERIR (nada é gravado): a resposta traz cada linha com "pode
    //    importar" ou o motivo, e um código de confirmação amarrado ao conteúdo exato do arquivo.
    // 2) Importar manda o MESMO arquivo, o código e os números das linhas válidas, em partes (limitePorPedido); o servidor
    //    confere tudo de novo e cria só o que continua válido. Arquivo mudado ou conferência vencida: é preciso conferir de novo.
    // Senhas temporárias aparecem só no resultado e no CSV gerado na hora; nunca ficam gravadas no navegador.
    function tamanho(kb) { return kb >= 1024 ? `${(Math.round(kb / 102.4) / 10).toLocaleString('pt-BR')} MB` : `${kb} KB`; }
    function importStatus(n) { return n === 1 ? '1 linha' : `${n} linhas`; }
    function importResumo(data) {
        if (!data.validas) return `Nenhuma das ${importStatus(data.total)} pode ser importada. Corrija a planilha e confira de novo.`;
        if (!data.comErro) return `Tudo certo: ${data.validas === 1 ? 'a conta pode ser criada' : `as ${data.validas} contas podem ser criadas`}.`;
        return `${data.validas} de ${importStatus(data.total)} ${data.validas === 1 ? 'pode ser importada' : 'podem ser importadas'}. ${data.comErro === 1 ? 'A linha com problema fica de fora' : `As ${data.comErro} linhas com problema ficam de fora`}; corrija e confira de novo se quiser ${data.comErro === 1 ? 'incluí-la' : 'incluí-las'}.`;
    }
    function partes(lista, tamanho) {
        const n = Number.isInteger(tamanho) && tamanho > 0 ? tamanho : 25, out = [];
        for (let i = 0; i < lista.length; i += n) out.push(lista.slice(i, i + n));
        return out;
    }
    const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    function base64(bytes) {
        let out = '';
        for (let i = 0; i < bytes.length; i += 3) {
            const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2], n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
            out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (b === undefined ? '=' : B64[(n >> 6) & 63]) + (c === undefined ? '=' : B64[n & 63]);
        }
        return out;
    }
    Object.assign(helpersExtra, { importResumo, partes, base64, tamanho });
    function limparImportacao() {
        importacao = null; importSeq++;
        $('acc-import-previa').hidden = true; $('acc-import-linhas').replaceChildren(); $('acc-import-resumo').textContent = '';
        $('acc-import-submit').disabled = true; $('acc-import-submit').textContent = 'Importar contas'; $('acc-import-recheck').hidden = true;
        $('acc-import-preview').textContent = 'Ao escolher o arquivo, cada linha é conferida. Nada é gravado até você confirmar.';
    }
    function erroLista(erros) { return el('ul', { className: 'acc-import-erros' }, ...erros.map(e => el('li', { text: e }))); }
    function mostrarPrevia(data) {
        const body = $('acc-import-linhas'); body.replaceChildren();
        const ordem = [...data.linhas].sort((a, b) => Number(a.ok) - Number(b.ok) || a.linha - b.linha); // problemas primeiro
        for (const linha of ordem) {
            body.append(el('tr', {}, el('td', { className: 'num', text: String(linha.linha) }), el('td', { text: linha.nome || '—' }), el('td', { text: linha.email || '—' }),
                el('td', { text: linha.tipo ? TYPE_LABEL[linha.tipo] : '—' }), el('td', { text: linha.turmaRotulo || linha.turma || '—' }),
                el('td', {}, linha.ok ? el('span', { className: 'chip chip--ok', text: 'Pode importar' }) : erroLista(linha.erros))));
        }
        $('acc-import-resumo').textContent = importResumo(data);
        $('acc-import-previa').hidden = false;
        $('acc-import-submit').disabled = !data.validas || !data.confirmacao;
        $('acc-import-submit').textContent = data.validas === 1 ? 'Importar 1 conta' : data.validas ? `Importar ${data.validas} contas` : 'Importar contas';
    }
    async function conferirArquivo() {
        limparImportacao(); $('acc-import-results').replaceChildren();
        const file = $('acc-import-file').files?.[0];
        if (!file) return;
        const seqAtual = importSeq;
        const maxKb = state.limiteImportacao.kb;
        if (file.size > maxKb * 1024) { showError(`O arquivo é grande demais (máximo de ${tamanho(maxKb)}). Divida em arquivos menores.`); return; }
        $('acc-import-preview').textContent = 'Conferindo a planilha…';
        $('acc-import-recheck').hidden = false;
        const arquivo = { nome: String(file.name || '').slice(0, 255), conteudo: base64(new Uint8Array(await file.arrayBuffer())) };
        let data;
        try { data = await api('/api/accounts/import/check', { method: 'POST', body: { arquivo } }); }
        catch (e) { if (seqAtual === importSeq) $('acc-import-preview').textContent = ''; throw e; }
        if (seqAtual !== importSeq) return; // outro arquivo foi escolhido enquanto este era conferido
        importacao = { arquivo, data };
        $('acc-import-preview').textContent = `Conferida: ${String(file.name || 'planilha')} (${data.formato === 'xlsx' ? 'Excel' : 'CSV'}, ${importStatus(data.total)}). Nada foi gravado.`;
        mostrarPrevia(data);
    }
    $('acc-open-import').addEventListener('click', () => {
        $('acc-import-results').replaceChildren(); $('acc-import-file').value = ''; limparImportacao();
        openDialog('acc-importar', $('acc-import-file'));
    });
    $('acc-importar-fechar').addEventListener('click', () => cancelDialog['acc-importar']());
    $('acc-import-file').addEventListener('change', guard(conferirArquivo));
    $('acc-import-recheck').addEventListener('click', guard(conferirArquivo));
    $('acc-import').addEventListener('submit', guard(async event => {
        event.preventDefault();
        if (!importacao?.data?.confirmacao) return;
        const { arquivo, data } = importacao;
        const porLinha = new Map(data.linhas.map(linha => [linha.linha, linha]));
        const grupos = partes(data.linhas.filter(linha => linha.ok).map(linha => linha.linha), data.limitePorPedido);
        const total = grupos.reduce((n, g) => n + g.length, 0);
        const resultados = [];
        let parada = null, auditada = true;
        $('acc-import-submit').disabled = true; $('acc-import-recheck').hidden = true; $('acc-import-file').disabled = true; $('acc-importar-fechar').disabled = true;
        importRodando = true;
        try {
            for (const grupo of grupos) {
                if (parada) { resultados.push(...grupo.map(n => ({ linha: n, ok: false, erro: 'Não processada.', codigo: 'NAO_PROCESSADA' }))); continue; }
                status.textContent = `Importando… ${resultados.length} de ${total}.`; $('acc-import-preview').textContent = status.textContent;
                try {
                    const parte = await api('/api/accounts/import', { method: 'POST', body: { arquivo, confirmacao: data.confirmacao, linhas: grupo } });
                    resultados.push(...parte.resultados);
                    if (parte.auditada === false) auditada = false; // F3-R2 (M-6)
                    if (parte.interrompida) parada = 'A importação foi interrompida (sem permissão ou serviço indisponível).';
                } catch (e) {
                    if (e.message === 'sessão') throw e;
                    parada = e.message;
                    resultados.push(...grupo.map(n => ({ linha: n, ok: false, erro: 'Não processada.', codigo: 'NAO_PROCESSADA' })));
                }
            }
        } finally { importRodando = false; $('acc-import-file').disabled = false; $('acc-importar-fechar').disabled = false; }
        const criadas = resultados.filter(item => item.ok);
        const table = el('table', { className: 'table table--flow' }, el('caption', { className: 'sr-only', text: 'Resultado da importação, linha a linha' }),
            el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Linha' }), el('th', { scope: 'col', text: 'Nome' }), el('th', { scope: 'col', text: 'Resultado' }))));
        const body = el('tbody'), csv = ['linha;nome;email;tipo;turma;senha_temporaria'];
        for (const item of resultados) {
            const origem = porLinha.get(item.linha) || {};
            let resultado;
            if (!item.ok) resultado = el('span', { className: 'chip chip--danger', text: item.erro });
            else resultado = el('span', { className: 'chip chip--ok', text: item.turma?.ok ? `Criada, na turma ${origem.turmaRotulo || origem.turma}` : 'Criada' });
            body.append(el('tr', {}, el('td', { className: 'num', text: String(item.linha) }), el('td', { text: origem.nome || '' }), el('td', {}, resultado)));
            if (item.ok) csv.push([item.linha, item.conta.nome, item.conta.email, item.conta.tipo, item.turma?.ok ? (origem.turmaRotulo || origem.turma) : '', item.senhaTemporaria].map(csvCell).join(';'));
        }
        table.append(body);
        const box = $('acc-import-results');
        const fora = data.comErro ? ` ${data.comErro === 1 ? 'A linha com problema na conferência ficou de fora' : `As ${data.comErro} linhas com problema na conferência ficaram de fora`}.` : '';
        box.replaceChildren(el('p', { role: 'status', text: `${criadas.length === 1 ? '1 conta criada' : `${criadas.length} contas criadas`} de ${total} ${total === 1 ? 'linha válida' : 'linhas válidas'}.${fora}` }), el('div', { className: 'table-wrap' }, table));
        if (parada) box.append(el('p', { className: 'callout callout--danger', role: 'alert', text: `${parada} Baixe as senhas das contas já criadas e confira a planilha de novo: as contas criadas vão aparecer como "Já existe uma conta com este e-mail".` }));
        if (!auditada) box.append(el('p', { className: 'callout callout--warn', role: 'alert', text: 'As contas foram criadas, mas o resumo desta importação não entrou na Auditoria. Cada conta criada continua registrada nela. Avise a equipe técnica.' }));
        if (criadas.length) {
            const texto = csv.join('\r\n');
            const link = el('a', { className: 'btn', download: 'senhas-temporarias.csv', text: 'Baixar senhas temporárias (CSV)' });
            baixarAoClicar(link, () => texto);
            box.append(el('p', { className: 'callout callout--warn', text: 'As senhas aparecem só neste arquivo e só agora. Guarde-o em local seguro e apague depois de entregar as senhas.' }), el('div', {}, link));
        }
        $('acc-import-file').value = ''; limparImportacao();
        $('acc-import-preview').textContent = 'Importação concluída. Para outra planilha, escolha um novo arquivo.';
        status.textContent = `${criadas.length === 1 ? '1 conta criada' : `${criadas.length} contas criadas`} pela planilha.`;
        await load();
    }));

    // ───────────── ações de uma conta ─────────────
    function openEdit(conta) {
        editing = conta; $('acc-edit-name').value = conta.nome; $('acc-edit-email').value = conta.email;
        openDialog('acc-edit', $('acc-edit-name'));
    }
    $('acc-edit-cancel').addEventListener('click', cancelDialog['acc-edit']);
    $('acc-edit-form').addEventListener('submit', guard(async event => {
        event.preventDefault();
        if (!editing) return;
        status.textContent = 'Salvando…';
        await api(`/api/accounts/${encodeURIComponent(editing.id)}`, { method: 'PATCH', body: { nome: $('acc-edit-name').value.trim(), email: $('acc-edit-email').value.trim() } });
        editing = null; closeDialog('acc-edit');
        await load(); status.textContent = 'Conta alterada.';
    }));

    // Desativar / reativar (com justificativa). Em massa, a mesma justificativa vale para cada conta.
    const AVISO_DESATIVAR = 'As funções da conta (coordenação, orientação, banca…) são encerradas agora. Reativar a conta depois não as devolve.';
    const AVISO_REATIVAR = 'Reativar não devolve as funções que a conta tinha. Depois de reativar, conceda de novo em Acessos as funções de que a pessoa precisa.';
    const DEPOIS_REATIVAR = 'As funções não voltam: conceda de novo em Acessos as de que a pessoa precisa.';
    function openReason(alvo, ativo) {
        const varias = Array.isArray(alvo);
        reasonAction = { alvo, ativo };
        $('acc-reason-title').textContent = varias ? `${ativo ? 'Reativar' : 'Desativar'} ${alvo.length === 1 ? '1 conta' : `${alvo.length} contas`}` : `${ativo ? 'Reativar' : 'Desativar'} a conta de ${alvo.nome}`;
        $('acc-reason-lote').hidden = !varias;
        $('acc-reason-lote').textContent = varias ? 'A ação é feita em uma conta de cada vez e a mesma justificativa fica registrada na auditoria de cada uma.' : '';
        // F3-X (100): desativar encerra as funções da conta; reativar não as devolve.
        $('acc-reason-aviso').textContent = ativo ? AVISO_REATIVAR : AVISO_DESATIVAR;
        $('acc-reason-submit').textContent = varias ? (ativo ? 'Reativar contas' : 'Desativar contas') : (ativo ? 'Reativar conta' : 'Desativar conta');
        $('acc-reason-text').value = ''; openDialog('acc-reason', $('acc-reason-text'));
    }
    $('acc-reason-cancel').addEventListener('click', cancelDialog['acc-reason']);
    $('acc-reason-form').addEventListener('submit', guard(async event => {
        event.preventDefault();
        if (!reasonAction) return;
        const motivo = $('acc-reason-text').value.trim();
        if (motivo.length < 8) { showError('Escreva uma justificativa com pelo menos 8 caracteres.'); return; }
        const { alvo, ativo } = reasonAction;
        if (Array.isArray(alvo)) { reasonAction = null; closeDialog('acc-reason', false); await executarLote(ativo ? 'on' : 'off', alvo, motivo); return; }
        const data = await api(`/api/accounts/${encodeURIComponent(alvo.id)}/${ativo ? 'reactivate' : 'deactivate'}`, { method: 'POST', body: { motivo } });
        reasonAction = null; closeDialog('acc-reason');
        await load();
        status.textContent = (data.loginAtualizado ? `Conta ${ativo ? 'reativada' : 'desativada'}.`
            : `Conta ${ativo ? 'reativada' : 'desativada'} no METIS, mas o bloqueio de login não pôde ser atualizado agora. Repita a operação em alguns minutos.`)
            + (ativo ? ` ${DEPOIS_REATIVAR}` : '');
    }));

    // 070: perda do celular — apaga a verificação; no próximo acesso a pessoa cadastra de novo.
    async function resetMfa(conta) {
        if (!await confirmAction('Redefinir a verificação em duas etapas', `Redefinir a verificação em duas etapas de ${conta.nome}? As sessões abertas dela serão encerradas e ela cadastrará o aplicativo de novo no próximo acesso.`, 'Redefinir verificação')) return;
        status.textContent = 'Redefinindo…';
        await api(`/api/accounts/${encodeURIComponent(conta.id)}/reset-mfa`, { method: 'POST', body: {} });
        status.textContent = 'Verificação redefinida. Se a senha também pode ter vazado, use "Redefinir acesso" antes de a pessoa entrar de novo.';
    }

    // Redefinir acesso: nova senha temporária, troca obrigatória no próximo login.
    async function resetAccess(conta) {
        if (!await confirmAction('Redefinir acesso', `Gerar uma nova senha temporária para ${conta.nome}? A senha atual deixará de valer.`, 'Gerar nova senha')) return;
        status.textContent = 'Redefinindo…';
        const data = await api(`/api/accounts/${encodeURIComponent(conta.id)}/reset-access`, { method: 'POST', body: {} });
        showSecret(`Nova senha temporária de ${conta.nome} (${conta.email}):`, data.senhaTemporaria);
        await load();
    }

    // ───────────── ações em massa ─────────────
    // Só repete ações que existem para uma conta. Uma de cada vez, na ordem da seleção; cada chamada é auditada pelo
    // servidor e o resultado de cada conta aparece na tabela do diálogo. Falha numa conta não interrompe as outras,
    // exceto o limite de pedidos (as restantes ficam como "não processadas" para repetir depois).
    function fecharLote() {
        $('acc-lote-resultados').replaceChildren(); $('acc-lote-status').textContent = '';
        const link = $('acc-lote-csv'); link.hidden = true; link.setAttribute('href', '#'); lote.senhas = []; loteCsv = null;
        closeDialog('acc-lote');
    }
    $('acc-lote-fechar').addEventListener('click', () => { if (!lote.rodando) fecharLote(); });
    baixarAoClicar($('acc-lote-csv'), () => loteCsv);
    async function executarLote(acao, contas, motivo) {
        lote = { rodando: true, senhas: [] }; loteCsv = null;
        const verbo = { reset: 'Redefinindo o acesso', off: 'Desativando', on: 'Reativando' }[acao];
        $('acc-lote-title').textContent = { reset: 'Redefinir acesso', off: 'Desativar contas', on: 'Reativar contas' }[acao];
        $('acc-lote-fechar').disabled = true; $('acc-lote-csv').hidden = true; $('acc-lote-resultados').replaceChildren();
        openDialog('acc-lote');
        const corpo = el('tbody'), tabela = el('table', { className: 'table table--flow' },
            el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Pessoa' }), el('th', { scope: 'col', text: 'Resultado' }), acao === 'reset' ? el('th', { scope: 'col', text: 'Senha temporária' }) : null)), corpo);
        $('acc-lote-resultados').append(el('div', { className: 'table-wrap' }, tabela));
        const resumo = { feitas: 0, falhas: 0, puladas: 0 };
        let parar = null;
        const registrar = (conta, chip, mensagem, senha) => {
            corpo.append(el('tr', {}, el('td', {}, el('strong', { text: conta.nome }), el('span', { className: 'acc-email', text: conta.email })),
                el('td', {}, el('span', { className: chip, text: mensagem })), acao === 'reset' ? el('td', { className: 'acc-lote-sec', text: senha || '' }) : null));
        };
        for (const [indice, conta] of contas.entries()) {
            $('acc-lote-status').textContent = `${verbo}: ${indice + 1} de ${contas.length}…`;
            const motivoPular = aplicavel(acao, conta);
            if (motivoPular) { resumo.puladas++; registrar(conta, 'chip chip--plain', `Não feita. ${motivoPular}`); continue; }
            if (parar) { resumo.puladas++; registrar(conta, 'chip chip--plain', `Não processada. ${parar}`); continue; }
            try {
                const base = `/api/accounts/${encodeURIComponent(conta.id)}`;
                if (acao === 'reset') {
                    const data = await api(`${base}/reset-access`, { method: 'POST', body: {} });
                    lote.senhas.push([conta.nome, conta.email, data.senhaTemporaria]); registrar(conta, 'chip chip--ok', 'Acesso redefinido', data.senhaTemporaria);
                } else {
                    const data = await api(`${base}/${acao === 'on' ? 'reactivate' : 'deactivate'}`, { method: 'POST', body: { motivo } });
                    registrar(conta, data.loginAtualizado ? 'chip chip--ok' : 'chip chip--warn', `${acao === 'on' ? 'Reativada' : 'Desativada'}${data.loginAtualizado ? '' : '; o bloqueio de login não pôde ser atualizado agora, repita a ação em alguns minutos'}`);
                }
                resumo.feitas++; state.selecionados.delete(conta.id);
            } catch (e) {
                if (e.message === 'sessão') { lote.rodando = false; return; }
                resumo.falhas++; registrar(conta, 'chip chip--danger', e.message || 'Não foi possível.');
                if (e.status === 429) parar = 'Muitas ações em pouco tempo. Aguarde um instante e repita para as restantes.';
            }
        }
        lote.rodando = false;
        $('acc-lote-status').textContent = `${resumo.feitas} de ${contas.length} ${resumo.feitas === 1 ? 'conta concluída' : 'contas concluídas'}${resumo.falhas ? `, ${resumo.falhas} com erro` : ''}${resumo.puladas ? `, ${resumo.puladas} não ${resumo.puladas === 1 ? 'feita' : 'feitas'}` : ''}.`;
        if (acao === 'on' && resumo.feitas) $('acc-lote-resultados').append(el('p', { className: 'callout callout--warn', text: DEPOIS_REATIVAR }));
        $('acc-lote-fechar').disabled = false; $('acc-lote-fechar').focus?.();
        if (lote.senhas.length) {
            loteCsv = ['nome;email;senha_temporaria', ...lote.senhas.map(l => l.map(csvCell).join(';'))].join('\r\n');
            $('acc-lote-csv').hidden = false;
            $('acc-lote-resultados').append(el('p', { className: 'callout callout--warn', text: 'As senhas aparecem só aqui e no arquivo, só agora. Guarde-o em local seguro e apague depois de entregar as senhas.' }));
        }
        try { await load(); } catch { /* a lista se atualiza na próxima consulta */ }
    }
    function selecionadas() { return [...state.selecionados.values()]; }
    $('acc-bulk-reset').addEventListener('click', guard(async () => {
        const contas = selecionadas(); if (!contas.length) return;
        const n = contas.length;
        if (!await confirmAction('Redefinir acesso', `Gerar uma nova senha temporária para ${n === 1 ? '1 conta' : `${n} contas`}? As senhas atuais deixarão de valer. As novas senhas aparecem uma única vez, na tela e num arquivo CSV.`, n === 1 ? 'Gerar nova senha' : 'Gerar novas senhas')) return;
        await executarLote('reset', contas);
    }));
    $('acc-bulk-off').addEventListener('click', guard(() => { const contas = selecionadas(); if (contas.length) openReason(contas, false); }));
    $('acc-bulk-on').addEventListener('click', guard(() => { const contas = selecionadas(); if (contas.length) openReason(contas, true); }));

    try {
        // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis).
        // A página não busca /api/config nem cria outro cliente Supabase. Quem decide o acesso é o servidor (403 abaixo).
        if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) { status.textContent = ''; $('acc-resumo').textContent = ''; carregando(false); return; } // a moldura já mostra "sem acesso": não chama /api/accounts à toa
        client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        await load();
        $('acc-new-submit').disabled = false; $('acc-search-submit').disabled = false; $('acc-open-new').disabled = false;
        // F4-A: a busca da paleta abre /accounts?conta=<id> (só o id no endereço): abre a gaveta dessa conta. O detalhe vem
        // do servidor, com a mesma permissão da lista; um id de fora dá a mensagem de conta inexistente da própria gaveta.
        let alvo = null;
        try { alvo = new URLSearchParams(window.location.search || '').get('conta'); } catch { alvo = null; }
        if (typeof alvo === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(alvo)) await showDrawer(alvo.toLowerCase(), $('acc-search'));
    } catch (e) {
        if (e.message === 'sessão') return;
        status.textContent = ''; $('acc-resumo').textContent = '';
        showError(e.status === 403 ? 'Sua conta não tem acesso à gestão de contas.' : e.message);
    }
})();
