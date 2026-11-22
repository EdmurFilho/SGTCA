'use strict';
// F3-F: "Estado do sistema" da tela Servidor. Lê só o que o servidor já publica sem login: /health (pronto ou não) e
// /version (código da versão publicada). Nada de variável de ambiente, segredo nem dado interno. Tudo como texto.
window.sgtcaServerStateReady = (async function () {
    const $ = id => document.getElementById(id);
    if (!$('sv-estado')) return;
    const fmt = v => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'medium' }).format(v);
    let busy = false, timer = null;
    async function get(path) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const abort = controller ? setTimeout(() => controller.abort(), 5000) : null;
        try {
            const response = await fetch(path, { cache: 'no-store', signal: controller?.signal });
            let body = null; try { body = await response.json(); } catch { /* sem corpo */ }
            return { ok: response.ok, body };
        } finally { if (abort) clearTimeout(abort); }
    }
    function chip(texto, classe) { const c = document.createElement('span'); c.className = `chip ${classe}`; c.textContent = texto; return c; }
    async function check() {
        if (busy) return; busy = true; $('sv-atualizar').disabled = true;
        let saude = null, versao = null;
        try { saude = await get('/health'); } catch { /* sem resposta */ }
        try { versao = await get('/version'); } catch { /* sem resposta */ }
        $('sv-saude').replaceChildren(!saude ? chip('Sem resposta', 'chip--danger') : saude.ok && saude.body?.status === 'ok' ? chip('Funcionando', 'chip--ok') : chip('Indisponível', 'chip--danger'));
        const codigo = typeof versao?.body?.version === 'string' && /^[0-9a-f]{7,40}$/.test(versao.body.version) ? versao.body.version : null;
        $('sv-versao').textContent = codigo ? codigo.slice(0, 12) : versao?.ok ? 'Não informada' : '—';
        $('sv-verificado').textContent = fmt(new Date());
        $('sv-resumo').textContent = !saude ? 'O servidor não respondeu à verificação. Tente de novo em instantes.'
            : saude.ok && saude.body?.status === 'ok' ? 'O sistema está respondendo e o banco de dados está acessível.'
                : 'O sistema respondeu, mas indica que ainda não está pronto (o banco de dados pode estar fora do ar).';
        busy = false; $('sv-atualizar').disabled = false;
    }
    $('sv-atualizar').addEventListener('click', check);
    await check();
    // Reconfere a cada 30 s enquanto a aba está à vista; aba escondida não consulta.
    timer = setInterval(() => { if (!document.hidden) check(); }, 30000);
    window.addEventListener?.('pagehide', () => { clearInterval(timer); timer = null; });
})();
