'use strict';
// Histórico completo de avisos. Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis).
// A página não busca /api/config nem cria outro cliente Supabase. Quem decide o acesso é o servidor.
(async function () {
    const error = document.getElementById('notification-error'), status = document.getElementById('notification-status');
    try {
        if (!window.metis) throw new Error('Não foi possível iniciar a consulta. Atualize para tentar de novo.');
        let ready = null;
        try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
        if (ready?.semAcesso) { status.textContent = ''; return; }
        const client = window.metis.cliente;
        if (!client) throw new Error('Não foi possível iniciar a consulta. Atualize para tentar de novo.');
        await window.SgtcaNotifications.start(client);
    } catch (failure) { error.textContent = failure.message; status.textContent = ''; }
})();
