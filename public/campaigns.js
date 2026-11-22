'use strict';
// METIS — Inscrição (F1-C): espera com contagem pela hora do SERVIDOR, grade de orientadores com vagas ao vivo,
// "sua lista" (até 3, só no navegador), confirmação em diálogo e comprovante.
// Quem decide e trava a vaga é o servidor (inscrever_em_campanha, transação do banco). A tela só mostra e pede.
// Vagas ao vivo: GET /api/campaigns/:id/vagas a cada 10–20 s (variação aleatória), pausa com a aba oculta, recua em
// 429/503/rede; nunca conexão permanente. Cada aluno: ~4 consultas leves por minuto com a inscrição aberta.
(function (root) {
    const REQUEST_MS = 15000;
    const LISTA_MAX = 3;
    const FUSO = 'America/Sao_Paulo';
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

    // ------------------------------------------------------------------ partes puras (testadas à parte)
    const dois = n => String(n).padStart(2, '0');
    const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
    const normalizar = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const primeiroNome = nome => String(nome || '').trim().split(/\s+/)[0] || 'o orientador';
    function data(valor) { const d = new Date(valor); return Number.isNaN(d.getTime()) ? null : d; }

    // Data e hora no fuso da escola (não no do computador do aluno).
    function partesBrasilia(valor) {
        const d = data(valor); if (!d) return null;
        const f = new Intl.DateTimeFormat('en-US', { timeZone: FUSO, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short', hourCycle: 'h23' });
        const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
        const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
        return { ano: +p.year, mes: +p.month, dia: +p.day, hora: +p.hour % 24, minuto: +p.minute, segundo: +p.second, semana: dia };
    }
    // "segunda, 1 fev 2027, às 8h" / "às 8h05"
    function diaHora(valor) {
        const p = partesBrasilia(valor); if (!p) return 'data não informada';
        return `${DIAS[p.semana]}, ${p.dia} ${MESES[p.mes - 1]} ${p.ano}, às ${p.hora}h${p.minuto ? dois(p.minuto) : ''}`;
    }
    // Comprovante: com segundos, sem ambiguidade.
    function dataHoraCompleta(valor) {
        const p = partesBrasilia(valor); if (!p) return 'não informada';
        return `${dois(p.dia)}/${dois(p.mes)}/${p.ano} às ${dois(p.hora)}:${dois(p.minuto)}:${dois(p.segundo)} (horário de Brasília)`;
    }
    function diaCurto(valor) { const p = partesBrasilia(valor); return p ? `${p.dia} ${MESES[p.mes - 1]}` : ''; }
    // Número do comprovante: o começo do identificador da inscrição, legível e conferível pela coordenação.
    function numeroComprovante(id) { const h = String(id || '').replace(/-/g, '').toUpperCase(); return h.length >= 8 ? `${h.slice(0, 4)}-${h.slice(4, 8)}` : '—'; }

    // Relógio: diferença entre a hora do servidor e a do aparelho (o relógio do aluno pode estar errado).
    // agora_servidor + metade da ida e volta ≈ hora do servidor quando a resposta chegou.
    // F2-H: fica a amostra de MENOR ida e volta (no pico da abertura as respostas demoram e a meia ida e volta erra
    // mais). Troca mesmo assim se a guardada tem mais de 10 min (o aparelho deriva) ou se a nova discorda dela além da
    // margem das duas (o relógio do aparelho foi acertado no meio da espera). O mesmo algoritmo está em campaign-live.js.
    function criarRelogio(agoraLocal = () => Date.now(), { validadeMs = 600000, folgaMs = 1000 } = {}) {
        let diferenca = null, melhorIda = Infinity, melhorEm = 0;
        return {
            sincronizar(agoraServidor, enviadoEm, recebidoEm) {
                const s = data(agoraServidor); if (!s) return false;
                const temIda = Number.isFinite(enviadoEm) && Number.isFinite(recebidoEm) && recebidoEm >= enviadoEm;
                const ida = temIda ? recebidoEm - enviadoEm : Infinity;
                const chegada = Number.isFinite(recebidoEm) ? recebidoEm : agoraLocal();
                const nova = s.getTime() + (temIda ? ida / 2 : 0) - chegada;
                const velha = chegada - melhorEm > validadeMs || chegada < melhorEm;
                const discorda = diferenca !== null && temIda && Number.isFinite(melhorIda) && Math.abs(nova - diferenca) > (ida + melhorIda) / 2 + folgaMs;
                if (diferenca !== null && !velha && !discorda && ida > melhorIda) return false;
                diferenca = nova; melhorIda = ida; melhorEm = chegada;
                return true;
            },
            agora() { return diferenca === null ? null : agoraLocal() + diferenca; },
            get diferenca() { return diferenca; }, get ida() { return melhorIda; },
        };
    }
    function partesContagem(ms) {
        const total = Math.max(0, Math.ceil(ms / 1000));
        return { total, dias: Math.floor(total / 86400), horas: Math.floor(total / 3600) % 24, minutos: Math.floor(total / 60) % 60, segundos: total % 60 };
    }
    // Estado pela hora do servidor: agendada vira aberta na abertura e aberta vira encerrada no fim, sem esperar a consulta.
    function estadoNaHora(c, agora) {
        if (!c || agora === null) return c?.estado || null;
        const abre = data(c.abre_em)?.getTime(), fecha = data(c.encerra_em)?.getTime();
        if (c.estado === 'agendada' && abre !== undefined && agora >= abre) return fecha !== undefined && agora >= fecha ? 'encerrada' : 'aberta';
        if (c.estado === 'aberta' && fecha !== undefined && agora >= fecha) return 'encerrada';
        return c.estado;
    }

    // Consulta periódica: um pedido por vez; 10–20 s com variação; parada com a aba oculta; recuo em 429/503/rede.
    function criarConsulta({ executar, agendar = setTimeout, cancelar = clearTimeout, aleatorio = Math.random, visivel = () => true, agoraLocal = () => Date.now(), base = 15000, variacao = 5000, recuoInicial = 30000, recuoMax = 300000 }) {
        let timer = null, rodando = false, parado = true, recuo = 0, proximaEm = 0;
        const intervalo = () => Math.round(base + (aleatorio() * 2 - 1) * variacao);
        function agendarEm(ms) { if (timer !== null) cancelar(timer); proximaEm = agoraLocal() + ms; timer = agendar(rodar, ms); }
        function atraso(r) {
            const status = r && r.status;
            if (r && (r.erro || status === 429 || status >= 500)) {
                recuo = Math.min(recuo ? recuo * 2 : recuoInicial, recuoMax);
                const pedido = Number.isFinite(r.retryAfter) && r.retryAfter > 0 ? Math.min(r.retryAfter * 1000, recuoMax) : 0;
                return Math.round(Math.max(recuo, pedido) + aleatorio() * 5000);
            }
            recuo = 0;
            return intervalo();
        }
        async function rodar() {
            timer = null;
            if (parado || rodando) return;
            if (!visivel()) return; // pausa: nada fica agendado até a aba voltar
            rodando = true; let r;
            try { r = await executar(); } catch { r = { erro: true }; }
            rodando = false;
            if (!parado) agendarEm(atraso(r));
        }
        return {
            iniciar(primeiro) { parado = false; agendarEm(Number.isFinite(primeiro) ? primeiro : intervalo()); },
            parar() { parado = true; if (timer !== null) cancelar(timer); timer = null; },
            // Aba voltou: consulta logo (0,5–3 s, para não sincronizar todo mundo), respeitando o recuo em curso.
            visibilidade() {
                if (parado) return;
                if (!visivel()) { if (timer !== null) cancelar(timer); timer = null; return; }
                if (rodando) return;
                const falta = Math.max(0, proximaEm - agoraLocal());
                agendarEm(recuo ? Math.max(falta, 500) : Math.min(falta || Infinity, 500 + Math.round(aleatorio() * 2500)));
            },
            get ativo() { return !parado; }, get recuo() { return recuo; }, get agendado() { return timer !== null; }, intervalo,
        };
    }

    // "Sua lista": até 3 ofertas, guardadas só no navegador. Sem armazenamento (bloqueado ou cheio), vale só nesta página.
    function criarLista({ armazenamento, chave, max = LISTA_MAX }) {
        let ids = [], persistente = true;
        try {
            const bruto = armazenamento ? armazenamento.getItem(chave) : null;
            const lido = bruto ? JSON.parse(bruto) : [];
            if (Array.isArray(lido)) ids = [...new Set(lido.filter(x => typeof x === 'string' && UUID.test(x)))].slice(0, max);
            if (!armazenamento) persistente = false;
        } catch { ids = []; persistente = false; }
        function gravar() {
            try { if (!armazenamento) throw new Error('sem armazenamento'); armazenamento.setItem(chave, JSON.stringify(ids)); persistente = true; }
            catch { persistente = false; }
        }
        return {
            get ids() { return ids.slice(); }, get persistente() { return persistente; },
            tem: id => ids.includes(id),
            alternar(id) {
                if (ids.includes(id)) { ids = ids.filter(x => x !== id); gravar(); return { ok: true, guardado: false }; }
                if (ids.length >= max) return { ok: false, motivo: 'cheia' };
                if (!UUID.test(id)) return { ok: false, motivo: 'invalido' };
                ids = [...ids, id]; gravar(); return { ok: true, guardado: true };
            },
            podar(validos) { const antes = ids.length; ids = ids.filter(x => validos.has(x)); if (ids.length !== antes) gravar(); },
        };
    }

    // Sugestão quando a vaga acaba: primeiro alguém da lista com vaga; senão, quem tem mais vagas.
    function sugerir(ofertas, perdidoId, lista = []) {
        const livres = (ofertas || []).filter(o => o.id !== perdidoId && o.vagas_restantes > 0);
        return lista.map(id => livres.find(o => o.id === id)).find(Boolean)
            || livres.slice().sort((a, b) => b.vagas_restantes - a.vagas_restantes || String(a.nome_professor).localeCompare(String(b.nome_professor), 'pt-BR'))[0] || null;
    }

    const util = Object.freeze({ criarRelogio, partesContagem, estadoNaHora, criarConsulta, criarLista, sugerir, diaHora, dataHoraCompleta, numeroComprovante, normalizar, partesBrasilia });

    // ------------------------------------------------------------------ página
    function start(client, opcoes = {}) {
        const doc = root.document;
        const $ = id => doc.getElementById(id);
        const agoraLocal = opcoes.agoraLocal || (() => Date.now());
        const aleatorio = opcoes.aleatorio || Math.random;
        const agendar = opcoes.agendar || root.setTimeout.bind(root);
        const cancelar = opcoes.cancelar || root.clearTimeout.bind(root);
        const armazenamento = (() => { try { return opcoes.armazenamento !== undefined ? opcoes.armazenamento : root.localStorage; } catch { return null; } })();
        const relogio = criarRelogio(agoraLocal);

        const browser = $('campaign-browser'), error = $('campaign-error'), status = $('campaign-status');
        const views = { carregando: $('inscricao-carregando'), aguardando: $('inscricao-aguardando'), escolha: $('inscricao-escolha'), feita: $('inscricao-feita'), encerrada: $('inscricao-encerrada') };
        const dlgConfirmar = $('inscricao-confirmar'), dlgEsgotou = $('inscricao-esgotou');
        const btnConfirmar = $('confirmar');

        let owner = null, blocked = false, busy = false, view = 'carregando';
        let campanhas = [], campanhaId = null, detalhe = null, vagasEm = null;
        let lista = null, pendingAttempt = null, escolhido = null, sugestaoId = null, focoOrigem = null, esperaAte = 0;
        const filtros = { q: '', area: '', so: false };
        const cartoes = new Map();
        let tique = null, aberturaFeita = false;
        let estadoNaCarga = null; // F1-C

        // ---------------- pedidos (identidade e troca de sessão como antes: nada de outra conta aparece)
        function clearPrivateState(message) {
            blocked = true; consulta.parar(); consultaEspera.parar();
            if (tique !== null) cancelar(tique); tique = null;
            campanhas = []; detalhe = null; pendingAttempt = null; escolhido = null; cartoes.clear();
            for (const id of ['grade', 'grade-espera', 'minis']) $(id).replaceChildren();
            fecharDialogos(false);
            mostrar(null);
            status.textContent = ''; error.textContent = message; error.focus?.();
        }
        async function request(path, options = {}) {
            const sessionResult = await client.auth.getSession();
            const session = sessionResult.data?.session;
            if (sessionResult.error || !session?.access_token || !session.user?.id || (owner && owner !== session.user.id)) {
                clearPrivateState('Sua sessão mudou ou expirou. Entre novamente para ver a inscrição.');
                throw Object.assign(new Error(error.textContent), { handled: true });
            }
            owner = session.user.id;
            const controller = new AbortController();
            const timeout = agendar(() => controller.abort(), REQUEST_MS);
            const enviadoEm = agoraLocal();
            try {
                const response = await fetch(path, {
                    method: options.method || 'GET',
                    headers: { Authorization: `Bearer ${session.access_token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
                    body: options.body ? JSON.stringify(options.body) : undefined,
                    signal: controller.signal, cache: 'no-store',
                });
                const recebidoEm = agoraLocal();
                const payload = await response.json().catch(() => ({}));
                if (response.status === 401) {
                    await client.auth.signOut?.()?.catch?.(() => {});
                    clearPrivateState('Sua sessão expirou. Entre novamente.');
                    throw Object.assign(new Error(error.textContent), { handled: true });
                }
                if (response.status === 403) {
                    clearPrivateState('Sua conta não tem acesso a estas inscrições. Procure a coordenação.');
                    throw Object.assign(new Error(error.textContent), { handled: true });
                }
                const current = await client.auth.getSession();
                if (blocked || current.error || current.data?.session?.user?.id !== owner) {
                    clearPrivateState('Sua sessão mudou. Entre novamente para ver a inscrição.');
                    throw Object.assign(new Error(error.textContent), { handled: true });
                }
                if (!response.ok) {
                    const retryAfter = Number.parseInt(response.headers?.get?.('Retry-After') ?? '', 10);
                    // F1-C2: 5xx não mostra o texto do servidor (pode trazer detalhe interno).
                    throw Object.assign(new Error(response.status >= 500 ? 'As inscrições estão temporariamente indisponíveis.' : (payload.error || 'Não foi possível concluir agora.')), { code: payload.code, status: response.status, retryAfter: Number.isFinite(retryAfter) ? retryAfter : null, ambiguous: options.method === 'POST' && response.status >= 500 });
                }
                return { data: payload.data, enviadoEm, recebidoEm };
            } catch (failure) {
                if (failure.handled || blocked) throw Object.assign(failure, { handled: true });
                const current = await client.auth.getSession();
                if (blocked) throw Object.assign(failure, { handled: true });
                if (current.error || current.data?.session?.user?.id !== owner) {
                    clearPrivateState('Sua sessão mudou. Entre novamente para ver a inscrição.');
                    throw Object.assign(new Error(error.textContent), { handled: true });
                }
                if (failure.name === 'AbortError') throw Object.assign(new Error('O servidor demorou para responder.'), { rede: true, ambiguous: options.method === 'POST' });
                if (failure.name === 'TypeError') throw Object.assign(new Error('Sem resposta do servidor. Confira sua conexão.'), { rede: true, ambiguous: options.method === 'POST' });
                throw failure;
            } finally { cancelar(timeout); }
        }

        // ---------------- estado derivado
        const agora = () => relogio.agora();
        const estado = () => estadoNaHora(detalhe, agora());
        const inscricaoConfirmada = () => detalhe?.inscricao && detalhe.inscricao.estado === 'confirmada' ? detalhe.inscricao : null;
        // Pode escolher: aluno elegível, sem inscrição, e a janela aberta pela hora do servidor. A palavra final é do servidor.
        function podeEscolher() {
            if (!detalhe || blocked || detalhe.elegivel !== true || detalhe.inscricao) return false;
            // F1-C: carregada antes da abertura, `acoes.inscrever` veio falso; a consulta leve atualiza `detalhe.estado`, mas
            // vale o estado da última consulta completa (o servidor decide de novo na confirmação).
            if (detalhe.acoes?.inscrever !== true && estadoNaCarga !== 'agendada') return false;
            return estado() === 'aberta';
        }
        function oferta(id) { return detalhe?.ofertas?.find(o => o.id === id) || null; }
        function visaoAtual() {
            if (!detalhe) return 'encerrada';
            if (inscricaoConfirmada()) return 'feita';
            const e = estado();
            if (e === 'agendada' && detalhe.elegivel === true && !detalhe.inscricao) return 'aguardando';
            if (e === 'aberta' && podeEscolher()) return 'escolha';
            return 'encerrada';
        }

        // ---------------- elementos
        function el(tag, attrs = {}, ...filhos) {
            const e = doc.createElement(tag);
            for (const [k, v] of Object.entries(attrs)) {
                if (v === null || v === undefined || v === false) continue;
                if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : String(v));
            }
            for (const f of filhos) if (f !== null && f !== undefined) e.append(f);
            return e;
        }
        function icone(nome, classe = 'i i--sm') {
            const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('class', classe); svg.setAttribute('aria-hidden', 'true');
            const use = doc.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', `/assets/metis-icons.svg#${nome}`);
            svg.append(use); return svg;
        }
        function estrela() {
            const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('class', 'i star'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
            const p = doc.createElementNS('http://www.w3.org/2000/svg', 'polygon');
            p.setAttribute('points', '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2');
            svg.append(p); return svg;
        }
        function retrato(o, tamanho) {
            const R = root.MetisRetrato;
            if (R) return R.criar({ id: o.id_professor, nome: o.nome_professor, versao: o.foto_versao || null, tamanho, doc });
            const e = el('div', { class: `retrato${tamanho ? ` retrato--${tamanho}` : ''}` });
            e.append(el('span', { 'aria-hidden': 'true', text: String(o.nome_professor || '?').split(/\s+/).map(p => p[0]).slice(0, 2).join('').toUpperCase() }));
            return e;
        }
        const nomeDe = o => o?.nome_professor || 'Orientador';

        // ---------------- cartões (montados uma vez por conjunto de ofertas; vagas atualizadas no lugar)
        function montarCartoes() {
            cartoes.clear();
            const espera = $('grade-espera'), grade = $('grade');
            espera.replaceChildren(); grade.replaceChildren();
            for (const o of detalhe?.ofertas || []) {
                const c = { id: o.id };
                // espera: conhecer e guardar
                c.espera = el('article', { class: 'ori', 'data-id': o.id });
                c.esperaVagas = el('span', { class: 'num' });
                c.esperaGuardar = el('button', { class: 'btn btn--block', type: 'button', 'aria-pressed': 'false' }, estrela(), el('span', {}));
                c.esperaGuardar.addEventListener('click', () => alternarLista(o.id, 'espera'));
                c.espera.append(retrato(o, null), identidade(o), el('div', { class: 'ori__rodape' }, el('p', { class: 'ori__vagas row' }, icone('users'), c.esperaVagas), c.esperaGuardar));
                espera.append(c.espera);
                // aberta: vagas ao vivo e escolher
                c.card = el('article', { class: 'ori ori--link', 'data-id': o.id });
                c.chip = el('span', { class: 'chip ori__chip' }); c.chip.hidden = true;
                c.star = el('button', { class: 'ori__star', type: 'button', 'aria-pressed': 'false' }, estrela());
                c.star.addEventListener('click', () => alternarLista(o.id, 'escolha'));
                c.meterI = el('i'); c.meter = el('div', { class: 'meter meter--ok', role: 'meter', 'aria-label': 'Vagas livres', 'aria-valuemin': '0' }, c.meterI);
                c.vagasTxt = el('p', { class: 'ori__vagas num' });
                c.go = el('button', { class: 'btn btn--block ori__go', type: 'button', 'aria-label': `Escolher ${nomeDe(o)}`, text: 'Escolher' });
                c.go.addEventListener('click', () => abrirConfirmar(o.id, c.go));
                c.card.append(retrato(o, null), c.chip, c.star, identidade(o), el('div', { class: 'ori__rodape' }, el('div', { class: 'stack stack--sm' }, c.meter, c.vagasTxt), c.go));
                grade.append(c.card);
                cartoes.set(o.id, c);
            }
            pintarVagas();
        }
        function identidade(o) {
            return el('div', { class: 'ori__id' }, el('h3', { class: 'ori__nome', text: nomeDe(o) }),
                el('p', { class: 'ori__disc', text: o.area_interesse || '' }), el('p', { class: 'ori__interesse', text: o.linha_interesse || '' }));
        }
        function pintarVagas() {
            for (const o of detalhe?.ofertas || []) {
                const c = cartoes.get(o.id); if (!c) continue;
                const livres = Math.max(0, Number(o.vagas_restantes) || 0), total = Math.max(0, Number(o.capacidade) || 0);
                const ultimas = livres > 0 && livres <= 2, guardado = lista?.tem(o.id) === true;
                c.esperaVagas.textContent = plural(total, 'vaga', 'vagas');
                c.card.classList.toggle('is-esgotado', livres === 0);
                c.card.classList.toggle('ori--link', livres > 0);
                c.meter.className = `meter ${ultimas ? 'meter--warn' : 'meter--ok'}`;
                c.meter.setAttribute('aria-valuemax', String(total)); c.meter.setAttribute('aria-valuenow', String(livres));
                c.meterI.style.setProperty('--v', `${total ? Math.round(livres / total * 1000) / 10 : 0}%`);
                c.vagasTxt.replaceChildren(el('strong', { text: String(livres) }), ` de ${total} ${total === 1 ? 'vaga livre' : 'vagas livres'}`);
                c.chip.hidden = livres > 2;
                c.chip.className = `chip ori__chip${ultimas ? ' chip--warn' : ''}`;
                c.chip.textContent = livres === 0 ? 'Sem vagas' : livres === 1 ? 'Última vaga' : 'Últimas 2 vagas';
                c.go.hidden = livres === 0;
                c.go.disabled = busy || livres === 0 || !podeEscolher();
                c.star.hidden = livres === 0 && !guardado;
            }
            ordenar(); pintarLista(); filtrar();
        }
        // Esgotados vão para o fim; a ordem entre os demais é a do servidor (nome).
        function ordenar() {
            const grade = $('grade'), ordem = (detalhe?.ofertas || []).map(o => cartoes.get(o.id)).filter(Boolean);
            const com = ordem.filter(c => !c.card.classList.contains('is-esgotado')), sem = ordem.filter(c => c.card.classList.contains('is-esgotado'));
            grade.replaceChildren(...[...com, ...sem].map(c => c.card));
        }

        // ---------------- sua lista
        function abrirLista() {
            const chave = `metis.inscricao.lista.v1.${campanhaId}.${owner}`;
            lista = criarLista({ armazenamento, chave });
            lista.podar(new Set((detalhe?.ofertas || []).map(o => o.id)));
        }
        function alternarLista(id, onde) {
            if (!lista || blocked) return;
            const r = lista.alternar(id), aviso = $(onde === 'espera' ? 'aviso-lista-espera' : 'aviso-lista');
            $('aviso-lista').textContent = ''; $('aviso-lista-espera').textContent = '';
            if (!r.ok) { aviso.textContent = 'Sua lista já tem 3 orientadores. Tire um para guardar outro.'; return; }
            if (!lista.persistente) aviso.textContent = 'Seu navegador não deixou guardar a lista. Ela vale só enquanto esta página estiver aberta.';
            pintarVagas();
        }
        function pintarLista() {
            if (!lista) return;
            const ids = lista.ids, n = `${ids.length} de ${LISTA_MAX} guardados`;
            $('n-lista').textContent = n; $('contador-lista-espera').textContent = n;
            for (const o of detalhe?.ofertas || []) {
                const c = cartoes.get(o.id); if (!c) continue;
                const on = lista.tem(o.id);
                c.esperaGuardar.setAttribute('aria-pressed', String(on));
                c.esperaGuardar.setAttribute('aria-label', `${on ? 'Tirar' : 'Guardar'} ${nomeDe(o)} ${on ? 'da' : 'na'} minha lista`);
                c.esperaGuardar.children[1].textContent = on ? 'Guardado na lista' : 'Guardar na minha lista';
                c.star.setAttribute('aria-pressed', String(on));
                c.star.setAttribute('aria-label', `${on ? 'Tirar' : 'Guardar'} ${nomeDe(o)} ${on ? 'da' : 'na'} minha lista`);
            }
            const minis = $('minis');
            minis.replaceChildren(...ids.map(oferta).filter(Boolean).map(o => {
                const livres = Math.max(0, o.vagas_restantes || 0);
                const li = el('li', { class: `mini${livres ? ' ori--link' : ' is-esgotado'}`, 'data-id': o.id });
                const tirar = el('button', { class: 'iconbtn mini__star', type: 'button', 'aria-pressed': 'true', 'aria-label': `Tirar ${nomeDe(o)} da minha lista` }, estrela());
                tirar.addEventListener('click', () => alternarLista(o.id, 'escolha'));
                li.append(retrato(o, 'sm'), el('div', { class: 'mini__txt' }, el('strong', { text: nomeDe(o) }), el('span', { class: 'num', text: `${livres} de ${o.capacidade} ${o.capacidade === 1 ? 'vaga livre' : 'vagas livres'}` })), tirar);
                if (livres) {
                    const go = el('button', { class: 'btn btn--sm mini__go', type: 'button', 'aria-label': `Escolher ${nomeDe(o)}`, text: 'Escolher' });
                    go.disabled = busy || !podeEscolher();
                    go.addEventListener('click', () => abrirConfirmar(o.id, go));
                    li.append(go);
                } else li.append(el('span', { class: 'chip', text: 'Sem vagas' }));
                return li;
            }));
            $('minis-vazio').hidden = ids.length > 0;
        }

        // ---------------- filtros
        function montarAreas() {
            const areas = [...new Set((detalhe?.ofertas || []).map(o => o.area_interesse).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
            const seg = $('areas'); seg.replaceChildren();
            if (!areas.includes(filtros.area)) filtros.area = '';
            seg.hidden = areas.length < 2;
            for (const a of ['', ...areas]) {
                const b = el('button', { type: 'button', 'aria-pressed': String(filtros.area === a), text: a || 'Todas' });
                b.addEventListener('click', () => { filtros.area = a; for (const x of seg.children) x.setAttribute('aria-pressed', String(x === b)); filtrar(); });
                seg.append(b);
            }
        }
        function filtrar() {
            let n = 0;
            const q = normalizar(filtros.q);
            for (const o of detalhe?.ofertas || []) {
                const c = cartoes.get(o.id); if (!c) continue;
                const ok = (!q || normalizar(`${o.nome_professor} ${o.linha_interesse || ''}`).includes(q))
                    && (!filtros.area || o.area_interesse === filtros.area) && (!filtros.so || o.vagas_restantes > 0);
                c.card.hidden = !ok; if (ok) n++;
            }
            $('n-todos').textContent = plural(n, 'orientador', 'orientadores');
            $('sem-resultado').hidden = n > 0 || !(detalhe?.ofertas || []).length;
        }

        // ---------------- telas
        function mostrar(nome) {
            view = nome;
            for (const [k, v] of Object.entries(views)) v.hidden = k !== nome;
            browser.setAttribute('aria-busy', String(nome === 'carregando'));
        }
        function render(opcoes = {}) {
            if (blocked) return;
            const antes = view, proxima = visaoAtual();
            if (escolhido && !oferta(escolhido)) fecharDialogos(false); // F1-C2: orientador retirado sai da confirmação
            if (proxima !== 'escolha' && proxima !== 'aguardando') fecharDialogos(false);
            if (proxima === 'aguardando') pintarEspera();
            if (proxima === 'escolha') pintarEscolha();
            if (proxima === 'feita') pintarFeita();
            if (proxima === 'encerrada') pintarEncerrada();
            mostrar(proxima);
            if (antes !== proxima && opcoes.focar !== false) {
                const alvo = { feita: 't-feito', encerrada: 'encerrada-titulo', escolha: 'titulo-escolha', aguardando: 't-espera' }[proxima];
                if (proxima === 'feita' || proxima === 'encerrada') $(alvo)?.focus?.();
            }
            planejarConsulta();
            ligarTique();
        }
        function pintarEspera() {
            $('data-abertura').textContent = `${diaHora(detalhe.abre_em)} · a página abre sozinha, não precisa recarregar`;
            atualizarContagem();
        }
        function atualizarContagem() {
            const abre = data(detalhe?.abre_em)?.getTime(), n = agora();
            if (abre === undefined || n === null) return;
            const p = partesContagem(abre - n);
            $('rel-g-dias').hidden = !p.dias; $('rel-sep-dias').hidden = !p.dias;
            $('rel-d').textContent = String(p.dias); $('rel-d-rot').textContent = p.dias === 1 ? 'dia' : 'dias';
            $('rel-h').textContent = dois(p.horas); $('rel-m').textContent = dois(p.minutos); $('rel-s').textContent = dois(p.segundos);
        }
        function pintarEscolha() {
            const fim = detalhe.encerra_em ? `inscrições até ${diaHora(detalhe.encerra_em)}` : 'inscrições abertas';
            $('sub-escolha').textContent = `${detalhe.nome || 'Campanha'} · ${fim}`;
            pintarChipVagas(); pintarVagas();
        }
        function pintarChipVagas() {
            const chip = $('chip-vagas');
            if (vagasEm === null) { chip.className = 'chip chip--ok'; chip.textContent = 'Vagas atualizadas agora'; return; }
            const s = Math.max(0, Math.round((agoraLocal() - vagasEm) / 1000));
            const velho = s >= 60;
            chip.className = `chip ${velho ? 'chip--warn' : 'chip--ok'}`;
            chip.textContent = s < 10 ? 'Vagas atualizadas agora' : s < 60 ? `Vagas atualizadas há ${s} s` : `Vagas de ${Math.floor(s / 60)} min atrás`;
        }
        function pintarFeita() {
            const ins = inscricaoConfirmada(), o = oferta(ins.id_oferta), nome = nomeDe(o), primeiro = primeiroNome(o?.nome_professor);
            const linha = $('feito-linha');
            linha.replaceChildren('Orientação com ', el('strong', { text: nome }), ` · confirmada em ${diaHora(ins.confirmada_em)}`);
            $('trilha-feita').textContent = `Feita em ${diaCurto(ins.confirmada_em)}`;
            $('trilha-tema').textContent = `A combinar com ${primeiro}`;
            $('feito-prox-texto').textContent = `Escreva para ${primeiro} contando o que você gostaria de pesquisar. Vocês definem o tema juntos.`;
            const projeto = typeof ins.id_projeto === 'string' && UUID.test(ins.id_projeto) ? ins.id_projeto : null;
            $('feito-acoes').hidden = !projeto; $('feito-sem-projeto').hidden = Boolean(projeto);
            if (projeto) {
                $('link-meu-tca').href = `/project?project=${encodeURIComponent(projeto)}`;
                $('link-escrever').href = `/messages?project=${encodeURIComponent(projeto)}`;
                $('link-escrever-rotulo').textContent = `Escrever para ${primeiro}`;
            }
            $('comp-numero').textContent = numeroComprovante(ins.id);
            $('comp-campanha').textContent = detalhe.nome || 'Campanha';
            $('comp-orientador').textContent = nome;
            $('comp-quando').textContent = dataHoraCompleta(ins.confirmada_em);
            $('t-feito').textContent = 'Inscrição confirmada';
        }
        function pintarEncerrada() {
            let titulo = 'Inscrições encerradas', texto = 'O período de inscrição terminou e não há inscrição sua nesta campanha. Procure a coordenação.';
            const ins = detalhe?.inscricao;
            if (!detalhe) { titulo = 'Nenhuma inscrição para você agora'; texto = 'Quando a coordenação abrir as inscrições da sua turma, elas aparecem aqui.'; }
            else if (ins && ins.estado === 'cancelada') { titulo = 'Sua inscrição foi cancelada'; texto = `A coordenação cancelou a inscrição${ins.cancelada_em ? ` em ${diaHora(ins.cancelada_em)}` : ''}. Para se inscrever de novo, fale com a coordenação.`; }
            else if (detalhe.elegivel !== true) { titulo = 'Esta inscrição não é da sua turma'; texto = 'Sua turma não participa desta campanha. Se isso parecer errado, fale com a coordenação.'; }
            else if (['rascunho', 'cancelada'].includes(estado())) { titulo = 'Inscrição indisponível'; texto = 'Esta campanha não está recebendo inscrições. Fale com a coordenação.'; }
            $('encerrada-titulo').textContent = titulo; $('encerrada-texto').textContent = texto;
        }

        // ---------------- tique de 1 s: contagem, abertura no horário do servidor, idade das vagas
        function ligarTique() {
            if (tique !== null || blocked) return;
            const passo = () => {
                tique = null;
                if (blocked || !detalhe) return;
                if (view === 'aguardando') {
                    atualizarContagem(); planejarConsulta();
                    if (estado() === 'aberta') abrirAgora();
                    else if (estado() === 'encerrada') render();
                } else if (view === 'escolha') {
                    pintarChipVagas();
                    if (estado() !== 'aberta') render();
                }
                if (esperaAte) {
                    const falta = Math.ceil((esperaAte - agoraLocal()) / 1000);
                    if (falta <= 0) liberarConfirmar(); else rotuloConfirmar(`Tentar de novo em ${falta} s`);
                }
                if (['aguardando', 'escolha'].includes(view) || (esperaAte && !dlgConfirmar.hidden)) tique = agendar(passo, 1000 - (agoraLocal() % 1000) || 1000);
            };
            tique = agendar(passo, 1000 - (agoraLocal() % 1000) || 1000);
        }
        // Abriu pela hora do servidor: a grade já está carregada; libera "Escolher" na hora e confere as vagas em 2–12 s.
        // F2-H: a turma inteira chega a este ponto no mesmo segundo. Nada mudou nas vagas antes da abertura, então a
        // primeira consulta é espalhada em 10 s (era 5 s): metade dos pedidos por segundo no pico. A confirmação não
        // depende dela (o servidor decide no POST e "esgotou" já tem diálogo próprio).
        function abrirAgora() {
            if (aberturaFeita) return;
            aberturaFeita = true;
            status.textContent = 'As inscrições abriram. Escolha o seu orientador.';
            render({ focar: false });
            consulta.parar(); consulta.iniciar(2000 + Math.round(aleatorio() * 10000));
        }

        // ---------------- consulta periódica
        const consulta = criarConsulta({ agendar, cancelar, aleatorio, agoraLocal, visivel: () => doc.visibilityState !== 'hidden',
            executar: () => atualizarVagas() });
        const consultaEspera = criarConsulta({ agendar, cancelar, aleatorio, agoraLocal, visivel: () => doc.visibilityState !== 'hidden',
            base: 60000, variacao: 15000, executar: () => atualizarVagas() });
        function planejarConsulta() {
            if (blocked || !campanhaId) { consulta.parar(); consultaEspera.parar(); return; }
            if (view === 'escolha') { consultaEspera.parar(); if (!consulta.ativo) consulta.iniciar(); return; }
            consulta.parar();
            if (view === 'aguardando') {
                // Antes da abertura as vagas não mudam: só confere o horário (a coordenação pode adiar) a cada ~1 min,
                // e para nos 90 s finais (a contagem já usa a hora do servidor; na abertura a página libera sozinha).
                const falta = (data(detalhe.abre_em)?.getTime() ?? 0) - (agora() ?? 0);
                if (falta > 90000) { if (!consultaEspera.ativo) consultaEspera.iniciar(); }
                else consultaEspera.parar();
                return;
            }
            consultaEspera.parar();
        }
        async function atualizarVagas() {
            if (blocked || !campanhaId || busy) return { status: 200 };
            try {
                const r = await request(`/api/campaigns/${encodeURIComponent(campanhaId)}/vagas`);
                const v = r.data;
                if (!v || v.id !== campanhaId || !Array.isArray(v.ofertas)) return { erro: true };
                relogio.sincronizar(v.agora_servidor, r.enviadoEm, r.recebidoEm);
                const conhecidas = new Set((detalhe?.ofertas || []).map(o => o.id));
                const mudouConjunto = v.ofertas.length !== conhecidas.size || v.ofertas.some(o => !conhecidas.has(o.id));
                const mudouInscricao = (v.inscricao_estado || null) !== (detalhe?.inscricao?.estado || null);
                const mudouJanela = v.abre_em !== detalhe?.abre_em || v.encerra_em !== detalhe?.encerra_em || (v.estado !== detalhe?.estado && !(detalhe?.estado === 'agendada' && v.estado === 'aberta'));
                if (mudouConjunto || mudouInscricao || mudouJanela) { await carregarDetalhe({ fundo: true }); return { status: 200 }; }
                for (const n of v.ofertas) { const o = oferta(n.id); if (o) { o.vagas_restantes = n.vagas_restantes; o.capacidade = n.capacidade; } }
                detalhe.estado = v.estado; vagasEm = agoraLocal();
                if (view === 'escolha') { pintarChipVagas(); pintarVagas(); }
                else render({ focar: false });
                return { status: 200 };
            } catch (failure) {
                if (failure.handled) return { status: 200 };
                return { status: failure.status || 0, erro: !failure.status, retryAfter: failure.retryAfter };
            }
        }

        // ---------------- carga
        async function carregarLista() {
            const r = await request('/api/campaigns');
            const d = r.data;
            if (!d || !Array.isArray(d.campanhas)) throw new Error('A resposta das campanhas está incompleta. Atualize a página.');
            relogio.sincronizar(d.agora_servidor, r.enviadoEm, r.recebidoEm);
            campanhas = d.campanhas.filter(c => c?.acoes?.consultar === true && typeof c.id === 'string');
            // Sem tela de escolha: a etapa vem da conta. Prioridade: aberta, agendada, depois a mais recente.
            const peso = c => ({ aberta: 0, agendada: 1, encerrada: 2 })[c.estado] ?? 3;
            const ordenadas = campanhas.slice().sort((a, b) => peso(a) - peso(b));
            if (!campanhaId || !campanhas.some(c => c.id === campanhaId)) campanhaId = ordenadas[0]?.id || null;
            const seletor = $('campanha-seletor');
            $('campanha-escolha-linha').hidden = campanhas.length < 2;
            seletor.replaceChildren(...campanhas.map(c => { const op = el('option', { value: c.id, text: c.nome || c.codigo || 'Campanha' }); op.selected = c.id === campanhaId; return op; }));
        }
        async function carregarDetalhe(opcoes = {}) {
            if (!campanhaId) { detalhe = null; render(); return; }
            const r = await request(`/api/campaigns/${encodeURIComponent(campanhaId)}`);
            const d = r.data;
            if (!d || d.id !== campanhaId || !Array.isArray(d.ofertas) || typeof d.acoes !== 'object') throw new Error('Os dados da inscrição estão incompletos. Atualize a página.');
            relogio.sincronizar(d.agora_servidor, r.enviadoEm, r.recebidoEm);
            const mesmoConjunto = detalhe && detalhe.id === d.id && d.ofertas.length === detalhe.ofertas.length && d.ofertas.every((o, i) => o.id === detalhe.ofertas[i].id && o.foto_versao === detalhe.ofertas[i].foto_versao);
            if (pendingAttempt && d.inscricao?.id_oferta === pendingAttempt.offerId && d.inscricao.estado === 'confirmada') pendingAttempt = null;
            detalhe = d; estadoNaCarga = d.estado; vagasEm = agoraLocal(); aberturaFeita = estado() === 'aberta';
            if (!lista || !opcoes.fundo) abrirLista(); else lista.podar(new Set(d.ofertas.map(o => o.id)));
            if (!mesmoConjunto) { montarCartoes(); montarAreas(); }
            render({ focar: !opcoes.fundo });
        }
        async function iniciar() {
            error.textContent = ''; mostrar('carregando');
            try {
                await carregarLista();
                await carregarDetalhe();
            } catch (failure) {
                if (failure.handled) return;
                mostrar(detalhe ? visaoAtual() : 'encerrada');
                if (!detalhe) { $('encerrada-titulo').textContent = 'Não foi possível abrir a inscrição'; $('encerrada-texto').textContent = 'Confira sua conexão e use Atualizar.'; }
                error.textContent = mensagemErro(failure); error.focus?.();
            }
        }
        function mensagemErro(f) {
            if (f.status === 429) return `Muitos pedidos em pouco tempo. Tente de novo${f.retryAfter ? ` em ${f.retryAfter} s` : ' em instantes'}.`;
            if (f.status === 404) return 'Esta campanha não foi encontrada. Atualize a página.';
            if (f.status >= 500) return 'O servidor está ocupado. Tente de novo em instantes.';
            return f.message || 'Não foi possível concluir agora. Tente de novo.';
        }

        // ---------------- diálogos (foco preso, Esc fecha, foco volta para quem abriu)
        function abrirDialogo(scrim, origem) {
            focoOrigem = origem || focoOrigem || doc.activeElement;
            scrim.hidden = false;
            (scrim.firstElementChild || scrim.children?.[0])?.focus?.();
        }
        function fecharDialogos(devolverFoco = true) {
            dlgConfirmar.hidden = true; dlgEsgotou.hidden = true; escolhido = null; // F1-C2: confirmação fechada não envia depois
            if (devolverFoco && focoOrigem?.focus && focoOrigem.isConnected !== false) focoOrigem.focus();
            focoOrigem = null;
        }
        function prenderFoco(scrim) {
            scrim.addEventListener('keydown', ev => {
                if (ev.key === 'Escape') { if (!busy) { ev.preventDefault?.(); fecharDialogos(); } return; }
                if (ev.key !== 'Tab') return;
                const foco = [...(scrim.querySelectorAll?.('button, a[href]') || [])].filter(b => !b.hidden && !b.disabled);
                if (!foco.length) return;
                const a = foco[0], z = foco[foco.length - 1];
                if (ev.shiftKey && (doc.activeElement === a || doc.activeElement === scrim.firstElementChild)) { ev.preventDefault(); z.focus(); }
                else if (!ev.shiftKey && doc.activeElement === z) { ev.preventDefault(); a.focus(); }
            });
        }
        function abrirConfirmar(ofertaId, origem) {
            if (busy || blocked || !podeEscolher()) return;
            const o = oferta(ofertaId); if (!o || !(o.vagas_restantes > 0)) return;
            // Tentativa sem resposta clara para outra oferta: não abre outra reserva até conferir (Atualizar).
            // F1-C2: se o orientador dela saiu ou ela é de outra campanha, nada abre (a chave fica guardada até ela voltar).
            if (pendingAttempt && (pendingAttempt.campaignId !== campanhaId || pendingAttempt.offerId !== ofertaId)) {
                status.textContent = ''; error.textContent = 'Uma confirmação anterior ficou sem resposta. Use "Tentar de novo" nela ou atualize a página antes de escolher outro orientador.';
                const anterior = pendingAttempt.campaignId === campanhaId ? oferta(pendingAttempt.offerId) : null;
                if (anterior) abrirConfirmarDe(anterior, origem);
                return;
            }
            abrirConfirmarDe(o, origem);
        }
        function abrirConfirmarDe(o, origem) {
            escolhido = o.id;
            $('confirmar-retrato').replaceChildren(retrato(o, 'md'));
            $('confirmar-nome').textContent = nomeDe(o);
            $('confirmar-area').textContent = [o.area_interesse, o.linha_interesse].filter(Boolean).join(' · ');
            $('confirmar-texto').replaceChildren('Você vai se inscrever com ', el('strong', { text: nomeDe(o) }), '. Só é possível escolher um orientador; depois de confirmar, a troca depende da coordenação.');
            $('confirmar-erro').textContent = '';
            rotuloConfirmar(pendingAttempt?.offerId === o.id ? 'Tentar de novo' : `Confirmar inscrição com ${primeiroNome(o.nome_professor)}`);
            dlgEsgotou.hidden = true;
            abrirDialogo(dlgConfirmar, origem);
        }
        function rotuloConfirmar(texto) { $('confirmar-rotulo').textContent = texto; }
        function liberarConfirmar() { esperaAte = 0; btnConfirmar.disabled = false; rotuloConfirmar('Tentar de novo'); }
        function abrirEsgotou(perdidoId) {
            const perdido = oferta(perdidoId);
            if (perdido) perdido.vagas_restantes = 0;
            pintarVagas();
            const s = sugerir(detalhe?.ofertas, perdidoId, lista?.ids || []);
            sugestaoId = s?.id || null;
            $('esgotou-titulo').textContent = `A última vaga de ${primeiroNome(perdido?.nome_professor)} acabou de ser preenchida.`;
            $('esgotou-sugestao').hidden = !s;
            const btn = $('escolher-sugestao');
            btn.hidden = !s;
            if (s) {
                $('esgotou-retrato').replaceChildren(retrato(s, 'md'));
                $('esgotou-nome').textContent = `${nomeDe(s)}${lista?.tem(s.id) ? ', da sua lista,' : ''} ainda tem ${plural(s.vagas_restantes, 'vaga', 'vagas')}`;
                $('esgotou-area').textContent = s.area_interesse || '';
                btn.textContent = `Escolher ${primeiroNome(s.nome_professor)}`;
            }
            dlgConfirmar.hidden = true;
            abrirDialogo(dlgEsgotou);
        }

        // ---------------- confirmar: um pedido por vez; a mesma chave de tentativa enquanto a resposta for incerta
        async function confirmar() {
            if (busy || blocked || !escolhido || esperaAte) return; // duplo clique: um pedido só
            const o = oferta(escolhido); if (!o) return;
            if (!podeEscolher()) { render(); return; } // F1-C2: prazo/elegibilidade pela hora do servidor, antes do próximo tique
            if (pendingAttempt && (pendingAttempt.offerId !== o.id || pendingAttempt.campaignId !== campanhaId)) return; // F1-C2: não descarta tentativa ambígua
            busy = true; btnConfirmar.disabled = true; btnConfirmar.classList.add('loading'); rotuloConfirmar('Confirmando…');
            $('confirmar-voltar').disabled = true; $('confirmar-erro').textContent = ''; error.textContent = '';
            if (!pendingAttempt) pendingAttempt = { campaignId: campanhaId, offerId: o.id, clientRequestId: root.crypto.randomUUID() };
            const attempt = pendingAttempt;
            status.textContent = 'Confirmando inscrição…';
            let fim = null;
            try {
                const r = await request(`/api/campaigns/${encodeURIComponent(attempt.campaignId)}/enroll`, { method: 'POST', body: { offerId: attempt.offerId, clientRequestId: attempt.clientRequestId } });
                const res = r.data;
                if (!res?.id_inscricao || res.id_oferta !== attempt.offerId || typeof res.id_projeto !== 'string' || !UUID.test(res.id_projeto)) {
                    throw Object.assign(new Error('O servidor respondeu sem confirmar o seu trabalho.'), { ambiguous: true });
                }
                pendingAttempt = null;
                relogio.sincronizar(res.agora_servidor, r.enviadoEm, r.recebidoEm);
                detalhe = { ...detalhe, inscricao: { id: res.id_inscricao, id_oferta: res.id_oferta, id_projeto: res.id_projeto, confirmada_em: res.confirmada_em, estado: 'confirmada' }, acoes: { ...detalhe.acoes, inscrever: false } };
                fim = () => { status.textContent = res.replay ? 'Inscrição já confirmada anteriormente.' : 'Inscrição confirmada.'; };
            } catch (failure) {
                if (failure.handled) return;
                fim = () => tratarFalha(failure, o);
            } finally {
                busy = false; btnConfirmar.classList.remove('loading'); $('confirmar-voltar').disabled = false;
                if (!blocked) {
                    if (!esperaAte) btnConfirmar.disabled = false;
                    if (inscricaoConfirmada()) { fecharDialogos(false); render(); }
                    else if (view === 'escolha') pintarVagas();
                    fim?.();
                }
            }
        }
        function tratarFalha(f, o) {
            const erroDialogo = $('confirmar-erro');
            if (!f.ambiguous) pendingAttempt = null;
            status.textContent = 'A inscrição não foi confirmada nesta tentativa.';
            if (f.code === 'SGTCA_VAGAS_ESGOTADAS') { abrirEsgotou(o.id); carregarDetalhe({ fundo: true }).catch(() => {}); return; }
            if (f.code === 'SGTCA_INSCRICAO_EXISTENTE') {
                fecharDialogos(false); status.textContent = 'Você já tem uma inscrição nesta campanha.';
                carregarDetalhe({ fundo: true }).catch(() => {}); return;
            }
            if (f.code === 'SGTCA_CAMPANHA_FECHADA') {
                const antes = (agora() ?? 0) < (data(detalhe?.abre_em)?.getTime() ?? 0);
                erroDialogo.textContent = antes ? `As inscrições ainda não abriram. Elas abrem ${diaHora(detalhe.abre_em)}, pelo horário do servidor.` : 'As inscrições foram encerradas. Nada foi registrado no seu nome.';
                if (!antes) error.textContent = erroDialogo.textContent;
                rotuloConfirmar('Tentar de novo');
                carregarDetalhe({ fundo: true }).catch(() => {}); return;
            }
            if (f.code === 'SGTCA_OFERTA_INVALIDA' || f.code === 'SGTCA_ALUNO_NAO_ELEGIVEL') {
                erroDialogo.textContent = f.code === 'SGTCA_OFERTA_INVALIDA' ? 'Este orientador não está mais disponível nesta campanha. Volte à lista e escolha outro.' : 'Você não pode se inscrever com este orientador. Fale com a coordenação.';
                rotuloConfirmar(`Confirmar inscrição com ${primeiroNome(o.nome_professor)}`);
                carregarDetalhe({ fundo: true }).catch(() => {}); return;
            }
            if (f.status === 429) {
                const s = Number.isFinite(f.retryAfter) && f.retryAfter > 0 ? Math.min(f.retryAfter, 300) : 30;
                erroDialogo.textContent = `Muitas tentativas em pouco tempo. Aguarde ${s} s e use "Tentar de novo". Nada foi registrado ainda.`;
                esperaAte = agoraLocal() + s * 1000; btnConfirmar.disabled = true; rotuloConfirmar(`Tentar de novo em ${s} s`);
                ligarTique(); return;
            }
            if (f.ambiguous) {
                // Sem resposta clara: talvez tenha dado certo. Não repete sozinho; "Tentar de novo" manda a MESMA tentativa,
                // que o servidor reconhece (não inscreve duas vezes).
                erroDialogo.textContent = `${f.message} Sua inscrição pode ter sido registrada. Use "Tentar de novo": a mesma tentativa é conferida, sem inscrever duas vezes.`;
                rotuloConfirmar('Tentar de novo'); btnConfirmar.focus?.(); return;
            }
            // F1-C/F1-Q: desde a 081 as confirmações do mesmo orientador entram em fila de chegada; este 409 só vem quando a
            // fila passou do tempo-limite (servidor ou banco) ou a campanha estava ocupada: nada foi registrado; as vagas são
            // conferidas de novo e só o aluno manda outra vez (sem repetição automática).
            if (f.status === 409 && ['SGTCA_AUTORIZACAO_OCUPADA', 'CAMPAIGN_BUSY', 'CAMPAIGN_CONFLICT'].includes(f.code)) carregarDetalhe({ fundo: true }).catch(() => {});
            erroDialogo.textContent = f.status === 409 ? 'Muita gente confirmando com este orientador agora. Nada foi registrado. Confira as vagas e use "Tentar de novo".' : (f.message || 'Não foi possível confirmar. Tente de novo.');
            rotuloConfirmar('Tentar de novo');
        }

        // ---------------- eventos
        btnConfirmar.addEventListener('click', () => confirmar());
        $('confirmar-voltar').addEventListener('click', () => { if (!busy) fecharDialogos(); });
        $('esgotou-voltar').addEventListener('click', () => fecharDialogos());
        $('escolher-sugestao').addEventListener('click', () => { const s = oferta(sugestaoId); if (s && s.vagas_restantes > 0) abrirConfirmarDe(s, null); else fecharDialogos(); });
        prenderFoco(dlgConfirmar); prenderFoco(dlgEsgotou);
        $('busca').addEventListener('input', ev => { filtros.q = String(ev.target?.value ?? $('busca').value).trim(); filtrar(); });
        $('so-vagas').addEventListener('change', () => { filtros.so = $('so-vagas').checked === true; filtrar(); });
        $('limpar').addEventListener('click', () => { filtros.q = ''; filtros.area = ''; filtros.so = false; $('busca').value = ''; $('so-vagas').checked = false; montarAreas(); filtrar(); });
        $('encerrada-atualizar').addEventListener('click', () => { if (!busy && !blocked) iniciar(); });
        $('campanha-seletor').addEventListener('change', () => { if (busy || blocked) return; campanhaId = $('campanha-seletor').value; lista = null; detalhe = null; aberturaFeita = false; mostrar('carregando'); carregarDetalhe().catch(f => { if (!f.handled) { error.textContent = mensagemErro(f); render(); } }); });
        $('imprimir').addEventListener('click', () => root.print?.());
        $('copiar').addEventListener('click', async () => {
            const texto = $('comp-numero').textContent; let ok = false;
            try { await root.navigator?.clipboard?.writeText(texto); ok = Boolean(root.navigator?.clipboard); } catch { ok = false; }
            const t = el('div', { class: 'toast', role: 'status', text: ok ? 'Número do comprovante copiado' : `Não foi possível copiar. O número é ${texto}.` });
            $('avisos').replaceChildren(t); agendar(() => t.remove?.(), 4000);
        });
        // F2-H: com a aba em segundo plano o navegador atrasa o tique (até 1 min). Na volta, a contagem e a abertura são
        // conferidas na hora, pela hora do servidor, sem esperar o próximo tique; nos 90 s finais a volta da aba não consulta.
        doc.addEventListener('visibilitychange', () => {
            consulta.visibilidade(); consultaEspera.visibilidade();
            if (doc.visibilityState === 'hidden' || blocked || !detalhe) return;
            if (view === 'escolha') pintarChipVagas();
            if (view === 'aguardando') { atualizarContagem(); planejarConsulta(); if (estado() === 'aberta') abrirAgora(); else if (estado() === 'encerrada') render(); }
        });
        client.auth.onAuthStateChange?.((_event, session) => { if (owner && session?.user?.id !== owner) clearPrivateState('Sua sessão mudou ou terminou. Entre novamente.'); });

        const pronto = iniciar();
        return { pronto, consulta, consultaEspera, relogio, get detalhe() { return detalhe; }, get lista() { return lista; }, get view() { return view; }, get pendingAttempt() { return pendingAttempt; } };
    }

    async function boot() {
        const error = root.document.getElementById('campaign-error');
        const status = root.document.getElementById('campaign-status');
        try {
            // Dentro da <metis-shell>: cliente e sessão são da moldura (window.metis). Quem decide o acesso é o servidor.
            if (!root.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
            let ready = null;
            try { ready = await root.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
            if (ready?.semAcesso) { status.textContent = ''; return null; }
            const client = root.metis.cliente;
            if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
            const app = start(client);
            await app.pronto;
            return app;
        } catch (failure) {
            error.textContent = failure.message; status.textContent = ''; error.focus?.();
            return null;
        }
    }

    root.SgtcaCampaigns = Object.freeze({ start, util });
    if (root.document?.getElementById?.('campaign-browser') && !root.SGTCA_CAMPAIGNS_SEM_BOOT) root.sgtcaCampaignsReady = boot();
})(typeof window !== 'undefined' ? window : globalThis);
