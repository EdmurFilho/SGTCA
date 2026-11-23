'use strict';
// F2-D: Início da coordenação (visão geral da campanha e radar "Precisa de atenção"). Só desenha: a busca, a troca de
// perfil e os estados de conta ficam em home.js. Os dados vêm de GET /api/coordenacao/visao-geral, uma chamada só.
// Tudo entra como texto (textContent); todo link é um destino fixo daqui, nunca um endereço vindo do servidor.
(() => {
    const ZONA = 'America/Sao_Paulo';
    const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
    const SEMANA_LONGA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const ETAPAS = [
        ['inscricao', 'Inscrição'], ['tema', 'Tema'], ['producao', 'Produção'],
        ['banca', 'Banca'], ['resultado', 'Resultado'], ['acervo', 'Acervo'],
    ];
    // Manchete pela etapa em que está a maioria: "61 dos 86 trabalhos estão na produção".
    const FRASE = { tema: ['está definindo o tema', 'estão definindo o tema'], producao: ['está na produção', 'estão na produção'],
        banca: ['está na banca', 'estão na banca'], resultado: ['já tem resultado', 'já têm resultado'], acervo: ['foi aprovado', 'foram aprovados'] };
    const ESTADO_BANCA = { pronta: ['chip--ok', 'Pronta'], falta_avaliador: ['chip--danger', 'Falta avaliador'], sem_versao_final: ['chip--warn', 'Sem versão final'] };
    const CORES = ['', 'avatar--b', 'avatar--c', 'avatar--d', 'avatar--e'];

    function el(tag, attrs, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(attrs || {})) {
            if (value === null || value === undefined || value === false) continue;
            if (key === 'class') node.className = value;
            else if (key === 'text') node.textContent = value;
            else if (key === 'href') { node.href = value; node.setAttribute('href', value); }
            else node.setAttribute(key, value === true ? '' : String(value));
        }
        for (const child of children) if (child !== null && child !== undefined && child !== false) node.append(typeof child === 'string' ? document.createTextNode?.(child) ?? child : child);
        return node;
    }
    function icone(nome, classe = 'i') {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS ? document.createElementNS(ns, 'svg') : document.createElement('svg');
        svg.setAttribute('class', classe);
        svg.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS ? document.createElementNS(ns, 'use') : document.createElement('use');
        use.setAttribute('href', `/assets/metis-icons.svg#${nome}`);
        svg.append(use);
        return svg;
    }
    function propriedade(node, nome, valor) { if (node.style?.setProperty) node.style.setProperty(nome, String(valor)); else node[nome] = String(valor); }
    const texto = (value, max = 160) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : '');
    const inteiro = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
    const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
    function partes(value) {
        const d = new Date(value);
        if (typeof value !== 'string' || !Number.isFinite(d.getTime())) return null;
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: ZONA, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
            .formatToParts(d).map(x => [x.type, x.value]));
        const ano = Number(p.year), mes = Number(p.month), dia = Number(p.day);
        return { ano, mes, dia, hora: Number(p.hour), minuto: Number(p.minute), semana: new Date(Date.UTC(ano, mes - 1, dia)).getUTCDay() };
    }
    const hora = p => `${p.hora}h${p.minuto ? String(p.minuto).padStart(2, '0') : ''}`;
    const diaMes = p => `${p.dia} ${MESES[p.mes - 1]}`;
    const diasDesde = value => { const t = Date.parse(value); return Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / 86400000)) : null; };
    function iniciais(nome) {
        const ps = texto(nome, 120).split(/\s+/).filter(Boolean);
        return ((ps[0]?.[0] || '') + (ps.length > 1 ? ps.at(-1)[0] : '')).toUpperCase() || '?';
    }
    function cor(nome) { let h = 0; for (const c of texto(nome, 120)) h = (h * 31 + c.codePointAt(0)) >>> 0; return CORES[h % CORES.length]; }
    function pessoa(nome, detalhe) {
        return el('div', { class: 'table__person' }, el('span', { class: `avatar avatar--sm ${cor(nome)}`.trim(), 'aria-hidden': 'true', text: iniciais(nome) }),
            el('span', null, texto(nome, 120) || 'Sem nome', detalhe ? el('small', { text: detalhe }) : null));
    }
    function nomes(lista, total, max = 3) {
        const ns = (Array.isArray(lista) ? lista : []).map(n => texto(n, 120)).filter(Boolean);
        const mostrados = ns.slice(0, max);
        const resto = Math.max(0, total - mostrados.length);
        if (!mostrados.length) return '';
        if (!resto) return mostrados.length > 1 ? `${mostrados.slice(0, -1).join(', ')} e ${mostrados.at(-1)}` : mostrados[0];
        return `${mostrados.join(', ')} e mais ${resto}`;
    }

    // ───── Abertura: manchete, campanha e as barras por etapa ─────
    function etapaDestaque(etapas) {
        let melhor = null;
        for (const [id] of ETAPAS.slice(1)) if (inteiro(etapas[id]) > 0 && (!melhor || inteiro(etapas[id]) > inteiro(etapas[melhor]))) melhor = id;
        return melhor;
    }
    function manchete(etapas) {
        const total = inteiro(etapas.total), aqui = etapaDestaque(etapas);
        if (!total || !aqui) return 'Nenhum trabalho nesta campanha ainda';
        const n = inteiro(etapas[aqui]);
        if (n === total) return `${total === 1 ? 'O trabalho' : `Os ${total} trabalhos`} ${FRASE[aqui][total === 1 ? 0 : 1]}`;
        return `${n} dos ${total} trabalhos ${FRASE[aqui][n === 1 ? 0 : 1]}`;
    }
    function subtitulo(d) {
        const partesSub = [texto(d.campanha.nome)];
        const banca = inteiro(d.etapas.banca) + inteiro(d.etapas.resultado) + inteiro(d.etapas.acervo);
        if (banca) partesSub.push(`${plural(banca, 'trabalho já seguiu', 'trabalhos já seguiram')} para a banca`);
        else if (inteiro(d.etapas.inscricao)) partesSub.push(`${plural(inteiro(d.etapas.inscricao), 'aluno ainda sem inscrição', 'alunos ainda sem inscrição')}`);
        return partesSub.filter(Boolean).join(' · ');
    }
    function acaoPrincipal(d) {
        const aqui = etapaDestaque(d.etapas);
        if ((aqui === 'producao' || aqui === 'banca') && d.acesso?.bancas) return ['/board-admin', 'calendar-clock', 'Marcar bancas'];
        if (aqui === 'resultado' || aqui === 'acervo') return ['/reports', 'chart-column', 'Ver relatórios'];
        if (aqui === 'producao' && d.acesso?.prazos) return ['/deadline-admin', 'timer', 'Ver prazos'];
        return ['/campaign-admin', 'megaphone', 'Abrir a campanha'];
    }
    function metaEtapa(id, d) {
        const e = d.etapas, total = inteiro(e.total);
        if (id === 'inscricao') {
            if (d.campanha.estado === 'aberta') return 'Alunos sem inscrição';
            if (d.campanha.estado === 'agendada') return 'Inscrições ainda não abriram';
            const fim = partes(d.campanha.encerra_em);
            return fim ? `Encerrada em ${diaMes(fim)}` : 'Inscrições encerradas';
        }
        if (id === 'tema') return 'Definindo o tema';
        if (id === 'producao') return total ? `${Math.round(inteiro(e.producao) * 100 / total)}% da campanha` : 'Escrevendo o trabalho';
        if (id === 'banca') return inteiro(e.banca) ? `${inteiro(e.banca_com_data)} já com data` : 'Nenhum ainda';
        if (id === 'resultado') return 'Notas liberadas';
        return 'Trabalhos aprovados';
    }
    function barras(d, animar) {
        const e = d.etapas, aqui = etapaDestaque(e);
        const max = Math.max(1, ...ETAPAS.map(([id]) => inteiro(e[id])));
        const ol = el('ol', { class: 'bars', 'aria-label': `Trabalhos da campanha ${texto(d.campanha.nome)} por etapa`, 'data-enter': animar ? '' : null });
        propriedade(ol, '--max', max);
        ETAPAS.forEach(([id, nome], i) => {
            const n = inteiro(e[id]);
            const li = el('li', { class: `bars__col${n === 0 ? ' is-zero' : ''}${id === aqui ? ' is-here' : ''}`, 'aria-current': id === aqui ? 'step' : null },
                el('div', { class: 'bars__plot' }, el('span', { class: 'bars__value num', 'data-conta': '', text: String(n) }), el('span', { class: 'bars__bar', 'aria-hidden': 'true' })),
                el('p', { class: 'bars__name', text: nome }), el('p', { class: 'bars__meta', text: metaEtapa(id, d) }));
            propriedade(li, '--n', n);
            propriedade(li, '--i', i);
            ol.append(li);
        });
        return ol;
    }
    function abertura(d, opcoes, animar) {
        const [href, ic, rotulo] = acaoPrincipal(d);
        const lado = el('div', { class: 'vg-hero__acoes' });
        const campanhas = (Array.isArray(d.campanhas) ? d.campanhas : []).filter(c => c && UUID.test(c.id || ''));
        if (campanhas.length > 1) {
            const select = el('select', { class: 'select', id: 'vg-campanha' });
            for (const c of campanhas) {
                const o = el('option', { value: c.id, text: texto(c.nome, 120) || 'Campanha' });
                if (c.id === d.campanha.id) { o.selected = true; o.setAttribute('selected', ''); }
                select.append(o);
            }
            select.addEventListener('change', () => { if (UUID.test(select.value || '')) opcoes.trocarCampanha?.(select.value); });
            lado.append(el('label', { class: 'field vg-hero__campanha' }, el('span', { class: 'label', text: 'Campanha' }), select));
        }
        lado.append(el('a', { class: 'btn btn--primary btn--lg', href, id: 'vg-acao' }, icone(ic), rotulo));
        return el('section', { class: 'card vg-hero', 'aria-labelledby': 'vg-titulo' },
            el('div', { class: 'vg-hero__top' },
                el('div', null, el('h1', { class: 'h-display', id: 'vg-titulo', text: manchete(d.etapas) }), el('p', { class: 'vg-hero__sub', text: subtitulo(d) })),
                lado),
            barras(d, animar));
    }

    // ───── Precisa de atenção ─────
    let sequencia = 0;
    function lista(id, itens, total) {
        const ul = el('ul', { class: 'vg-nomes', id, hidden: true });
        for (const n of itens) ul.append(el('li', { text: n }));
        if (total > itens.length) ul.append(el('li', { class: 'muted', text: `e mais ${total - itens.length}` }));
        return ul;
    }
    function alerta({ n, titulo, detalhe, chip, acao, nomesLista }) {
        const linha = el('div', { class: 'attn' },
            el('p', { class: 'attn__n num', 'data-conta': '', text: String(n) }),
            el('div', null, el('strong', { text: titulo }), detalhe ? el('small', { text: detalhe }) : null),
            el('span', { class: `chip ${chip[0]}`, text: chip[1] }));
        if (acao) { linha.append(el('a', { class: 'btn btn--sm', href: acao[0] }, acao[1])); return linha; }
        const itens = (Array.isArray(nomesLista) ? nomesLista : []).map(x => texto(x, 120)).filter(Boolean);
        const id = `vg-lista-${++sequencia}`;
        const ul = lista(id, itens, n);
        const botao = el('button', { class: 'btn btn--sm', type: 'button', 'aria-expanded': 'false', 'aria-controls': id, text: n === 1 ? 'Ver o aluno' : `Ver os ${n}` });
        botao.addEventListener('click', () => {
            const aberto = botao.getAttribute?.('aria-expanded') === 'true' || botao.attributes?.['aria-expanded'] === 'true';
            botao.setAttribute('aria-expanded', aberto ? 'false' : 'true');
            ul.hidden = aberto;
            botao.textContent = aberto ? (n === 1 ? 'Ver o aluno' : `Ver os ${n}`) : 'Recolher';
        });
        linha.append(botao);
        return el('div', { class: 'vg-attn' }, linha, ul);
    }
    function atencao(d) {
        const a = d.atencao || {};
        const itens = [];
        const sem = a.sem_envio;
        if (inteiro(sem?.n)) itens.push(alerta({ n: inteiro(sem.n), titulo: `Alunos sem envio há mais de ${inteiro(d.dias_sem_envio) || 14} dias`,
            detalhe: nomes(sem.nomes, inteiro(sem.n)), chip: ['chip--danger', 'Urgente'], nomesLista: sem.nomes }));
        const inc = a.bancas_incompletas;
        if (inteiro(inc?.n)) {
            const p = partes(inc.proxima_em);
            const detalhe = p && texto(inc.proxima_aluno) ? `A de ${texto(inc.proxima_aluno)} é ${SEMANA_LONGA[p.semana]}, ${diaMes(p)}, às ${hora(p)}`
                : inteiro(inc.sem_data) ? `${plural(inteiro(inc.sem_data), 'ainda sem data', 'ainda sem data')}` : nomes(inc.nomes, inteiro(inc.n));
            itens.push(alerta({ n: inteiro(inc.n), titulo: inteiro(inc.n) === 1 ? 'Banca sem os três avaliadores' : 'Bancas sem os três avaliadores', detalhe,
                chip: ['chip--danger', 'Urgente'], acao: ['/board-admin', 'Completar bancas'] }));
        }
        const breve = a.entregas_48h;
        if (inteiro(breve?.n)) {
            const p = partes(breve.vence_em);
            const detalhe = [texto(breve.titulo, 120), p ? `até ${SEMANA_LONGA[p.semana]}, ${diaMes(p)}, às ${hora(p)}` : ''].filter(Boolean).join(', ');
            itens.push(alerta({ n: inteiro(breve.n), titulo: 'Entregas vencendo em 48 h', detalhe, chip: ['chip--warn', 'Atenção'], nomesLista: breve.nomes }));
        }
        const atr = a.atrasados;
        if (inteiro(atr?.n)) itens.push(alerta({ n: inteiro(atr.n), titulo: inteiro(atr.n) === 1 ? 'Entrega atrasada' : 'Entregas atrasadas',
            detalhe: nomes(atr.nomes, inteiro(atr.n)), chip: ['chip--action', 'Aguarda você'], acao: ['/deadline-admin', 'Prorrogar ou cobrar'] }));
        const g = partes(d.gerado_em);
        const atualizar = el('button', { class: 'btn btn--sm btn--ghost', type: 'button', id: 'vg-atualizar' }, icone('refresh-cw', 'i i--sm'), 'Atualizar');
        const head = el('div', { class: 'card__head' }, el('h2', { class: 'h-sec', id: 'vg-atencao', text: 'Precisa de atenção' }),
            el('div', { class: 'row' }, g ? el('span', { class: 'muted', text: `Atualizado às ${hora(g)}` }) : null, atualizar));
        const secao = el('section', { class: 'card', 'aria-labelledby': 'vg-atencao', id: 'vg-radar' }, head);
        if (itens.length) secao.append(...itens);
        else secao.append(el('div', { class: 'vg-msg' }, icone('circle-check'), el('p', { text: 'Nada pede atenção agora. Os alertas aparecem aqui quando um aluno fica sem enviar, uma banca fica incompleta ou uma entrega se aproxima.' })));
        const falta = [d.acesso?.bancas ? null : 'bancas', d.acesso?.prazos ? null : 'prazos'].filter(Boolean);
        if (falta.length) secao.append(el('div', { class: 'card__foot' }, `Alertas de ${falta.join(' e de ')} não aparecem: sua conta não gerencia ${falta.length > 1 ? 'esses itens' : 'esse item'} nesta campanha.`));
        return { secao, atualizar };
    }

    // ───── Prazos ─────
    function prazos(d) {
        const head = el('div', { class: 'card__head' }, el('h2', { class: 'h-sec', id: 'vg-prazos', text: 'Prazos da campanha' }),
            d.acesso?.prazos ? el('a', { href: '/deadline-admin', text: 'Todos os prazos' }) : null);
        const secao = el('section', { class: 'card', 'aria-labelledby': 'vg-prazos' }, head);
        if (!Array.isArray(d.prazos)) { secao.append(el('p', { class: 'vg-msg', text: 'Sua conta não gerencia os prazos desta campanha.' })); return secao; }
        if (!d.prazos.length) { secao.append(el('p', { class: 'vg-msg', text: 'Nenhum prazo marcado daqui para a frente.' })); return secao; }
        for (const z of d.prazos.slice(0, 3)) {
            const p = partes(z.vence_em);
            if (!p) continue;
            const pend = Number.isSafeInteger(z.pendentes) ? (z.pendentes ? ` · faltam ${plural(z.pendentes, 'trabalho', 'trabalhos')}` : ' · todos cumpriram') : '';
            const semana = SEMANA_LONGA[p.semana];
            secao.append(el('div', { class: 'prazo' },
                el('p', { class: 'prazo__dia' }, String(p.dia), el('small', { text: MESES[p.mes - 1] })),
                el('div', null, el('strong', { text: texto(z.titulo, 120) || 'Prazo' }),
                    el('p', { class: 'muted', text: `${semana[0].toUpperCase()}${semana.slice(1)}, ${z.tipo === 'informativo' ? '' : 'até '}${hora(p)}${pend}` }))));
        }
        return secao;
    }

    // ───── Bancas dos próximos 7 dias ─────
    function bancas(d) {
        const b = d.bancas_semana;
        const head = el('div', { class: 'card__head' }, el('h2', { class: 'h-sec', id: 'vg-bancas', text: 'Bancas desta semana' }),
            b ? el('a', { href: '/board-admin', text: 'Ver agenda' }) : null);
        const secao = el('section', { class: 'card', 'aria-labelledby': 'vg-bancas' }, head);
        if (!b) { secao.append(el('p', { class: 'vg-msg', text: 'Sua conta não gerencia as bancas desta campanha.' })); return secao; }
        const itens = Array.isArray(b.itens) ? b.itens : [];
        if (!itens.length) { secao.append(el('p', { class: 'vg-msg', text: 'Nenhuma banca marcada para os próximos 7 dias.' })); return secao; }
        const corpo = el('tbody');
        for (const x of itens) {
            const p = partes(x.inicio);
            if (!p) continue;
            const [classe, rotulo] = ESTADO_BANCA[x.estado] || ESTADO_BANCA.sem_versao_final;
            const sem = SEMANA[p.semana];
            corpo.append(el('tr', null,
                el('td', { class: 'vg-when num' }, `${sem[0].toUpperCase()}${sem.slice(1)} ${p.dia}`, el('small', { text: hora(p) })),
                el('td', null, pessoa(x.aluno, texto(x.orientador) ? `com ${texto(x.orientador, 120)}` : '')),
                el('td', { 'data-label': 'Local', text: texto(x.local, 120) || '—' }),
                el('td', null, el('span', { class: `chip ${classe}`, text: rotulo }))));
        }
        secao.append(el('div', { class: 'vg-tabela' }, el('table', { class: 'table table--stack vg-bancas' },
            el('thead', null, el('tr', null, ...['Quando', 'Aluno', 'Local', 'Estado'].map(t => el('th', { scope: 'col', text: t })))), corpo)));
        const resto = inteiro(b.n) - itens.length;
        if (resto > 0) secao.append(el('div', { class: 'card__foot' }, `Mais ${plural(resto, 'banca', 'bancas')} nesta semana, na agenda.`));
        return secao;
    }

    // ───── Orientadores ─────
    // F4-H (108): devolução por campanha, para acompanhar (sem ranking e sem cor: a tabela segue ordenada pelos
    // pareceres à espera). A regra vai em uma frase no rodapé, com a média da campanha.
    const REGRA_DEVOLUCAO = 'Devolução: média de dias corridos entre o envio de cada versão e a publicação do parecer, nesta campanha; versões ainda sem parecer não entram.';
    function diasTexto(dev) { return `${dev.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${dev < 2 ? 'dia' : 'dias'}`; }
    function rodapeOrientadores(g) {
        const versoes = g && Number.isSafeInteger(g.versoes) && g.versoes > 0 ? g.versoes : 0;
        const media = versoes && typeof g.dias === 'number' && Number.isFinite(g.dias) && g.dias >= 0 ? g.dias : null;
        return el('div', { class: 'card__foot' },
            el('p', { text: 'Pareceres: versões à espera do parecer.' }),
            el('p', { text: REGRA_DEVOLUCAO }),
            media === null ? null : el('p', { id: 'vg-devolucao-campanha', text: `Média da campanha: ${diasTexto(media)}, em ${plural(versoes, 'versão', 'versões')}.` }));
    }
    function orientadores(d) {
        const o = d.orientadores || {};
        const total = inteiro(o.n);
        const head = el('div', { class: 'card__head' }, el('h2', { class: 'h-sec', id: 'vg-orientadores', text: 'Orientadores' }),
            total ? el('a', { href: '/orientadores', text: total === 1 ? 'Ver o orientador' : `Ver os ${total}` }) : null);
        const secao = el('section', { class: 'card', 'aria-labelledby': 'vg-orientadores' }, head);
        const itens = Array.isArray(o.itens) ? o.itens : [];
        if (!itens.length) { secao.append(el('p', { class: 'vg-msg', text: 'Nenhum orientador com vagas nesta campanha.' })); return secao; }
        const corpo = el('tbody');
        for (const x of itens) {
            const vagas = inteiro(x.vagas), ocupadas = inteiro(x.ocupadas), pareceres = inteiro(x.pareceres);
            const pct = vagas ? Math.min(100, Math.round(ocupadas * 100 / vagas)) : 0;
            const barra = el('i');
            propriedade(barra, '--v', `${pct}%`);
            const espera = diasDesde(x.parecer_mais_antigo_em);
            const dev = typeof x.devolucao_dias === 'number' && Number.isFinite(x.devolucao_dias) ? x.devolucao_dias : null;
            corpo.append(el('tr', null,
                el('td', null, pessoa(x.nome, texto(x.area, 60))),
                el('td', { 'data-label': 'Vagas' }, el('div', { class: 'vg-occ' },
                    el('div', { class: `meter${vagas && ocupadas >= vagas ? ' meter--warn' : ''}`, role: 'img', 'aria-label': `${ocupadas} de ${vagas} vagas ocupadas` }, barra),
                    el('span', { class: 'num', text: `${ocupadas} de ${vagas}` }))),
                el('td', { class: 't-right num', 'data-label': 'Pareceres' }, pareceres && espera !== null && espera > 7
                    ? el('span', { class: 'chip chip--warn', title: `O mais antigo espera há ${espera} dias`, text: String(pareceres) }) : String(pareceres)),
                el('td', { class: 't-right num', 'data-label': 'Devolução', text: dev === null ? '—' : diasTexto(dev) })));
        }
        secao.append(el('div', { class: 'vg-tabela' }, el('table', { class: 'table table--stack vg-orient' },
            el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Orientador' }), el('th', { scope: 'col', text: 'Vagas' }),
                el('th', { scope: 'col', class: 't-right', text: 'Pareceres' }), el('th', { scope: 'col', class: 't-right', text: 'Devolução' }))), corpo)),
            rodapeOrientadores(o.devolucao));
        return secao;
    }

    function vazio(opcoes) {
        return el('section', { class: 'card empty' },
            el('div', { class: 'empty__mark', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')),
            el('h1', { class: 'h-sec', id: 'vg-titulo', text: 'Nenhuma campanha em andamento' }),
            el('p', { text: 'A visão geral aparece quando houver uma campanha agendada, aberta ou encerrada com trabalhos. Crie a campanha ou confira as que estão em rascunho.' }),
            el('a', { class: 'btn btn--primary', href: '/campaign-admin', id: 'vg-acao' }, icone('megaphone'), 'Abrir campanhas'));
    }

    function desenhar(raiz, d, opcoes = {}) {
        raiz.removeAttribute?.('aria-busy');
        if (!d || !d.campanha || !UUID.test(d.campanha.id || '') || !d.etapas) { raiz.replaceChildren(vazio(opcoes)); return; }
        const radar = atencao(d);
        radar.atualizar.addEventListener('click', () => opcoes.atualizar?.());
        raiz.replaceChildren(
            abertura(d, opcoes, opcoes.animar === true),
            el('div', { class: 'grid grid--main vg-grade' }, radar.secao, prazos(d)),
            el('div', { class: 'grid grid--2 vg-grade' }, bancas(d), orientadores(d)));
        if (opcoes.animar === true) window.MetisMotion?.contarTudo?.(raiz); // F4-G: só na primeira vez da visita
    }

    function esqueleto(raiz) {
        raiz.setAttribute('aria-busy', 'true');
        const linhas = n => [...Array(n)].map(() => el('div', { class: 'skel' }));
        const barrasEsq = el('div', { class: 'vg-skel-bars', 'aria-hidden': 'true' });
        for (let i = 0; i < 6; i++) barrasEsq.append(el('div', { class: 'skel' }));
        raiz.replaceChildren(el('p', { class: 'sr-only', role: 'status', text: 'Carregando a visão geral…' }),
            el('section', { class: 'card vg-hero', 'aria-hidden': 'true' }, el('div', { class: 'inicio-skel' }, ...linhas(2)), barrasEsq),
            el('div', { class: 'grid grid--main vg-grade', 'aria-hidden': 'true' },
                el('div', { class: 'card card__body inicio-skel' }, ...linhas(4)), el('div', { class: 'card card__body inicio-skel' }, ...linhas(3))));
    }

    window.MetisVisaoGeral = Object.freeze({ desenhar, esqueleto });
})();
