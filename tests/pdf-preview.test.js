'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const source = fs.readFileSync('public/pdf-preview.js', 'utf8');
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function node() { return { hidden: false, disabled: false, value: '', textContent: '', clientWidth: 600, addEventListener() {}, getContext: () => ({}) }; }
function setup({ pages = 3, loadingGate, pageGate, renderGate, textGate, regionDom = false } = {}) {
 const window = {}, requested = [], renderings = [], options = []; let destroyed = 0, canceled = 0;
 const pdf = { numPages: pages, destroy: async () => { destroyed++; }, async getPage(number) { requested.push(number); if (pageGate) await pageGate.promise; return { getViewport: ({ scale }) => ({ width: 1000 * scale, height: 2000 * scale }), getTextContent: async () => { if (textGate) await textGate.promise; return { items: [{ str: '<script>conteúdo seguro</script>' }] }; }, render(args) { renderings.push(args); return { promise: renderings.length === 1 && renderGate ? renderGate.promise : Promise.resolve(), cancel() { canceled++; renderGate?.reject(new Error('cancel')); } }; } }; } };
 const loading = { promise: loadingGate?.promise || Promise.resolve(pdf), destroy: async () => { destroyed++; } };
 const library = { GlobalWorkerOptions: {}, getDocument(args) { options.push(args); return loading; } };
 vm.runInNewContext(source, { window, Uint8Array, Promise });
 const elements = Object.fromEntries(['root','canvas','previous','next','indicator','zoomOut','zoomIn','fit','query','search','result'].map(k => [k, node()]));
 if (regionDom) {
  const create = () => ({ style: {}, children: [], handlers: {}, setAttribute() {}, appendChild(n) { this.children.push(n); n.parent=this; }, remove() { this.parent.children=this.parent.children.filter(n=>n!==this); }, addEventListener(k,f) { this.handlers[k]=f; }, focus() {}, setPointerCapture() {} });
  const host=create(); elements.canvas.parentElement=host; elements.canvas.ownerDocument={createElement:create}; elements.canvas.offsetLeft=20;elements.canvas.offsetTop=8;elements.canvas.getBoundingClientRect=()=>({left:100,top:50,width:500,height:1000});
 }
 const viewer = window.SgtcaPdfPreview({ ...elements, loadLibrary: async () => library });
 return { viewer, elements, requested, renderings, options, library, pdf, get destroyed() { return destroyed; }, get canceled() { return canceled; } };
}
test('PDF.js recebe somente bytes e opções locais restritivas; páginas e zoom respeitam limites', async () => {
 const app = setup(); await app.viewer.open(new Uint8Array([1, 2])); const config = app.options[0]; assert.equal(config.data.byteLength, 2); assert.equal(config.url, undefined); assert.equal(config.maxImageSize, 8000000); assert.equal(config.canvasMaxAreaInBytes, 32000000); assert.equal(config.isEvalSupported, false); assert.equal(config.enableXfa, false); assert.equal(config.disableFontFace, true); assert.equal(config.useSystemFonts, false); assert.equal(app.library.GlobalWorkerOptions.workerSrc, '/vendor/pdfjs/pdf.worker.mjs'); assert.match(app.elements.indicator.textContent, /Página 1 de 3/); await app.viewer.move(1); assert.match(app.elements.indicator.textContent, /Página 2 de 3/); await app.viewer.move(999); assert.equal(app.elements.next.disabled, true); await app.viewer.zoom(100); assert.ok(app.elements.canvas.width * app.elements.canvas.height <= 8000000); assert.ok(app.elements.canvas.height <= 4096); await app.viewer.fitWidth(); assert.equal(app.elements.canvas.width, 600);
});
test('limite de páginas falha fechado e destrói carregamento', async () => { const app = setup({ pages: 301 }); await assert.rejects(app.viewer.open(new Uint8Array([1])), /300 páginas/); assert.equal(app.elements.root.hidden, true); assert.ok(app.destroyed > 0); });
test('clear cancela renderização, destrói documento e limpa canvas', async () => { const gate = deferred(), app = setup({ renderGate: gate }); const opening = app.viewer.open(new Uint8Array([1])); for (let i = 0; i < 5; i++) await new Promise(setImmediate); app.viewer.clear(); await opening; assert.equal(app.canceled, 1); assert.ok(app.destroyed > 0); assert.equal(app.elements.canvas.width, 0); assert.equal(app.elements.root.hidden, true); });
test('carregamento atrasado após clear não reabre documento', async () => { const gate = deferred(), app = setup({ loadingGate: gate }); const opening = app.viewer.open(new Uint8Array([1])); await new Promise(setImmediate); app.viewer.clear(); gate.resolve(app.pdf); await opening; assert.equal(app.elements.root.hidden, true); assert.equal(app.renderings.length, 0); assert.ok(app.destroyed >= 1); });
test('página atrasada após limpeza não renderiza e busca usa texto puro', async () => { const gate = deferred(), app = setup({ pageGate: gate }); const opening = app.viewer.open(new Uint8Array([1])); await new Promise(setImmediate); app.viewer.clear(); gate.resolve(); await opening; assert.equal(app.renderings.length, 0); const searchable = setup(); await searchable.viewer.open(new Uint8Array([1])); searchable.elements.query.value = 'conteúdo'; await searchable.viewer.find(); assert.match(searchable.elements.result.textContent, /<script>conteúdo seguro<\/script>/); });
test('busca atrasada após clear não recupera texto privado', async () => { const gate = deferred(), app = setup({ textGate: gate }); await app.viewer.open(new Uint8Array([1])); app.elements.query.value = 'conteúdo'; const searching = app.viewer.find(); await new Promise(setImmediate); app.viewer.clear(); gate.resolve(); await searching; assert.equal(app.elements.result.textContent, ''); });
test('trocar página durante renderização cancela tarefa anterior sem apagar a nova página', async () => { const gate = deferred(), app = setup({ renderGate: gate }); const opening = app.viewer.open(new Uint8Array([1])); for (let i = 0; i < 5; i++) await new Promise(setImmediate); await app.viewer.move(1); await opening; assert.equal(app.canceled, 1); assert.equal(app.elements.root.hidden, false); assert.match(app.elements.indicator.textContent, /Página 2 de 3/); assert.equal(app.renderings.length, 2); });



