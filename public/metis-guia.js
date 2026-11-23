'use strict';
// METIS (F4-D, 4.4): primeiro acesso guiado. Poucos passos curtos que mostram a Trilha, o menu e onde fica cada coisa,
// um guia por perfil (aluno, orientador, coordenacao, secretaria). Carregado só no Início (/home) e em Configurações.
//  - abre sozinho UMA vez por conta e por guia, no Início; a marca "já viu" fica no servidor (GET /api/me/guides e
//    POST /api/me/guides/<guia>/seen). Falha de rede nunca atrapalha: sem a lista, o guia não abre; sem conseguir marcar,
//    ele só aparece de novo na próxima visita ao Início;
//  - pode ser pulado (botão "Pular guia", Esc) e revisto em Configurações > Conta ("Rever o guia"; rever não grava nada);
//  - nunca bloqueia tarefa: é um diálogo que se fecha com um toque ou Esc e não segura nenhuma ação da página;
//  - diálogo acessível: role="dialog" aria-modal, foco preso (Tab e Shift+Tab giram), Esc fecha, o resto da página fica
//    inerte enquanto ele está aberto e o foco volta para onde estava. Movimento só dentro de prefers-reduced-motion: no-preference (metis.css);
//  - qual guia a pessoa vê vem do MENU que o servidor mandou (a moldura só desenha o que veio); a marca não dá nem tira acesso.
// Texto do servidor nunca entra: os textos do guia são fixos e os rótulos do menu entram por textContent.
(function () {
    const GUIAS = Object.freeze(['aluno', 'orientador', 'coordenacao', 'secretaria']);
    // Rótulos do menu que cada guia cita (só os que o servidor liberou para a conta).
    const CITADOS = Object.freeze({
        aluno: ['meu-tca', 'inscricoes', 'mensagens', 'agenda', 'acervo'],
        orientador: ['orientandos', 'minhas-bancas', 'agenda', 'acervo'],
        coordenacao: ['campanhas', 'orientadores', 'projetos', 'comunicados', 'prazos', 'bancas', 'relatorios'],
        secretaria: ['contas', 'acessos', 'auditoria', 'acervo'],
    });
    const ATALHOS = 'Aperte Ctrl K (⌘ K no Mac) para abrir qualquer tela pelo nome. O sino, no alto, avisa de novidades.';
    const REVER = 'Para rever este guia, abra Configurações pelo seu nome, no pé do menu.';

    // ───────────── funções puras (testadas em tests/first-access-guide-ui.test.js) ─────────────
    function achatarMenu(grupos) {
        const itens = [];
        for (const grupo of Array.isArray(grupos) ? grupos : []) {
            for (const item of grupo && Array.isArray(grupo.itens) ? grupo.itens : []) {
                if (item && typeof item.id === 'string' && typeof item.label === 'string') itens.push({ id: item.id, label: item.label });
            }
        }
        return itens;
    }
    // Quem vê o quê: coordenação (administra campanhas), secretaria (administra contas), orientador (tem orientandos)
    // e aluno. Sem menu liberado (senha ou verificação pendentes, falha) ou perfil sem guia (ex.: só avaliador): nenhum guia.
    function escolherGuia(perfil, itens) {
        const ids = new Set((Array.isArray(itens) ? itens : []).map(i => i.id));
        if (!ids.has('inicio')) return null;
        if (ids.has('campanhas')) return 'coordenacao';
        if (ids.has('contas')) return 'secretaria';
        if (ids.has('orientandos')) return 'orientador';
        if (perfil && perfil.funcao === 'aluno') return 'aluno';
        return null;
    }
    function lista(rotulos) {
        if (rotulos.length <= 1) return rotulos.join('');
        return `${rotulos.slice(0, -1).join(', ')} e ${rotulos[rotulos.length - 1]}`;
    }
    function passoMenu(guia, itens) {
        const rotulos = CITADOS[guia].map(id => itens.find(i => i.id === id)).filter(Boolean).map(i => i.label);
        const fim = ' No celular, use a barra de baixo e o botão Mais.';
        return { titulo: 'O menu', texto: (rotulos.length
            ? `No lado esquerdo ficam ${lista(rotulos)}. Só aparece o que o seu perfil pode usar.`
            : 'No lado esquerdo fica o menu com as áreas que o seu perfil pode usar.') + fim };
    }
    // Passos de cada guia: poucos, curtos, sobre o que a pessoa consegue fazer.
    function passosDoGuia(guia, itens) {
        if (!GUIAS.includes(guia)) return [];
        const menu = passoMenu(guia, Array.isArray(itens) ? itens : []);
        const fim = { titulo: 'Atalhos e ajuda', texto: `${ATALHOS} ${REVER}` };
        const abertura = texto => ({ titulo: 'Bem-vindo ao METIS', texto });
        if (guia === 'aluno') return [
            abertura('Aqui você acompanha o seu TCA do começo ao fim: inscrição, versões, correções e banca. São só quatro passos.'),
            { titulo: 'A Trilha', texto: 'No Início, a Trilha mostra em que etapa você está e o que vem depois. O que depende de você aparece nas pendências, com o prazo.' },
            menu, fim];
        if (guia === 'orientador') return [
            abertura('Aqui você acompanha seus orientandos e revisa o que eles enviam. São só quatro passos.'),
            { titulo: 'O Início', texto: 'No Início você vê a Trilha de cada orientando, quem espera a sua revisão e os prazos que se aproximam. Comece por aí.' },
            menu,
            { titulo: 'Revisão mais rápida', texto: `Ao corrigir, você pode guardar frases que repete e inseri-las com um clique. ${ATALHOS} ${REVER}` }];
        if (guia === 'coordenacao') return [
            abertura('Aqui você abre campanhas, acompanha turmas e orientadores e gera relatórios. São só quatro passos.'),
            { titulo: 'O Início', texto: 'O Início mostra a visão geral da escola: o que pede atenção primeiro e os números das campanhas.' },
            menu, fim];
        if (guia === 'secretaria') return [
            abertura('Aqui você cuida das contas de quem usa o METIS e dos acessos de cada pessoa. São só quatro passos.'),
            { titulo: 'Contas', texto: 'Em Contas você cria contas uma a uma ou por lista, redefine o acesso de quem esqueceu a senha e desativa quem saiu da escola.' },
            menu, fim];
        return [];
    }

    window.MetisGuia = Object.freeze({ GUIAS, CITADOS, achatarMenu, escolherGuia, passosDoGuia, lista });

    // ───────────── desenho ─────────────
    const $ = id => document.getElementById(id);
    function el(tag, atributos, texto) {
        const no = document.createElement(tag);
        for (const [chave, valor] of Object.entries(atributos || {})) {
            if (valor === null || valor === undefined || valor === false) continue;
            if (chave === 'class') no.className = valor; else no.setAttribute(chave, valor === true ? '' : String(valor));
        }
        if (texto !== undefined) no.textContent = texto;
        return no;
    }
    let aberto = false;

    // Abre o diálogo. `aoFechar(motivo)` recebe 'concluiu' (último passo), 'pulou' (botão) ou 'esc'.
    function abrirDialogo(passos, aoFechar) {
        if (aberto || !passos.length) return null;
        aberto = true;
        const abridor = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
        const moldura = document.querySelector ? document.querySelector('metis-shell') : null;
        const inertAntes = moldura ? moldura.inert === true : false;
        let i = 0;

        const rotulo = el('p', { class: 'guia__passo ink-2' });
        const titulo = el('h2', { class: 'h-sec', id: 'guia-titulo', tabindex: '-1' });
        const texto = el('p', { id: 'guia-texto' });
        const pontos = el('ol', { class: 'guia__pontos', 'aria-hidden': 'true' });
        passos.forEach(() => pontos.append(el('li')));
        const pular = el('button', { class: 'btn btn--ghost guia__pular', type: 'button' }, 'Pular guia');
        const voltar = el('button', { class: 'btn', type: 'button' }, 'Voltar');
        const proximo = el('button', { class: 'btn btn--primary', type: 'button' }, 'Próximo');
        const cabeca = el('div', { class: 'dialog__head' });
        cabeca.append(rotulo, titulo);
        const corpo = el('div', { class: 'dialog__body' });
        corpo.append(texto, pontos);
        const pe = el('div', { class: 'dialog__foot' });
        pe.append(pular, voltar, proximo);
        const dialogo = el('div', { class: 'dialog dialog--guia', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'guia-titulo', 'aria-describedby': 'guia-texto', tabindex: '-1' });
        dialogo.append(cabeca, corpo, pe);
        const fundo = el('div', { class: 'scrim scrim--top', id: 'guia-fundo' });
        fundo.append(dialogo);

        function desenhar(moverFoco) {
            const passo = passos[i];
            rotulo.textContent = `Passo ${i + 1} de ${passos.length}`;
            titulo.textContent = passo.titulo;
            texto.textContent = passo.texto;
            Array.from(pontos.children || []).forEach((ponto, n) => { if (n === i) ponto.setAttribute('aria-current', 'step'); else ponto.removeAttribute('aria-current'); });
            voltar.hidden = i === 0;
            proximo.textContent = i === passos.length - 1 ? 'Começar a usar' : 'Próximo';
            // Ao trocar de passo, o foco vai para o título novo: o leitor de tela lê o passo e o Tab segue para os botões.
            if (moverFoco) titulo.focus();
        }
        function focaveis() { return [pular, voltar, proximo].filter(b => !b.hidden); }
        function fechar(motivo) {
            if (!aberto) return;
            aberto = false;
            document.removeEventListener('keydown', teclas, true);
            if (fundo.parentNode && typeof fundo.parentNode.removeChild === 'function') fundo.parentNode.removeChild(fundo);
            if (moldura) moldura.inert = inertAntes;
            const volta = abridor && typeof abridor.focus === 'function' ? abridor : $('metis-conteudo');
            if (volta && typeof volta.focus === 'function') volta.focus();
            try { aoFechar(motivo); } catch { /* o guia nunca atrapalha a página */ }
        }
        function teclas(evento) {
            if (evento.key === 'Escape') { evento.preventDefault(); evento.stopPropagation(); fechar('esc'); return; }
            // A paleta "Ir para…" (Ctrl K) da moldura fica de fora enquanto o guia está aberto.
            if ((evento.ctrlKey || evento.metaKey) && String(evento.key).toLowerCase() === 'k') { evento.preventDefault(); evento.stopPropagation(); return; }
            if (evento.key !== 'Tab') return;
            const lista = focaveis();
            const primeiro = lista[0], ultimo = lista[lista.length - 1];
            const atual = document.activeElement;
            if (evento.shiftKey && (atual === primeiro || !lista.includes(atual))) { evento.preventDefault(); ultimo.focus(); }
            else if (!evento.shiftKey && (atual === ultimo || !lista.includes(atual))) { evento.preventDefault(); primeiro.focus(); }
        }
        pular.addEventListener('click', () => fechar('pulou'));
        voltar.addEventListener('click', () => { if (i > 0) { i--; desenhar(true); } });
        proximo.addEventListener('click', () => { if (i < passos.length - 1) { i++; desenhar(true); } else fechar('concluiu'); });
        document.addEventListener('keydown', teclas, true);
        document.body.append(fundo);
        if (moldura) moldura.inert = true;
        desenhar(false);
        dialogo.focus();
        return { fechar };
    }

    // ───────────── dados (sempre em try/catch: o guia nunca derruba a página) ─────────────
    async function chamar(metodo, endereco) {
        try {
            const cliente = window.metis && window.metis.cliente;
            const sessao = cliente ? (await cliente.auth.getSession()).data?.session : null;
            if (!sessao || !sessao.access_token) return null;
            const resposta = await fetch(endereco, { method: metodo, headers: { Authorization: `Bearer ${sessao.access_token}` }, cache: 'no-store' });
            if (!resposta.ok) return null;
            const corpo = await resposta.json().catch(() => null);
            return corpo && typeof corpo.data === 'object' ? corpo.data : null;
        } catch { return null; }
    }

    async function iniciar() {
        const emInicio = String(window.location && window.location.pathname || '') === '/home';
        const botao = $('gd-rever'), cartao = $('gd-cartao');
        if (!emInicio && !botao) return;
        let detalhe = null;
        try { detalhe = await window.metis.pronto; } catch { return; }
        if (!detalhe || detalhe.semAcesso) return;
        const itens = achatarMenu(detalhe.menu);
        const guia = escolherGuia(detalhe.perfil, itens);
        if (!guia) return;
        const passos = passosDoGuia(guia, itens);
        if (botao && cartao) {
            cartao.hidden = false;
            botao.addEventListener('click', () => abrirDialogo(passos, () => {})); // rever não grava nada
        }
        if (!emInicio) return;
        const vistos = await chamar('GET', '/api/me/guides');
        if (!vistos || !Array.isArray(vistos.itens) || vistos.itens.some(item => item && item.guia === guia)) return;
        abrirDialogo(passos, () => { chamar('POST', `/api/me/guides/${guia}/seen`); });
    }
    if (window.metis && window.metis.pronto) iniciar().catch(() => {});
})();
