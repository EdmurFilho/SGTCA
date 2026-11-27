'use strict';
// METIS: moldura <metis-shell> (fase 0). Uso:
//   <metis-shell atual="contas" trilha="Administração / Contas" [largura="total"]> …conteúdo com os ids de hoje… </metis-shell>
//   <script src="/vendor/supabase.js"></script><script src="/assets/metis-shell.js"></script> (no fim do <body>)
// Light DOM: os nós da página são MOVIDOS (nunca recriados) para a área principal; referências e ouvintes continuam valendo.
// Dados: só /api/navigation (`perfil`, `itens`, `menu` e os estados da conta); a resposta de estado aberto fica
// até 60 s em sessionStorage por usuário. A moldura só desenha o que o servidor mandou: esconder um link
// não é controle de acesso.
// Texto do servidor entra por textContent; endereço passa por enderecoSeguro; ícone só se casar com ^[a-z0-9-]+$.
// O token fica só em variável local, para o cabeçalho Authorization: nunca em atributo, URL, console ou armazenamento.
(function () {
    const ICONES = '/assets/metis-icons.svg';
    const SVG = 'http://www.w3.org/2000/svg';

    // Ids de item do contrato da fase 0 (seção 4): rótulo, destino de hoje e ícone padrão.
    const DESTINOS = Object.freeze({
        inicio: { label: 'Início', href: '/home', icon: 'house' },
        'meu-tca': { label: 'Meu TCA', href: '/project', icon: 'file-text' },
        inscricoes: { label: 'Inscrições', href: '/campaigns', icon: 'flag' },
        orientandos: { label: 'Orientandos', href: '/teacher', icon: 'graduation-cap' },
        mensagens: { label: 'Mensagens', href: '/messages', icon: 'message-square' },
        // `agenda` vale em /calendar e, para quem só tem prazos próprios, em /my-deadlines.
        agenda: { label: 'Agenda', href: '/calendar', icon: 'calendar-days', outros: ['/my-deadlines'] },
        'minhas-bancas': { label: 'Minhas bancas', href: '/my-boards', icon: 'clipboard-check' },
        campanhas: { label: 'Campanhas', href: '/campaign-admin', icon: 'megaphone' },
        prazos: { label: 'Prazos', href: '/deadline-admin', icon: 'calendar-clock' },
        bancas: { label: 'Bancas', href: '/board-admin', icon: 'scale' },
        acervo: { label: 'Acervo', href: '/archive', icon: 'library' },
        catalogacao: { label: 'Catalogação', href: '/archive-admin', icon: 'archive' },
        relatorios: { label: 'Relatórios', href: '/reports', icon: 'chart-column' },
        contas: { label: 'Contas', href: '/accounts', icon: 'users' },
        turmas: { label: 'Turmas', href: '/turmas', icon: 'graduation-cap' },
        acessos: { label: 'Acessos', href: '/access-admin', icon: 'shield-check' },
        auditoria: { label: 'Auditoria', href: '/audit', icon: 'history' },
        // `servidor` fica fora do menu: o painel é liberado pelo terminal e a sessão não sabe disso.
    });
    const ICONE_POR_ENDERECO = Object.freeze(Object.assign(
        Object.fromEntries(Object.values(DESTINOS).map(d => [d.href, d.icon])), { '/my-deadlines': 'calendar-days' }));
    const CONTA = Object.freeze([
        { id: 'configuracoes', label: 'Configurações', href: '/settings', icon: 'settings' },
        { id: 'trocar-senha', label: 'Trocar senha', href: '/password', icon: 'key-round' },
        { id: 'meus-dados', label: 'Meus dados e privacidade', href: '/settings#meus-dados', icon: 'shield-check' },
    ]);
    const CORES_AVATAR = ['', 'avatar--b', 'avatar--c', 'avatar--d', 'avatar--e'];

    // ───────────── funções puras (testadas em tests/metis-shell-ui.test.js) ─────────────
    // Só caminho interno, sem "//", sem esquema, sem espaço.
    function enderecoSeguro(href) { return typeof href === 'string' && /^\/(?!\/)[a-z0-9_./?=&#-]*$/i.test(href) ? href : null; }
    function iconeSeguro(nome) { return typeof nome === 'string' && /^[a-z0-9-]+$/.test(nome) ? nome : null; }
    function idSeguro(valor) { return typeof valor === 'string' && /^[a-z0-9-]{1,64}$/i.test(valor) ? valor : null; }
    function textoSeguro(valor, maximo = 120) { return typeof valor === 'string' ? valor.replace(/\s+/g, ' ').trim().slice(0, maximo) : ''; }
    function caminho(href) { return String(href).split(/[?#]/)[0]; }

    function iniciais(nome, email) {
        const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
        if (partes.length >= 2) return (partes[0][0] + partes[partes.length - 1][0]).toUpperCase();
        if (partes.length === 1) return partes[0].slice(0, 2).toUpperCase();
        return String(email || '?').slice(0, 1).toUpperCase();
    }
    function corDoAvatar(chave) {
        let soma = 0;
        for (const letra of String(chave || '')) soma = (soma * 31 + letra.charCodeAt(0)) >>> 0;
        return CORES_AVATAR[soma % CORES_AVATAR.length];
    }

    // 'senha' | 'mfa' | 'indisponivel' | 'normal' — nos três primeiros não há menu de navegação.
    function estadoConta(dados) {
        const d = dados && typeof dados === 'object' ? dados : {};
        if (d.trocaSenhaPendente === true) return 'senha';
        if (d.mfaPendente === true) return 'mfa';
        if (Array.isArray(d.modulosIndisponiveis) && d.modulosIndisponiveis.includes('conta')) return 'indisponivel';
        return 'normal';
    }

    function itemDoMenu(bruto) {
        if (!bruto || typeof bruto !== 'object' || bruto.enabled === false) return null;
        const href = enderecoSeguro(bruto.href);
        const label = textoSeguro(bruto.label, 60);
        if (!href || !label) return null;
        const id = idSeguro(bruto.id);
        const padrao = id && Object.hasOwn(DESTINOS, id) ? DESTINOS[id].icon : ICONE_POR_ENDERECO[caminho(href)];
        return { id, label, href, icon: iconeSeguro(bruto.icon) || padrao || 'circle' };
    }

    // Modelo do menu: grupos de `menu` (na ordem do servidor) ou, sem `menu`, um grupo único a partir de `itens`.
    function montarMenu(dados) {
        const d = dados && typeof dados === 'object' ? dados : {};
        const vistos = new Set();
        const unico = item => {
            if (!item) return false;
            const chave = caminho(item.href);
            if (vistos.has(chave)) return false;
            vistos.add(chave);
            return true;
        };
        if (estadoConta(d) !== 'normal') return { origem: Array.isArray(d.menu) ? 'menu' : 'itens', grupos: [] };
        if (Array.isArray(d.menu)) {
            const grupos = [];
            for (const grupo of d.menu) {
                if (!grupo || typeof grupo !== 'object' || !Array.isArray(grupo.itens)) continue;
                const itens = grupo.itens.map(itemDoMenu).filter(unico);
                if (itens.length) grupos.push({ id: idSeguro(grupo.id), label: textoSeguro(grupo.label, 40) || null, itens });
            }
            return { origem: 'menu', grupos };
        }
        const itens = (Array.isArray(d.itens) ? d.itens : []).map(itemDoMenu).filter(Boolean);
        // `itens` não traz o Início (ele é a própria página que os lista); entra primeiro quando há algo liberado.
        const lista = itens.length ? [Object.assign({ id: 'inicio' }, DESTINOS.inicio), ...itens].filter(unico) : [];
        return { origem: 'itens', grupos: lista.length ? [{ id: 'principal', label: null, itens: lista }] : [] };
    }

    function estaAtual(item, atual, origem) {
        if (!atual || !item) return false;
        if (origem === 'menu') return item.id === atual;
        if (!Object.hasOwn(DESTINOS, atual)) return false;
        const destino = DESTINOS[atual];
        return [destino.href, ...(destino.outros || [])].includes(caminho(item.href));
    }

    // Barra de abas do celular: até 4 itens do grupo principal (o "Mais" é acrescentado por quem desenha).
    function itensDaBarra(modelo, maximo = 4) {
        const grupos = modelo && Array.isArray(modelo.grupos) ? modelo.grupos : [];
        const principal = grupos.find(g => g.id === 'principal') || grupos[0];
        return principal ? principal.itens.slice(0, maximo) : [];
    }

    // Cortesia de interface (não é segurança): só quando `menu` veio, a conta está em estado normal
    // e `atual` é um id conhecido do contrato que não está no menu da pessoa.
    // Revisão F0-R: só vale nas áreas em que a checagem do servidor É a permissão (contas, acessos, auditoria,
    // catalogação). Nas demais o item some por falta de dado (sem projeto, campanha ainda fechada) ou a página é
    // aberta por outro perfil, e esconder o conteúdo bloquearia uso legítimo. Com algum módulo indisponível (503),
    // a ausência do item não quer dizer falta de permissão: não esconde.
    const AREAS_COM_SEM_ACESSO = Object.freeze(['contas', 'turmas', 'acessos', 'auditoria', 'catalogacao']);
    function semAcesso(modelo, atual, dados) {
        if (!modelo || modelo.origem !== 'menu' || estadoConta(dados) !== 'normal') return false;
        if (typeof atual !== 'string' || !AREAS_COM_SEM_ACESSO.includes(atual)) return false;
        if (dados && Array.isArray(dados.modulosIndisponiveis) && dados.modulosIndisponiveis.length > 0) return false;
        return !modelo.grupos.some(g => g.itens.some(i => i.id === atual));
    }

    function normalizar(texto) { return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim(); }
    function filtrarOpcoes(opcoes, termo) {
        const palavras = normalizar(termo).split(' ').filter(Boolean);
        if (!palavras.length) return opcoes.slice();
        // Quem tem palavra começando pelo termo vem antes ("agen" → Agenda antes de Mensagens); a ordem original desempata.
        const comeca = alvo => palavras.every(p => alvo.split(' ').some(w => w.startsWith(p)));
        return opcoes.map(op => normalizar(`${op.label} ${op.dica || ''}`)).map((alvo, i) => ({ i, alvo }))
            .filter(({ alvo }) => palavras.every(p => alvo.includes(p)))
            .sort((a, b) => (comeca(b.alvo) - comeca(a.alvo)) || (a.i - b.i)).map(({ i }) => opcoes[i]);
    }

    // F4-A: busca de pessoas e trabalhos (POST /api/paleta/busca). O servidor decide o que cada conta acha; aqui só se
    // confere o formato. Mínimo de letras sem contar espaço (o servidor pode exigir mais e informa em `minimo`).
    const MINIMO_BUSCA = 3;
    const BUSCA = Object.freeze({
        orientando: { grupo: 'Orientandos', icon: 'graduation-cap' },
        projeto: { grupo: 'Projetos', icon: 'file-text' },
        conta: { grupo: 'Contas', icon: 'user' },
    });
    // F4-R2 (I-1/M-4): a tela Projetos filtra pelo id do endereço; a paleta não grava mais nada na aba. A chave antiga só
    // é apagada (Sair e ao abrir Projetos), para não sobrar o nome de alguém de uma versão anterior.
    const CHAVE_ALVO = 'metis.paleta.alvo';
    // F4-R2 (M-6): só há o que achar no servidor com Orientandos, Projetos ou Contas no menu (quem decide é o servidor;
    // isto só evita gastar consulta e limite de quem sabidamente recebe a lista vazia).
    const TELAS_COM_BUSCA = Object.freeze(['/teacher', '/projects-admin', '/accounts']);
    function buscaPermitida(modelo) {
        return !!modelo && Array.isArray(modelo.grupos)
            && modelo.grupos.some(g => g && Array.isArray(g.itens) && g.itens.some(item => item && TELAS_COM_BUSCA.includes(caminho(item.href))));
    }
    function textoParaBusca(termo, minimo = MINIMO_BUSCA) {
        const t = normalizar(termo);
        return t.replace(/ /g, '').length >= minimo && t.length <= 80 ? String(termo).replace(/\s+/g, ' ').trim() : null;
    }
    // Itens do servidor viram opções da paleta: tipo conhecido, endereço interno, texto limpo; o resto é descartado.
    function opcoesDaBusca(dados) {
        const itens = dados && Array.isArray(dados.itens) ? dados.itens.slice(0, 20) : [];
        const out = [];
        for (const bruto of itens) {
            if (!bruto || typeof bruto !== 'object' || !Object.hasOwn(BUSCA, bruto.tipo)) continue;
            const href = enderecoSeguro(bruto.href), label = textoSeguro(bruto.rotulo, 80), id = idSeguro(bruto.id);
            if (!href || !label || !id) continue;
            const opcao = { grupo: BUSCA[bruto.tipo].grupo, label, icon: BUSCA[bruto.tipo].icon, href, busca: true };
            const dica = textoSeguro(bruto.detalhe, 120);
            if (dica) opcao.dica = dica;
            // Projeto: a tela Projetos filtra pelo id que já vai no endereço (F4-R2, I-1); o nome não sai daqui.
            out.push(opcao);
        }
        return out;
    }

    function partesTrilha(texto) { return String(texto || '').split(/\s+\/\s+/).map(s => s.trim()).filter(Boolean); }

    function lerTema(armazenamento, media) {
        let tema = null;
        try { tema = armazenamento ? armazenamento.getItem('metis.tema') : null; } catch { tema = null; }
        if (tema === 'light' || tema === 'dark') return tema;
        try { return media && media('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch { return 'light'; }
    }
    function gravarTema(armazenamento, tema) {
        if (tema !== 'light' && tema !== 'dark') return false;
        try { if (!armazenamento) return false; armazenamento.setItem('metis.tema', tema); return true; } catch { return false; }
    }

    // Cópia de /api/navigation em sessionStorage: até 60 s, uma chave por usuário, só os campos do menu e
    // id/nome/e-mail/função do perfil (nunca o token). Toda leitura e escrita em try/catch: sem armazenamento, consulta de novo.
    const PREFIXO_NAVEGACAO = 'metis.navegacao.';
    const VALIDADE_NAVEGACAO = 60 * 1000;
    function chaveNavegacao(usuario) { return PREFIXO_NAVEGACAO + encodeURIComponent(String(usuario)); }
    function lerNavegacao(armazenamento, usuario, agora) {
        if (!armazenamento || !usuario) return null;
        try {
            const bruto = armazenamento.getItem(chaveNavegacao(usuario));
            if (!bruto) return null;
            const copia = JSON.parse(bruto);
            const idade = agora - (copia && copia.em);
            if (!copia || copia.u !== String(usuario) || !Number.isFinite(idade) || idade < 0 || idade >= VALIDADE_NAVEGACAO
                || !copia.dados || typeof copia.dados !== 'object') {
                armazenamento.removeItem(chaveNavegacao(usuario));
                return null;
            }
            return copia.dados;
        } catch { return null; }
    }
    function gravarNavegacao(armazenamento, usuario, dados, agora) {
        if (!armazenamento || !usuario || !dados) return false;
        const copia = {};
        for (const campo of ['itens', 'menu', 'modulosIndisponiveis']) if (Array.isArray(dados[campo])) copia[campo] = dados[campo];
        // Do perfil, só o que a moldura e as páginas usam para se apresentar.
        if (dados.perfil && typeof dados.perfil === 'object') {
            copia.perfil = {};
            for (const campo of ['id', 'nome', 'email', 'funcao']) if (typeof dados.perfil[campo] === 'string') copia.perfil[campo] = dados.perfil[campo];
        }
        try { armazenamento.setItem(chaveNavegacao(usuario), JSON.stringify({ u: String(usuario), em: agora, dados: copia })); return true; }
        catch { return false; }
    }
    // Apaga as cópias de outros usuários (ou todas, sem `manter`).
    function limparNavegacao(armazenamento, manter) {
        if (!armazenamento) return;
        try {
            const fica = manter ? chaveNavegacao(manter) : null;
            for (let i = armazenamento.length - 1; i >= 0; i--) {
                const chave = armazenamento.key(i);
                if (typeof chave === 'string' && chave.startsWith(PREFIXO_NAVEGACAO) && chave !== fica) armazenamento.removeItem(chave);
            }
        } catch { /* sem armazenamento, nada a limpar */ }
    }
    // F1-R2: "Sua lista" da inscrição (localStorage, `metis.inscricao.lista.v1.<campanha>.<conta>`) é da conta. No "Sair"
    // (ou sessão encerrada) apaga todas; quando outra pessoa entra nesta aba ou neste navegador, apaga as das outras
    // contas. Num computador de laboratório não sobra o rastro de quem considerou quais orientadores.
    const PREFIXO_LISTA_INSCRICAO = 'metis.inscricao.lista.';
    function limparListaInscricao(armazenamento, manter) {
        if (!armazenamento) return;
        try {
            const fim = manter ? '.' + String(manter) : null;
            for (let i = armazenamento.length - 1; i >= 0; i--) {
                const chave = armazenamento.key(i);
                if (typeof chave === 'string' && chave.startsWith(PREFIXO_LISTA_INSCRICAO) && !(fim && chave.endsWith(fim))) armazenamento.removeItem(chave);
            }
        } catch { /* sem armazenamento, nada a limpar */ }
    }
    // F3-R2 (M-5): filtros salvos da Auditoria (localStorage, `metis.auditoria.filtros.v1.<conta>`, F3-F). No "Sair" (ou
    // sessão encerrada) são apagados, de todas as contas, como a lista da inscrição.
    const PREFIXO_FILTROS_AUDITORIA = 'metis.auditoria.filtros.';
    function limparFiltrosAuditoria(armazenamento) {
        if (!armazenamento) return;
        try {
            for (let i = armazenamento.length - 1; i >= 0; i--) {
                const chave = armazenamento.key(i);
                if (typeof chave === 'string' && chave.startsWith(PREFIXO_FILTROS_AUDITORIA)) armazenamento.removeItem(chave);
            }
        } catch { /* sem armazenamento, nada a limpar */ }
    }

    // ───────────── window.metis ─────────────
    let resolverPronto, rejeitarPronto, clienteAtual = null;
    const pronto = new Promise((resolver, rejeitar) => { resolverPronto = resolver; rejeitarPronto = rejeitar; });
    pronto.catch(() => {}); // quem espera trata; sem isso a falha viraria erro solto no console
    window.metis = Object.freeze({ pronto, get cliente() { return clienteAtual; } });

    // ───────────── desenho ─────────────
    function el(tag, atributos, texto) {
        const no = document.createElement(tag);
        for (const [chave, valor] of Object.entries(atributos || {})) {
            if (valor === null || valor === undefined || valor === false) continue;
            if (chave === 'class') no.className = valor; else no.setAttribute(chave, valor === true ? '' : String(valor));
        }
        if (texto !== undefined) no.textContent = texto;
        return no;
    }
    function icone(nome, extra) {
        const svg = document.createElementNS(SVG, 'svg');
        svg.setAttribute('class', extra ? `i ${extra}` : 'i');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        const uso = document.createElementNS(SVG, 'use');
        uso.setAttribute('href', `${ICONES}#${iconeSeguro(nome) || 'circle'}`);
        svg.appendChild(uso);
        return svg;
    }
    function armazenamento() { try { return window.localStorage; } catch { return null; } }
    function armazenamentoDaSessao() { try { return window.sessionStorage; } catch { return null; } }
    function media(consulta) { return window.matchMedia(consulta); }
    function ehMac() { return /Mac|iPhone|iPad/.test(String(window.navigator && window.navigator.platform || '')); }

    function iniciar(shell) {
        const atual = shell.getAttribute('atual') || '';
        const raiz = document.documentElement;
        let parado = false, cliente = null, modelo = { origem: 'itens', grupos: [] }, estado = 'carregando';
        let perfil = null, aberta = null, opcoes = [], resultados = [], selecionada = 0, tentarMenu = null;

        // Área principal: os nós da página são movidos, não recriados.
        const temMain = typeof shell.querySelector === 'function' && shell.querySelector('main');
        const conteudo = el(temMain ? 'div' : 'main', { id: 'metis-conteudo', class: shell.getAttribute('largura') === 'total' ? 'page page--wide' : 'page', tabindex: '-1' });
        while (shell.firstChild) conteudo.appendChild(shell.firstChild);
        shell.classList.add('app');

        // Pular para o conteúdo (visível ao receber foco).
        const pular = el('a', { class: 'skip-link', href: '#metis-conteudo' }, 'Pular para o conteúdo');
        pular.addEventListener('click', evento => { evento.preventDefault(); conteudo.focus(); });

        // Barra lateral.
        const trilho = el('aside', { class: 'rail', 'aria-label': 'Barra lateral' });
        const marca = el('a', { class: 'rail__brand', href: '/home', 'aria-label': 'METIS, ir para o início' });
        marca.append(el('img', { src: '/assets/brand/metis-horizontal-escuro.svg', alt: '' }));
        const navTrilho = el('nav', { class: 'rail__nav', 'aria-label': 'Navegação principal', 'aria-busy': 'true' });
        const pe = el('div', { class: 'rail__foot' });
        const botaoConta = el('button', { class: 'rail__user', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': 'metis-menu-conta' });
        botaoConta.hidden = true;
        pe.append(botaoConta);
        const marcaColegio = el('div', { class: 'rail__school' });
        marcaColegio.append(el('img', { src: '/assets/brand/colegio-shunji-nishimura.svg', alt: 'Colégio Shunji Nishimura' }));
        trilho.append(marca, navTrilho, pe, marcaColegio);

        // Topo.
        const principal = el('div', { class: 'main' });
        const topo = el('header', { class: 'top' });
        const migalhas = el('nav', { class: 'crumbs', 'aria-label': 'Você está em' });
        partesTrilha(shell.getAttribute('trilha')).forEach((parte, i, todas) => {
            if (i) migalhas.append(el('span', { class: 'crumbs__sep', 'aria-hidden': 'true' }));
            migalhas.append(el('span', i === todas.length - 1 ? { 'aria-current': 'page' } : null, parte));
        });
        const botaoBusca = el('button', { class: 'searchbtn', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'metis-paleta', 'aria-keyshortcuts': 'Control+K Meta+K' });
        botaoBusca.append(icone('search', 'i--sm'), el('span', null, 'Ir para…'), el('kbd', null, ehMac() ? '⌘ K' : 'Ctrl K'));
        const sino = el('a', { class: 'iconbtn', href: '/notifications', 'aria-label': 'Notificações' });
        const ponto = el('span', { class: 'iconbtn__dot' });
        ponto.hidden = true;
        sino.append(icone('bell'), ponto);
        const botaoTema = el('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Alternar tema claro e escuro' });
        const avatarTopo = el('button', { class: 'avatar', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': 'metis-menu-conta' });
        avatarTopo.hidden = true;
        topo.append(migalhas, el('span', { class: 'top__spacer' }), botaoBusca, sino, botaoTema, avatarTopo);

        // "Sem acesso" (estado vazio no lugar do conteúdo).
        const vazio = el('section', { class: 'empty', 'aria-labelledby': 'metis-sem-acesso-titulo' });
        vazio.hidden = true;
        const marcaVazio = el('div', { class: 'empty__mark', 'aria-hidden': 'true' });
        marcaVazio.append(el('i'), el('i'), el('i'));
        const linkInicio = el('a', { class: 'btn btn--primary', href: '/home' }, 'Ir para o Início');
        vazio.append(marcaVazio, el('h3', { id: 'metis-sem-acesso-titulo', tabindex: '-1' }, 'Esta página não está disponível para o seu perfil'),
            el('p', null, 'Use o menu para abrir uma área liberada para você. Se você precisa deste acesso, fale com a coordenação.'), linkInicio);
        principal.append(topo, conteudo, vazio);

        // Menu da conta.
        const menuConta = el('div', { class: 'pop menu-perfil', id: 'metis-menu-conta', role: 'menu', 'aria-label': 'Conta' });
        menuConta.hidden = true; // `.pop.menu-perfil` é fixo no metis.css

        // Barra de abas (celular).
        const abas = el('nav', { class: 'tabbar', 'aria-label': 'Navegação principal' });
        const botaoMais = el('a', { href: '#metis-mais', role: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'metis-mais' });
        botaoMais.append(icone('menu', 'i--lg'), el('span', null, 'Mais'));

        // Folha "Mais" com o menu inteiro.
        const fundoMais = el('div', { class: 'scrim' });
        fundoMais.hidden = true;
        const folha = el('div', { class: 'sheet', id: 'metis-mais', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'metis-mais-titulo' });
        const cabecaFolha = el('div', { class: 'sheet__head' });
        const fecharFolha = el('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Fechar menu' });
        fecharFolha.append(icone('x'));
        const tituloFolha = el('h2', { class: 'h-sec', id: 'metis-mais-titulo' }, 'Menu');
        cabecaFolha.append(tituloFolha, fecharFolha);
        const navFolha = el('nav', { class: 'sheet__body', 'aria-label': 'Todas as áreas' });
        folha.append(cabecaFolha, navFolha);
        fundoMais.append(folha);

        // Paleta "Ir para…".
        const fundoPaleta = el('div', { class: 'scrim', id: 'metis-paleta' });
        fundoPaleta.hidden = true;
        const paleta = el('div', { class: 'palette', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Ir para' });
        const caixaEntrada = el('div', { class: 'palette__input' });
        const entrada = el('input', { type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'metis-paleta-lista', 'aria-autocomplete': 'list', 'aria-label': 'Ir para', 'aria-describedby': 'metis-paleta-estado', placeholder: 'Digite uma tela, uma pessoa ou um trabalho', autocomplete: 'off', spellcheck: 'false' });
        caixaEntrada.append(icone('search'), entrada, el('kbd', null, 'Esc'));
        const lista = el('div', { class: 'palette__list', id: 'metis-paleta-lista', role: 'listbox', 'aria-label': 'Resultados' });
        // F4-A: andamento da busca de pessoas e trabalhos (fora da lista, que só tem opções), lido pelo leitor de tela.
        const estadoBusca = el('p', { class: 'palette__group', id: 'metis-paleta-estado', role: 'status', 'aria-live': 'polite' });
        const rodape = el('div', { class: 'palette__foot', 'aria-hidden': 'true' });
        for (const [teclas, acao] of [[['↑', '↓'], 'navegar'], [['Enter'], 'abrir'], [['Esc'], 'fechar']]) {
            const grupo = el('span');
            for (const tecla of teclas) grupo.append(el('kbd', null, tecla), document.createTextNode(' '));
            grupo.append(document.createTextNode(acao));
            rodape.append(grupo);
        }
        paleta.append(caixaEntrada, lista, estadoBusca, rodape);
        fundoPaleta.append(paleta);

        shell.append(pular, trilho, principal, menuConta, abas, fundoMais, fundoPaleta);

        // ───── tema ─────
        function desenharTema() {
            const escuro = raiz.getAttribute('data-theme') === 'dark';
            botaoTema.replaceChildren(icone(escuro ? 'sun' : 'moon'));
            botaoTema.setAttribute('aria-pressed', escuro ? 'true' : 'false');
        }
        function alternarTema() {
            const novo = raiz.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
            raiz.setAttribute('data-theme', novo);
            gravarTema(armazenamento(), novo); // sem armazenamento: vale só nesta página
            desenharTema();
        }
        if (raiz.getAttribute('data-theme') !== 'light' && raiz.getAttribute('data-theme') !== 'dark') raiz.setAttribute('data-theme', lerTema(armazenamento(), media));
        desenharTema();
        botaoTema.addEventListener('click', alternarTema);

        // ───── camadas (menu da conta, folha, paleta): uma por vez; Esc fecha; foco volta para quem abriu ─────
        const camadaConta = { tipo: 'pop', el: menuConta, focaveis: () => itensConta, foco: () => itensConta[0] && itensConta[0].focus() };
        const camadaMais = { tipo: 'modal', el: fundoMais, focaveis: () => [fecharFolha, ...linksFolha], foco: () => fecharFolha.focus() };
        const camadaPaleta = { tipo: 'modal', el: fundoPaleta, focaveis: () => [entrada], foco: () => { entrada.value = ''; selecionada = 0; limparBusca(); desenharPaleta(); entrada.focus(); } };
        let itensConta = [], linksFolha = [];
        function abrir(camada, abridor) {
            if (aberta) fechar(false);
            aberta = camada;
            camada.abridor = abridor && typeof abridor.focus === 'function' ? abridor : null;
            camada.el.hidden = false;
            if (camada.abridor && camada.abridor.getAttribute && camada.abridor.getAttribute('aria-haspopup')) camada.abridor.setAttribute('aria-expanded', 'true');
            camada.foco();
        }
        function fechar(devolverFoco) {
            const camada = aberta;
            if (!camada) return;
            aberta = null;
            camada.el.hidden = true;
            if (camada === camadaPaleta) limparBusca();
            const abridor = camada.abridor;
            camada.abridor = null;
            if (abridor) {
                if (abridor.getAttribute && abridor.getAttribute('aria-haspopup')) abridor.setAttribute('aria-expanded', 'false');
                if (devolverFoco) abridor.focus();
            }
        }
        const alternar = (camada, abridor) => (aberta === camada ? fechar(true) : abrir(camada, abridor));
        botaoConta.addEventListener('click', () => alternar(camadaConta, botaoConta));
        avatarTopo.addEventListener('click', () => alternar(camadaConta, avatarTopo));
        botaoBusca.addEventListener('click', () => alternar(camadaPaleta, botaoBusca));
        botaoMais.addEventListener('click', evento => { evento.preventDefault(); alternar(camadaMais, botaoMais); });
        botaoMais.addEventListener('keydown', evento => { if (evento.key === ' ') { evento.preventDefault(); alternar(camadaMais, botaoMais); } });
        fecharFolha.addEventListener('click', () => fechar(true));
        document.addEventListener('click', evento => {
            if (!aberta) return;
            const alvo = evento.target;
            if (aberta.tipo === 'pop') {
                if (!aberta.el.contains(alvo) && !(aberta.abridor && aberta.abridor.contains(alvo))) fechar(false);
            } else if (alvo === aberta.el) fechar(true);
        });
        document.addEventListener('keydown', evento => {
            if ((evento.ctrlKey || evento.metaKey) && !evento.altKey && String(evento.key).toLowerCase() === 'k') {
                evento.preventDefault();
                alternar(camadaPaleta, aberta === camadaPaleta ? null : document.activeElement);
                return;
            }
            if (!aberta) return;
            if (evento.key === 'Escape') { evento.preventDefault(); fechar(true); return; }
            const focaveis = aberta.focaveis();
            if (evento.key === 'Tab') {
                if (aberta.tipo === 'pop') { evento.preventDefault(); fechar(true); return; }
                const primeiro = focaveis[0], ultimo = focaveis[focaveis.length - 1];
                if (!primeiro) return;
                if (evento.shiftKey && document.activeElement === primeiro) { evento.preventDefault(); ultimo.focus(); }
                else if (!evento.shiftKey && document.activeElement === ultimo) { evento.preventDefault(); primeiro.focus(); }
                else if (!focaveis.includes(document.activeElement)) { evento.preventDefault(); primeiro.focus(); }
                return;
            }
            if (aberta === camadaConta && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(evento.key)) {
                evento.preventDefault();
                const indice = focaveis.indexOf(document.activeElement);
                const proximo = evento.key === 'Home' ? 0 : evento.key === 'End' ? focaveis.length - 1
                    : (indice + (evento.key === 'ArrowDown' ? 1 : -1) + focaveis.length) % focaveis.length;
                if (focaveis[proximo]) focaveis[proximo].focus();
            }
        });

        // ───── paleta ─────
        function executar(opcao) {
            fechar(false);
            if (opcao.href) irPara(opcao.href, false); else if (typeof opcao.acao === 'function') opcao.acao();
        }
        function desenharPaleta() {
            const termo = textoParaBusca(entrada.value, busca.minimo);
            // Resultados do servidor só valem para o texto que foi buscado (digitou de novo: somem até a nova resposta).
            resultados = [...filtrarOpcoes(opcoes, entrada.value), ...(termo !== null && busca.termo === termo ? busca.opcoes : [])];
            if (selecionada >= resultados.length) selecionada = 0;
            lista.replaceChildren();
            entrada.removeAttribute('aria-activedescendant');
            estadoBusca.textContent = busca.mensagem;
            estadoBusca.hidden = !busca.mensagem;
            if (!resultados.length) {
                // F4-R2 (M-8): sem frase da busca no servidor, o "nada encontrado" vai para a região anunciada (role=status).
                if (busca.estado !== 'buscando' && !busca.mensagem) {
                    estadoBusca.textContent = 'Nada encontrado. Tente outra palavra.';
                    estadoBusca.hidden = false;
                } else if (busca.estado !== 'buscando') lista.append(el('p', { class: 'palette__group' }, 'Nada encontrado. Tente outra palavra.'));
                return;
            }
            let grupo = null, caixa = null;
            resultados.forEach((opcao, i) => {
                if (opcao.grupo !== grupo) {
                    grupo = opcao.grupo;
                    caixa = el('div', { role: 'group', 'aria-label': grupo });
                    caixa.append(el('p', { class: 'palette__group', 'aria-hidden': 'true' }, grupo));
                    lista.append(caixa);
                }
                const linha = el('div', { class: 'palette__opt', role: 'option', id: `metis-opcao-${i}`, 'aria-selected': i === selecionada ? 'true' : 'false' });
                linha.append(icone(opcao.icon), el('span', null, opcao.label));
                if (opcao.dica) linha.append(el('small', null, opcao.dica));
                if (i === selecionada) linha.append(el('kbd', null, 'Enter'));
                linha.addEventListener('click', () => executar(opcao));
                caixa.append(linha);
                if (i === selecionada && typeof linha.scrollIntoView === 'function') linha.scrollIntoView({ block: 'nearest' });
            });
            entrada.setAttribute('aria-activedescendant', `metis-opcao-${selecionada}`);
        }
        entrada.addEventListener('input', () => { selecionada = 0; agendarBusca(); desenharPaleta(); });

        // ───── F4-A: busca de pessoas e trabalhos (servidor) ─────
        // Espera 300 ms depois da última tecla; uma busca por vez (a anterior é cancelada); só com sessão em estado normal.
        // O servidor responde só o que a conta já vê nas telas, e limita as buscas por conta.
        const ESPERA_BUSCA = 300;
        const busca = { termo: null, opcoes: [], estado: 'ociosa', mensagem: '', minimo: MINIMO_BUSCA, relogio: null, controle: null, seq: 0 };
        const relogio = typeof setTimeout === 'function' ? { agendar: (f, ms) => setTimeout(f, ms), cancelar: id => clearTimeout(id) } : null;
        function podeBuscar() { return !!(cliente && perfil && estado === 'normal' && buscaPermitida(modelo)); }
        function cancelarBusca() {
            busca.seq++;
            if (busca.relogio !== null && relogio) relogio.cancelar(busca.relogio);
            busca.relogio = null;
            if (busca.controle) { try { busca.controle.abort(); } catch { /* já terminou */ } }
            busca.controle = null;
        }
        function limparBusca() { cancelarBusca(); Object.assign(busca, { termo: null, opcoes: [], estado: 'ociosa', mensagem: '' }); }
        function agendarBusca() {
            cancelarBusca();
            if (!podeBuscar()) { Object.assign(busca, { termo: null, opcoes: [], estado: 'ociosa', mensagem: '' }); return; }
            const termo = textoParaBusca(entrada.value, busca.minimo);
            if (termo === null) {
                const algo = normalizar(entrada.value).replace(/ /g, '').length > 0;
                Object.assign(busca, { termo: null, opcoes: [], estado: 'ociosa',
                    mensagem: algo ? `Para buscar pessoas e trabalhos, digite pelo menos ${busca.minimo} letras.` : '' });
                return;
            }
            if (busca.termo === termo && busca.estado === 'pronta') return; // mesmo texto (só mudou espaço): mantém o resultado
            Object.assign(busca, { termo, opcoes: [], estado: 'buscando', mensagem: 'Buscando pessoas e trabalhos…' });
            const minha = busca.seq;
            if (relogio) busca.relogio = relogio.agendar(() => { busca.relogio = null; buscarNoServidor(termo, minha); }, ESPERA_BUSCA);
            else buscarNoServidor(termo, minha);
        }
        async function buscarNoServidor(termo, minha) {
            const valeAinda = () => minha === busca.seq && !parado && aberta === camadaPaleta;
            const fim = (opcoesNovas, mensagem, estadoNovo = 'pronta') => {
                if (!valeAinda()) return;
                Object.assign(busca, { opcoes: opcoesNovas, mensagem, estado: estadoNovo });
                busca.controle = null;
                desenharPaleta();
            };
            try {
                const sessao = await sessaoAtual();
                if (!valeAinda()) return;
                if (!sessao || !sessao.access_token) { encerrar(); return; }
                busca.controle = typeof AbortController === 'function' ? new AbortController() : null;
                const resposta = await fetch('/api/paleta/busca', { method: 'POST', cache: 'no-store', signal: busca.controle ? busca.controle.signal : undefined,
                    headers: { Authorization: `Bearer ${sessao.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ q: termo }) });
                if (!valeAinda()) return;
                if (resposta.status === 401) { encerrar(); return; }
                const corpo = await resposta.json().catch(() => ({}));
                if (resposta.status === 429) return fim([], 'Muitas buscas em pouco tempo. Aguarde um minuto e tente de novo; as telas do menu continuam aqui.', 'erro');
                if (resposta.status === 400 && corpo && corpo.code === 'SEARCH_TEXT_INVALID') return fim([], textoSeguro(corpo.error, 120) || 'Digite mais letras para buscar pessoas e trabalhos.', 'erro');
                if (!resposta.ok || !corpo || !corpo.data || typeof corpo.data !== 'object') throw new Error('busca');
                if (Number.isInteger(corpo.data.minimo) && corpo.data.minimo >= MINIMO_BUSCA && corpo.data.minimo <= 20) busca.minimo = corpo.data.minimo;
                const achadas = opcoesDaBusca(corpo.data);
                const n = achadas.length;
                const mensagem = n === 0 ? 'Nenhuma pessoa ou trabalho encontrado com esse texto.'
                    : `${n === 1 ? '1 pessoa ou trabalho encontrado' : `${n} pessoas ou trabalhos encontrados`}${corpo.data.mais === true ? '. Há mais: continue digitando para refinar.' : '.'}`;
                fim(achadas, mensagem);
            } catch (erro) {
                if (erro && erro.name === 'AbortError') return;
                fim([], 'Não foi possível buscar pessoas e trabalhos agora. As telas do menu continuam aqui.', 'erro');
            }
        }
        entrada.addEventListener('keydown', evento => {
            if (evento.key === 'ArrowDown' || evento.key === 'ArrowUp') {
                evento.preventDefault();
                if (!resultados.length) return;
                selecionada = (selecionada + (evento.key === 'ArrowDown' ? 1 : -1) + resultados.length) % resultados.length;
                desenharPaleta();
            } else if (evento.key === 'Enter' && resultados[selecionada]) { evento.preventDefault(); executar(resultados[selecionada]); }
        });
        function montarOpcoes() {
            const ir = modelo.grupos.flatMap(g => g.itens).map(item => ({ grupo: 'Ir para', label: item.label, icon: item.icon, href: item.href }));
            const conta = contaPermitida().map(item => ({ grupo: 'Ações', label: item.label, icon: item.icon, href: item.href, dica: 'Conta' }));
            const sair = perfil ? [{ grupo: 'Ações', label: 'Sair', icon: 'log-out', acao: sairDaConta, dica: 'Conta' }] : [];
            opcoes = [...ir, { grupo: 'Ações', label: 'Alternar tema claro e escuro', icon: 'sun', acao: alternarTema }, ...conta, ...sair];
        }
        montarOpcoes();

        // ───── navegação e saída ─────
        function irPara(destino, parar = true) {
            if (parar) parado = true;
            window.location.href = destino;
        }
        function encerrar() {
            parado = true;
            limparNavegacao(armazenamentoDaSessao(), null);
            limparListaInscricao(armazenamento(), null);
            limparFiltrosAuditoria(armazenamento());
            try { const s = armazenamentoDaSessao(); if (s) s.removeItem(CHAVE_ALVO); } catch { /* nada a limpar */ }
            conteudo.hidden = true;
            vazio.hidden = true;
            fechar(false);
            irPara('/');
        }
        async function sairDaConta() {
            parado = true;
            try { if (cliente) await cliente.auth.signOut(); }
            catch { /* a sessão local é descartada mesmo assim pela ida à entrada */ }
            finally { encerrar(); }
        }

        // ───── desenho com os dados de /api/navigation ─────
        function contaPermitida() {
            if (!perfil || estado === 'mfa') return [];
            if (estado === 'senha') return CONTA.filter(c => c.id === 'trocar-senha');
            return CONTA.slice();
        }
        function linkTrilho(item) {
            const link = el('a', { class: 'rail__item', href: item.href });
            if (estaAtual(item, atual, modelo.origem) || (item.forcarAtual)) link.setAttribute('aria-current', 'page');
            link.append(icone(item.icon), el('span', null, item.label));
            return link;
        }
        const PAPEIS = Object.freeze({ aluno: 'Estudante', professor: 'Docente', admin: 'Administração', avaliador: 'Avaliação de banca' });
        function desenharPerfil() {
            const nome = textoSeguro(perfil.nome, 80) || textoSeguro(perfil.email, 120) || 'Sua conta';
            const email = textoSeguro(perfil.email, 120);
            const cor = corDoAvatar(perfil.email || perfil.nome);
            const sigla = iniciais(perfil.nome, perfil.email);
            const avatar = () => { const a = el('span', { class: cor ? `avatar ${cor}` : 'avatar', 'aria-hidden': 'true' }, sigla); return a; };
            const textos = el('span', null, nome);
            // F1-A: no pé da barra lateral, o papel da pessoa (de perfil.funcao, já trazido por /api/navigation); sem papel conhecido, o e-mail.
            const papel = Object.hasOwn(PAPEIS, perfil.funcao) ? PAPEIS[perfil.funcao] : '';
            if (papel || email) textos.append(el('small', null, papel || email));
            botaoConta.replaceChildren(avatar(), textos, icone('chevrons-up-down', 'i--sm'));
            botaoConta.hidden = false;
            avatarTopo.className = cor ? `avatar ${cor}` : 'avatar';
            avatarTopo.replaceChildren(el('span', { 'aria-hidden': 'true' }, sigla), el('span', { class: 'sr-only' }, `Conta de ${nome}`));
            avatarTopo.hidden = false;

            const quem = el('div', { class: 'menu-perfil__quem' });
            const nomes = el('span');
            nomes.append(el('strong', null, nome));
            if (email) nomes.append(el('small', null, email));
            quem.append(avatar(), nomes);
            itensConta = [];
            menuConta.replaceChildren(quem, el('div', { class: 'menu__sep', role: 'separator' }));
            for (const item of contaPermitida()) {
                const link = el('a', { class: 'menu__item', role: 'menuitem', href: item.href, tabindex: '-1' });
                link.append(icone(item.icon), el('span', null, item.label));
                menuConta.append(link);
                itensConta.push(link);
            }
            if (itensConta.length) menuConta.append(el('div', { class: 'menu__sep', role: 'separator' }));
            const sair = el('button', { class: 'menu__item', type: 'button', role: 'menuitem', tabindex: '-1' });
            sair.append(icone('log-out'), el('span', null, 'Sair'));
            sair.addEventListener('click', () => { sair.disabled = true; sairDaConta(); });
            menuConta.append(sair);
            itensConta.push(sair);
        }
        // Aviso de várias linhas na barra lateral (`.rail__note`); o "Tentar de novo", quando há, vai dentro dele.
        function avisoNoMenu(texto, comTentar) {
            const aviso = el('div', { class: 'rail__note', role: 'note' });
            aviso.append(el('p', null, texto));
            if (comTentar) aviso.append(botaoTentar());
            return aviso;
        }
        function botaoTentar() {
            const botao = el('button', { class: 'btn btn--sm', type: 'button' }, 'Tentar de novo');
            botao.addEventListener('click', () => { botao.disabled = true; if (tentarMenu) tentarMenu(); });
            return botao;
        }
        function desenharMenu(mensagemErro, comTentar) {
            navTrilho.removeAttribute('aria-busy');
            navTrilho.replaceChildren();
            navFolha.replaceChildren();
            abas.replaceChildren();
            linksFolha = [];
            const unicoDestino = estado === 'senha' ? { label: 'Trocar senha', href: '/password', icon: 'key-round', id: null }
                : estado === 'mfa' ? { label: 'Verificação em duas etapas', href: '/mfa', icon: 'shield-check', id: null } : null;
            const textoVazio = mensagemErro
                || (estado === 'senha' ? 'Troque sua senha para liberar o restante do sistema.'
                    : estado === 'mfa' ? 'Confirme a verificação em duas etapas para continuar.'
                        : estado === 'indisponivel' ? 'Não foi possível conferir sua conta agora. Atualize a página em alguns instantes.'
                            : 'Nenhuma área está liberada para o seu perfil. Se isso parecer errado, fale com a coordenação.');
            const adicionarNaFolha = item => {
                const link = el('a', { class: 'menu__item', href: item.href }); // 44 px por `.sheet .menu__item`
                if (estaAtual(item, atual, modelo.origem) || item.forcarAtual) link.setAttribute('aria-current', 'page');
                link.append(icone(item.icon), el('span', null, item.label));
                navFolha.append(link);
                linksFolha.push(link);
            };
            if (unicoDestino) {
                unicoDestino.forcarAtual = caminho(window.location.pathname || '') === unicoDestino.href;
                navTrilho.append(avisoNoMenu(textoVazio), linkTrilho(unicoDestino));
                navFolha.append(el('p', { class: 'palette__group' }, textoVazio));
                adicionarNaFolha(unicoDestino);
            } else if (!modelo.grupos.length) {
                navTrilho.append(avisoNoMenu(textoVazio, comTentar));
                navFolha.append(el('p', { class: 'palette__group' }, textoVazio));
                if (comTentar) navFolha.append(botaoTentar());
            } else {
                for (const grupo of modelo.grupos) {
                    if (grupo.label) { navTrilho.append(el('p', { class: 'rail__group' }, grupo.label)); navFolha.append(el('p', { class: 'palette__group' }, grupo.label)); }
                    for (const item of grupo.itens) { navTrilho.append(linkTrilho(item)); adicionarNaFolha(item); }
                }
            }
            const barra = unicoDestino ? [unicoDestino] : itensDaBarra(modelo);
            for (const item of barra) {
                const link = el('a', { href: item.href });
                if (estaAtual(item, atual, modelo.origem) || item.forcarAtual) link.setAttribute('aria-current', 'page');
                // Na barra de abas cabe pouco: rótulo curto do contrato quando o id é conhecido (o completo fica em texto oculto, para leitor de tela).
                const curto = item.id && Object.hasOwn(DESTINOS, item.id) ? DESTINOS[item.id].label : item.label;
                if (curto === item.label) link.append(icone(item.icon, 'i--lg'), el('span', null, curto));
                else link.append(icone(item.icon, 'i--lg'), el('span', { 'aria-hidden': 'true' }, curto), el('span', { class: 'sr-only' }, item.label));
                abas.append(link);
            }
            abas.append(botaoMais);
            montarOpcoes();
        }

        // ───── sino: reaproveita public/notifications.js ─────
        function mostrarContagem(total) {
            ponto.hidden = !(total > 0);
            sino.setAttribute('aria-label', total > 0 ? `Notificações, ${total} ${total === 1 ? 'não lida' : 'não lidas'}` : 'Notificações');
        }
        function observarContagem(contador) {
            const ler = () => { const achado = /^(\d+)\s/.exec(String(contador.textContent || '')); mostrarContagem(achado ? Number(achado[1]) : 0); };
            if (typeof MutationObserver === 'function') new MutationObserver(ler).observe(contador, { childList: true, characterData: true, subtree: true });
            ler();
        }
        // A página que já tem o painel de avisos (início, histórico) o inicia por conta própria: a moldura só lê a contagem.
        const contadorDaPagina = document.getElementById('notification-count');
        let painelProprio = null;
        if (contadorDaPagina) observarContagem(contadorDaPagina);
        else {
            painelProprio = el('div', { 'aria-hidden': 'true' });
            painelProprio.hidden = true;
            const painel = el('section', { id: 'notifications-panel', 'data-preview': 'true' });
            const contador = el('span', { id: 'notification-count' });
            painel.append(contador, el('p', { id: 'notification-error' }), el('div', { id: 'notification-list' }), el('p', { id: 'notification-status' }),
                el('button', { id: 'notification-refresh', type: 'button', tabindex: '-1' }), el('button', { id: 'notification-more', type: 'button', tabindex: '-1' }));
            painelProprio.append(painel);
            shell.append(painelProprio);
            observarContagem(contador);
        }
        function scriptDeAvisos() {
            if (window.SgtcaNotifications) return Promise.resolve();
            return new Promise((resolver, rejeitar) => {
                const script = el('script', { src: '/assets/notifications.js' });
                script.addEventListener('load', () => resolver());
                script.addEventListener('error', () => rejeitar(new Error('avisos')));
                document.head.append(script);
            });
        }
        async function iniciarAvisos() {
            if (!painelProprio || parado) return;
            try { await scriptDeAvisos(); if (!parado && window.SgtcaNotifications) await window.SgtcaNotifications.start(cliente); }
            catch { mostrarContagem(0); }
        }

        // ───── sessão e /api/navigation ─────
        async function sessaoAtual() {
            const resposta = await cliente.auth.getSession();
            return resposta && resposta.data ? resposta.data.session : null;
        }
        function mesmaSessao(antes, agora) {
            return !!(agora && antes && agora.access_token === antes.access_token && agora.user && antes.user && agora.user.id === antes.user.id);
        }
        // 401 → encerra e devolve null; erro de rede ou 5xx → lança (menu indisponível, sessão continua).
        async function pedir(endereco, token) {
            const resposta = await fetch(endereco, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
            if (resposta.status === 401) { encerrar(); return null; }
            const corpo = await resposta.json().catch(() => ({}));
            if (!resposta.ok || !corpo || !corpo.data || typeof corpo.data !== 'object') throw new Error('Não foi possível carregar o menu.');
            return corpo.data;
        }
        // /api/navigation é cara: só a resposta de estado aberto fica até 60 s em sessionStorage, por usuário
        // (sem token). Estado fechado (senha, verificação, conta indisponível) nunca é guardado.
        async function navegacao(sessao) {
            const guardada = lerNavegacao(armazenamentoDaSessao(), sessao.user.id, Date.now());
            // Nunca esconder uma página com base na cópia guardada: se ela levaria a "sem acesso", consulta de novo.
            if (guardada && estadoConta(guardada) === 'normal' && !semAcesso(montarMenu(guardada), atual, guardada)) return guardada;
            const dados = await pedir('/api/navigation', sessao.access_token);
            if (dados && estadoConta(dados) === 'normal') gravarNavegacao(armazenamentoDaSessao(), sessao.user.id, dados, Date.now());
            return dados;
        }
        let prontoEnviado = false;
        const FALHA_MENU = 'Não foi possível carregar o menu agora. Sua sessão continua aberta.';
        async function carregarMenu(tentativa = 0) {
            const sessao = await sessaoAtual();
            if (!sessao || !sessao.access_token || !sessao.user) { encerrar(); return; }
            limparNavegacao(armazenamentoDaSessao(), sessao.user.id);
            limparListaInscricao(armazenamento(), sessao.user.id);
            let dados;
            try { dados = await navegacao(sessao); }
            catch {
                if (parado) return;
                estado = 'falha';
                modelo = { origem: 'itens', grupos: [] };
                if (!perfil) perfil = {};
                desenharPerfil();
                desenharMenu(FALHA_MENU, true);
                if (!prontoEnviado) rejeitarPronto(new Error('Não foi possível carregar o menu.'));
                return;
            }
            if (!dados || parado) return;
            const agora = await sessaoAtual();
            if (!mesmaSessao(sessao, agora)) {
                if (!agora || !agora.access_token) { encerrar(); return; }
                if (tentativa < 1) return carregarMenu(tentativa + 1);
                throw new Error('A sessão mudou durante a consulta.');
            }
            estado = estadoConta(dados);
            const aqui = caminho(window.location.pathname || '');
            if (estado === 'senha' && aqui !== '/password') { irPara('/password'); return; }
            if (estado === 'mfa' && aqui !== '/mfa') { irPara('/mfa'); return; }
            perfil = dados.perfil && typeof dados.perfil === 'object' ? dados.perfil : {};
            modelo = montarMenu(dados);
            desenharPerfil();
            desenharMenu();
            conteudo.hidden = false; vazio.hidden = true;
            const foraDoMenu = semAcesso(modelo, atual, dados);
            if (foraDoMenu) { conteudo.hidden = true; vazio.hidden = false; }
            // `semAcesso`: a página está escondida pelo "sem acesso" e pode deixar de chamar a própria API (cortesia, não segurança).
            const detalhe = Object.freeze({ perfil: dados.perfil || null, menu: modelo.grupos, itens: Array.isArray(dados.itens) ? dados.itens : [], semAcesso: foraDoMenu });
            if (!prontoEnviado) { prontoEnviado = true; resolverPronto(detalhe); }
            // Depois de um "Tentar de novo" bem-sucedido o evento sai de novo; a promessa, uma vez decidida, não muda.
            if (typeof CustomEvent === 'function') document.dispatchEvent(new CustomEvent('metis:pronto', { detail: detalhe }));
            if (estado === 'normal') iniciarAvisos();
        }
        tentarMenu = () => carregarMenu().catch(() => { if (!parado) desenharMenu(FALHA_MENU, true); });
        async function carregar() {
            const resposta = await fetch('/api/config', { cache: 'no-store' });
            if (!resposta.ok) throw new Error('Não foi possível carregar a configuração.');
            const config = await resposta.json();
            if (!window.supabase || typeof window.supabase.createClient !== 'function') throw new Error('Cliente de autenticação indisponível.');
            cliente = window.supabase.createClient(config.supabaseUrl, config.supabaseAnon, { auth: { persistSession: true, autoRefreshToken: true } });
            clienteAtual = cliente;
            cliente.auth.onAuthStateChange((evento, sessao) => {
                if (evento === 'SIGNED_OUT' || evento === 'USER_DELETED') { encerrar(); return; }
                // Outra pessoa entrou nesta aba: a cópia do menu de quem saiu não pode ser reaproveitada.
                if (sessao && sessao.user && sessao.user.id) { limparNavegacao(armazenamentoDaSessao(), sessao.user.id); limparListaInscricao(armazenamento(), sessao.user.id); }
            });
            await carregarMenu();
        }
        carregar().catch(() => {
            if (parado) return;
            desenharMenu('Não foi possível carregar o menu. Atualize a página para tentar de novo.');
            if (!prontoEnviado) rejeitarPronto(new Error('Não foi possível carregar o menu.'));
        });
    }

    // O conteúdo só pode ser movido depois de lido pelo navegador: com o script no fim do <body> (o previsto),
    // o elemento já está completo; se o script vier antes, espera o documento terminar.
    function prontoParaMontar(elemento) {
        if (document.readyState !== 'loading') return true;
        const script = document.currentScript;
        return !!(script && !elemento.contains(script) && typeof elemento.compareDocumentPosition === 'function'
            && (elemento.compareDocumentPosition(script) & 4 /* DOCUMENT_POSITION_FOLLOWING */));
    }
    if (typeof HTMLElement === 'function' && window.customElements && !window.customElements.get('metis-shell')) {
        window.customElements.define('metis-shell', class extends HTMLElement {
            connectedCallback() {
                if (this.metisMontada) return;
                this.metisMontada = true;
                if (prontoParaMontar(this)) iniciar(this);
                else document.addEventListener('DOMContentLoaded', () => iniciar(this), { once: true });
            }
        });
    }

    window.MetisShellModelo = Object.freeze({ DESTINOS, enderecoSeguro, iconeSeguro, iniciais, estadoConta, montarMenu, estaAtual,
        itensDaBarra, semAcesso, filtrarOpcoes, textoParaBusca, opcoesDaBusca, CHAVE_ALVO, buscaPermitida, partesTrilha, lerTema, gravarTema,
        chaveNavegacao, lerNavegacao, gravarNavegacao, limparNavegacao, limparListaInscricao, limparFiltrosAuditoria, VALIDADE_NAVEGACAO });
})();
