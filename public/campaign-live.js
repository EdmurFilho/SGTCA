'use strict';
// F2-H: Abertura ao vivo (coordenação) — inscrições por minuto e vagas por orientador enquanto as inscrições abrem.
// Lê só GET /api/campaigns (para escolher a campanha) e GET /api/campaigns/:id/abertura (migração 089). Quem decide o
// acesso é o servidor: 403 apaga a tela e avisa. Texto vindo do servidor entra só por textContent.
// Carga: um pedido por vez; 5 a 10 s com variação aleatória com a campanha aberta; ~1 min com a aba oculta ou antes da
// abertura; nada depois do encerramento (só "Atualizar"). 429 respeita Retry-After; 5xx e rede recuam de 30 s a 5 min.
// O relógio é o do servidor (agora_servidor + meia ida e volta, guardando a amostra de menor ida e volta).
(function (root) {
    const REQUEST_MS = 15000;
    const FUSO = 'America/Sao_Paulo';
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    const data = v => { const d = new Date(v); return v == null || Number.isNaN(d.getTime()) ? null : d; };
    const dois = n => String(n).padStart(2, '0');
    function partesBrasilia(valor) {
        const d = data(valor); if (!d) return null;
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: FUSO, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
            .formatToParts(d).filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
        return { dia: p.day, mes: p.month, ano: p.year, hora: p.hour === '24' ? '00' : p.hour, minuto: p.minute, segundo: p.second };
    }
    const hora = (v, seg = false) => { const p = partesBrasilia(v); return p ? `${p.hora}:${p.minuto}${seg ? `:${p.segundo}` : ''}` : ''; };
    const diaHora = v => { const p = partesBrasilia(v); return p ? `${p.dia}/${p.mes} às ${p.hora}:${p.minuto}` : ''; };
    const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

    // Relógio do servidor. Cada resposta traz agora_servidor; a hora do servidor na chegada ≈ agora_servidor + metade
    // da ida e volta. Fica a amostra de MENOR ida e volta (a mais precisa: no pico da abertura as respostas demoram e
    // erram mais). Troca mesmo assim se a amostra guardada tem mais de 10 min (o relógio do aparelho deriva) ou se a
    // nova discorda dela além da margem das duas (o relógio do aparelho foi acertado no meio da espera).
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
    function estadoNaHora(c, agora) {
        if (!c || agora === null) return c?.estado || null;
        const abre = data(c.abre_em)?.getTime(), fecha = data(c.encerra_em)?.getTime();
        if (c.estado === 'agendada' && abre !== undefined && agora >= abre) return fecha !== undefined && agora >= fecha ? 'encerrada' : 'aberta';
        if (c.estado === 'aberta' && fecha !== undefined && agora >= fecha) return 'encerrada';
        return c.estado;
    }

    // Ritmo da consulta: um pedido por vez; intervalo com variação; com a aba oculta desacelera (não para: a coordenação
    // pode deixar a aba atrás de outra); na volta da aba consulta em 0,5–2 s; recuo em 429/5xx/rede.
    function criarRitmo({ executar, agendar, cancelar, aleatorio = Math.random, visivel = () => true, agoraLocal = () => Date.now(),
        base = 7500, variacao = 2500, oculto = 60000, recuoInicial = 30000, recuoMax = 300000, aoAgendar = () => {} }) {
        let timer = null, rodando = false, parado = true, recuo = 0, proximaEm = 0, lento = false;
        const sorteio = (b, v) => Math.round(b + (aleatorio() * 2 - 1) * v);
        const intervalo = () => (!visivel() || lento) ? sorteio(oculto, oculto / 4) : sorteio(base, variacao);
        function agendarEm(ms) { if (timer !== null) cancelar(timer); proximaEm = agoraLocal() + ms; timer = agendar(rodar, ms); aoAgendar(); }
        function atraso(r) {
            if (r && (r.erro || r.status === 429 || r.status >= 500)) {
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
            rodando = true; let r;
            try { r = await executar(); } catch { r = { erro: true }; }
            rodando = false;
            if (!parado) agendarEm(atraso(r));
        }
        return {
            iniciar(primeiro) { parado = false; agendarEm(Number.isFinite(primeiro) ? primeiro : intervalo()); },
            parar() { parado = true; if (timer !== null) cancelar(timer); timer = null; },
            // lento: antes da abertura (~1 min). rápido: campanha aberta (5–10 s). Muda o próximo só se for para antes.
            ritmo(devagar) {
                const mudou = lento !== devagar; lento = devagar;
                if (!mudou || parado || rodando || recuo) return;
                const ms = intervalo(); if (proximaEm - agoraLocal() > ms) agendarEm(ms);
            },
            visibilidade() {
                if (parado || rodando || recuo) return;
                if (visivel() && proximaEm - agoraLocal() > 2000) agendarEm(500 + Math.round(aleatorio() * 1500));
            },
            get ativo() { return !parado; }, get recuo() { return recuo; }, get proximaEm() { return proximaEm; }, intervalo,
        };
    }

    function start(client, opcoes = {}) {
        const doc = root.document;
        const $ = id => doc.getElementById(id);
        const agoraLocal = opcoes.agoraLocal || (() => Date.now());
        const aleatorio = opcoes.aleatorio || Math.random;
        const agendar = opcoes.agendar || root.setTimeout.bind(root);
        const cancelar = opcoes.cancelar || root.clearTimeout.bind(root);
        const busca = opcoes.busca ?? root.location?.search ?? '';
        const relogio = criarRelogio(agoraLocal);
        let owner = null, blocked = false, campanhas = [], campanhaId = null, dados = null, okEm = null, falha = null;
        let tique = null, esgotadas = null, carregando = false, avisoInicial = '';

        // ---------------- pedidos (a mesma disciplina de sessão da inscrição: nada de outra conta aparece)
        function erroPagina(texto) { $('ao-erro-t').textContent = texto || ''; $('ao-erro').hidden = !texto; if (texto) $('ao-erro').focus?.(); }
        function limpar(texto) {
            blocked = true; ritmo.parar(); if (tique !== null) cancelar(tique); tique = null;
            campanhas = []; dados = null; esgotadas = null;
            $('ao-ofertas').replaceChildren(); $('ao-bars').replaceChildren(); $('ao-campanha').replaceChildren();
            $('ao-painel').hidden = true; $('ao-carregando').hidden = true; $('ao-campanha-linha').hidden = true;
            $('ao-sub').textContent = ''; $('ao-pulso').textContent = ''; $('ao-atualizar').disabled = true;
            erroPagina(texto);
        }
        async function request(path) {
            const sr = await client.auth.getSession(), s = sr.data?.session;
            if (sr.error || !s?.access_token || !s.user?.id || (owner && owner !== s.user.id)) {
                limpar('Sua sessão mudou ou expirou. Entre novamente para acompanhar a abertura.');
                throw Object.assign(new Error('sessão'), { handled: true });
            }
            owner = s.user.id;
            const controller = new AbortController();
            const timeout = agendar(() => controller.abort(), REQUEST_MS);
            const enviadoEm = agoraLocal();
            try {
                const res = await fetch(path, { headers: { Authorization: `Bearer ${s.access_token}` }, signal: controller.signal, cache: 'no-store' });
                const recebidoEm = agoraLocal();
                const payload = await res.json().catch(() => ({}));
                if (res.status === 401) {
                    await client.auth.signOut?.()?.catch?.(() => {});
                    limpar('Sua sessão expirou. Entre novamente.');
                    throw Object.assign(new Error('sessão'), { handled: true });
                }
                if (res.status === 403) {
                    limpar('Sua conta não acompanha a abertura desta campanha. Fale com a coordenação se precisar.');
                    throw Object.assign(new Error('acesso'), { handled: true });
                }
                const atual = await client.auth.getSession();
                if (blocked || atual.error || atual.data?.session?.user?.id !== owner) {
                    if (!blocked) limpar('Sua sessão mudou. Entre novamente para acompanhar a abertura.');
                    throw Object.assign(new Error('sessão'), { handled: true });
                }
                if (!res.ok) {
                    const retryAfter = Number.parseInt(res.headers?.get?.('Retry-After') ?? '', 10);
                    throw Object.assign(new Error(res.status === 429 ? 'Muitas consultas em pouco tempo.'
                        : res.status === 404 ? 'Esta campanha não foi encontrada.'
                            : res.status >= 500 ? 'O serviço está indisponível agora.' : (typeof payload.error === 'string' ? payload.error : 'Não foi possível consultar agora.')),
                    { status: res.status, retryAfter: Number.isFinite(retryAfter) ? retryAfter : null });
                }
                return { data: payload.data, enviadoEm, recebidoEm };
            } catch (f) {
                if (f.handled || blocked) throw Object.assign(f, { handled: true });
                if (f.name === 'AbortError') throw Object.assign(new Error('O servidor demorou para responder.'), { rede: true });
                if (f.name === 'TypeError') throw Object.assign(new Error('Sem resposta do servidor.'), { rede: true });
                throw f;
            } finally { cancelar(timeout); }
        }

        // ---------------- estado
        const agora = () => relogio.agora();
        const estado = () => estadoNaHora(dados, agora());
        function valido(d) {
            const n = v => Number.isSafeInteger(v) && v >= 0;
            return d && d.id === campanhaId && d.totais && ['inscritos', 'elegiveis', 'sem_inscricao', 'capacidade', 'vagas_restantes', 'ofertas_esgotadas'].every(k => n(d.totais[k]))
                && Array.isArray(d.por_minuto) && d.por_minuto.every(m => data(m?.minuto) && n(m.inscricoes))
                && Array.isArray(d.ofertas) && d.ofertas.every(o => o && typeof o.id === 'string' && typeof o.professor === 'string' && n(o.capacidade) && n(o.ocupadas) && n(o.vagas_restantes))
                // F4-P (111): subtotais por etapa (ausentes num servidor sem a 111).
                && (d.por_etapa === undefined || (Array.isArray(d.por_etapa) && d.por_etapa.every(e => e && typeof e.nome === 'string'
                    && ['capacidade', 'ocupadas', 'vagas_restantes', 'elegiveis', 'sem_inscricao'].every(k => n(e[k])))));
        }
        // F4-P (111): janela antecipada (alunos com vaga garantida) já aberta, antes da abertura geral.
        function antecipada() {
            const a = data(dados?.inscricao_antecipada_em)?.getTime(), n = agora();
            return a !== undefined && n !== null && estado() === 'agendada' && n >= a;
        }
        const fase = () => (antecipada() ? 'antecipada' : estado());

        // ---------------- desenho
        function el(tag, attrs = {}, ...filhos) {
            const e = doc.createElement(tag);
            for (const [k, v] of Object.entries(attrs)) {
                if (v === undefined || v === null || v === false) continue;
                if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, String(v));
            }
            e.append(...filhos.filter(f => f !== null && f !== undefined));
            return e;
        }
        function pintarResumo() {
            const t = dados.totais;
            $('st-inscritos').textContent = String(t.inscritos);
            $('st-inscritos-rot').textContent = t.elegiveis ? `inscritos de ${plural(t.elegiveis, 'aluno elegível', 'alunos elegíveis')}` : 'inscritos';
            $('st-vagas').textContent = String(t.vagas_restantes);
            $('st-vagas-rot').textContent = `vagas restantes de ${t.capacidade}${t.ofertas_esgotadas ? ` · ${plural(t.ofertas_esgotadas, 'orientador sem vaga', 'orientadores sem vaga')}` : ''}`;
            const pm = dados.por_minuto, completo = pm.length >= 2 ? pm[pm.length - 2] : null;
            $('st-minuto').textContent = String(completo ? completo.inscricoes : 0);
            $('st-minuto-rot').textContent = completo ? `inscrições no último minuto (${hora(completo.minuto)})` : 'inscrições no último minuto';
            $('st-sem').textContent = String(t.sem_inscricao);
            $('st-sem-rot').textContent = t.sem_inscricao === 1 ? 'aluno elegível sem inscrição' : 'alunos elegíveis sem inscrição';
            const e = estado();
            const ant = data(dados.inscricao_antecipada_em) ? diaHora(dados.inscricao_antecipada_em) : null;
            const janela = e === 'agendada' && antecipada() ? `inscrição antecipada aberta · abertura geral ${diaHora(dados.abre_em)}`
                : e === 'agendada' && ant ? `inscrição antecipada ${ant} · abre ${diaHora(dados.abre_em)}`
                : e === 'agendada' ? `abre ${diaHora(dados.abre_em)}` : e === 'aberta' ? `aberta até ${diaHora(dados.encerra_em)}` : e === 'encerrada' ? `encerrada em ${diaHora(dados.encerra_em)}` : 'sem receber inscrições';
            $('ao-sub').textContent = `${dados.nome || dados.codigo || 'Campanha'} · ${janela}`;
        }
        function pintarBarras() {
            const pm = dados.por_minuto, max = Math.max(1, ...pm.map(m => m.inscricoes)), ol = $('ao-bars');
            ol.style.setProperty('--max', String(max)); ol.style.setProperty('--steps', String(pm.length || 1));
            ol.replaceChildren(...pm.map((m, i) => {
                const atual = i === pm.length - 1;
                const li = el('li', { class: `bars__col${m.inscricoes ? '' : ' is-zero'}${atual ? ' is-here' : ''}`, 'aria-current': atual ? 'time' : null });
                li.style.setProperty('--n', String(m.inscricoes)); li.style.setProperty('--i', String(i));
                li.append(el('div', { class: 'bars__plot' }, el('span', { class: 'bars__value num', text: String(m.inscricoes) }), el('span', { class: 'bars__bar', 'aria-hidden': 'true' })),
                    el('p', { class: 'bars__name num', text: hora(m.minuto) }),
                    el('p', { class: 'bars__meta', text: atual ? 'agora, parcial' : m.inscricoes === 1 ? 'inscrição' : 'inscrições' }));
                return li;
            }));
            $('ao-bars-sub').textContent = pm.length ? `De ${hora(pm[0].minuto)} a ${hora(pm[pm.length - 1].minuto)} (horário de Brasília)` : '';
        }
        function situacao(o) {
            if (o.visivel === false) return el('span', { class: 'chip chip--plain', text: 'Fora da lista dos alunos' });
            if (o.vagas_restantes === 0) return el('span', { class: 'chip chip--danger', text: o.esgotou_em ? `Esgotou às ${hora(o.esgotou_em, true)}` : 'Sem vagas' });
            if (o.vagas_restantes <= 2) return el('span', { class: 'chip chip--warn', text: o.vagas_restantes === 1 ? 'Última vaga' : 'Últimas 2 vagas' });
            return el('span', { class: 'chip chip--ok', text: `${o.vagas_restantes} livres` });
        }
        function pintarOfertas() {
            const corpo = $('ao-ofertas');
            corpo.replaceChildren(...dados.ofertas.map(o => {
                const pct = o.capacidade ? Math.round(o.ocupadas / o.capacidade * 100) : 0;
                const meter = el('div', { class: `meter ${o.vagas_restantes === 0 ? 'meter--warn' : 'meter--ok'}`, role: 'meter', 'aria-label': `Ocupação de ${o.professor}`,
                    'aria-valuemin': 0, 'aria-valuemax': o.capacidade, 'aria-valuenow': o.ocupadas, 'aria-valuetext': `${o.ocupadas} de ${o.capacidade} ocupadas` }, el('i'));
                meter.children[0].style.setProperty('--v', `${pct}%`);
                const tr = el('tr', { 'data-id': o.id },
                    el('td', { class: 'c-nome' }, el('strong', { text: o.professor })),
                    el('td', { class: 'c-etapa', text: o.etapa || '—' }),
                    el('td', { class: 'c-ocup' }, meter, el('small', { class: 'num', text: `${o.ocupadas} de ${o.capacidade} ocupadas` })),
                    el('td', { class: 'c-sit' }, situacao(o)));
                return tr;
            }));
            $('ao-ofertas-vazio').hidden = dados.ofertas.length > 0;
            const t = dados.totais;
            $('ao-ofertas-sub').textContent = `${plural(t.ofertas, 'orientador', 'orientadores')} na lista dos alunos`;
        }
        // F4-P: subtotais por etapa educacional (só com duas ou mais etapas; com uma, os totais acima já dizem tudo).
        function situacaoEtapa(e) {
            const falta = Math.max(0, e.sem_inscricao - e.vagas_restantes);
            if (e.vagas_restantes === 0 && e.sem_inscricao > 0) return el('span', { class: 'chip chip--danger', text: `Esgotada · ${plural(e.sem_inscricao, 'aluno sem vaga', 'alunos sem vaga')}` });
            if (falta > 0) return el('span', { class: 'chip chip--warn', text: `Faltam ${plural(falta, 'vaga', 'vagas')}` });
            if (e.sem_inscricao === 0 && e.elegiveis > 0) return el('span', { class: 'chip chip--ok', text: 'Todos inscritos' });
            return el('span', { class: 'chip chip--ok', text: 'Vagas para todos' });
        }
        function pintarEtapas() {
            const lista = Array.isArray(dados.por_etapa) ? dados.por_etapa : [], corpo = $('ao-etapas-lista');
            $('ao-etapas').hidden = lista.length < 2;
            if (lista.length < 2) { corpo.replaceChildren(); return; }
            corpo.replaceChildren(...lista.map(e => {
                const pct = e.capacidade ? Math.round(e.ocupadas / e.capacidade * 100) : 0;
                const meter = el('div', { class: `meter ${e.vagas_restantes === 0 ? 'meter--warn' : 'meter--ok'}`, role: 'meter', 'aria-label': `Ocupação em ${e.nome}`,
                    'aria-valuemin': 0, 'aria-valuemax': e.capacidade, 'aria-valuenow': e.ocupadas, 'aria-valuetext': `${e.ocupadas} de ${e.capacidade} ocupadas` }, el('i'));
                meter.children[0].style.setProperty('--v', `${pct}%`);
                return el('tr', { 'data-id': e.id },
                    el('td', { class: 'c-nome' }, el('strong', { text: e.nome })),
                    el('td', { class: 'c-etapa num', text: `${e.sem_inscricao} sem inscrição de ${e.elegiveis}` }),
                    el('td', { class: 'c-ocup' }, meter, el('small', { class: 'num', text: `${plural(e.vagas_restantes, 'vaga restante', 'vagas restantes')} de ${e.capacidade}` })),
                    el('td', { class: 'c-sit' }, situacaoEtapa(e)));
            }));
        }
        // Anuncia (leitor de tela) só o que muda o rumo: orientador que esgotou desde a consulta anterior e, com duas
        // ou mais etapas, a etapa que ficou sem vaga com alunos ainda sem inscrição.
        function anunciar() {
            const agoraEsgotadas = new Set(dados.ofertas.filter(o => o.visivel !== false && o.vagas_restantes === 0).map(o => o.id));
            const etapas = (Array.isArray(dados.por_etapa) && dados.por_etapa.length > 1 ? dados.por_etapa : []).filter(e => e.vagas_restantes === 0 && e.sem_inscricao > 0);
            for (const e of etapas) agoraEsgotadas.add(`etapa:${e.id ?? e.nome}`);
            if (esgotadas) {
                const novas = dados.ofertas.filter(o => agoraEsgotadas.has(o.id) && !esgotadas.has(o.id)).map(o => o.professor);
                const etapasNovas = etapas.filter(e => !esgotadas.has(`etapa:${e.id ?? e.nome}`)).map(e => e.nome);
                const frases = [];
                if (novas.length) frases.push(novas.length === 1 ? `${novas[0]} não tem mais vagas.` : `Sem vagas agora: ${novas.join(', ')}.`);
                if (etapasNovas.length) frases.push(etapasNovas.length === 1 ? `${etapasNovas[0]}: acabaram as vagas da etapa.` : `Acabaram as vagas das etapas ${etapasNovas.join(', ')}.`);
                if (frases.length) $('ao-anuncio').textContent = frases.join(' ');
            }
            esgotadas = agoraEsgotadas;
        }
        function pintarEspera() {
            const e = estado(), abre = data(dados?.abre_em)?.getTime(), n = agora();
            const espera = e === 'agendada' && abre !== undefined && n !== null;
            $('ao-espera').hidden = !espera;
            if (!espera) return;
            const p = partesContagem(abre - n);
            $('ao-contagem').textContent = `${p.dias ? `${p.dias}d ` : ''}${dois(p.horas)}:${dois(p.minutos)}:${dois(p.segundos)}`;
            $('ao-abre-em').textContent = `${diaHora(dados.abre_em)} · pela hora do servidor`;
            // F4-P: a janela antecipada (só a data; nenhum aluno aparece aqui).
            const ant = data(dados.inscricao_antecipada_em);
            $('ao-antecipada').hidden = !ant;
            $('ao-antecipada').textContent = !ant ? '' : antecipada() ? `Inscrição antecipada (vaga garantida) aberta desde ${diaHora(dados.inscricao_antecipada_em)}`
                : `Inscrição antecipada (vaga garantida): ${diaHora(dados.inscricao_antecipada_em)}`;
        }
        function pintarPulso() {
            const chip = $('ao-pulso');
            if (!dados) { chip.textContent = ''; return; }
            if (falha) {
                const s = Math.max(0, Math.round((ritmo.proximaEm - agoraLocal()) / 1000));
                chip.className = 'chip chip--warn num ao-pulso';
                chip.textContent = `${falha} Nova tentativa em ${s} s`;
                return;
            }
            const idade = okEm === null ? 0 : Math.max(0, Math.round((agoraLocal() - okEm) / 1000));
            const velho = estado() === 'aberta' && idade >= 30;
            chip.className = `chip ${velho ? 'chip--warn' : 'chip--plain'} num ao-pulso`;
            if (!ritmo.ativo) chip.textContent = `Atualizado às ${hora(dados.agora_servidor, true)}`;
            else chip.textContent = idade < 3 ? 'Atualizado agora' : idade < 60 ? `Atualizado há ${idade} s` : `Atualizado há ${Math.floor(idade / 60)} min`;
        }
        function render() {
            if (blocked || !dados) return;
            $('ao-carregando').hidden = true; $('ao-painel').hidden = false;
            pintarResumo(); pintarEtapas(); pintarBarras(); pintarOfertas(); pintarEspera(); pintarPulso(); anunciar();
        }

        // ---------------- consulta e tique
        async function consultar() {
            if (blocked || !campanhaId || carregando) return { status: 200 };
            carregando = true; $('ao-atualizar').disabled = true;
            try {
                const r = await request(`/api/campaigns/${encodeURIComponent(campanhaId)}/abertura`);
                if (!valido(r.data)) throw Object.assign(new Error('A resposta veio incompleta.'), { status: 503 });
                relogio.sincronizar(r.data.agora_servidor, r.enviadoEm, r.recebidoEm);
                dados = r.data; okEm = agoraLocal(); falha = null; erroPagina(avisoInicial);
                planejar(); render();
                return { status: 200 };
            } catch (f) {
                if (f.handled) return { status: 200 };
                falha = f.status === 429 ? 'Muitas consultas em pouco tempo.' : f.message;
                if (!dados) { $('ao-carregando').hidden = true; erroPagina(`${f.message} A página tenta de novo sozinha; você também pode usar Atualizar.`); }
                return { status: f.status || 0, erro: !f.status, retryAfter: f.retryAfter };
            } finally {
                carregando = false; if (!blocked) $('ao-atualizar').disabled = false;
                pintarPulso(); ligarTique();
            }
        }
        const ritmo = criarRitmo({ executar: consultar, agendar, cancelar, aleatorio, agoraLocal, visivel: () => doc.visibilityState !== 'hidden',
            base: opcoes.base ?? 7500, variacao: opcoes.variacao ?? 2500, oculto: opcoes.oculto ?? 60000, aoAgendar: () => pintarPulso() });
        // aberta (ou janela antecipada aberta, F4-P): rápido; agendada: lento até a abertura; encerrada ou outro estado:
        // para (só o botão Atualizar).
        function planejar() {
            const e = estado();
            if (e === 'aberta' || e === 'agendada') { ritmo.ritmo(e === 'agendada' && !antecipada()); if (!ritmo.ativo) ritmo.iniciar(); }
            else ritmo.parar();
        }
        let estadoNoTique = null;
        function ligarTique() {
            if (tique !== null || blocked) return;
            const passo = () => {
                tique = null;
                if (blocked || !dados) return;
                const e = fase();
                pintarEspera(); pintarPulso();
                // Abriu pela hora do servidor (a geral ou a antecipada): confere em 1–4 s (poucas pessoas da coordenação).
                // F4-R4 (M-7): vale também na abertura geral depois da janela antecipada ('antecipada' -> 'aberta').
                const abriu = (estadoNoTique === 'agendada' && (e === 'aberta' || e === 'antecipada')) || (estadoNoTique === 'antecipada' && e === 'aberta');
                if (abriu) { ritmo.parar(); ritmo.iniciar(1000 + Math.round(aleatorio() * 3000)); }
                if (estadoNoTique && e !== estadoNoTique) { pintarResumo(); planejar(); }
                estadoNoTique = e;
                if (ritmo.ativo || falha) tique = agendar(passo, 1000 - (agoraLocal() % 1000) || 1000);
            };
            estadoNoTique = fase();
            tique = agendar(passo, 1000 - (agoraLocal() % 1000) || 1000);
        }

        // ---------------- carga
        async function iniciar() {
            erroPagina('');
            try {
                const r = await request('/api/campaigns');
                if (!r.data || !Array.isArray(r.data.campanhas)) throw new Error('A lista de campanhas veio incompleta. Atualize a página.');
                relogio.sincronizar(r.data.agora_servidor, r.enviadoEm, r.recebidoEm);
                campanhas = r.data.campanhas.filter(c => c?.acoes?.gerenciar === true && typeof c.id === 'string' && UUID.test(c.id));
                if (!campanhas.length) { $('ao-carregando').hidden = true; erroPagina('Nenhuma campanha que você gerencia. A abertura ao vivo aparece para quem administra a campanha.'); return; }
                const pedida = new URLSearchParams(busca).get('campanha');
                const peso = c => ({ aberta: 0, agendada: 1, encerrada: 2 })[c.estado] ?? 3;
                if (pedida && !campanhas.some(c => c.id === pedida)) avisoInicial = 'A campanha do endereço não está entre as que você gerencia. Mostrando outra.';
                campanhaId = campanhas.some(c => c.id === pedida) ? pedida : campanhas.slice().sort((a, b) => peso(a) - peso(b))[0].id;
                const sel = $('ao-campanha');
                sel.replaceChildren(...campanhas.map(c => { const op = el('option', { value: c.id, text: c.nome || c.codigo || 'Campanha' }); op.selected = c.id === campanhaId; return op; }));
                $('ao-campanha-linha').hidden = campanhas.length < 2;
                await consultar();
            } catch (f) {
                if (f.handled) return;
                $('ao-carregando').hidden = true; erroPagina(f.message || 'Não foi possível abrir a abertura ao vivo. Use Atualizar.');
                $('ao-atualizar').disabled = false;
            }
        }
        $('ao-atualizar').addEventListener('click', async () => {
            if (blocked || carregando) return;
            if (!campanhaId) { await iniciar(); return; }
            const ativo = ritmo.ativo; ritmo.parar();
            await consultar();
            if (ativo && !ritmo.ativo && ['aberta', 'agendada'].includes(estado())) ritmo.iniciar();
        });
        $('ao-campanha').addEventListener('change', () => {
            if (blocked) return;
            campanhaId = $('ao-campanha').value; avisoInicial = ''; erroPagina(''); dados = null; esgotadas = null; okEm = null; falha = null;
            ritmo.parar(); $('ao-painel').hidden = true; $('ao-carregando').hidden = false;
            consultar();
        });
        doc.addEventListener('visibilitychange', () => { ritmo.visibilidade(); });
        client.auth.onAuthStateChange?.((_e, s) => { if (owner && s?.user?.id !== owner) limpar('Sua sessão mudou ou terminou. Entre novamente.'); });

        const pronto = iniciar();
        return { pronto, ritmo, relogio, get dados() { return dados; }, get campanhaId() { return campanhaId; }, get bloqueado() { return blocked; } };
    }

    async function boot() {
        try {
            if (!root.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
            let ready = null;
            try { ready = await root.metis.pronto; } catch { /* menu indisponível: o servidor responde */ }
            if (ready?.semAcesso) return null;
            if (!root.metis.cliente) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
            const app = start(root.metis.cliente);
            await app.pronto;
            return app;
        } catch (f) {
            const e = root.document.getElementById('ao-erro'); root.document.getElementById('ao-erro-t').textContent = f.message;
            e.hidden = false; root.document.getElementById('ao-carregando').hidden = true;
            return null;
        }
    }

    root.MetisAberturaAoVivo = Object.freeze({ start, util: Object.freeze({ criarRelogio, criarRitmo, partesContagem, estadoNaHora, hora }) });
    if (root.document?.getElementById?.('ao-painel') && !root.METIS_ABERTURA_SEM_BOOT) root.metisAberturaReady = boot();
})(typeof window !== 'undefined' ? window : globalThis);
