(() => {
  'use strict';
  // UI-GRIFOS: trechos comentados grifados sobre a página do PDF (proposta aluno-revisao: .trecho / .trecho__n).
  // Este arquivo não sabe de comentários nem de API: recebe o texto da página (itens do pdf.js), o trecho citado,
  // a região guardada (044) e devolve onde grifar. Texto de usuário só entra por textContent e setAttribute.
  //
  // Âncora: o comentário guarda {pagina, trecho, regiao} (044). Procuramos o trecho na página ignorando espaços,
  // hifens (hifenização de fim de linha), acentos, maiúsculas, ligaduras e aspas tipográficas; se aparecer mais de
  // uma vez, vale a ocorrência mais perto do centro da região. Se o trecho não estiver lá, usamos a região.
  const MAX_OCORRENCIAS = 50, MAX_TEXTO = 200000;
  const IGNORAR = /[\s­‐-―−-]/u;
  const TROCA = { '“': '"', '”': '"', '„': '"', '«': '"', '»': '"', '‘': "'", '’': "'", '‚': "'", '′': "'", '…': '...' };
  function chave(ch) {
    if (IGNORAR.test(ch)) return '';
    return (TROCA[ch] || ch).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('pt-BR');
  }
  // Tira aspas de citação e reticências das pontas (o trecho pode ter sido cortado em 300 caracteres).
  function limparTrecho(trecho) {
    if (typeof trecho !== 'string') return '';
    return trecho.trim().replace(/^["'“”‘’«]+/u, '').replace(/(?:…|\.\.\.)+["'“”‘’»]*$/u, '').replace(/["'“”‘’»]+$/u, '').trim();
  }
  function normalizar(texto) { let s = ''; for (const ch of String(texto || '')) s += chave(ch); return s; }
  // Índice da página: texto normalizado + de onde veio cada caractere (item e posição no item, em UTF-16).
  function indexar(strs) {
    let texto = ''; const item = [], ini = [], fim = [];
    for (let k = 0; k < strs.length && texto.length < MAX_TEXTO; k++) {
      const s = typeof strs[k] === 'string' ? strs[k] : ''; let pos = 0;
      for (const ch of s) {
        const c = chave(ch);
        for (const x of c) { texto += x; item.push(k); ini.push(pos); fim.push(pos + ch.length); }
        pos += ch.length;
      }
    }
    return { texto, item, ini, fim };
  }
  const regiaoValida = r => !!r && [r.x, r.y, r.largura, r.altura].every(Number.isFinite) && r.x >= 0 && r.y >= 0 && r.largura > 0 && r.altura > 0 && r.x + r.largura <= 1 + 1e-9 && r.y + r.altura <= 1 + 1e-9;
  // Devolve {inicio:{item,pos}, fim:{item,pos}} (fim exclusivo) ou null. `centro(k)` dá o centro normalizado do item k.
  function localizar(strs, trecho, regiao, centro, indice) {
    const agulha = normalizar(limparTrecho(trecho));
    if (agulha.length < 2 || !Array.isArray(strs)) return null;
    const idx = indice || indexar(strs);
    const achados = []; let de = 0;
    while (achados.length < MAX_OCORRENCIAS) { const i = idx.texto.indexOf(agulha, de); if (i < 0) break; achados.push(i); de = i + 1; }
    if (!achados.length) return null;
    let melhor = achados[0];
    if (achados.length > 1 && regiaoValida(regiao) && typeof centro === 'function') {
      const cx = regiao.x + regiao.largura / 2, cy = regiao.y + regiao.altura / 2; let menor = Infinity;
      for (const i of achados) { const c = centro(idx.item[i]); if (!c) continue; const d = Math.hypot(c.x - cx, c.y - cy); if (d < menor) { menor = d; melhor = i; } }
    }
    const ultimo = melhor + agulha.length - 1;
    return { inicio: { item: idx.item[melhor], pos: idx.ini[melhor] }, fim: { item: idx.item[ultimo], pos: idx.fim[ultimo] } };
  }
  // Junta retângulos da mesma linha que se tocam (um grifo por linha, como no protótipo).
  function juntar(rects) {
    const ordem = rects.filter(r => r && r.w > 0 && r.h > 0).sort((a, b) => a.y - b.y || a.x - b.x), out = [];
    for (const r of ordem) {
      const u = out[out.length - 1];
      const sobre = u && Math.min(u.y + u.h, r.y + r.h) - Math.max(u.y, r.y) > Math.min(u.h, r.h) / 2;
      if (sobre && r.x <= u.x + u.w + 0.02) { const x = Math.min(u.x, r.x), y = Math.min(u.y, r.y); u.w = Math.max(u.x + u.w, r.x + r.w) - x; u.h = Math.max(u.y + u.h, r.y + r.h) - y; u.x = x; u.y = y; }
      else out.push({ ...r });
    }
    return out.map(prender);
  }
  function prender(r) { const x = Math.max(0, Math.min(1, r.x)), y = Math.max(0, Math.min(1, r.y)); return { x, y, w: Math.max(0, Math.min(1 - x, r.w)), h: Math.max(0, Math.min(1 - y, r.h)) }; }
  // Sem layout (aba oculta, teste): estima pela geometria dos itens, proporcional aos caracteres.
  function retangulosGeometria(caixas, strs, oc) {
    if (!oc) return [];
    const rects = [];
    for (let k = oc.inicio.item; k <= oc.fim.item; k++) {
      const c = caixas[k], s = strs[k] || ''; if (!c || !s.length) continue;
      const a = k === oc.inicio.item ? oc.inicio.pos / s.length : 0, b = k === oc.fim.item ? oc.fim.pos / s.length : 1;
      if (b > a) rects.push({ x: c.x + c.w * a, y: c.y, w: c.w * (b - a), h: c.h });
    }
    return juntar(rects);
  }
  // Com layout: retângulos reais do intervalo na camada de texto, relativos à folha.
  function retangulosDom(doc, divs, oc, caixaFolha) {
    if (!oc || typeof doc?.createRange !== 'function' || !(caixaFolha?.width > 0 && caixaFolha.height > 0)) return [];
    const a = divs[oc.inicio.item]?.firstChild, b = divs[oc.fim.item]?.firstChild;
    if (!a || !b) return [];
    try {
      const range = doc.createRange(); range.setStart(a, Math.min(oc.inicio.pos, a.length ?? oc.inicio.pos)); range.setEnd(b, Math.min(oc.fim.pos, b.length ?? oc.fim.pos));
      return juntar([...range.getClientRects()].filter(r => r.width > 0.5 && r.height > 0.5).map(r => ({ x: (r.left - caixaFolha.left) / caixaFolha.width, y: (r.top - caixaFolha.top) / caixaFolha.height, w: r.width / caixaFolha.width, h: r.height / caixaFolha.height })));
    } catch { return []; }
  }
  // Clique sobre a página: qual grifo está embaixo (o menor, se houver sobreposição).
  function acertar(desenhos, x, y) {
    let chaveAchada = null, area = Infinity;
    for (const [k, d] of desenhos) for (const r of d.caixas) if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h && r.w * r.h < area) { area = r.w * r.h; chaveAchada = k; }
    return chaveAchada;
  }
  const pct = v => `${(v * 100).toFixed(3)}%`;
  function posicionar(n, r) { n.style.left = pct(r.x); n.style.top = pct(r.y); n.style.width = pct(r.w); n.style.height = pct(r.h); }
  // Desenha um grifo: faixas (decorativas, sob a camada de texto) e o número, que é o botão (sobre a camada).
  function desenhar(doc, faixas, numeros, marca, caixas, modo) {
    const partes = [];
    for (const r of caixas) {
      const f = doc.createElement('span'); f.className = 'trecho trecho--pdf' + (modo === 'regiao' ? ' trecho--regiao' : '');
      f.setAttribute('aria-hidden', 'true'); posicionar(f, r); faixas.appendChild(f); partes.push(f);
    }
    const b = doc.createElement('button'); b.type = 'button'; b.className = 'trecho__n trecho__n--pdf';
    b.textContent = marca.n ? String(marca.n) : '•'; b.setAttribute('aria-label', marca.rotulo);
    b.style.left = pct(caixas[0].x); b.style.top = pct(caixas[0].y);
    if (b.dataset) b.dataset.grifo = marca.key;
    numeros.appendChild(b);
    return { botao: b, faixas: partes, caixas, modo };
  }
  function estado(d, sel, feito) {
    for (const n of [...d.faixas, d.botao]) {
      const base = n.className.replace(/\s+is-(?:sel|done)\b/g, '');
      n.className = base + (sel ? ' is-sel' : '') + (feito ? ' is-done' : '');
    }
    d.botao.setAttribute('aria-pressed', String(!!sel));
  }
  // Rótulo acessível: "Correção 3: início do comentário…" (texto puro; quem chama passa o texto do comentário).
  function rotulo(n, texto, rascunho) {
    const t = String(texto || '').replace(/\s+/g, ' ').trim(), curto = t.length > 80 ? t.slice(0, 79).trimEnd() + '…' : t;
    const nome = rascunho ? 'Rascunho de correção' : n ? `Correção ${n}` : 'Correção';
    return curto ? `${nome}: ${curto}` : nome;
  }
  const semMovimento = win => !!win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  // Rola só a caixa que tem a barra (a mesa do leitor ou a lista do painel), sem mexer na janela; centraliza o alvo.
  // Com prefers-reduced-motion, sem animação. Sem caixa com barra (celular), cai no scrollIntoView, também centralizado.
  // `caixa` (opcional): o retângulo a centralizar, quando o alvo tem várias partes (as linhas de um grifo).
  function rolarAte(el, win = window, caixa = null) {
    if (!el) return;
    const behavior = semMovimento(win) ? 'auto' : 'smooth', estilo = win?.getComputedStyle?.bind(win);
    let p = el.parentElement;
    while (p && estilo) { const o = estilo(p).overflowY; if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) break; p = p.parentElement; }
    if (!p || !estilo || typeof p.scrollTo !== 'function') { el.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior }); return; }
    const a = caixa || el.getBoundingClientRect(), b = p.getBoundingClientRect();
    const top = p.scrollTop + (a.top - b.top) - Math.max(0, (p.clientHeight - a.height) / 2);
    const left = a.left >= b.left && a.right <= b.right ? p.scrollLeft : p.scrollLeft + (a.left - b.left) - Math.max(0, (p.clientWidth - a.width) / 2);
    p.scrollTo({ top: Math.max(0, top), left: Math.max(0, left), behavior });
  }
  window.SgtcaGrifos = { normalizar, limparTrecho, indexar, localizar, regiaoValida, juntar, retangulosGeometria, retangulosDom, acertar, desenhar, estado, rotulo, semMovimento, rolarAte };
})();
