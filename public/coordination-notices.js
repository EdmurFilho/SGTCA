'use strict';
// F2-G (088): Comunicados (coordenação) — publicar um aviso fixado no Início e encerrar antes da data.
// Quem pode e em que alcance decide o servidor ("campanhas.gerenciar"). Texto de pessoa entra só por textContent.
// Envio idempotente: cada comunicado leva uma chave (Idempotency-Key) gerada na tela; repetir o mesmo envio (clique
// duplo, rede que caiu) devolve o mesmo comunicado. O botão fica desligado enquanto o envio está em andamento.
window.sgtcaComunicadosReady = (async function () {
    const $ = id => document.getElementById(id);
    const MAX = 280, DIAS = 60;
    const PUBLICO = { alunos: 'Alunos', orientadores: 'Orientadores', todos: 'Alunos e orientadores' };
    const SITUACAO = { em_exibicao: ['Em exibição', 'chip--ok'], expirado: ['Saiu do ar', 'chip--plain'], encerrado: ['Encerrado', 'chip--plain'] };
    const RECORTE_DICA = { geral: 'Todos os alunos e/ou orientadores com conta ativa.', campanha: 'Alunos das turmas da campanha e orientadores com vaga ou orientando nela.',
        turma: 'Alunos da turma e os orientadores deles.' };
    let client, owner, campanhas = [], podeGeral = false, ocupado = false, chave = null, assinatura = null, turmaPicker = null;
    const node = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; };
    const hojeBR = (soma = 0) => { const d = new Date(Date.now() + soma * 86400000); return d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }); };
    const ultimoDia = v => { const d = new Date(new Date(v).getTime() - 1000); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'short' }).replace('.', ''); };
    const umaLinha = t => String(t || '').replace(/\s+/g, ' ').trim();
    const novaChave = () => (window.crypto?.randomUUID ? window.crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = window.crypto.getRandomValues(new Uint8Array(1))[0] % 16; return (c === 'x' ? r : (r & 3) | 8).toString(16); }));

    function erro(m) { $('com-erro-t').textContent = m || ''; $('com-erro').hidden = !m; if (m) $('com-erro').focus?.(); }
    async function sessao() {
        const r = await client.auth.getSession(), s = r.data?.session;
        if (r.error || !s?.access_token || (owner && owner !== s.user?.id)) { window.location.href = '/'; throw Object.assign(new Error('sessão'), { handled: true }); }
        owner = s.user.id; return s;
    }
    async function api(path, { method = 'GET', json, headers: extra = {}, signal } = {}) {
        const s = await sessao();
        const headers = { Authorization: `Bearer ${s.access_token}`, ...extra };
        if (json !== undefined) headers['Content-Type'] = 'application/json';
        const res = await fetch(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json), cache: 'no-store', signal });
        let payload = null; try { payload = await res.json(); } catch { /* sem corpo */ }
        if (res.status === 401) { window.location.href = '/'; throw Object.assign(new Error('sessão'), { handled: true }); }
        if (res.status === 403 && payload?.code === 'PASSWORD_CHANGE_REQUIRED') { window.location.href = '/password'; throw Object.assign(new Error('sessão'), { handled: true }); }
        if (res.status === 403 && payload?.code === 'MFA_REQUIRED') { window.location.href = '/mfa'; throw Object.assign(new Error('sessão'), { handled: true }); }
        if (!res.ok) throw Object.assign(new Error(res.status === 429 && payload?.code === 'RATE_LIMITED' ? 'Muitos envios em pouco tempo. Aguarde e tente de novo mais tarde.'
            : typeof payload?.error === 'string' && res.status < 500 ? payload.error : 'O serviço está indisponível. Tente de novo em instantes.'), { status: res.status, code: payload?.code });
        return payload?.data;
    }

    // ---------- escolhas (.seg com aria-pressed)
    const escolhido = grupo => $(grupo).querySelector?.('[aria-pressed="true"]')?.dataset.v || null;
    function escolher(grupo, valor) {
        for (const b of $(grupo).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === valor));
        atualizar();
    }
    function campanhaAtual() { return campanhas.find(c => c.id === $('com-campanha').value) || null; }
    function atualizar() {
        const recorte = escolhido('com-recorte');
        $('com-campanha-campo').hidden = recorte === 'geral';
        $('com-turma-campo').hidden = recorte !== 'turma';
        $('com-recorte-dica').textContent = RECORTE_DICA[recorte] || '';
        const texto = umaLinha($('com-texto').value), n = [...texto].length;
        $('com-conta').textContent = `${n} de ${MAX}`; $('com-conta').dataset.alerta = String(n > MAX - 20);
        $('com-previa-texto').textContent = texto || 'Escreva o texto ao lado.';
        const c = campanhaAtual(), t = turmaPicker?.item();
        const onde = recorte === 'geral' ? 'em toda a escola' : recorte === 'campanha' ? (c ? `na campanha ${c.nome}` : 'na campanha escolhida') : (t ? `na turma ${t.rotulo}` : 'na turma escolhida');
        const ate = $('com-ate').value ? new Date(`${$('com-ate').value}T12:00:00Z`).toLocaleDateString('pt-BR', { timeZone: 'UTC', day: '2-digit', month: 'long' }) : '…';
        $('com-previa-quem').textContent = `${PUBLICO[escolhido('com-publico')]} ${onde} veem este aviso até ${ate}.`;
    }

    // ---------- publicar
    function payload() {
        const recorte = escolhido('com-recorte'), body = { texto: umaLinha($('com-texto').value), publico: escolhido('com-publico'), recorte, ate: $('com-ate').value };
        if (recorte === 'campanha') body.campanha = $('com-campanha').value || null;
        if (recorte === 'turma') body.turma = turmaPicker?.value() || null;
        return body;
    }
    function invalido(body) {
        if (!body.texto) return ['com-texto', 'Escreva o texto do comunicado.'];
        if ([...body.texto].length > MAX) return ['com-texto', `O texto passa de ${MAX} caracteres.`];
        if (body.recorte === 'campanha' && !body.campanha) return ['com-campanha', 'Escolha a campanha.'];
        if (body.recorte === 'turma' && !body.turma) return ['com-turma-busca', 'Escolha a turma na lista.'];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(body.ate) || body.ate < hojeBR() || body.ate > hojeBR(DIAS)) return ['com-ate', `Escolha até quando mostrar: de hoje a ${DIAS} dias.`];
        return null;
    }
    async function publicar(event) {
        event.preventDefault();
        if (ocupado) return;
        const body = payload(), problema = invalido(body), msg = $('com-form-erro');
        msg.textContent = '';
        if (problema) { msg.textContent = problema[1]; $(problema[0])?.focus?.(); return; }
        // A mesma chave enquanto o conteúdo for o mesmo (repetir não duplica); conteúdo novo, chave nova.
        const sig = JSON.stringify(body);
        if (!chave || sig !== assinatura) { chave = novaChave(); assinatura = sig; }
        ocupado = true; $('com-publicar').disabled = true; $('com-publicar').textContent = 'Publicando…';
        try {
            const r = await api('/api/coordenacao/comunicados', { method: 'POST', json: body, headers: { 'Idempotency-Key': chave } });
            chave = null; assinatura = null;
            $('com-form').reset(); turmaPicker?.clear(); padroes();
            $('com-status').textContent = r?.ja_existia ? 'Este comunicado já estava publicado.' : 'Comunicado publicado. Ele já aparece no Início de quem ele alcança.';
            await carregarLista();
        } catch (e) {
            if (!e.handled) msg.textContent = e.message;
        } finally { ocupado = false; $('com-publicar').disabled = false; $('com-publicar').textContent = 'Publicar comunicado'; }
    }

    // ---------- lista
    function onde(c) { return c.recorte === 'geral' ? 'Toda a escola' : c.recorte === 'campanha' ? `Campanha ${c.campanha?.nome || ''}` : `Turma ${c.turma?.nome || ''}`; }
    function linha(c) {
        const tr = node('tr');
        const [rotulo, cls] = SITUACAO[c.situacao] || ['—', 'chip--plain'];
        const sit = node('td'); sit.append(node('span', rotulo, `chip ${cls}`));
        if (c.motivo_encerramento === 'conta_excluida') sit.append(node('small', ' (conta excluída)', 'muted'));
        const acao = node('td', null, 'c-acao');
        if (c.situacao === 'em_exibicao') {
            const encerrar = node('button', 'Encerrar', 'btn btn--sm'); encerrar.type = 'button';
            encerrar.setAttribute('aria-label', `Encerrar o comunicado “${c.texto.slice(0, 60)}”`);
            encerrar.addEventListener('click', () => confirmar(acao, c, encerrar));
            acao.append(encerrar);
        }
        tr.append(node('td', c.texto, 'c-texto'), node('td', PUBLICO[c.publico] || c.publico), node('td', onde(c)), node('td', ultimoDia(c.exibir_ate), 'num c-ate'), sit, acao);
        return tr;
    }
    function confirmar(cel, c, original) {
        const box = node('div', null, 'row');
        const sim = node('button', 'Confirmar', 'btn btn--sm btn--danger-soft'); sim.type = 'button';
        const nao = node('button', 'Manter', 'btn btn--sm'); nao.type = 'button';
        sim.setAttribute('aria-label', 'Confirmar o encerramento: o aviso some do Início agora');
        nao.addEventListener('click', () => { cel.replaceChildren(original); original.focus?.(); });
        sim.addEventListener('click', async () => {
            if (ocupado) return; ocupado = true; sim.disabled = true; nao.disabled = true;
            try {
                await api(`/api/coordenacao/comunicados/${encodeURIComponent(c.id)}/encerrar`, { method: 'POST' });
                $('com-status').textContent = 'Comunicado encerrado. Ele saiu do Início.';
                ocupado = false; await carregarLista(); $('com-lista-titulo').focus?.();
            } catch (e) { ocupado = false; if (!e.handled) { erro(e.message); cel.replaceChildren(original); } }
        });
        box.append(sim, nao); cel.replaceChildren(box); sim.focus?.();
    }
    async function carregarLista() {
        const d = await api('/api/coordenacao/comunicados');
        podeGeral = d.pode_geral === true;
        const geral = $('com-recorte').querySelector('[data-v="geral"]');
        geral.disabled = !podeGeral;
        if (!podeGeral) geral.title = 'Só a coordenação de toda a escola publica para todos.';
        $('com-limite').textContent = `Sua conta publicou ${d.publicados_pela_conta_hoje} de ${d.limite_conta_dia} comunicados hoje.`;
        $('com-linhas').replaceChildren(...d.itens.map(linha));
        $('com-tabela').hidden = !d.itens.length; $('com-vazio').hidden = !!d.itens.length;
        $('com-lista-secao').hidden = false;
    }
    function padroes() {
        escolher('com-publico', 'alunos');
        escolher('com-recorte', campanhas.length ? 'campanha' : podeGeral ? 'geral' : 'campanha');
        $('com-ate').min = hojeBR(); $('com-ate').max = hojeBR(DIAS); $('com-ate').value = hojeBR(7);
        atualizar();
    }

    try {
        if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        let pronto = null; try { pronto = await window.metis.pronto; } catch { /* menu indisponível: o servidor responde */ }
        if (pronto?.semAcesso) { $('com-status').textContent = ''; return; }
        client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
        try { const l = await api('/api/campaigns'); campanhas = (Array.isArray(l?.campanhas) ? l.campanhas : []).filter(c => c?.acoes?.gerenciar === true && typeof c.id === 'string'); }
        catch (e) { if (e.handled) throw e; campanhas = []; }
        $('com-campanha').replaceChildren(...campanhas.map(c => { const o = node('option', `${c.nome} (${c.codigo})`); o.value = c.id; return o; }));
        await carregarLista();
        if (!campanhas.length) { for (const v of ['campanha', 'turma']) $('com-recorte').querySelector(`[data-v="${v}"]`).disabled = true; }
        if (window.MetisPicker) {
            turmaPicker = window.MetisPicker.attach($('com-turma-picker'), { label: 'Turma', listLabel: 'Turmas do ciclo', avatar: false, minChars: 0,
                search: (texto, { signal }) => { const c = campanhaAtual(); if (!c?.id_ciclo) return Promise.reject(new Error('Escolha a campanha primeiro.'));
                    return api(`/api/busca/catalogo/turmas?ciclo=${encodeURIComponent(c.id_ciclo)}&q=${encodeURIComponent(texto)}`, { signal }); },
                onSelect: atualizar, onClear: atualizar });
        }
        for (const g of ['com-publico', 'com-recorte']) $(g).addEventListener('click', e => { const b = e.target.closest?.('button'); if (b && !b.disabled) escolher(g, b.dataset.v); });
        $('com-campanha').addEventListener('change', () => { turmaPicker?.clear(); atualizar(); });
        for (const id of ['com-texto', 'com-ate']) $(id).addEventListener('input', atualizar);
        $('com-form').addEventListener('submit', publicar);
        $('com-atualizar').addEventListener('click', () => carregarLista().catch(e => { if (!e.handled) erro(e.message); }));
        padroes();
        $('com-conteudo').hidden = false; $('com-status').textContent = '';
    } catch (e) {
        $('com-status').textContent = '';
        if (!e.handled) erro(e.status === 403 ? 'Só a coordenação publica comunicados. Se você precisa avisar alguém, fale com a coordenação.' : e.message);
    }
})();
