'use strict';
// F1-B: Orientadores (coordenação) — lista, ficha na gaveta, foto com recorte e linha de interesse.
// Quem decide o acesso é o servidor (403 vira aviso). Texto de pessoa entra só por textContent. A imagem escolhida
// fica num ImageBitmap e é desenhada em <canvas>; sobe só o quadrado final 512 × 512 (metis-recorte.js).
window.sgtcaOrientadoresReady = (async function () {
    const $ = id => document.getElementById(id);
    const R = window.MetisRecorte, Retrato = window.MetisRetrato;
    const ICONES = '/assets/metis-icons.svg';
    const TIPOS = ['image/jpeg', 'image/png', 'image/webp'], MAX_ARQUIVO = 8 * 1024 * 1024, MIN_LADO = 256;
    let client, owner, dados = [], campanha = null, filtro = '', aberto = null, abridor = null, verificando = null;

    // ---------- servidor
    async function sessao() {
        const r = await client.auth.getSession(), s = r.data?.session;
        if (r.error || !s?.access_token || (owner && owner !== s.user?.id)) { window.location.href = '/'; throw new Error('sessão'); }
        owner = s.user.id; return s;
    }
    async function api(path, { method = 'GET', json, blob } = {}) {
        const s = await sessao();
        const headers = { Authorization: `Bearer ${s.access_token}` };
        let body;
        if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
        if (blob) { headers['Content-Type'] = blob.type; body = blob; }
        const res = await fetch(path, { method, headers, body, cache: 'no-store' });
        let payload = null; try { payload = await res.json(); } catch { /* sem corpo */ }
        if (res.status === 401) { window.location.href = '/'; throw new Error('sessão'); }
        if (res.status === 403 && payload?.code === 'PASSWORD_CHANGE_REQUIRED') { window.location.href = '/password'; throw new Error('sessão'); }
        if (res.status === 403 && payload?.code === 'MFA_REQUIRED') { window.location.href = '/mfa'; throw new Error('sessão'); }
        if (!res.ok) {
            const e = new Error(res.status === 403 ? 'Sua conta não tem acesso aos orientadores. Fale com a coordenação se precisar.'
                : typeof payload?.error === 'string' && res.status < 500 ? payload.error : 'O serviço está indisponível. Tente de novo em instantes.');
            e.status = res.status; e.code = payload?.code; throw e;
        }
        return payload?.data;
    }
    // Bytes da foto atual (para o "Desfazer"); null se não houver ou não der para ler.
    async function fotoAtual(d) {
        if (!d.foto) return null;
        try {
            const s = await sessao();
            const r = await fetch(`/api/orientadores/${d.id}/foto?v=${d.foto.versao}`, { headers: { Authorization: `Bearer ${s.access_token}` } });
            return r.ok ? await r.blob() : null;
        } catch { return null; }
    }

    // ---------- avisos
    function erroPagina(texto) { $('ori-erro-t').textContent = texto || ''; $('ori-erro').hidden = !texto; if (texto) $('ori-erro').focus?.(); }
    let tAviso, desfazer = null;
    function aviso(texto, voltar = null) {
        $('aviso-txt').textContent = texto; desfazer = voltar; $('aviso-desfazer').hidden = !voltar; $('aviso').hidden = false;
        clearTimeout(tAviso); tAviso = setTimeout(() => { $('aviso').hidden = true; desfazer = null; }, voltar ? 8000 : 3500);
    }
    $('aviso-desfazer').addEventListener('click', async () => {
        const voltar = desfazer; desfazer = null; $('aviso').hidden = true;
        if (voltar) await guarda(voltar)();
    });
    const guarda = tarefa => async (...a) => { try { await tarefa(...a); } catch (e) { if (e.message !== 'sessão') erroPagina(e.message); } };

    // ---------- lista
    const semAcento = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const temFoto = d => !!(d.foto || d.foto_em_verificacao);
    const area = d => d.vagas?.area || '';
    function el(tag, props = {}, ...filhos) {
        const n = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) {
            if (k === 'className') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v);
        }
        for (const f of filhos) if (f != null) n.append(f);
        return n;
    }
    function icone(nome, classe = '') {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', `i ${classe}`.trim()); svg.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', `${ICONES}#${nome}`);
        svg.append(use); return svg;
    }
    const retrato = (d, tamanho) => Retrato.criar({ id: d.id, nome: d.nome, versao: d.foto?.versao || null, tamanho });
    function linha(d) {
        const v = d.vagas, livres = v ? Math.max(0, v.total - v.ocupadas) : 0;
        const vagas = v ? el('td', { className: 'c-vagas' },
            el('div', { className: `meter ${livres > 0 && livres <= 2 ? 'meter--warn' : 'meter--ok'}`, role: 'meter', 'aria-label': 'Vagas livres',
                'aria-valuemin': '0', 'aria-valuemax': String(v.total), 'aria-valuenow': String(livres) }, el('i', { style: `--v: ${v.total ? livres / v.total * 100 : 0}%` })),
            el('small', { className: 'num', text: `${livres} de ${v.total} livres` }))
            : el('td', { className: 'c-vagas' }, el('small', { text: 'Sem vagas nesta campanha' }));
        let foto;
        if (d.foto_em_verificacao) foto = el('span', { className: 'chip chip--action', text: 'Em verificação' });
        else if (d.foto) foto = el('span', { className: 'ok-text' }, icone('check', 'i--sm'), 'Com foto');
        else {
            foto = el('button', { className: 'btn btn--sm', type: 'button' }, icone('image-up', 'i--sm'), 'Adicionar foto');
            foto.addEventListener('click', () => { abrirFicha(d.id, foto); $('arquivo').click(); });
        }
        const nome = el('a', { href: `?ficha=${d.id}` }, el('strong', { text: d.nome }));
        nome.addEventListener('click', ev => { ev.preventDefault(); abrirFicha(d.id, nome); });
        const editar = el('button', { className: 'iconbtn', type: 'button', 'aria-label': `Abrir a ficha de ${d.nome}` }, icone('pencil'));
        editar.addEventListener('click', () => abrirFicha(d.id, editar));
        return el('tr', { 'data-id': d.id },
            el('td', { className: 'c-pessoa' }, el('div', { className: 'table__person' }, retrato(d, 'sm'),
                el('div', { className: 'person__txt' }, nome, el('small', { text: area(d) || 'Sem área informada' })))),
            el('td', { className: 'c-linha', text: d.linha_interesse || '—' }),
            vagas,
            el('td', { className: 'c-foto' }, foto),
            el('td', { className: 't-min t-right c-acao' }, editar));
    }
    function visiveis() {
        const q = semAcento($('busca').value.trim());
        return dados.filter(d => (!filtro || !temFoto(d)) && (!q || semAcento(`${d.nome} ${area(d)}`).includes(q)));
    }
    function resumo() {
        const sem = dados.filter(d => !temFoto(d)).length;
        const onde = campanha ? ` na campanha ${campanha.nome}` : '';
        const fotos = sem === 0 ? 'todos com foto' : sem === 1 ? '1 sem foto' : `${sem} sem foto`;
        return `${dados.length} ${dados.length === 1 ? 'orientador' : 'orientadores'}${onde} · ${fotos}`;
    }
    function pintar() {
        const vis = visiveis();
        $('linhas').replaceChildren(...vis.map(linha));
        $('n-todos').textContent = String(dados.length); $('n-sem').textContent = String(dados.filter(d => !temFoto(d)).length);
        $('resumo').textContent = resumo();
        $('vazio').hidden = vis.length > 0; $('tabela').hidden = vis.length === 0;
        if (!vis.length) {
            const busca = $('busca').value.trim();
            $('vazio-t').textContent = busca ? `Nenhum orientador com “${busca}”` : dados.length ? 'Todos os orientadores já têm foto' : 'Nenhum orientador cadastrado';
            $('vazio-p').textContent = busca ? 'Confira a grafia do nome ou da área.' : dados.length ? 'Os cartões da inscrição vão aparecer completos para os alunos.'
                : 'As contas de professor criadas em Contas aparecem aqui.';
            $('limpar').hidden = !busca && !filtro;
        }
    }
    async function carregar() {
        const r = await api('/api/orientadores');
        campanha = r.campanha; dados = r.orientadores;
        $('ori-carregando').hidden = true;
        pintar();
        if (aberto) { const d = dados.find(x => x.id === aberto.id); if (d) { aberto = d; pintarFoto(d); } }
        // Enquanto houver foto em verificação, confere de novo a cada 20 s (no máximo 15 vezes).
        clearTimeout(verificando);
        if (dados.some(d => d.foto_em_verificacao) && (carregar.voltas = (carregar.voltas || 0) + 1) <= 15) verificando = setTimeout(guarda(carregar), 20000);
        else carregar.voltas = 0;
    }
    $('busca').addEventListener('input', pintar);
    for (const b of [$('f-todos'), $('f-sem')]) b.addEventListener('click', () => {
        filtro = b.dataset?.f ?? (b === $('f-sem') ? 'sem' : '');
        $('f-todos').setAttribute('aria-pressed', String(!filtro)); $('f-sem').setAttribute('aria-pressed', String(!!filtro)); pintar();
    });
    $('limpar').addEventListener('click', () => { $('busca').value = ''; $('f-todos').click(); });

    // ---------- gaveta
    const fotoErro = (t, p) => { $('foto-erro-t').textContent = t; $('foto-erro-p').textContent = p || ''; $('foto-erro').hidden = !t; };
    function pintarFoto(d, previa = null) {
        for (const [id, tam] of [['g-retrato', 'md'], ['g-foto', 'xl']]) {
            const novo = retrato(d, tam); novo.id = id; $(id).replaceWith(novo);
            if (previa) Retrato.desenhar(novo, previa);
        }
        const pendente = !!d.foto_em_verificacao;
        $('fotobox').classList.toggle('tem-foto', temFoto(d));
        $('g-verificacao').hidden = !pendente;
        $('fotobox-p').textContent = pendente
            ? 'Foto recebida. A verificação de segurança leva alguns minutos; até lá os alunos veem a foto anterior ou as iniciais.'
            : d.foto ? 'É esta a imagem que os alunos veem no cartão de inscrição e ao lado do nome.'
                : d.ultima_recusa ? 'A última foto enviada não passou na verificação de segurança e foi descartada. Envie outra imagem.'
                    : 'Sem foto, os alunos veem as iniciais. Arraste uma imagem para cá ou escolha um arquivo.';
        $('escolher-t').textContent = temFoto(d) ? 'Trocar foto' : 'Escolher arquivo';
        $('remover').hidden = !temFoto(d);
    }
    function abrirFicha(id, origem = null) {
        const d = dados.find(x => x.id === id); if (!d) return;
        aberto = d; abridor = origem || document.activeElement || null;
        $('g-nome').textContent = d.nome; $('g-disc').textContent = area(d) || 'Sem área informada';
        $('g-area').textContent = area(d) || '—';
        $('g-vagas').textContent = d.vagas ? String(d.vagas.total) : '—'; $('g-pre').textContent = d.vagas ? String(d.vagas.ocupadas) : '—';
        $('g-linha').value = d.linha_interesse || ''; contar(); fotoErro('');
        pintarFoto(d);
        $('gaveta-ori').hidden = false; $('g-fechar').focus?.();
    }
    function fecharFicha() {
        if (!$('recorte').hidden) return;
        const id = aberto?.id; $('gaveta-ori').hidden = true; aberto = null;
        // Quem abriu pode ter sido redesenhado (a lista muda depois de salvar): volta para o lápis da mesma linha.
        const o = abridor; abridor = null;
        const destino = o && o.isConnected !== false ? o : [...$('linhas').children].find(tr => tr.getAttribute('data-id') === id)?.querySelector('.iconbtn');
        destino?.focus?.();
    }
    $('g-fechar').addEventListener('click', fecharFicha); $('g-fechar-pe').addEventListener('click', fecharFicha);
    $('gaveta-ori').addEventListener('keydown', ev => { if (ev.key === 'Escape' && $('recorte').hidden) { ev.preventDefault(); fecharFicha(); } });
    function contar() {
        const v = $('g-linha').value;
        $('g-conta').textContent = `${v.length} de 60`;
        $('salvar-ficha').disabled = !aberto || v.trim().replace(/\s+/g, ' ') === (aberto.linha_interesse || '');
    }
    $('g-linha').addEventListener('input', contar);
    $('salvar-ficha').addEventListener('click', guarda(async () => {
        const d = aberto, antes = d.linha_interesse || null;
        const r = await api(`/api/orientadores/${d.id}`, { method: 'PATCH', json: { linha_interesse: $('g-linha').value } });
        d.linha_interesse = r.linha_interesse; contar(); pintar();
        aviso('Apresentação salva', async () => {
            const v = await api(`/api/orientadores/${d.id}`, { method: 'PATCH', json: { linha_interesse: antes } });
            d.linha_interesse = v.linha_interesse; if (aberto === d) { $('g-linha').value = v.linha_interesse || ''; contar(); } pintar();
            aviso('Apresentação anterior restaurada');
        });
    }));

    // ---------- foto: enviar, remover e desfazer
    async function enviar(d, blob) {
        const r = await api(`/api/orientadores/${d.id}/foto`, { method: 'PUT', blob });
        d.foto_em_verificacao = r.foto_em_verificacao; d.ultima_recusa = null;
    }
    // Volta ao estado anterior: a foto antiga é enviada de novo (passa outra vez pela verificação) ou, se não
    // havia foto, o envio é removido.
    const restaurar = (d, antes, texto) => async () => {
        if (antes) await enviar(d, antes);
        else { await api(`/api/orientadores/${d.id}/foto`, { method: 'DELETE' }); d.foto = null; d.foto_em_verificacao = null; }
        pintar(); if (aberto === d) pintarFoto(d); aviso(texto); carregar.voltas = 0; await carregar();
    };
    $('remover').addEventListener('click', guarda(async () => {
        const d = aberto, antes = await fotoAtual(d);
        await api(`/api/orientadores/${d.id}/foto`, { method: 'DELETE' });
        d.foto = null; d.foto_em_verificacao = null; pintar(); pintarFoto(d);
        aviso(`Foto de ${d.nome} removida`, antes ? restaurar(d, antes, 'Foto anterior enviada de novo para verificação') : null);
    }));

    // ---------- arquivo: escolher ou arrastar
    async function receber(arq) {
        if (!arq || !aberto) return; fotoErro('');
        if (!TIPOS.includes(arq.type)) return fotoErro('Esse arquivo não pode ser usado como foto', 'Use uma imagem JPG, PNG ou WebP.');
        if (arq.size > MAX_ARQUIVO) return fotoErro('A imagem passa de 8 MB', 'Escolha um arquivo menor ou reduza a foto antes de enviar.');
        let img;
        try { img = await createImageBitmap(arq, { imageOrientation: 'from-image' }); }
        catch { return fotoErro('Não foi possível abrir essa imagem', 'O arquivo parece estar danificado. Tente outro.'); }
        if (Math.min(img.width, img.height) < MIN_LADO) { img.close?.(); return fotoErro('A imagem é pequena demais', `O lado menor precisa ter pelo menos ${MIN_LADO} pixels para a foto não ficar borrada.`); }
        abrirRecorte(img);
    }
    $('escolher').addEventListener('click', () => $('arquivo').click());
    $('arquivo').addEventListener('change', ev => { const f = ev.target.files?.[0]; ev.target.value = ''; guarda(receber)(f); });
    const gaveta = $('gaveta-ori'), caixa = $('fotobox');
    for (const t of ['dragenter', 'dragover']) gaveta.addEventListener(t, ev => { ev.preventDefault(); caixa.classList.add('is-sobre'); });
    for (const t of ['dragleave', 'drop']) gaveta.addEventListener(t, ev => { ev.preventDefault(); if (t === 'drop' || !gaveta.contains(ev.relatedTarget)) caixa.classList.remove('is-sobre'); });
    gaveta.addEventListener('drop', ev => guarda(receber)(ev.dataTransfer?.files?.[0]));

    // ---------- recorte
    const palco = $('palco'), tela = $('tela'), zoom = $('zoom');
    let st = null, img = null, rcAbridor = null;
    const geo = () => { const r = palco.getBoundingClientRect(), m = Math.min(r.width, r.height); return { W: r.width, H: r.height, jan: m - 2 * Math.max(18, m * 0.08) }; };
    function pintarRecorte() {
        if (!st || $('recorte').hidden) return;
        R.limitar(st);
        const { W, H, jan } = geo(), dpr = window.devicePixelRatio || 1;
        if (tela.width !== Math.round(W * dpr) || tela.height !== Math.round(H * dpr)) { tela.width = Math.round(W * dpr); tela.height = Math.round(H * dpr); }
        const c = tela.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H); c.imageSmoothingQuality = 'high';
        R.desenhar(c, st, img, R.escala(st, jan), W / 2, H / 2);
        const x = (W - jan) / 2, y = (H - jan) / 2, raio = jan * 0.045;
        c.beginPath(); c.rect(0, 0, W, H); c.roundRect(x, y, jan, jan, raio); c.fillStyle = 'rgba(11, 10, 31, .66)'; c.fill('evenodd');
        c.beginPath(); c.roundRect(x, y, jan, jan, raio); c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke();
        c.beginPath(); c.arc(W / 2, H / 2, jan / 2 - 2, 0, Math.PI * 2); c.setLineDash([3, 7]); c.strokeStyle = 'rgba(255, 255, 255, .7)'; c.lineWidth = 1.5; c.stroke(); c.setLineDash([]);
        const amostra = R.saida(st, img, document, 352);
        for (const id of ['pv-1', 'pv-2', 'pv-3']) { const p = $(id), k = p.getContext('2d'); k.imageSmoothingQuality = 'high'; k.clearRect(0, 0, p.width, p.height); k.drawImage(amostra, 0, 0, p.width, p.height); }
        zoom.value = String(st.z); zoom.style.setProperty('--p', `${(st.z - 1) / 3 * 100}%`);
        zoom.setAttribute('aria-valuetext', `${Math.round(st.z * 100)}%`);
    }
    function abrirRecorte(bitmap) {
        img = bitmap; st = R.criar(bitmap.width, bitmap.height); rcAbridor = document.activeElement || null;
        $('rc-nome').textContent = aberto.nome; $('pv-nome').textContent = aberto.nome; $('pv-disc').textContent = area(aberto) || aberto.linha_interesse || '';
        $('rc-erro').textContent = ''; $('rc-salvar').disabled = false;
        $('recorte').hidden = false; pintarRecorte(); palco.focus?.({ preventScroll: true });
    }
    function fecharRecorte() {
        $('recorte').hidden = true; img?.close?.(); img = null; st = null;
        const o = rcAbridor; rcAbridor = null; (o?.isConnected !== false ? o : $('escolher'))?.focus?.();
    }
    const zoomPara = z => { if (st) { R.aproximar(st, z); pintarRecorte(); } };
    const pontos = new Map(); let pinca = 0;
    palco.addEventListener('pointerdown', ev => { palco.setPointerCapture?.(ev.pointerId); pontos.set(ev.pointerId, [ev.clientX, ev.clientY]); pinca = 0; });
    palco.addEventListener('pointermove', ev => {
        if (!st || !pontos.has(ev.pointerId)) return;
        const [ax, ay] = pontos.get(ev.pointerId); pontos.set(ev.pointerId, [ev.clientX, ev.clientY]);
        if (pontos.size === 1) { const e = R.escala(st, geo().jan); R.mover(st, -(ev.clientX - ax) / e, -(ev.clientY - ay) / e); pintarRecorte(); }
        else if (pontos.size === 2) { const [a, b] = [...pontos.values()], dist = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinca) zoomPara(st.z * dist / pinca); pinca = dist; }
    });
    for (const t of ['pointerup', 'pointercancel']) palco.addEventListener(t, ev => { pontos.delete(ev.pointerId); pinca = 0; });
    palco.addEventListener('wheel', ev => { ev.preventDefault(); if (st) zoomPara(st.z * Math.exp(-ev.deltaY * 0.0015)); }, { passive: false });
    palco.addEventListener('keydown', ev => {
        if (st && R.tecla(st, ev.key, { shift: ev.shiftKey, lado: geo().jan })) { ev.preventDefault(); pintarRecorte(); }
    });
    zoom.addEventListener('input', () => zoomPara(Number(zoom.value)));
    $('girar').addEventListener('click', () => { if (st) { R.girar(st); pintarRecorte(); } });
    $('rc-redefinir').addEventListener('click', () => { if (st) { R.redefinir(st); pintarRecorte(); } });
    $('rc-cancelar').addEventListener('click', fecharRecorte); $('rc-fechar').addEventListener('click', fecharRecorte);
    $('rc-salvar').addEventListener('click', async () => {
        if (!st || !aberto) return;
        const d = aberto; $('rc-salvar').disabled = true; $('rc-erro').textContent = '';
        try {
            const final = R.saida(st, img, document, R.SAIDA);
            const blob = await R.exportar(final);
            const antes = await fotoAtual(d);
            await enviar(d, blob);
            fecharRecorte(); pintar(); pintarFoto(d, final);
            aviso(`Foto de ${d.nome} salva`, restaurar(d, antes, antes ? 'Foto anterior enviada de novo para verificação' : 'Envio desfeito'));
            carregar.voltas = 0; clearTimeout(verificando); verificando = setTimeout(guarda(carregar), 20000);
        } catch (e) {
            $('rc-salvar').disabled = false;
            if (e.message !== 'sessão') { $('rc-erro').textContent = e.message; }
        }
    });
    // Esc fecha só o recorte; Tab não sai do diálogo.
    $('recorte').addEventListener('keydown', ev => {
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); fecharRecorte(); return; }
        if (ev.key !== 'Tab') return;
        const fs = [...$('recorte').querySelectorAll('button:not([disabled]), input, [tabindex="0"]')], a = fs[0], z = fs[fs.length - 1];
        if (ev.shiftKey && document.activeElement === a) { ev.preventDefault(); z.focus(); } else if (!ev.shiftKey && document.activeElement === z) { ev.preventDefault(); a.focus(); }
    });
    if (typeof ResizeObserver === 'function') new ResizeObserver(pintarRecorte).observe(palco);

    // ---------- início: dentro da <metis-shell> o cliente é da moldura.
    try {
        try { await window.metis.pronto; } catch { /* menu indisponível: o servidor responde */ }
        client = window.metis.cliente;
        await carregar();
        const ficha = new URLSearchParams(window.location.search).get('ficha');
        if (ficha) abrirFicha(ficha);
    } catch (e) {
        $('ori-carregando').hidden = true;
        if (e.message !== 'sessão') { $('resumo').textContent = ''; erroPagina(e.message); }
    }
    return { recarregar: carregar, abrirFicha, receber, estado: () => ({ dados, aberto, st }) };
})();
