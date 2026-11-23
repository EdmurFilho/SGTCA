'use strict';
// F4-G: movimento curto do METIS, sem biblioteca. Dois usos:
//  1) passagem de etapa da Trilha: lembra, por projeto, a última etapa vista (sessionStorage) e diz se ela mudou;
//  2) números que contam: o valor final fica no DOM (é o que o leitor de tela lê); um sobreposto aria-hidden faz a contagem.
// Com prefers-reduced-motion: reduce nada se move e os números já aparecem no valor final.
(() => {
    const DURACAO_CONTA = 560;
    const PREFIXO = 'metis:etapa:';

    function reduzido() {
        try { return !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return true; }
    }
    // Devolve o id da etapa de onde o projeto veio quando ela mudou nesta sessão; senão null. Grava a etapa vista.
    function passagem(projeto, etapaAtual) {
        if (typeof etapaAtual !== 'string' || !etapaAtual) return null;
        const chave = `${PREFIXO}${String(projeto || 'meu').slice(0, 64)}`;
        try {
            const antes = window.sessionStorage.getItem(chave);
            window.sessionStorage.setItem(chave, etapaAtual);
            return antes && antes !== etapaAtual && !reduzido() ? antes : null;
        } catch { return null; }
    }
    // Conta de 0 até o número que abre o texto do elemento, inteiro ou com decimais ("61", "4,5 dias"). O resto do texto não muda.
    function contar(no) {
        const alvo = no && typeof no.textContent === 'string' ? no.textContent.trim() : '';
        const m = /^(\d{1,6})(?:,(\d{1,2}))?(.*)$/.exec(alvo);
        if (!m || reduzido() || !document.createElement || typeof requestAnimationFrame !== 'function') return;
        const casas = m[2] ? m[2].length : 0, valor = Number(`${m[1]}.${m[2] || '0'}`), resto = m[3];
        if (!(valor >= 2)) return;
        const vivo = document.createElement('span');
        vivo.className = 'conta__vivo';
        vivo.setAttribute('aria-hidden', 'true');
        vivo.textContent = `0${resto}`;
        try { vivo.style.color = window.getComputedStyle(no).color; } catch { /* sem cor própria: herda */ }
        no.classList.add('conta');
        no.append(vivo);
        const inicio = performance.now();
        const passo = agora => {
            const t = Math.min(1, (agora - inicio) / DURACAO_CONTA);
            vivo.textContent = `${(valor * (1 - (1 - t) ** 3)).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })}${resto}`;
            if (t < 1) requestAnimationFrame(passo);
            else { vivo.remove(); no.classList.remove('conta'); }
        };
        requestAnimationFrame(passo);
    }
    function contarTudo(raiz) {
        if (!raiz || !raiz.querySelectorAll || reduzido()) return;
        for (const no of raiz.querySelectorAll('[data-conta]')) contar(no);
    }
    window.MetisMotion = { reduzido, passagem, contar, contarTudo };
})();
