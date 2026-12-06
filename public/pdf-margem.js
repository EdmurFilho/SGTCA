(() => {
  'use strict';
  // UI-DOCS: comentários na margem direita, alinhados ao trecho grifado no PDF (a interação do Google Docs, com a
  // aparência da proposta: .corr, .trecho e os tokens do metis.css).
  //
  // No computador, a coluna da direita ganha a "margem": uma faixa que acompanha a rolagem do leitor (.leitor__mesa).
  // Cada cartão da página aberta vai para a margem na altura do seu grifo; cartões próximos se empilham sem sobrepor e
  // o selecionado fica exatamente na altura do trecho (os de cima sobem, os de baixo descem). Os outros cartões
  // (comentário geral, outras páginas, trecho que não foi achado) continuam na lista do painel.
  //
  // Desempenho: a posição dos cartões só é recalculada quando algo muda de fato (grifos desenhados, troca de página,
  // zoom, redimensionamento, cartão que cresce, seleção). Na rolagem só muda o deslocamento da faixa inteira
  // (um transform por quadro). Este arquivo não sabe de API nem de texto: recebe nós prontos e frações da folha.
  //
  // FIX-DOCS: a margem começa na altura do topo do leitor (--margem-topo no .ws, para o cabeçalho da coluna ocupar só a
  // faixa da barra de ferramentas). O cartão NOVO, enquanto é escrito, fica preso ao topo da margem, inteiro (a margem
  // cresce o que for preciso e o painel de baixo encolhe), com uma linha leve até a altura do trecho; os outros cartões
  // seguem alinhados aos grifos. A roda do mouse sobre a margem rola o documento e, com ele, os cartões.
  const GAP = 8;

  // Empilhamento: itens [{key, alvo, altura}], alvo = onde o cartão quer começar. Devolve Map key → topo.
  // Sem seleção, de cima para baixo, a partir de `topo`. Com seleção, o selecionado fica sempre no alvo (alinhado ao
  // trecho); os de cima sobem só o necessário (podem sair por cima, como no Docs) e os de baixo descem só o necessário.
  function empilhar(itens, { selecionado = null, gap = GAP, topo = 0 } = {}) {
    const lista = (Array.isArray(itens) ? itens : []).filter(i => i && Number.isFinite(i.alvo))
      .map((i, ordem) => ({ key: i.key, alvo: i.alvo, altura: Math.max(0, Number(i.altura) || 0), ordem }))
      .sort((a, b) => a.alvo - b.alvo || a.ordem - b.ordem);
    const tops = new Array(lista.length), s = lista.findIndex(i => i.key === selecionado);
    const descer = de => { for (let i = de; i < lista.length; i++) tops[i] = Math.max(lista[i].alvo, tops[i - 1] + lista[i - 1].altura + gap); };
    if (s < 0) {
      if (!lista.length) return new Map();
      tops[0] = Math.max(lista[0].alvo, topo); descer(1);
    } else {
      tops[s] = Math.max(lista[s].alvo, topo); descer(s + 1);
      for (let i = s - 1; i >= 0; i--) tops[i] = Math.min(lista[i].alvo, tops[i + 1] - gap - lista[i].altura);
    }
    return new Map(lista.map((i, k) => [i.key, tops[k]]));
  }

  const pai = n => n?.parentNode || n?.parentElement || null;
  const semMovimento = win => !!win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  function trocarClasse(n, nome, ligar) {
    if (!n) return;
    const tem = new RegExp(`(?:^|\\s)${nome}(?=\\s|$)`).test(n.className || '');
    if (ligar && !tem) n.className = `${n.className || ''} ${nome}`.trim();
    else if (!ligar && tem) n.className = String(n.className).replace(new RegExp(`(?:^|\\s)${nome}(?=\\s|$)`, 'g'), '').trim();
  }

  // ws: a mesa de revisão (.ws); margem: o elemento .margem na coluna da direita; mesa: o .leitor__mesa que rola.
  // vazio: texto mostrado quando a página aberta não tem cartões na margem. onFoco(key): um cartão fora da vista
  // recebeu o foco pelo teclado (a página rola o documento até o trecho).
  function criar({ ws, margem, mesa, win = window, consulta = '(min-width: 861px)', vazio = '', onFoco = null }) {
    const doc = margem.ownerDocument || win.document;
    const trilho = doc.createElement('div'); trilho.className = 'margem__trilho';
    const aviso = doc.createElement('p'); aviso.className = 'margem__vazio'; aviso.textContent = vazio; aviso.hidden = true;
    const elo = doc.createElement('span'); elo.className = 'margem__elo'; elo.hidden = true; elo.setAttribute?.('aria-hidden', 'true');
    margem.appendChild(aviso); margem.appendChild(trilho); margem.appendChild(elo);
    margem.setAttribute?.('role', 'region'); margem.setAttribute?.('aria-label', 'Comentários desta página, ao lado do trecho');
    let cartoes = new Map(), alvos = new Map(), folha = null, pagina = null, sel = null, novo = null;
    let ligado = false, quadroLayout = 0, quadroRolagem = 0, delta = 0, topoCabecalho = null;
    let fixo = null; // cartão novo preso ao topo: {top, altura, trecho, visivel} em px (trecho na faixa; o resto na margem)
    const lugares = new Map(); // cartão → marcador do lugar dele na lista (para voltar ao mesmo ponto)
    const mq = typeof win.matchMedia === 'function' ? win.matchMedia(consulta) : null;
    const largo = () => !!mq?.matches;
    const pedir = typeof win.requestAnimationFrame === 'function' ? f => win.requestAnimationFrame(f) : f => { f(); return 0; };

    function colocar(el) {
      if (pai(el) === trilho) return;
      const p = pai(el);
      if (p && typeof p.insertBefore === 'function') { const lugar = doc.createElement('span'); lugar.hidden = true; lugar.className = 'margem__lugar'; p.insertBefore(lugar, el); lugares.set(el, lugar); }
      trilho.appendChild(el); trocarClasse(el, 'corr--margem', true);
    }
    function devolver(el) {
      const lugar = lugares.get(el); lugares.delete(el);
      trocarClasse(el, 'corr--margem', false); if (el.style) { el.style.top = ''; }
      const p = pai(lugar);
      if (p && typeof p.insertBefore === 'function') { p.insertBefore(el, lugar); lugar.remove(); } else if (pai(el) === trilho) el.remove();
    }
    function devolverTodos() { for (const el of [...lugares.keys()]) devolver(el); }

    function sincronizar() {
      quadroRolagem = 0;
      if (ligado && trilho.style) trilho.style.transform = `translateY(${Math.round(delta - (mesa.scrollTop || 0))}px)`;
      // Ligação leve do cartão novo ao trecho: um ponto na borda do cartão, na altura do trecho; se o trecho estiver
      // abaixo do cartão, uma linha pontilhada desce do pé do cartão até ele. Trecho fora da vista: só o grifo realçado.
      const yTrecho = fixo && ligado ? fixo.trecho + delta - (mesa.scrollTop || 0) : null, de = fixo ? fixo.top + fixo.altura : 0;
      const mostra = yTrecho !== null && yTrecho >= fixo.top + 6 && yTrecho <= fixo.visivel - 4;
      elo.hidden = !mostra;
      if (mostra && elo.style) { const abaixo = yTrecho > de; elo.style.top = `${Math.round(abaixo ? de : yTrecho)}px`; elo.style.height = `${Math.round(abaixo ? yTrecho - de : 0)}px`; }
    }
    // A marca é posta antes de pedir o quadro: sem requestAnimationFrame o pedido roda na hora e a desmarca.
    function aoRolar() { if (ligado && !quadroRolagem) { quadroRolagem = 1; pedir(sincronizar); } }

    // Lê tudo, calcula, escreve tudo: um só layout forçado por recálculo.
    function recalcular(revelar = null) {
      quadroLayout = 0;
      const on = largo() && !!folha && pagina !== null;
      if (on !== ligado) { ligado = on; trocarClasse(ws, 'is-margem', on); if (!on && trilho.style) trilho.style.transform = ''; }
      if (!on && topoCabecalho !== null) { topoCabecalho = null; ws.style?.removeProperty?.('--margem-topo'); }
      const dentro = on ? [...cartoes].filter(([k]) => alvos.has(k)) : [];
      const fica = new Set(dentro.map(([, el]) => el));
      for (const el of [...lugares.keys()]) if (!fica.has(el)) devolver(el);
      for (const n of [...(trilho.children || [])]) if (!fica.has(n) && n !== novo?.el) n.remove?.();
      if (novo) { novo.el.hidden = !on || novo.pagina !== pagina; if (pai(novo.el) !== margem) margem.appendChild(novo.el); }
      const comNovo = !!(novo && !novo.el.hidden);
      aviso.hidden = !on || !!dentro.length || comNovo;
      if (!comNovo) { fixo = null; if (margem.style) margem.style.minHeight = ''; }
      if (!on) { mesa.style?.setProperty?.('--margem-extra', '0px'); sincronizar(); return; }
      for (const [, el] of dentro) colocar(el);
      // leituras
      const rm = mesa.getBoundingClientRect(), rf = folha.getBoundingClientRect(), rp = pai(margem)?.getBoundingClientRect?.();
      // A coluna da direita começa na altura do topo do leitor: o cabeçalho dela ocupa a faixa da barra de ferramentas.
      const topoMesa = Math.round(rm.top + (mesa.clientTop || 0) - (rp?.top ?? rm.top));
      if (rp && topoMesa >= 0 && topoMesa !== topoCabecalho) { topoCabecalho = topoMesa; ws.style?.setProperty?.('--margem-topo', `${topoMesa}px`); }
      const rg = margem.getBoundingClientRect();
      const fTop = rf.top - rm.top - (mesa.clientTop || 0) + (mesa.scrollTop || 0), fH = rf.height || folha.offsetHeight || 0;
      delta = rm.top + (mesa.clientTop || 0) - rg.top;
      const itens = dentro.map(([k, el]) => ({ key: k, alvo: fTop + alvos.get(k).y * fH, altura: el.offsetHeight || 0 }));
      const tops = empilhar(itens, { selecionado: sel, topo: 4 });
      // Cartão novo: preso ao topo do leitor, fora da faixa (não anda com a rolagem); a margem cresce para ele caber.
      if (comNovo) {
        const altura = novo.el.offsetHeight || 0, top = Math.max(0, Math.round(delta));
        fixo = { top, altura, trecho: fTop + (novo.y + Math.min(novo.h, .02) / 2) * fH, visivel: rg.height || margem.clientHeight || Infinity };
      }
      // escritas
      if (fixo) { if (novo.el.style) novo.el.style.top = `${fixo.top}px`; if (margem.style) margem.style.minHeight = `${Math.ceil(fixo.top + fixo.altura + GAP)}px`; }
      let fundo = 0;
      for (const it of itens) {
        const el = cartoes.get(it.key), top = tops.get(it.key);
        if (el?.style) el.style.top = `${Math.round(top)}px`;
        fundo = Math.max(fundo, top + it.altura);
      }
      // Cartões empilhados além do fim da folha: a mesa ganha espaço para rolar até eles.
      mesa.style?.setProperty?.('--margem-extra', `${Math.max(0, Math.ceil(fundo + 16 - (fTop + fH)))}px`);
      sincronizar();
      // O cartão escolhido (ou o novo) cabe na parte visível da margem: se não couber, o documento rola o mínimo.
      const alvo = revelar && itens.find(i => i.key === revelar);
      if (alvo && typeof mesa.scrollBy === 'function') {
        const visivel = rg.height || margem.clientHeight || 0, topo = tops.get(alvo.key) + delta - (mesa.scrollTop || 0), fim = topo + alvo.altura;
        let passo = 0;
        if (topo < 8) passo = topo - 8; else if (fim > visivel - 8) passo = Math.min(topo - 8, fim - visivel + 8);
        if (Math.abs(passo) >= 1) mesa.scrollBy({ top: passo, behavior: semMovimento(win) ? 'auto' : 'smooth' });
      }
    }
    function agendar() { if (!quadroLayout) { quadroLayout = 1; pedir(() => recalcular()); } }

    // Cartões que crescem (conversa aberta, resposta enviada) e mudanças de tamanho da coluna ou do leitor.
    const Observer = win.ResizeObserver;
    const observador = typeof Observer === 'function' ? new Observer(() => agendar()) : null;
    observador?.observe(margem); observador?.observe(mesa);
    const observados = new Set();
    function observar() {
      if (!observador) return;
      const atuais = new Set([...cartoes.values(), ...(novo ? [novo.el] : [])]);
      for (const el of observados) if (!atuais.has(el)) { observador.unobserve(el); observados.delete(el); }
      for (const el of atuais) if (!observados.has(el)) { observador.observe(el); observados.add(el); }
    }

    mesa.addEventListener('scroll', aoRolar, { passive: true });
    margem.addEventListener('scroll', () => { if (margem.scrollTop) margem.scrollTop = 0; }); // a margem só se move com o leitor
    // Roda do mouse sobre a margem: rola o documento (e os cartões com ele), como no Docs. Campos de texto rolam sozinhos.
    margem.addEventListener('wheel', event => {
      if (!ligado || event.ctrlKey || !Number.isFinite(event.deltaY) || !event.deltaY || event.target?.closest?.('textarea')) return;
      const passo = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (mesa.clientHeight || 600) : 1);
      if (typeof mesa.scrollBy !== 'function') return;
      event.preventDefault?.(); mesa.scrollBy({ top: passo, behavior: 'auto' });
    }, { passive: false });
    mq?.addEventListener?.('change', agendar);
    win.addEventListener?.('resize', agendar);
    // Tab até um cartão que está fora da parte visível: o documento rola até o trecho dele.
    trilho.addEventListener('focusin', event => {
      if (!ligado) return;
      const el = event.target, key = [...cartoes].find(([, c]) => c === el)?.[0];
      if (!key || typeof el.getBoundingClientRect !== 'function') return;
      const r = el.getBoundingClientRect(), rg = margem.getBoundingClientRect();
      if (r.top < rg.top || r.bottom > rg.bottom) onFoco?.(key); // a página seleciona o cartão: ele vem para junto do trecho
    });

    return {
      empilhar,
      // Cartões da lista (Map key → elemento), depois de cada desenho da lista.
      setCartoes(mapa) { cartoes = mapa && typeof mapa.entries === 'function' ? new Map(mapa) : new Map(); observar(); recalcular(); },
      // Grifos da página aberta: [{key, y, h}] em frações da folha (null quando o documento fecha).
      setGrifos(info) {
        if (!info || !info.folha) { folha = null; pagina = null; alvos = new Map(); }
        else { folha = info.folha; pagina = info.pagina; alvos = new Map((info.itens || []).filter(i => i && Number.isFinite(i.y)).map(i => [i.key, { y: i.y, h: i.h }])); }
        recalcular();
      },
      selecionar(key, { revelar = true } = {}) { sel = key ?? null; if (ligado) recalcular(revelar && sel && alvos.has(sel) ? sel : null); },
      // Cartão novo (só o orientador) do trecho em y (fração da folha, altura h) da página indicada. Fica preso ao topo
      // do leitor enquanto é escrito; salvo, volta como cartão comum, alinhado ao grifo.
      abrirNovo(el, { pagina: p, y, h = 0 }) {
        if (!ligado || p !== pagina) return false;
        novo = { el, pagina: p, y: Math.max(0, Math.min(1, Number(y) || 0)), h: Math.max(0, Math.min(1, Number(h) || 0)) };
        trocarClasse(el, 'corr--margem', true); trocarClasse(el, 'corr--fixo', true); margem.appendChild(el); observar(); recalcular(); return true;
      },
      fecharNovo() { if (!novo) return; const el = novo.el; novo = null; trocarClasse(el, 'corr--fixo', false); el.remove?.(); observar(); recalcular(); },
      get novoAberto() { return !!novo; },
      contem(key) { const el = cartoes.get(key); return !!el && pai(el) === trilho; },
      ativo: () => ligado,
      recalcular, agendar,
      semMovimento: () => semMovimento(win),
    };
  }

  window.SgtcaMargem = { criar, empilhar };
})();
