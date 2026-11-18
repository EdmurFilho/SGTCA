'use strict';
// METIS — recorte de foto em <canvas> (F1-B). Sem dependência e sem blob:/data: no HTML: a imagem fica num
// ImageBitmap, a prévia é desenhada em canvas e o que sai é só o quadrado final 512 × 512 (WebP; JPEG quando o
// navegador não gera WebP), com até 400 KB. As contas ficam aqui, separadas da tela, para serem testadas.
(function (root) {
    const ZOOM_MIN = 1, ZOOM_MAX = 4, SAIDA = 512, MAX_BYTES = 400 * 1024;

    // Estado: largura/altura da imagem, giro (0/90/180/270), aproximação e o centro da janela, em pixels da imagem.
    function criar(iw, ih) {
        if (!(iw > 0) || !(ih > 0)) throw new TypeError('imagem sem tamanho');
        const st = { iw, ih, rot: 0, z: 1, cx: 0, cy: 0 };
        centralizar(st);
        return st;
    }
    const lados = st => (st.rot % 180 ? [st.ih, st.iw] : [st.iw, st.ih]);
    function centralizar(st) { const [rw, rh] = lados(st); st.cx = rw / 2; st.cy = rh / 2; return st; }
    // A janela quadrada (lado = menor lado / z) nunca sai da imagem.
    function limitar(st) {
        st.z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number.isFinite(st.z) ? st.z : 1));
        const [rw, rh] = lados(st), meio = Math.min(rw, rh) / (2 * st.z);
        st.cx = Math.min(rw - meio, Math.max(meio, st.cx));
        st.cy = Math.min(rh - meio, Math.max(meio, st.cy));
        return st;
    }
    function mover(st, dx, dy) { st.cx += dx; st.cy += dy; return limitar(st); }
    function aproximar(st, z) { st.z = z; return limitar(st); }
    function girar(st) { st.rot = (st.rot + 90) % 360; return limitar(centralizar(st)); }
    function redefinir(st) { st.rot = 0; st.z = 1; return limitar(centralizar(st)); }
    // Pixels de tela por pixel de imagem, para uma janela de `lado` pixels.
    const escala = (st, lado) => lado / Math.min(...lados(st)) * st.z;
    // Teclado: setas movem 12 px de tela (48 com Shift); + e − aproximam; 0 redefine. Devolve true se tratou.
    function tecla(st, key, { shift = false, lado = 300 } = {}) {
        const passo = (shift ? 48 : 12) / escala(st, lado);
        const mov = { ArrowLeft: [-passo, 0], ArrowRight: [passo, 0], ArrowUp: [0, -passo], ArrowDown: [0, passo] }[key];
        if (mov) { mover(st, mov[0], mov[1]); return true; }
        if (key === '+' || key === '=') { aproximar(st, st.z * 1.1); return true; }
        if (key === '-' || key === '_') { aproximar(st, st.z / 1.1); return true; }
        if (key === '0') { redefinir(st); return true; }
        return false;
    }
    // Desenha a imagem com o centro da janela em (ox, oy) do contexto.
    function desenhar(ctx, st, img, esc, ox, oy) {
        const [rw, rh] = lados(st);
        ctx.save(); ctx.translate(ox, oy); ctx.scale(esc, esc); ctx.translate(-st.cx, -st.cy);
        ctx.translate(rw / 2, rh / 2); ctx.rotate(st.rot * Math.PI / 180);
        ctx.drawImage(img, -st.iw / 2, -st.ih / 2, st.iw, st.ih); ctx.restore();
    }
    // Quadrado final n × n, com fundo branco (sem transparência).
    function saida(st, img, doc, n = SAIDA) {
        limitar(st);
        const out = doc.createElement('canvas'); out.width = n; out.height = n;
        const ctx = out.getContext('2d'); ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, n, n);
        desenhar(ctx, st, img, escala(st, n), n / 2, n / 2);
        return out;
    }
    const blob = (canvas, type, q) => new Promise(resolve => canvas.toBlob(resolve, type, q));
    // WebP; se o navegador devolver outro tipo (Safari devolve PNG), JPEG. Reduz a qualidade até caber em 400 KB.
    async function exportar(canvas) {
        let type = 'image/webp';
        let out = await blob(canvas, type, 0.86);
        if (!out || out.type !== 'image/webp') { type = 'image/jpeg'; out = await blob(canvas, type, 0.88); }
        for (const q of [0.75, 0.6, 0.45]) {
            if (out && out.size <= MAX_BYTES) break;
            out = await blob(canvas, type, q);
        }
        if (!out || out.type !== type || out.size > MAX_BYTES) throw new Error('Não foi possível preparar a foto neste navegador. Tente outro navegador.');
        return out;
    }

    const api = Object.freeze({ ZOOM_MIN, ZOOM_MAX, SAIDA, MAX_BYTES, criar, lados, centralizar, limitar, mover, aproximar, girar, redefinir, escala, tecla, desenhar, saida, exportar });
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MetisRecorte = api;
})(typeof window !== 'undefined' ? window : globalThis);
