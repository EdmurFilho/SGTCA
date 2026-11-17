(() => {
  'use strict';
  window.SgtcaPdfPreview = function createPdfPreview({ root, canvas, previous, next, indicator, zoomOut, zoomIn, fit, query, search, result, onPageChange = () => {}, loadLibrary = () => import('/vendor/pdfjs/pdf.mjs') }) {
    const MAX_PAGES = 300, MAX_PIXELS = 8000000, MAX_SIDE = 4096;
    let generation = 0, rendering = 0, loading = null, pdf = null, task = null, pageNumber = 1, scale = 1, searching = 0;
    let selection = null, overlay = null;
    const host = canvas.parentElement;
    function clearRegion() { if (selection) { selection.resolve(null); selection = null; } if (overlay) { overlay.remove(); overlay = null; } }
    function makeOverlay() {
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
      clearRegion(); generation++; rendering++; searching++;
      task?.cancel(); task = null;
      if (loading) ignoreFailure(loading.destroy()); else if (pdf) ignoreFailure(pdf.destroy());
      loading = null; pdf = null; canvas.width = 0; canvas.height = 0; root.hidden = true; indicator.textContent = ''; result.textContent = ''; query.value = ''; buttons();
    }
    async function render() {
      clearRegion();
      if (!pdf) return;
      const current = ++rendering, stamp = generation, document = pdf, number = pageNumber;
      const oldTask = task; task = null; oldTask?.cancel();
      if (oldTask) { try { await oldTask.promise; } catch {} }
      if (current !== rendering || stamp !== generation) return;
      canvas.width = 0; canvas.height = 0; result.textContent = ''; searching++;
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
      if (current === rendering && stamp === generation) { buttons(); onPageChange(number); }
    }
    async function open(bytes) {
      clear(); const stamp = generation;
      try {
        if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 15 * 1024 * 1024) throw new Error('PDF inválido ou acima do limite.');
        const library = await loadLibrary(); if (stamp !== generation) return;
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
    window.addEventListener?.('resize', clearRegion);
    clear(); return { open, clear, move, zoom, fitWidth, find, getCurrentPage: () => pdf ? pageNumber : null, goToPage, selectRegion, showRegion, clearRegion };
  };
})();