test('navegação de comentário valida página, informa página atual e limpa referência ao fechar', async () => {
 const app = setup(); assert.equal(app.viewer.getCurrentPage(), null); assert.equal(await app.viewer.goToPage(2), false);
 await app.viewer.open(new Uint8Array([1])); assert.equal(app.viewer.getCurrentPage(), 1);
 assert.equal(await app.viewer.goToPage(2), true); assert.equal(app.viewer.getCurrentPage(), 2);
 for (const value of [0, 4, 1.5, '2', null]) assert.equal(await app.viewer.goToPage(value), false);
 assert.equal(app.viewer.getCurrentPage(), 2); app.viewer.clear(); assert.equal(app.viewer.getCurrentPage(), null);
});

test('seleção explícita por ponteiro normaliza região exibida e limita movimentos',async()=>{
 const a=setup({regionDom:true});await a.viewer.open(new Uint8Array([1]));assert.equal(a.elements.canvas.parentElement.children.length,0);
 const choosing=a.viewer.selectRegion(), layer=a.elements.canvas.parentElement.children[0];
 const e=(x,y)=>({clientX:x,clientY:y,pointerId:7,button:0,preventDefault(){}});
 layer.handlers.pointerdown(e(200,250));layer.handlers.pointermove(e(900,1500));layer.handlers.pointerup(e(900,1500));
 const selected=await choosing;assert.equal(selected.pagina,1);assert.equal(selected.regiao.x,.2);assert.equal(selected.regiao.y,.2);assert.equal(selected.regiao.largura,.8);assert.equal(selected.regiao.altura,.8);assert.equal(layer.style.pointerEvents,'none');
 assert.equal(a.viewer.showRegion({x:.1,y:.2,largura:.3,altura:.4}),true);const marker=a.elements.canvas.parentElement.children[0].children[0];assert.equal(marker.style.left,'10%');assert.equal(marker.style.width,'30%');
});

test('seleção cancela em Escape, mudança de página, zoom e clear; eventos antigos não restauram marcador',async()=>{
 for(const cancel of ['escape','page','zoom','clear']) {
  const a=setup({regionDom:true});await a.viewer.open(new Uint8Array([1]));const choosing=a.viewer.selectRegion(),layer=a.elements.canvas.parentElement.children[0];
  if(cancel==='escape')layer.handlers.keydown({key:'Escape',preventDefault(){}});else if(cancel==='page')await a.viewer.move(1);else if(cancel==='zoom')await a.viewer.zoom(1.25);else a.viewer.clear();
  assert.equal(await choosing,null);assert.equal(a.elements.canvas.parentElement.children.length,0);
  layer.handlers.pointerup({clientX:200,clientY:250,pointerId:7,preventDefault(){}});assert.equal(a.elements.canvas.parentElement.children.length,0);
 }
 const a=setup({regionDom:true});assert.equal(await a.viewer.selectRegion(),null);
});

test('ponteiro atrasado de seleção cancelada não encerra nova seleção',async()=>{
 const a=setup({regionDom:true});await a.viewer.open(new Uint8Array([1]));const first=a.viewer.selectRegion(),old=a.elements.canvas.parentElement.children[0];
 const e=(x,y)=>({clientX:x,clientY:y,pointerId:7,button:0,preventDefault(){}});old.handlers.pointerdown(e(100,50));a.viewer.clearRegion();assert.equal(await first,null);
 const second=a.viewer.selectRegion(),fresh=a.elements.canvas.parentElement.children[0];old.handlers.pointerup(e(300,400));fresh.handlers.pointerdown(e(100,50));fresh.handlers.pointerup(e(350,550));const result=await second;assert.equal(result.regiao.largura,.5);assert.equal(result.regiao.altura,.5);
});

test('navegação A atrasada não confirma sucesso nem substitui marcador da página B',async()=>{
 const a=setup({regionDom:true});await a.viewer.open(new Uint8Array([1]));const original=a.pdf.getPage.bind(a.pdf),gate=deferred();a.pdf.getPage=async n=>{if(n===2)await gate.promise;return original(n);};
 let scrolls=0;a.elements.canvas.scrollIntoView=()=>scrolls++;
 const first=a.viewer.goToPage(2);await new Promise(setImmediate);assert.equal(await a.viewer.goToPage(3),true);
 a.viewer.showRegion({x:.2,y:.3,largura:.4,altura:.5});const marker=a.elements.canvas.parentElement.children[0];gate.resolve();assert.equal(await first,false);
 assert.equal(a.viewer.getCurrentPage(),3);assert.equal(a.elements.canvas.parentElement.children[0],marker);assert.equal(scrolls,1);
});
