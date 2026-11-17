'use strict';
// METIS: aplica o tema antes de o CSS pintar (carregado no <head>). Valor gravado em localStorage['metis.tema']
// ('light' | 'dark'); sem valor válido, segue prefers-color-scheme; na dúvida, claro. Leitura sempre em try/catch.
(function () {
    var tema = null;
    try { tema = window.localStorage.getItem('metis.tema'); } catch (e) { tema = null; }
    if (tema !== 'light' && tema !== 'dark') {
        try { tema = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch (e) { tema = 'light'; }
    }
    document.documentElement.setAttribute('data-theme', tema);
    // Densidade escolhida em Configurações: vale no sistema todo, antes de pintar.
    try { if (window.localStorage.getItem('metis.densidade') === 'compact') document.documentElement.setAttribute('data-density', 'compact'); } catch (e) { /* sem armazenamento, fica a confortável */ }
})();
