        const API_BASE = window.location.origin;
        let supabase;
        let refreshing = false;
        let stopped = false;

        // ───── Início do aluno (F1-A): Trilha, próxima ação, prazos, atividade e orientador, de GET /api/me/resumo ─────
        // A tela só desenha o que o servidor mandou: nenhum id de aluno ou de projeto sai daqui, e todo link é conferido
        // contra a mesma lista fechada de destinos internos do servidor.
        const DESTINO_SEGURO = /^\/(?:project|campaigns|calendar|my-deadlines|my-published|messages|archive)$|^\/review\?version=[0-9a-f-]{36}$|^\/project\?project=[0-9a-f-]{36}$/i;
        const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
        const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
        const ESTADO_ETAPA = { concluida: ['is-done', 'concluída'], atual: ['is-current', 'etapa atual'], futura: ['', 'a fazer'] };
        const BLOCOS = { projeto: 'seu trabalho', versoes: 'versões e atividade', prazos: 'prazos', banca: 'agenda da banca', resultado: 'resultado da banca', acervo: 'acervo', campanhas: 'inscrições' };
        const ICONE_FEED = { versao: ['file-check-2', 'feed__icon--ok'], parecer: ['notebook-pen', 'feed__icon--advance'], resultado: ['award', 'feed__icon--action'], acervo: ['library', ''] };
        // modo: null (lista de áreas), 'aluno' (F1-A), 'orientador' (F1-H) ou 'coordenacao' (F2-D). Cada modo desenha na sua própria raiz.
        let modo = null, resumoCarregado = false, carregandoResumo = false, resumoEm = 0, numerosContados = false;
        const RAIZ = { aluno: 'aluno-inicio', orientador: 'orientador-inicio', coordenacao: 'coordenacao-inicio' };
        // F2-D: quem gerencia campanhas (item "campaign-administration" do menu) abre a visão geral da coordenação.
        // A campanha escolhida é só um id que o próprio servidor listou; um 403 devolve o Início ao modo do perfil.
        const UUID_CAMPANHA = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        let campanhaEscolhida = null, coordenacaoNegada = false, visaoAnimada = false, ultimoPerfil = null;
        const TIPO = { aluno: 'aluno', orientador: 'professor' };
        function raizAtual() { return modo ? document.getElementById(RAIZ[modo]) : null; }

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
        function destinoSeguro(value) { return typeof value === 'string' && DESTINO_SEGURO.test(value) ? value : null; }
        function textoCurto(value, max = 300) { return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : ''; }
        function partesData(value) {
            const d = new Date(value);
            if (!Number.isFinite(d.getTime())) return null;
            const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', year: 'numeric', day: 'numeric', month: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
                .formatToParts(d).map(x => [x.type, x.value]));
            const semana = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
            return { ano: Number(p.year), dia: Number(p.day), mes: Number(p.month), semana, hora: Number(p.hour), minuto: Number(p.minute) };
        }
        function horaTexto(p) { return `${p.hora}h${p.minuto ? String(p.minuto).padStart(2, '0') : ''}`; }
        function chaveDia(p) { return p.ano * 10000 + p.mes * 100 + p.dia; }
        function quando(value) {
            const p = partesData(value), hoje = partesData(Date.now());
            if (!p || !hoje) return '';
            const ontem = partesData(Date.now() - 86400000);
            if (chaveDia(p) === chaveDia(hoje)) return `hoje, ${horaTexto(p)}`;
            if (ontem && chaveDia(p) === chaveDia(ontem)) return `ontem, ${horaTexto(p)}`;
            return `${p.dia} ${MESES[p.mes - 1]}`;
        }
        function diasAte(value) { const t = Date.parse(value); return Number.isFinite(t) ? Math.ceil((t - Date.now()) / 86400000) : null; }
        function iniciais(nome) {
            const partes = textoCurto(nome, 120).split(/\s+/).filter(Boolean);
            return ((partes[0]?.[0] || '') + (partes.length > 1 ? partes.at(-1)[0] : '')).toUpperCase() || '?';
        }
        function primeiroNome(nome) { return textoCurto(nome, 120).split(/\s+/)[0] || ''; }

        // Trilha: lista ordenada das 6 etapas; a etapa atual é anunciada por texto (e aria-current), não só pela cor.
        // F4-G: `de` é a etapa de onde o projeto veio, só quando mudou nesta sessão; então a Trilha faz a passagem curta.
        function desenharTrilha(etapas, { de = null } = {}) {
            const lista = el('ol', { class: 'trilha', 'aria-label': 'Etapas do seu trabalho', 'data-passa': de ? '' : null });
            for (const etapa of Array.isArray(etapas) ? etapas : []) {
                const [classe, falado] = ESTADO_ETAPA[etapa.estado] || ESTADO_ETAPA.futura;
                const item = el('li', { class: `trilha__step${classe ? ` ${classe}` : ''}`, 'aria-current': etapa.estado === 'atual' ? 'step' : null,
                    'data-saiu': de && etapa.id === de ? '' : null });
                item.append(el('span', { class: 'trilha__bar', 'aria-hidden': 'true' }),
                    el('div', null, el('p', { class: 'trilha__name', text: textoCurto(etapa.nome, 40) }),
                        el('p', { class: 'trilha__meta', text: textoCurto(etapa.detalhe, 80) }),
                        el('span', { class: 'sr-only', text: `, ${falado}` })));
                lista.append(item);
            }
            return lista;
        }
        // Miniatura: seis barras, com o nome da etapa ao lado (o texto é o que o leitor de tela lê).
        function trilhaMini(etapaAtual, nome) {
            const ordem = ['inscricao', 'tema', 'producao', 'banca', 'resultado', 'acervo'];
            const posicao = etapaAtual === null ? 6 : Math.max(0, ordem.indexOf(etapaAtual));
            const mini = el('span', { class: 'trilha--mini', 'aria-hidden': 'true' });
            ordem.forEach((_id, i) => mini.append(el('i', { class: i < posicao ? 'd' : i === posicao ? 'c' : null })));
            return el('span', { class: 'etapa' }, mini, el('span', { text: nome ? `Etapa: ${nome}` : 'Etapa não informada' }));
        }

        function manchete(resumo) {
            const atual = resumo.trilha?.atual;
            if (resumo.situacao === 'sem-projeto') {
                if (resumo.campanha?.estado === 'aberta') return 'Hora de escolher o orientador';
                if (resumo.campanha?.estado === 'agendada') return 'As inscrições ainda não abriram';
                return 'Você ainda não tem um TCA';
            }
            return { tema: 'Seu TCA está no tema', producao: 'Seu TCA está na produção', banca: 'Seu TCA está com a banca',
                resultado: resumo.projeto?.estado === 'ajustes_requeridos' ? 'Faltam os ajustes da banca' : 'Saiu o resultado da banca',
                acervo: 'Seu TCA foi aprovado' }[atual] || (atual === null ? 'Seu TCA está no acervo' : 'Seu TCA');
        }
        function dataCurta(value) { const p = partesData(value); return p ? `${p.dia} ${MESES[p.mes - 1]}` : ''; }
        function subtitulo(resumo) {
            if (resumo.situacao === 'sem-projeto') {
                const c = resumo.campanha, nome = textoCurto(c?.nome, 120) || 'A campanha de inscrições';
                if (c?.estado === 'aberta') return c.encerraEm ? `${nome}: inscrições até ${dataCurta(c.encerraEm)}. Escolha o orientador para começar o trabalho.` : `${nome}: inscrições abertas. Escolha o orientador para começar o trabalho.`;
                if (c?.estado === 'agendada') return c.abreEm ? `${nome}: as inscrições abrem em ${dataCurta(c.abreEm)}. Você escolhe o orientador aqui quando abrirem.` : `${nome} ainda não abriu.`;
                if ((resumo.indisponivel || []).includes('campanhas')) return 'Não foi possível consultar as inscrições agora. Atualize a página em alguns instantes.';
                return 'Quando a coordenação abrir as inscrições, você escolhe o orientador aqui.';
            }
            const tema = textoCurto(resumo.projeto?.tema) || 'Tema ainda não definido';
            const orientador = textoCurto(resumo.projeto?.orientador?.nome, 120);
            return orientador ? `${tema} · orientação de ${orientador}` : tema;
        }
        function botaoPrincipal(acao) {
            const href = destinoSeguro(acao?.destino);
            if (!href || !textoCurto(acao?.rotulo, 80)) return null;
            const icones = { '/project': 'upload', '/campaigns': 'flag', '/calendar': 'calendar-days', '/my-published': 'library' };
            return el('a', { class: 'btn btn--primary btn--lg', href, id: 'inicio-acao' }, icone(icones[href] || 'arrow-right'), textoCurto(acao.rotulo, 80));
        }
        function cartaoAbertura(titulo, texto, acao, trilha) {
            const topo = el('div', { class: 'inicio-hero__top' },
                el('div', null, el('h1', { class: 'h-display', id: 'inicio-titulo', tabindex: '-1', text: titulo }), el('p', { class: 'inicio-hero__work', text: texto })));
            const botao = botaoPrincipal(acao);
            if (botao) topo.append(botao);
            const cartao = el('section', { class: 'card inicio-hero', 'aria-labelledby': 'inicio-titulo' }, topo);
            if (trilha) cartao.append(trilha);
            return cartao;
        }
        function aviso(texto, tipo = 'warn') {
            return el('div', { class: `callout callout--${tipo}`, role: 'status' }, icone('triangle-alert'), el('p', { text: texto }));
        }
        function cartao(id, titulo, extra, ...corpo) {
            const head = el('div', { class: 'card__head' }, el('h2', { class: 'h-sec', id, text: titulo }));
            if (extra) head.append(extra);
            return el('section', { class: 'card', 'aria-labelledby': id }, head, ...corpo);
        }
        function textoVazio(texto) { return el('p', { class: 'inicio-msg', text: texto }); }

        function cartaoPendencias(resumo) {
            const itens = (resumo.pendencias || []).filter(p => destinoSeguro(p?.destino));
            if (!itens.length) return null;
            const entrega = (resumo.prazos || []).find(p => p.tipo === 'entrega_versao');
            let chip = null;
            if (entrega) {
                const dias = diasAte(entrega.venceEm);
                const atrasada = entrega.situacao === 'atrasado' || (dias !== null && dias < 0);
                chip = el('span', { class: `chip ${atrasada ? 'chip--danger' : 'chip--warn'}`,
                    text: atrasada ? 'Entrega atrasada' : dias === 0 ? 'Entrega hoje' : dias === 1 ? 'Entrega amanhã' : `Entrega em ${dias} dias` });
            }
            return cartao('inicio-agora', 'O que fazer agora', chip, ...itens.map(p => el('div', { class: 'todo' },
                el('span', { class: 'todo__box', 'aria-hidden': 'true' }),
                el('div', null, el('strong', { text: textoCurto(p.titulo, 120) }), p.detalhe ? el('small', { text: textoCurto(p.detalhe, 160) }) : null),
                el('a', { class: 'btn btn--sm', href: destinoSeguro(p.destino), text: textoCurto(p.rotulo, 40) || 'Abrir' }))));
        }
        function cartaoAtividade(resumo) {
            const lista = resumo.movimentacoes;
            const link = el('a', { href: '/project', text: 'Abrir meu TCA' });
            if (!Array.isArray(lista)) return cartao('inicio-atividade', 'Atividade do trabalho', link, textoVazio('Não foi possível consultar a atividade agora.'));
            if (!lista.length) return cartao('inicio-atividade', 'Atividade do trabalho', link, textoVazio('Nada por aqui ainda. Os envios e os pareceres aparecem nesta lista.'));
            const feed = el('div', { class: 'card__body feed' });
            for (const item of lista) {
                const [nome, classe] = ICONE_FEED[item.tipo] || ['activity', ''];
                feed.append(el('div', { class: 'feed__item' }, el('span', { class: `feed__icon${classe ? ` ${classe}` : ''}` }, icone(nome, 'i i--sm')),
                    el('p', { text: textoCurto(item.texto, 200) }), el('time', { class: 'feed__time', datetime: item.em, text: quando(item.em) })));
            }
            return cartao('inicio-atividade', 'Atividade do trabalho', link, feed);
        }
        function cartaoPrazos(resumo) {
            const link = el('a', { href: '/my-deadlines', text: 'Ver todos' });
            if (!Array.isArray(resumo.prazos)) return cartao('inicio-prazos', 'Próximos prazos', link, textoVazio('Não foi possível consultar os prazos agora.'));
            if (!resumo.prazos.length) return cartao('inicio-prazos', 'Próximos prazos', link, textoVazio('Nenhum prazo marcado para os próximos dias.'));
            return cartao('inicio-prazos', 'Próximos prazos', link, ...resumo.prazos.map(p => {
                const d = partesData(p.venceEm);
                if (!d) return null;
                const detalhe = p.tipo === 'banca' ? textoCurto(p.detalhe, 160)
                    : p.situacao === 'atrasado' ? `Venceu ${DIAS[d.semana] || ''}, ${horaTexto(d)}` : `${DIAS[d.semana] ? DIAS[d.semana][0].toUpperCase() + DIAS[d.semana].slice(1) : ''}, até ${horaTexto(d)}${p.prorrogado ? ' · prorrogado' : ''}`;
                return el('div', { class: 'prazo' }, el('p', { class: 'prazo__dia' }, String(d.dia), el('small', { text: MESES[d.mes - 1] })),
                    el('div', null, el('strong', { text: textoCurto(p.titulo, 120) }), el('p', { class: 'muted', text: detalhe })));
            }));
        }
        function cartaoOrientador(resumo) {
            const nome = textoCurto(resumo.projeto?.orientador?.nome, 120);
            if (!nome) return cartao('inicio-orientador', 'Orientador', null, textoVazio('O orientador ainda não aparece no seu trabalho. Fale com a coordenação se isso parecer errado.'));
            return cartao('inicio-orientador', 'Orientador', null,
                el('div', { class: 'list__item' }, el('span', { class: 'avatar avatar--b', 'aria-hidden': 'true', text: iniciais(nome) }),
                    el('div', { class: 'list__main' }, el('strong', { text: nome }), el('small', { text: 'Orienta o seu TCA' }))),
                el('div', { class: 'card__foot' }, el('a', { class: 'btn btn--sm', href: '/messages' }, icone('message-square', 'i i--sm'), `Escrever para ${primeiroNome(nome)}`)));
        }

        function desenharResumo(resumo) {
            const raiz = document.getElementById('aluno-inicio');
            if (!raiz) return;
            raiz.removeAttribute?.('aria-busy');
            const partes = [];
            const faltando = [...new Set((resumo.indisponivel || []).map(b => BLOCOS[b]).filter(Boolean))];
            if (resumo.situacao === 'indisponivel') {
                const tentar = el('button', { class: 'btn btn--primary', type: 'button', id: 'inicio-tentar', text: 'Tentar de novo' });
                tentar.addEventListener('click', () => carregarResumo(true));
                const c = cartaoAbertura('Não foi possível consultar o seu trabalho', 'O serviço não respondeu agora. Tente de novo em alguns instantes.', null, null);
                c.append(tentar);
                raiz.replaceChildren(c);
                return;
            }
            if (resumo.situacao === 'sem-acesso') {
                raiz.replaceChildren(cartaoAbertura('Seu trabalho não está disponível agora', 'O acesso ao seu TCA está suspenso. Se isso parecer errado, fale com a coordenação.', null, null));
                return;
            }
            if (resumo.situacao === 'varios-projetos') {
                const lista = (resumo.projetos || []).filter(p => destinoSeguro(p.destino));
                const corpo = lista.length ? lista.map(p => el('a', { class: 'list__item', href: destinoSeguro(p.destino) },
                    el('span', { class: 'list__main' }, el('strong', { text: textoCurto(p.tema) || 'Tema ainda não definido' }),
                        el('small', { text: p.orientador ? `Orientação de ${textoCurto(p.orientador, 120)}` : 'Orientador não informado' })),
                    trilhaMini(p.etapa ?? null, p.etapaNome)))
                    : [textoVazio('Não foi possível listar os seus trabalhos agora. Atualize a página em alguns instantes.')];
                if (resumo.maisProjetos) corpo.push(el('div', { class: 'card__foot' }, el('a', { class: 'btn btn--sm', href: '/project', text: 'Ver todos em Meu TCA' })));
                raiz.replaceChildren(cartaoAbertura('Você tem mais de um trabalho', 'Escolha qual trabalho abrir. Cada um segue a sua própria Trilha.', null, null),
                    el('div', { class: 'inicio-grade' }, cartao('inicio-trabalhos', 'Seus trabalhos', null, ...corpo)));
                return;
            }
            if (faltando.length) partes.push(aviso(`Parte do seu início não carregou (${faltando.join(', ')}). Atualize a página em alguns instantes.`));
            const de = resumo.trilha ? window.MetisMotion?.passagem?.(resumo.projeto?.id, resumo.trilha.atual ?? 'acervo') ?? null : null;
            partes.push(cartaoAbertura(manchete(resumo), subtitulo(resumo), resumo.proximaAcao, resumo.trilha ? desenharTrilha(resumo.trilha.etapas, { de }) : null));
            if (resumo.situacao === 'projeto') {
                partes.push(el('div', { class: 'grid grid--main inicio-grade' },
                    el('div', { class: 'stack stack--lg' }, cartaoPendencias(resumo), cartaoAtividade(resumo)),
                    el('div', { class: 'stack stack--lg' }, cartaoPrazos(resumo), cartaoOrientador(resumo))));
            }
            raiz.replaceChildren(...partes);
        }
        // ───── Início do orientador (F1-H): fila de revisão, prazos e bancas, orientandos com a Trilha em miniatura ─────
        // Mesmo princípio do aluno: só desenha o que o servidor mandou; o único link com id é o da revisão, conferido aqui.
        const DESTINO_ORIENTADOR = /^\/(?:teacher|messages|calendar|my-deadlines|archive|my-boards)$|^\/advisor-review\?project=[0-9a-f-]{36}&version=[0-9a-f-]{36}$/i;
        const BLOCOS_ORIENTADOR = { orientandos: 'orientandos', fila: 'fila de revisão', prazos: 'prazos', banca: 'agenda das bancas', devolucao: 'tempo de devolução' };
        const ETAPA_ORDEM = ['inscricao', 'tema', 'producao', 'banca', 'resultado', 'acervo'];
        const FILA_VISIVEL = 5, ORIENTANDOS_VISIVEIS = 12, ESPERA_LONGA = 5;
        function destinoOrientador(value) { return typeof value === 'string' && DESTINO_ORIENTADOR.test(value) ? value : null; }
        function espera(dias) {
            if (!Number.isSafeInteger(dias) || dias < 0) return '';
            return dias === 0 ? 'hoje' : dias === 1 ? 'ontem' : `há ${dias} dias`;
        }
        function diasDesde(value) { const t = Date.parse(value); return Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / 86400000)) : null; }
        function plural(n, um, varios) { return `${n} ${n === 1 ? um : varios}`; }
        function miniEtapa(etapa, nome) {
            const posicao = etapa === null ? 6 : Math.max(0, ETAPA_ORDEM.indexOf(etapa));
            const mini = el('span', { class: 'trilha--mini', 'aria-hidden': 'true' });
            ETAPA_ORDEM.forEach((_id, i) => mini.append(el('i', { class: i < posicao ? 'd' : i === posicao ? 'c' : null })));
            return el('span', { class: 'etapa' }, mini, el('span', { text: textoCurto(nome, 40) || 'Não informada' }));
        }
        function heroOrientador(titulo, texto, botao) {
            const cabeca = el('header', { class: 'orient-hero' },
                el('div', null, el('h1', { class: 'h-display', id: 'inicio-titulo', tabindex: '-1', text: titulo }), texto ? el('p', { text: texto }) : null));
            if (botao) cabeca.append(botao);
            return cabeca;
        }
        function mancheteOrientador(fila) {
            if (!Array.isArray(fila)) return 'Seus orientandos';
            if (!fila.length) return 'Nenhuma versão espera o seu parecer';
            return fila.length === 1 ? '1 versão espera o seu parecer' : `${fila.length} versões esperam o seu parecer`;
        }
        function subtituloOrientador(fila) {
            if (!Array.isArray(fila)) return 'Não foi possível consultar a fila de revisão agora.';
            if (!fila.length) return 'Você está em dia com os pareceres.';
            const quando = espera(fila[0].diasEspera);
            if (!quando) return '';
            return `${fila.length === 1 ? 'Ela' : 'A mais antiga'} chegou ${quando}`;
        }
        function botaoOrientador(fila) {
            const primeira = Array.isArray(fila) ? fila.map(i => destinoOrientador(i?.destino)).find(Boolean) : null;
            if (primeira) return el('a', { class: 'btn btn--primary btn--lg', href: primeira, id: 'inicio-acao' }, icone('notebook-pen'), fila.length > 1 ? 'Revisar a mais antiga' : 'Revisar a versão');
            return el('a', { class: 'btn btn--primary btn--lg', href: '/teacher', id: 'inicio-acao' }, icone('users'), 'Abrir meus orientandos');
        }
        function cartaoFila(resumo) {
            const link = el('a', { href: '/teacher', text: 'Abrir Meus orientandos' });
            if (!Array.isArray(resumo.fila)) return cartao('orient-fila', 'Fila de revisão', link, textoVazio('Não foi possível consultar a fila agora. Atualize a página em alguns instantes.'));
            const itens = resumo.fila.filter(i => destinoOrientador(i?.destino));
            if (!itens.length) return cartao('orient-fila', 'Fila de revisão', link, textoVazio('Nenhuma versão esperando parecer. Quando um orientando enviar uma versão, ela aparece aqui.'));
            const corpo = itens.slice(0, FILA_VISIVEL).map(i => {
                const aluno = textoCurto(i.aluno, 120) || 'Aluno sem nome';
                const quando = espera(i.diasEspera);
                const selo = i.diasEspera >= ESPERA_LONGA ? el('span', { class: 'chip chip--warn', text: quando }) : el('span', { class: 'muted num', text: quando });
                const meta = [`Versão ${i.versao}`, Number.isSafeInteger(i.paginas) ? plural(i.paginas, 'página', 'páginas') : null, i.rascunho ? 'rascunho iniciado' : null].filter(Boolean).join(' · ');
                return el('div', { class: 'fila' }, el('span', { class: 'avatar', 'aria-hidden': 'true', text: iniciais(aluno) }),
                    el('div', { class: 'fila__main' },
                        el('p', { class: 'fila__top' }, el('strong', { text: aluno }), selo),
                        el('p', { class: 'fila__w', text: textoCurto(i.tema) || 'Tema ainda não definido' }),
                        el('div', { class: 'fila__foot' }, el('small', { class: 'muted num', text: meta }),
                            el('a', { class: 'btn btn--sm', href: destinoOrientador(i.destino), 'aria-label': `${i.rascunho ? 'Continuar' : 'Revisar'} a versão ${i.versao} de ${aluno}`, text: i.rascunho ? 'Continuar' : 'Revisar' }))));
            });
            const notas = [];
            if (itens.length > FILA_VISIVEL) notas.push(`Mais ${itens.length - FILA_VISIVEL} na fila, em Meus orientandos.`);
            if (resumo.filaIncompleta) notas.push('A fila considera os 12 primeiros trabalhos em produção; confira os demais em Meus orientandos.');
            if (notas.length) corpo.push(el('div', { class: 'card__foot' }, el('p', { class: 'muted', text: notas.join(' ') })));
            return cartao('orient-fila', 'Fila de revisão', link, ...corpo);
        }
        function detalhePrazo(p, d) {
            const hora = horaTexto(d);
            if (p.tipo === 'banca') return [hora, textoCurto(p.detalhe, 160)].filter(Boolean).join(' · ');
            const partes = [`${DIAS[d.semana] ? DIAS[d.semana][0].toUpperCase() + DIAS[d.semana].slice(1) : ''}, até ${hora}`];
            if (Number.isSafeInteger(p.atrasados) && p.atrasados > 0) partes.push(`${plural(p.atrasados, 'orientando', 'orientandos')} com atraso`);
            if (Number.isSafeInteger(p.pendentes) && p.pendentes > 0) partes.push(`${p.pendentes === 1 ? 'falta 1 orientando' : `faltam ${p.pendentes} orientandos`}`);
            if (p.prorrogado) partes.push('com prorrogação');
            return partes.join(' · ');
        }
        function cartaoPrazosOrientador(resumo) {
            const link = el('a', { href: '/calendar', text: 'Abrir a agenda' });
            const titulo = 'Próximos prazos e bancas';
            if (!Array.isArray(resumo.prazos)) return cartao('orient-prazos', titulo, link, textoVazio('Não foi possível consultar os prazos agora.'));
            const itens = resumo.prazos.map(p => {
                const d = partesData(p?.venceEm);
                if (!d) return null;
                return el('div', { class: 'prazo' }, el('p', { class: 'prazo__dia' }, String(d.dia), el('small', { text: MESES[d.mes - 1] })),
                    el('div', null, el('strong', { text: textoCurto(p.titulo, 120) || 'Prazo' }), el('p', { class: 'muted', text: detalhePrazo(p, d) })));
            }).filter(Boolean);
            if (!itens.length) return cartao('orient-prazos', titulo, link, textoVazio('Nenhum prazo nem banca marcados para os próximos dias.'));
            return cartao('orient-prazos', titulo, link, ...itens);
        }
        // F4-H: o próprio tempo de devolução, para acompanhar (sem ranking, sem cor). O servidor só manda o número desta conta.
        const REGRA_DEVOLUCAO = 'Conta os dias corridos entre o envio de cada versão e a publicação do seu parecer; versões ainda sem parecer não entram na média.';
        function diasDevolucao(dias) {
            return `${dias.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${dias < 2 ? 'dia' : 'dias'}`;
        }
        function cartaoDevolucao(resumo) {
            const d = resumo.devolucao;
            if (!d || typeof d !== 'object') return null;
            const versoes = Number.isSafeInteger(d.versoes) && d.versoes > 0 ? d.versoes : 0;
            const dias = versoes && typeof d.dias === 'number' && Number.isFinite(d.dias) && d.dias >= 0 ? d.dias : null;
            const campanha = textoCurto(d.campanha, 120);
            const corpo = el('div', { class: 'card__body stack stack--sm' });
            if (dias === null) corpo.append(el('p', { class: 'inicio-msg', text: campanha ? `Você ainda não publicou parecer em ${campanha}.` : 'Você ainda não publicou parecer nesta campanha.' }));
            else corpo.append(el('p', { class: 'stat', id: 'orient-devolucao-valor' }, el('span', { class: 'stat__value num', 'data-conta': '', text: diasDevolucao(dias) }),
                el('span', { class: 'stat__label', text: `${campanha ? `média em ${campanha}` : 'média nesta campanha'} · ${plural(versoes, 'versão com parecer publicado', 'versões com parecer publicado')}` })));
            corpo.append(el('p', { class: 'muted', text: REGRA_DEVOLUCAO }));
            return cartao('orient-devolucao', 'Seu tempo de devolução', null, corpo);
        }
        function tabelaOrientandos(resumo) {
            const lista = Array.isArray(resumo.orientandos) ? resumo.orientandos : [];
            const total = Number.isSafeInteger(resumo.totalOrientandos) ? resumo.totalOrientandos : lista.length;
            const titulo = el('h2', { class: 'h-sec', id: 'orient-lista' }, 'Orientandos ', el('span', { class: 'muted num', text: `· ${total}${resumo.maisOrientandos ? '+' : ''}` }));
            const head = el('div', { class: 'card__head' }, titulo, el('a', { href: '/teacher', text: 'Ver todos' }));
            const corpo = el('tbody');
            for (const o of lista.slice(0, ORIENTANDOS_VISIVEIS)) {
                const aluno = textoCurto(o.aluno, 120) || 'Aluno sem nome';
                const dias = o.ultimaEntrega ? diasDesde(o.ultimaEntrega) : null;
                corpo.append(el('tr', null,
                    el('td', { class: 'c-aluno' }, el('div', { class: 'table__person' }, el('span', { class: 'avatar', 'aria-hidden': 'true', text: iniciais(aluno) }),
                        el('div', { class: 'person__txt' }, el('strong', { text: aluno }), o.aguardaParecer ? el('small', { text: 'Versão esperando parecer' }) : null))),
                    el('td', { class: 'c-trab', text: textoCurto(o.tema) || 'Tema ainda não definido' }),
                    el('td', { class: 'c-etapa' }, miniEtapa(o.etapa ?? null, o.etapaNome)),
                    el('td', { class: 'c-ent num' }, dias === null ? el('span', { class: 'muted', text: '—' }) : espera(dias)),
                    el('td', { class: 't-min t-right c-abrir' }, el('a', { class: 'btn btn--sm', href: '/teacher', 'aria-label': `Abrir o trabalho de ${aluno} em Meus orientandos`, text: 'Abrir' }))));
            }
            const tabela = el('table', { class: 'table table--bloco orient-tabela' }, el('caption', { class: 'sr-only', text: 'Seus orientandos, com a etapa de cada trabalho' }),
                el('thead', null, el('tr', null, ...['Aluno', 'Trabalho', 'Etapa', 'Última entrega'].map(t => el('th', { scope: 'col', text: t })),
                    el('th', { scope: 'col', class: 't-min' }, el('span', { class: 'sr-only', text: 'Ação' })))), corpo);
            const secao = el('section', { class: 'table-wrap', 'aria-labelledby': 'orient-lista' }, head, tabela);
            if (lista.length > ORIENTANDOS_VISIVEIS || resumo.maisOrientandos) secao.append(el('div', { class: 'card__foot' }, el('p', { class: 'muted', text: 'Os demais orientandos estão em Meus orientandos.' })));
            return secao;
        }
        function desenharOrientador(resumo) {
            const raiz = document.getElementById('orientador-inicio');
            if (!raiz) return;
            raiz.removeAttribute?.('aria-busy');
            if (resumo.situacao === 'indisponivel') {
                const tentar = el('button', { class: 'btn btn--primary', type: 'button', id: 'inicio-tentar', text: 'Tentar de novo' });
                tentar.addEventListener('click', () => carregarResumo(true));
                raiz.replaceChildren(heroOrientador('Não foi possível consultar os seus orientandos', 'O serviço não respondeu agora. Tente de novo em alguns instantes.', tentar));
                return;
            }
            if (resumo.situacao === 'sem-acesso') {
                raiz.replaceChildren(heroOrientador('O painel de orientação não está disponível', 'Esta conta não tem acesso aos orientandos agora. Se isso parecer errado, fale com a coordenação.', null));
                return;
            }
            if (resumo.situacao === 'sem-orientandos') {
                raiz.replaceChildren(heroOrientador('Você ainda não tem orientandos', 'Quando os alunos escolherem você, as versões chegam aqui para o seu parecer.', null),
                    el('section', { class: 'card', 'aria-labelledby': 'orient-vazio' }, el('div', { class: 'empty' },
                        el('div', { class: 'empty__mark', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')),
                        el('h3', { id: 'orient-vazio', text: 'Nenhum orientando por enquanto' }),
                        el('p', { text: 'Eles aparecem aqui assim que a coordenação abrir as inscrições e os alunos escolherem você como orientador. Enquanto isso, veja como foram os trabalhos dos anos anteriores.' }),
                        el('a', { class: 'btn btn--primary', href: '/archive' }, icone('library'), 'Explorar o acervo'))));
                return;
            }
            const partes = [];
            const faltando = [...new Set((resumo.indisponivel || []).map(b => BLOCOS_ORIENTADOR[b]).filter(Boolean))];
            if (faltando.length) partes.push(aviso(`Parte do seu início não carregou (${faltando.join(', ')}). Atualize a página em alguns instantes.`));
            partes.push(heroOrientador(mancheteOrientador(resumo.fila), subtituloOrientador(resumo.fila), botaoOrientador(resumo.fila)),
                el('div', { class: 'orient-grade' }, cartaoFila(resumo), cartaoPrazosOrientador(resumo)));
            const devolucao = cartaoDevolucao(resumo);
            if (devolucao) partes.push(devolucao);
            partes.push(tabelaOrientandos(resumo));
            raiz.replaceChildren(...partes);
            if (!numerosContados) { numerosContados = true; window.MetisMotion?.contarTudo?.(raiz); }
        }
        function esqueletoOrientador(raiz) {
            const linhas = n => [...Array(n)].map(() => el('div', { class: 'skel' }));
            raiz.replaceChildren(el('p', { class: 'sr-only', role: 'status', text: 'Carregando o seu início…' }),
                el('div', { class: 'orient-hero inicio-skel', 'aria-hidden': 'true' }, ...linhas(2)),
                el('div', { class: 'orient-grade', 'aria-hidden': 'true' },
                    el('div', { class: 'card card__body inicio-skel' }, ...linhas(4)), el('div', { class: 'card card__body inicio-skel' }, ...linhas(3))));
        }

        function esqueletoResumo() {
            const raiz = raizAtual();
            if (!raiz) return;
            raiz.setAttribute('aria-busy', 'true');
            if (modo === 'orientador') { esqueletoOrientador(raiz); return; }
            if (modo === 'coordenacao') { window.MetisVisaoGeral.esqueleto(raiz); return; }
            const barras = el('div', { class: 'trilha', 'aria-hidden': 'true' });
            for (let i = 0; i < 6; i++) barras.append(el('div', { class: 'trilha__step' }, el('span', { class: 'trilha__bar' }), el('div', { class: 'skel' })));
            raiz.replaceChildren(el('section', { class: 'card inicio-hero' },
                el('p', { class: 'sr-only', role: 'status', text: 'Carregando o seu início…' }),
                el('div', { class: 'inicio-hero__top inicio-skel', 'aria-hidden': 'true' }, el('div', { class: 'skel' }), el('div', { class: 'skel' })), barras));
        }
        function erroTotal(mensagem) {
            const raiz = raizAtual();
            if (!raiz) return;
            raiz.removeAttribute?.('aria-busy');
            const tentar = el('button', { class: 'btn btn--primary', type: 'button', id: 'inicio-tentar', text: 'Tentar de novo' });
            tentar.addEventListener('click', () => carregarResumo(true));
            const vazio = el('section', { class: 'card empty', role: 'alert' },
                el('div', { class: 'empty__mark', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')),
                el('h3', { text: 'Não foi possível carregar o seu início' }), el('p', { text: mensagem }), tentar);
            raiz.replaceChildren(vazio);
        }

        async function carregarResumo(forcar = false) {
            if (carregandoResumo || stopped || (!forcar && resumoCarregado)) return;
            carregandoResumo = true;
            let depois = null; // o que fazer só depois de liberar a carga (outra consulta ou trocar de modo)
            if (!resumoCarregado || forcar) esqueletoResumo();
            try {
                const { data: { session } } = await supabase.auth.getSession();
                if (!session?.access_token) { stopped = true; window.location.href = '/'; return; }
                const coordenacao = modo === 'coordenacao';
                const endereco = coordenacao
                    ? `${API_BASE}/api/coordenacao/visao-geral${campanhaEscolhida && UUID_CAMPANHA.test(campanhaEscolhida) ? `?campanha=${campanhaEscolhida}` : ''}`
                    : `${API_BASE}/api/me/resumo`;
                const response = await fetch(endereco, { cache: 'no-store', headers: { Authorization: `Bearer ${session.access_token}` } });
                const payload = await response.json().catch(() => ({}));
                const { data: { session: current } } = await supabase.auth.getSession();
                if (stopped || current?.access_token !== session.access_token || current?.user?.id !== session.user?.id) { raizAtual()?.replaceChildren(); return; }
                if (response.status === 403 && payload.code === 'PASSWORD_CHANGE_REQUIRED') { stopped = true; window.location.href = '/password'; return; }
                if (response.status === 403 && payload.code === 'MFA_REQUIRED') { stopped = true; window.location.href = '/mfa'; return; }
                if (coordenacao && (response.status === 403 || response.status === 404)) {
                    // Sem campanha para gerir (ou a escolhida deixou de ser): volta ao Início do perfil, sem insistir.
                    if (campanhaEscolhida) { campanhaEscolhida = null; depois = () => carregarResumo(true); return; }
                    coordenacaoNegada = true; raizAtual()?.replaceChildren();
                    depois = () => (ultimoPerfil ? showProfile(ultimoPerfil.profile, ultimoPerfil.items) : usarModo(null));
                    return;
                }
                if (!response.ok || !payload.data) {
                    erroTotal(response.status === 429 ? 'Muitas consultas em pouco tempo. Aguarde um minuto e tente de novo.' : 'O serviço não respondeu agora. Tente de novo em alguns instantes.');
                    return;
                }
                if (coordenacao) {
                    resumoCarregado = true; resumoEm = Date.now();
                    if (payload.data.campanha && UUID_CAMPANHA.test(payload.data.campanha.id || '')) campanhaEscolhida = payload.data.campanha.id;
                    window.MetisVisaoGeral.desenhar(raizAtual(), payload.data, { animar: !visaoAnimada,
                        trocarCampanha: id => { campanhaEscolhida = id; void carregarResumo(true); }, atualizar: () => carregarResumo(true) });
                    visaoAnimada = true;
                    return;
                }
                if (!modo || payload.data.tipo !== TIPO[modo] || !payload.data.resumo) { usarModo(null); return; }
                resumoCarregado = true; resumoEm = Date.now();
                if (modo === 'orientador') desenharOrientador(payload.data.resumo);
                else desenharResumo(payload.data.resumo);
            } catch {
                erroTotal('Sem conexão com o servidor. Confira a internet e tente de novo.');
            } finally { carregandoResumo = false; if (depois) void depois(); }
        }
        function usarModo(novo) {
            if (modo !== novo) { resumoCarregado = false; raizAtual()?.replaceChildren(); }
            modo = novo;
            const grid = document.getElementById('access-grid'), cabecalho = document.getElementById('inicio-cabecalho');
            if (grid) grid.hidden = Boolean(novo);
            if (cabecalho) cabecalho.hidden = Boolean(novo);
            for (const [chave, id] of Object.entries(RAIZ)) { const r = document.getElementById(id); if (r) r.hidden = chave !== novo; }
            if (novo) void carregarResumo();
        }
        function atualizarResumoSeAntigo() { if (modo && resumoCarregado && Date.now() - resumoEm > 60000) void carregarResumo(true); }

        function renderItems(items) {
            const grid = document.getElementById('access-grid');
            grid.replaceChildren();
            const safeItems = (Array.isArray(items) ? items : []).filter((item) => item && (item.enabled === false || (typeof item.href === 'string' && /^\/(?!\/)[a-z0-9_./#-]+$/i.test(item.href))));
            grid.removeAttribute?.('aria-busy');
            if (!safeItems.length) {
                const empty = document.createElement('section');
                empty.className = 'card empty';
                const mark = document.createElement('div');
                mark.className = 'empty__mark';
                mark.setAttribute('aria-hidden', 'true');
                mark.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
                const heading = document.createElement('h3');
                heading.textContent = 'Nenhuma área liberada ainda';
                const text = document.createElement('p');
                text.textContent = 'Ainda não há áreas liberadas para esta função. Entre em contato com a coordenação se isso parecer incorreto.';
                empty.append(mark, heading, text);
                grid.appendChild(empty);
                return;
            }
            safeItems.forEach((item) => {
                const disabled = item.enabled === false;
                const card = document.createElement(disabled ? 'article' : 'a');
                card.className = `card card__body access-card${disabled ? ' access-card-disabled' : ''}`;
                if (disabled) card.setAttribute('aria-disabled', 'true');
                else card.href = item.href;
                const content = document.createElement('div');
                const title = document.createElement('h2');
                title.className = 'h-sec';
                title.textContent = item.label;
                const description = document.createElement('p');
                description.className = 'ink-2';
                description.textContent = item.description;
                const open = document.createElement('span');
                // Bloqueado: estado com ponto + palavra (.chip); liberado: o cartão inteiro é o link.
                open.className = disabled ? 'chip chip--warn' : 'access-card__open';
                open.textContent = disabled ? (item.state === 'locked' ? 'Aguardando inscrição' : 'Indisponível') : 'Abrir →';
                content.append(title, description);
                card.append(content, open);
                grid.appendChild(card);
            });
        }

        function showProfile(profile, items) {
            document.getElementById('welcome').textContent = `Olá, ${(profile.nome || 'usuário').split(' ')[0]}`;
            renderItems(items);
            // Aluno (F1-A) e orientador (F1-H): o Início vira o painel do perfil; os demais perfis seguem com a lista de áreas.
            // Coordenação (F2-D): quem gerencia campanhas vê a visão geral, mesmo sendo também orientador (os orientandos
            // seguem em Meus orientandos). Se o servidor negar, o Início volta ao modo do perfil.
            ultimoPerfil = { profile, items };
            const coordena = !coordenacaoNegada && Boolean(window.MetisVisaoGeral)
                && (Array.isArray(items) ? items : []).some(item => item && item.id === 'campaign-administration' && item.enabled !== false);
            const novo = coordena ? 'coordenacao' : profile.funcao === 'aluno' ? 'aluno' : profile.funcao === 'professor' ? 'orientador' : null;
            if (novo !== modo) usarModo(novo);
            document.getElementById('error').textContent = '';
        }

        async function start() {
            // Dentro da <metis-shell>: o cliente, a sessão, o menu da conta e o Sair são da moldura (window.metis).
            // A página não busca /api/config nem cria outro cliente Supabase.
            if (!window.metis) throw new Error('Não foi possível carregar a página. Atualize para tentar de novo.');
            let ready = null;
            try { ready = await window.metis.pronto; } catch { ready = null; } // menu indisponível: a página consulta por conta própria
            supabase = window.metis.cliente;
            if (!supabase) throw new Error('Não foi possível carregar a configuração. Atualize a página.');
            supabase.auth.onAuthStateChange((event) => {
                if (event === 'SIGNED_OUT' || event === 'USER_DELETED') {
                    stopped = true;
                    document.getElementById('access-grid').replaceChildren();
                    document.getElementById('aluno-inicio')?.replaceChildren();
                    document.getElementById('orientador-inicio')?.replaceChildren();
                    document.getElementById('coordenacao-inicio')?.replaceChildren();
                    window.location.href = '/';
                }
            });
            // A moldura já consultou /api/navigation: a primeira lista sai dessa resposta; as atualizações seguem abaixo.
            if (ready && ready.perfil) showProfile(ready.perfil, ready.itens);
            else await refreshNavigation();
            if (stopped) return;
            await window.SgtcaNotifications.start(supabase);
            window.setInterval(() => { if (document.visibilityState === 'visible') refreshNavigation(); }, 30000);
            document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { refreshNavigation(); atualizarResumoSeAntigo(); } });
            window.addEventListener('pageshow', (event) => { if (event.persisted) { refreshNavigation(); if (modo) void carregarResumo(true); } });
        }

        async function refreshNavigation() {
            if (refreshing || stopped) return;
            refreshing = true;
            try {
            const { data: { session } } = await supabase.auth.getSession();
            if (!session?.access_token) { stopped = true; document.getElementById('access-grid').replaceChildren(); window.location.href = '/'; return; }
            const response = await fetch(`${API_BASE}/api/navigation`, { headers:{Authorization:`Bearer ${session.access_token}`} });
            const payload = await response.json().catch(() => ({}));
            const { data: { session: current } } = await supabase.auth.getSession();
            if (stopped || current?.access_token !== session.access_token || current?.user?.id !== session.user?.id) {
                document.getElementById('access-grid').replaceChildren();
                return;
            }
            if (response.ok && payload.data?.trocaSenhaPendente === true) { stopped = true; window.location.href = '/password'; return; }
            if (response.ok && payload.data?.mfaPendente === true) { stopped = true; window.location.href = '/mfa'; return; }
            if (!response.ok || !payload.data?.perfil) throw new Error(payload.error || 'Não foi possível consultar suas permissões.');
            showProfile(payload.data.perfil, payload.data.itens);
            } catch (error) {
                document.getElementById('access-grid').replaceChildren();
                document.getElementById('access-grid').removeAttribute?.('aria-busy');
                document.getElementById('error').textContent = 'Não foi possível atualizar os acessos. Tente atualizar a página.';
            } finally { refreshing = false; }
        }

        start().catch((error) => { document.getElementById('error').textContent = error.message; });

