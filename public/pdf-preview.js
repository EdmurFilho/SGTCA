(() => {
  'use strict';
  window.SgtcaPdfPreview = function createPdfPreview({ root, canvas, previous, next, indicator, zoomOut, zoomIn, fit, query, search, result, onPageChange = () => {}, onMarkActivate = null, selectionAction = null, onLayout = null, loadLibrary = () => import('/vendor/pdfjs/pdf.mjs') }) {
    const MAX_PAGES = 300, MAX_PIXELS = 8000000, MAX_SIDE = 4096;
    let generation = 0, rendering = 0, loading = null, pdf = null, task = null, pageNumber = 1, scale = 1, searching = 0;
    let selection = null, overlay = null;
    // UI-GRIFOS: camada de texto (pdf.js TextLayer) e grifos dos trechos comentados, só na página aberta.
    let lib = null, folha = null, camadaTexto = null, faixas = null, numeros = null, textoTask = null, pagina = null, marcas = [], marcaSel = null, desenhos = new Map(), acaoSel = null, ancoraSel = null;
    // FIX-DOCS: o botão "Comentar" fica parado enquanto o ponteiro está sobre ele ou apertado, e só muda de lugar quando o
    // intervalo selecionado muda de fato. A âncora é a do momento em que ele apareceu (ou mudou de lugar).
    let intervaloSel = null, sobreAcao = false, apertandoAcao = false;
    let pendente = null; // UI-DOCS: trecho do comentário que está sendo escrito (grifo provisório, sem número)
    function clearRegion() { if (selection) { selection.resolve(null); selection = null; } if (overlay) { overlay.remove(); overlay = null; } }
    function makeOverlay() {
      const host = canvas.parentElement;
      if (!host || !canvas.ownerDocument) return null;
      host.style.position = 'relative';
      const n = canvas.ownerDocument.createElement('div');
      Object.assign(n.style, { position: 'absolute', left: canvas.offsetLeft + 'px', top: canvas.offsetTop + 'px', width: canvas.getBoundingClientRect().width + 'px', height: canvas.getBoundingClientRect().height + 'px', pointerEvents: 'none', boxSizing: 'border-box', zIndex: '2' }); host.appendChild(n); overlay = n; return n;
    }
    function showRegion(region) {
      clearRegion(); if (!pdf || !region) return false;
      const {x,y,largura,altura} = region; if (![x,y,largura,altura].every(Number.isFinite) || x < 0 || y < 0 || largura <= 0 || altura <= 0 || x + largura > 1 || y + altura > 1) return false;
      const n = makeOverlay(); if (!n) return false;
      const box = canvas.ownerDocument.createElement('div'); Object.assign(box.style, { position: 'absolute', left: x*100+'%', top: y*100+'%', width: largura*100+'%', height: altura*100+'%', border: '3px solid var(--advance)', background: 'color-mix(in srgb, var(--advance) 18%, transparent)', boxSizing: 'border-box' }); n.appendChild(box); return true;
    }
    function selectRegion() {
      clearRegion(); if (!pdf || task || !canvas.width) return Promise.resolve(null);
      const n = makeOverlay(); if (!n) return Promise.resolve(null);
      n.style.pointerEvents = 'auto'; n.style.touchAction = 'none'; n.style.cursor = 'crosshair'; n.tabIndex = 0; n.setAttribute('role', 'application'); n.setAttribute('aria-label', 'Arraste para marcar uma região. Escape cancela. Alternativa por teclado nos campos de porcentagem.');
      const rect = canvas.getBoundingClientRect(), stamp = generation, number = pageNumber;
      const point = e => ({ x: Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width)), y: Math.max(0,Math.min(1,(e.clientY-rect.top)/rect.height)) });
      const box = canvas.ownerDocument.createElement('div'); Object.assign(box.style,{position:'absolute',border:'2px solid var(--advance)',background:'color-mix(in srgb, var(--advance) 20%, transparent)',pointerEvents:'none',boxSizing:'border-box'}); n.appendChild(box);
      let start = null, pointer = null;
      function region(e) { const end=point(e); return {x:Math.min(start.x,end.x),y:Math.min(start.y,end.y),largura:Math.abs(start.x-end.x),altura:Math.abs(start.y-end.y)}; }
      function draw(r) { Object.assign(box.style,{left:r.x*100+'%',top:r.y*100+'%',width:r.largura*100+'%',height:r.altura*100+'%'}); }
      return new Promise(resolve => {
        const ownSelection = { resolve }; selection = ownSelection;
        n.addEventListener('pointerdown', e => { if (selection !== ownSelection || e.button !== undefined && e.button !== 0 || pointer !== null) return; e.preventDefault(); pointer=e.pointerId; start=point(e); n.setPointerCapture?.(pointer); });
        n.addEventListener('pointermove', e => { if (selection === ownSelection && start && e.pointerId===pointer) { e.preventDefault(); draw(region(e)); } });
        n.addEventListener('pointerup', e => { if (selection !== ownSelection || !start || e.pointerId!==pointer) return; e.preventDefault(); const r=region(e); const good=stamp===generation && number===pageNumber && r.largura>.001 && r.altura>.001; selection=null; n.style.pointerEvents='none'; n.style.touchAction=''; draw(r); if (!good) { clearRegion(); resolve(null); } else resolve({pagina:number,regiao:r}); });
        n.addEventListener('pointercancel', () => { if (selection === ownSelection) clearRegion(); }); n.addEventListener('keydown', e => { if(selection === ownSelection && e.key==='Escape') { e.preventDefault(); clearRegion(); } }); n.focus?.();
      });
    }
    const ignoreFailure = promise => { Promise.resolve(promise).catch(() => {}); };
    function buttons() { previous.disabled = !pdf || pageNumber <= 1; next.disabled = !pdf || pageNumber >= pdf.numPages; for (const button of [zoomOut, zoomIn, fit, search]) button.disabled = !pdf; }
    function clear() {
      clearRegion(); limparTexto(); generation++; rendering++; searching++;
      task?.cancel(); task = null;
      if (loading) ignoreFailure(loading.destroy()); else if (pdf) ignoreFailure(pdf.destroy());
      loading = null; pdf = null; canvas.width = 0; canvas.height = 0; root.hidden = true; indicator.textContent = ''; result.textContent = ''; query.value = ''; pendente = null; buttons(); emitirLayout();
    }
    async function render() {
      clearRegion();
      if (!pdf) return;
      const current = ++rendering, stamp = generation, document = pdf, number = pageNumber;
      const oldTask = task; task = null; oldTask?.cancel();
      if (oldTask) { try { await oldTask.promise; } catch {} }
      if (current !== rendering || stamp !== generation) return;
      limparTexto(); canvas.width = 0; canvas.height = 0; result.textContent = ''; searching++;
      const page = await document.getPage(number);
      if (current !== rendering || stamp !== generation) return;
      const base = page.getViewport({ scale: 1 });
      if (!(base.width > 0 && base.height > 0 && Number.isFinite(base.width * base.height))) throw new Error('Dimensões da página inválidas.');
      const boundedScale = Math.min(scale, MAX_SIDE / base.width, MAX_SIDE / base.height, Math.sqrt(MAX_PIXELS / (base.width * base.height)));
      const viewport = page.getViewport({ scale: boundedScale });
      canvas.width = Math.max(1, Math.floor(viewport.width)); canvas.height = Math.max(1, Math.floor(viewport.height));
      indicator.textContent = `Página ${number} de ${document.numPages} · ${Math.round(boundedScale * 100)}%`;
      const ownTask = page.render({ canvasContext: canvas.getContext('2d'), viewport }); task = ownTask;
      try { await ownTask.promise; } catch (error) { if (current === rendering && stamp === generation) throw error; } finally { if (task === ownTask) task = null; }
      if (current !== rendering || stamp !== generation) return;
      try { await montarTexto(page, viewport, current, stamp, number); } catch { /* sem camada de texto: o leitor segue, sem grifos */ }
      if (current === rendering && stamp === generation) { buttons(); onPageChange(number); emitirLayout(); }
    }
    async function open(bytes) {
      clear(); const stamp = generation;
      try {
        if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 15 * 1024 * 1024) throw new Error('PDF inválido ou acima do limite.');
        const library = await loadLibrary(); if (stamp !== generation) return; lib = library;
        library.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.mjs';
        const ownLoading = library.getDocument({ data: bytes, isEvalSupported: false, enableXfa: false, disableFontFace: true, useSystemFonts: false, maxImageSize: MAX_PIXELS, canvasMaxAreaInBytes: 4 * MAX_PIXELS, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, wasmUrl: '/vendor/pdfjs/wasm/', useWasm: false }); loading = ownLoading;
        const document = await ownLoading.promise;
        if (stamp !== generation) { ignoreFailure(document.destroy()); return; }
        if (!Number.isSafeInteger(document.numPages) || document.numPages < 1 || document.numPages > MAX_PAGES) throw new Error('O visualizador aceita documentos de até 300 páginas.');
        pdf = document; pageNumber = 1; scale = 1; root.hidden = false; buttons(); await render();
      } catch (error) { if (stamp !== generation) return; clear(); throw error; }
    }
    async function move(delta) { if (!pdf) return; pageNumber = Math.max(1, Math.min(pdf.numPages, pageNumber + delta)); await render(); }
    async function zoom(factor) { if (!pdf) return; scale = Math.max(.25, Math.min(3, scale * factor)); await render(); }
    async function fitWidth() {
      if (!pdf) return;
      const stamp = generation, current = rendering, document = pdf;
      const page = await document.getPage(pageNumber);
      if (stamp !== generation || current !== rendering) return;
      scale = Math.max(.25, Math.min(3, (root.clientWidth || 600) / page.getViewport({ scale: 1 }).width)); await render();
    }
    async function find() {
      if (!pdf) return;
      const stamp = generation, current = ++searching, number = pageNumber, needle = query.value.trim().slice(0, 200).toLocaleLowerCase('pt-BR');
      if (!needle) { result.textContent = 'Digite um texto para buscar nesta página.'; return; }
      const page = await pdf.getPage(number), content = await page.getTextContent();
      if (stamp !== generation || current !== searching || number !== pageNumber) return;
      const text = content.items.slice(0, 10000).map(item => typeof item.str === 'string' ? item.str.slice(0, 1000) : '').join(' ').slice(0, 100000);
      const index = text.toLocaleLowerCase('pt-BR').indexOf(needle);
      result.textContent = index < 0 ? 'Texto não encontrado nesta página. PDFs digitalizados podem não conter texto pesquisável.' : `Encontrado nesta página: …${text.slice(Math.max(0, index - 60), index + needle.length + 100)}…`;
    }
    function run(operation) { void operation().catch(error => { if (pdf) result.textContent = 'Não foi possível concluir a operação no PDF.'; }); }
    previous.addEventListener('click', () => run(() => move(-1))); next.addEventListener('click', () => run(() => move(1)));
    zoomOut.addEventListener('click', () => run(() => zoom(1 / 1.25))); zoomIn.addEventListener('click', () => run(() => zoom(1.25))); fit.addEventListener('click', () => run(fitWidth)); search.addEventListener('click', () => run(find));
    async function goToPage(number) { if (!pdf || !Number.isSafeInteger(number) || number < 1 || number > pdf.numPages) return false; const stamp = generation, ownRender = rendering + 1; pageNumber = number; await render(); const current = stamp === generation && ownRender === rendering && pageNumber === number && !!pdf; if (current) canvas.scrollIntoView?.({ block: 'start' }); return current; }
    // ── UI-GRIFOS ─────────────────────────────────────────────────────────────────────────────────────────────
    const G = () => window.SgtcaGrifos;
    const doc = () => canvas.ownerDocument;
    // A folha envolve o canvas para receber as camadas por cima. Só existe quando há pdf.js com TextLayer e o módulo
    // de grifos; sem eles (testes, painel do aluno) o leitor continua como antes.
    function prepararFolha() {
      if (folha) return folha;
      const d = doc(), host = canvas.parentElement;
      if (!G() || !lib?.TextLayer || typeof d?.createElement !== 'function' || typeof host?.insertBefore !== 'function') return null;
      folha = d.createElement('div'); folha.className = 'pdf-folha';
      host.insertBefore(folha, canvas); folha.appendChild(canvas);
      folha.addEventListener('click', clicarFolha);
      folha.addEventListener('pointermove', passarFolha);
      if (selectionAction) {
        d.addEventListener?.('selectionchange', () => { const g = generation; setTimeout(() => { if (g === generation) lerSelecao(); }, 0); });
        // Soltou o botão do mouse (ou tirou o dedo) fora do "Comentar": a posição volta a seguir a seleção.
        for (const tipo of ['pointerup', 'pointercancel']) d.addEventListener?.(tipo, soltarAcao, true);
      }
      return folha;
    }
    function limparTexto() {
      textoTask?.cancel?.(); textoTask = null;
      for (const n of [faixas, camadaTexto, numeros, acaoSel]) n?.remove?.();
      faixas = camadaTexto = numeros = acaoSel = null; ancoraSel = null; intervaloSel = null; sobreAcao = apertandoAcao = false; pagina = null; desenhos = new Map();
      if (folha) folha.className = 'pdf-folha';
    }
    async function montarTexto(page, viewport, current, stamp, number) {
      if (!prepararFolha() || typeof page.getTextContent !== 'function') return;
      const content = await page.getTextContent();
      if (current !== rendering || stamp !== generation) return;
      const d = doc(), layer = d.createElement('div'), baixo = d.createElement('div'), cima = d.createElement('div');
      layer.className = 'textLayer'; baixo.className = 'pdf-grifos'; cima.className = 'pdf-grifos pdf-grifos--n';
      folha.style.setProperty('--total-scale-factor', String(viewport.scale));
      folha.appendChild(baixo); folha.appendChild(layer); folha.appendChild(cima);
      faixas = baixo; camadaTexto = layer; numeros = cima;
      cima.addEventListener('keydown', teclaGrifo);
      const task = new lib.TextLayer({ textContentSource: content, container: layer, viewport }); textoTask = task;
      await task.render();
      if (current !== rendering || stamp !== generation || textoTask !== task) return;
      textoTask = null;
      const itens = (content.items || []).filter(i => typeof i?.str === 'string');
      const vw = viewport.width, vh = viewport.height;
      const caixas = itens.map(i => {
        const t = i.transform; if (!Array.isArray(t) || typeof viewport.convertToViewportPoint !== 'function') return null;
        const [x, y] = viewport.convertToViewportPoint(t[4], t[5]), alt = Math.hypot(t[2], t[3]) * viewport.scale;
        return { x: x / vw, y: (y - alt * .85) / vh, w: (Number(i.width) || 0) * viewport.scale / vw, h: alt * 1.1 / vh };
      });
      const strs = [...(task.textContentItemsStr || itens.map(i => i.str))];
      pagina = { numero: number, strs, divs: [...(task.textDivs || [])], caixas, indice: G().indexar(strs) };
      desenharGrifos();
    }
    function desenharGrifos() {
      const S = G(); if (!S || !pagina || !faixas || pagina.numero !== pageNumber) return;
      faixas.replaceChildren(); numeros.replaceChildren(); desenhos = new Map();
      const caixaFolha = folha.getBoundingClientRect?.();
      const centro = k => { const c = pagina.caixas[k]; return c ? { x: c.x + c.w / 2, y: c.y + c.h / 2 } : null; };
      const achados = [];
      for (const m of marcas) {
        if (m.pagina !== pageNumber || achados.length >= 300) continue;
        let caixas = [], modo = null;
        const oc = m.trecho ? S.localizar(pagina.strs, m.trecho, m.regiao, centro, pagina.indice) : null;
        if (oc) { caixas = S.retangulosDom(doc(), pagina.divs, oc, caixaFolha); if (!caixas.length) caixas = S.retangulosGeometria(pagina.caixas, pagina.strs, oc); if (caixas.length) modo = 'texto'; }
        if (!modo && S.regiaoValida(m.regiao)) { caixas = [{ x: m.regiao.x, y: m.regiao.y, w: m.regiao.largura, h: m.regiao.altura }]; modo = 'regiao'; }
        if (modo) achados.push({ m, caixas, modo });
      }
      // Ordem de leitura da página: é a ordem do Tab e das setas.
      achados.sort((a, b) => a.caixas[0].y - b.caixas[0].y || a.caixas[0].x - b.caixas[0].x);
      for (const { m, caixas, modo } of achados) {
        const desenho = S.desenhar(doc(), faixas, numeros, m, caixas, modo);
        desenho.botao.addEventListener('click', event => { event?.stopPropagation?.(); ativar(m.key); });
        S.estado(desenho, marcaSel === m.key, m.feito); desenhos.set(m.key, desenho);
      }
      desenharPendente(S, centro, caixaFolha);
    }
    // UI-DOCS: enquanto o orientador escreve, o trecho escolhido fica grifado (forte, sem número), como no Docs.
    function desenharPendente(S, centro, caixaFolha) {
      if (!pendente || pendente.pagina !== pageNumber || !faixas) return;
      const oc = pendente.trecho ? S.localizar(pagina.strs, pendente.trecho, pendente.regiao, centro, pagina.indice) : null;
      let caixas = oc ? S.retangulosDom(doc(), pagina.divs, oc, caixaFolha) : [];
      if (oc && !caixas.length) caixas = S.retangulosGeometria(pagina.caixas, pagina.strs, oc);
      if (!caixas.length && S.regiaoValida(pendente.regiao)) caixas = [{ x: pendente.regiao.x, y: pendente.regiao.y, w: pendente.regiao.largura, h: pendente.regiao.altura }];
      for (const r of caixas) {
        const f = doc().createElement('span'); f.className = 'trecho trecho--pdf trecho--novo is-sel'; f.setAttribute('aria-hidden', 'true');
        f.style.left = `${(r.x * 100).toFixed(3)}%`; f.style.top = `${(r.y * 100).toFixed(3)}%`; f.style.width = `${(r.w * 100).toFixed(3)}%`; f.style.height = `${(r.h * 100).toFixed(3)}%`;
        faixas.appendChild(f);
      }
    }
    // UI-DOCS: onde cada grifo da página aberta começa e termina (frações da folha), para a margem de comentários.
    function emitirLayout() {
      if (typeof onLayout !== 'function') return;
      if (!pdf || !folha || !camadaTexto || !pagina || pagina.numero !== pageNumber) { try { onLayout(pdf && folha ? { folha, pagina: pageNumber, itens: [] } : null); } catch {} return; }
      const itens = [...desenhos].map(([key, d]) => { const y0 = Math.min(...d.caixas.map(c => c.y)), y1 = Math.max(...d.caixas.map(c => c.y + c.h)); return { key, y: y0, h: Math.max(0, y1 - y0) }; });
      try { onLayout({ folha, pagina: pageNumber, itens }); } catch { /* a margem é só apresentação */ }
    }
    function ativar(key) { if (!desenhos.has(key)) return; marcaSel = key; for (const m of marcas) { const d = desenhos.get(m.key); if (d) G().estado(d, m.key === key, m.feito); } onMarkActivate?.(key); }
    // UI-DOCS: "Ir para o trecho" centraliza o grifo inteiro (todas as linhas), não só a primeira.
    function rolarPara(n, caixa) { G()?.rolarAte(n, window, caixa); }
    function uniao(d) {
      const rs = (d.faixas.length ? d.faixas : [d.botao]).map(n => n?.getBoundingClientRect?.()).filter(r => r && r.width > 0 && r.height > 0);
      if (!rs.length) return null;
      const top = Math.min(...rs.map(r => r.top)), bottom = Math.max(...rs.map(r => r.bottom)), left = Math.min(...rs.map(r => r.left)), right = Math.max(...rs.map(r => r.right));
      return { top, bottom, left, right, width: right - left, height: bottom - top };
    }
    // Setas percorrem os grifos da página (Tab também, na ordem dos números).
    function teclaGrifo(event) {
      const lista = [...desenhos.values()].map(d => d.botao), i = lista.indexOf(event.target);
      if (i < 0) return;
      const passo = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key], alvo = event.key === 'Home' ? lista[0] : event.key === 'End' ? lista[lista.length - 1] : passo ? lista[(i + passo + lista.length) % lista.length] : null;
      if (!alvo) return; event.preventDefault?.(); alvo.focus?.();
    }
    function pontoNaFolha(event) {
      const r = folha?.getBoundingClientRect?.(); if (!(r?.width > 0 && r.height > 0)) return null;
      return { x: (event.clientX - r.left) / r.width, y: (event.clientY - r.top) / r.height };
    }
    function temSelecao() { const s = doc()?.getSelection?.(); return !!s && !s.isCollapsed && String(s).trim() !== ''; }
    function clicarFolha(event) {
      if (!desenhos.size || temSelecao() || event.target?.closest?.('button')) return;
      const p = pontoNaFolha(event); const key = p && G().acertar(desenhos, p.x, p.y);
      if (key) ativar(key);
    }
    function passarFolha(event) {
      if (!folha || !desenhos.size) return;
      const p = pontoNaFolha(event), sobre = !!(p && G().acertar(desenhos, p.x, p.y));
      const tem = / is-sobre-grifo\b/.test(folha.className);
      if (sobre !== tem) folha.className = 'pdf-folha' + (sobre ? ' is-sobre-grifo' : '');
    }
    // Orientador: texto selecionado na camada vira âncora {pagina, trecho, regiao} e aparece "Comentar este trecho".
    const congelado = () => !!acaoSel && (sobreAcao || apertandoAcao);
    const mesmoIntervalo = (a, b) => !!a && !!b && a.sc != null && a.sc === b.sc && a.so === b.so && a.ec === b.ec && a.eo === b.eo;
    function fecharAcao() { acaoSel?.remove?.(); acaoSel = null; ancoraSel = null; intervaloSel = null; sobreAcao = apertandoAcao = false; }
    // Depois de soltar ou sair de cima do botão, confere a seleção uma vez (depois do clique, se houver clique).
    function reler() { const g = generation; setTimeout(() => { if (g === generation && !congelado()) lerSelecao(); }, 0); }
    function soltarAcao() { if (!apertandoAcao) return; apertandoAcao = false; reler(); }
    function lerSelecao() {
      if (congelado()) return; // o ponteiro está no botão: nada de mudar de lugar nem sumir antes do clique
      const d = doc(), s = d?.getSelection?.();
      if (!s || s.isCollapsed || !s.rangeCount || !camadaTexto || !pagina) return fecharAcao();
      const range = s.getRangeAt(0);
      if (!camadaTexto.contains?.(range.commonAncestorContainer)) return fecharAcao();
      const intervalo = { sc: range.startContainer, so: range.startOffset, ec: range.endContainer, eo: range.endOffset };
      if (acaoSel && mesmoIntervalo(intervalo, intervaloSel)) return; // a seleção não mudou de fato: o botão fica onde está
      const texto = String(s).replace(/\s+/g, ' ').trim();
      const r = folha.getBoundingClientRect(), caixas = [...range.getClientRects()].filter(c => c.width > 0 && c.height > 0);
      if (texto.length < 2 || !caixas.length || !(r.width > 0)) return fecharAcao();
      const x0 = Math.min(...caixas.map(c => c.left)), y0 = Math.min(...caixas.map(c => c.top)), x1 = Math.max(...caixas.map(c => c.right)), y1 = Math.max(...caixas.map(c => c.bottom));
      const x = Math.max(0, Math.min(.9999, (x0 - r.left) / r.width)), y = Math.max(0, Math.min(.9999, (y0 - r.top) / r.height));
      const regiao = { x, y, largura: Math.max(.0001, Math.min(1 - x, (x1 - x0) / r.width)), altura: Math.max(.0001, Math.min(1 - y, (y1 - y0) / r.height)) };
      intervaloSel = intervalo;
      ancoraSel = { pagina: pageNumber, trecho: texto.length > 300 ? texto.slice(0, 299).trimEnd() + '…' : texto, regiao };
      if (!acaoSel) {
        // UI-DOCS: botão flutuante na margem direita da seleção (como no Docs): ícone + "Comentar".
        acaoSel = d.createElement('button'); acaoSel.type = 'button'; acaoSel.className = 'btn btn--sm pdf-selecao';
        acaoSel.setAttribute('aria-label', selectionAction.label || 'Comentar este trecho');
        if (typeof d.createElementNS === 'function') {
          const svg = d.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = d.createElementNS('http://www.w3.org/2000/svg', 'use');
          svg.setAttribute('class', 'i i--sm'); svg.setAttribute('aria-hidden', 'true'); use.setAttribute('href', '/assets/metis-icons.svg#message-square'); svg.appendChild(use); acaoSel.appendChild(svg);
        }
        const rotulo = d.createElement('span'); rotulo.textContent = selectionAction.short || 'Comentar'; acaoSel.appendChild(rotulo);
        // FIX-DOCS: apertar o botão não mexe na seleção (mouse e toque) e congela a posição até soltar.
        acaoSel.addEventListener('pointerdown', event => { event.preventDefault?.(); apertandoAcao = true; });
        acaoSel.addEventListener('mousedown', event => event.preventDefault?.());
        acaoSel.addEventListener('pointerenter', () => { sobreAcao = true; });
        acaoSel.addEventListener('pointerleave', () => { sobreAcao = false; if (!apertandoAcao) reler(); });
        acaoSel.addEventListener('click', () => { const a = ancoraSel; if (!a) return; fecharAcao(); d.getSelection?.()?.removeAllRanges?.(); selectionAction.onChoose?.(a); });
        folha.appendChild(acaoSel);
      }
      // À direita do fim da seleção, na altura da última linha; perto da borda da folha, entra para dentro dela.
      const ultima = caixas.reduce((a, c) => (c.bottom > a.bottom || (c.bottom === a.bottom && c.right > a.right) ? c : a), caixas[0]);
      const fx = Math.max(0, Math.min(1, (x1 - r.left) / r.width)), dentro = fx > .82;
      acaoSel.className = 'btn btn--sm pdf-selecao' + (dentro ? ' pdf-selecao--dentro' : '');
      acaoSel.style.left = `${(fx * 100).toFixed(2)}%`;
      acaoSel.style.top = `${(Math.max(0, Math.min(.99, ((dentro ? ultima.bottom : (ultima.top + ultima.bottom) / 2) - r.top) / r.height)) * 100).toFixed(2)}%`;
    }
    // Grifos vindos dos comentários: [{key, n, pagina, trecho, regiao, rotulo, feito}]. Guardados entre aberturas.
    function setMarks(list) {
      marcas = (Array.isArray(list) ? list : []).filter(m => m && m.key && Number.isSafeInteger(m.pagina) && m.pagina >= 1)
        .map(m => ({ key: String(m.key), n: Number.isSafeInteger(m.n) ? m.n : null, pagina: m.pagina, trecho: typeof m.trecho === 'string' ? m.trecho.slice(0, 300) : null, regiao: m.regiao || null, rotulo: String(m.rotulo || 'Correção'), feito: m.feito === true }));
      if (marcaSel && !marcas.some(m => m.key === marcaSel)) marcaSel = null;
      desenharGrifos(); emitirLayout();
    }
    function setPendente(anchor) {
      const ok = anchor && Number.isSafeInteger(anchor.pagina);
      pendente = ok ? { pagina: anchor.pagina, trecho: typeof anchor.trecho === 'string' ? anchor.trecho.slice(0, 300) : null, regiao: anchor.regiao || null } : null;
      desenharGrifos();
    }
    // Correção → documento: abre a página, destaca o grifo e rola até ele. Devolve 'texto', 'regiao', null (sem
    // grifo, só a página) ou false (sem documento ou navegação vencida).
    async function selectMark(key, { scroll = true } = {}) {
      const m = marcas.find(x => x.key === key); marcaSel = m ? m.key : null;
      if (!pdf || !m) return false;
      if (m.pagina !== pageNumber && !await goToPage(m.pagina)) return false;
      if (marcaSel !== m.key || pageNumber !== m.pagina) return false;
      for (const x of marcas) { const d = desenhos.get(x.key); if (d) G().estado(d, x.key === key, x.feito); }
      const d = desenhos.get(key); if (!d) return null;
      if (scroll) rolarPara(d.faixas[0] || d.botao, uniao(d));
      return d.modo;
    }
    function markStatus(key) { return desenhos.get(key)?.modo || null; }
    window.addEventListener?.('resize', clearRegion);
    clear(); return { open, clear, move, zoom, fitWidth, find, getCurrentPage: () => pdf ? pageNumber : null, goToPage, selectRegion, showRegion, clearRegion, setMarks, selectMark, markStatus, setPendente };
  };
})();
