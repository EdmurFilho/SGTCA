'use strict';
// F2-B: assistente de nova campanha em 5 passos (Identificação, Turmas, Orientadores e vagas, Inscrições, Revisar e abrir).
// O rascunho é salvo no servidor (/api/campaign-wizard, migração 085) e nada fica visível para alunos até abrir.
// Copiar do ano anterior traz só estrutura (turmas sem alunos, orientadores e vagas, prazos e datas); quem decide é o banco.
// A tela nunca autoriza: esconder um botão não é controle de acesso.
(function (global) {
    const STEPS = Object.freeze([
        { n: 1, nome: 'Identificação', botao: 'Continuar para turmas' },
        { n: 2, nome: 'Turmas', botao: 'Continuar para orientadores' },
        { n: 3, nome: 'Orientadores e vagas', botao: 'Continuar para inscrições' },
        { n: 4, nome: 'Inscrições', botao: 'Revisar' },
        { n: 5, nome: 'Revisar e abrir', botao: 'Abrir inscrições' },
    ]);
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const CODE = /^[A-Z0-9][A-Z0-9_.-]{2,39}$/;
    const REQUEST_MS = 15000;
    const DEFAULT_VAGAS = 10;
    const COLORS = ['', 'avatar--b', 'avatar--c', 'avatar--d', 'avatar--e'];

    // ------------------------------------------------------------ regras puras (testadas sem DOM)
    const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
    function codeFromName(name) {
        const code = String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase()
            .replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
        return CODE.test(code) ? code : '';
    }
    function suggestYear(now = new Date()) { return now.getMonth() >= 6 ? now.getFullYear() + 1 : now.getFullYear(); }
    function initials(name) {
        const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
        return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
    }
    function color(id) { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; }
    function localValue(iso) {
        if (!iso) return '';
        const d = new Date(iso); if (Number.isNaN(d.getTime())) return '';
        return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
    function instant(local) {
        if (!local) return null;
        const d = new Date(local); return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
    }
    // "segunda, 1 fev 2027, às 8h" (e "às 8h30" quando há minutos).
    function longDate(iso, { weekday = true, year = true } = {}) {
        const d = new Date(iso); if (!iso || Number.isNaN(d.getTime())) return '';
        const week = d.toLocaleDateString('pt-BR', { weekday: 'long' }).split('-')[0];
        const month = d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
        const hour = `${d.getHours()}h${d.getMinutes() ? String(d.getMinutes()).padStart(2, '0') : ''}`;
        return `${weekday ? week + ', ' : ''}${d.getDate()} ${month}${year ? ' ' + d.getFullYear() : ''}, às ${hour}`;
    }
    function days(a, b) { return Math.max(1, Math.round((new Date(b) - new Date(a)) / 86400000)); }
    function listNames(names) {
        if (names.length <= 1) return names.join('');
        return `${names.slice(0, -1).join(', ')} e ${names.at(-1)}`;
    }
    // Vagas x alunos das turmas escolhidas: a mesma conta que o servidor faz para abrir.
    function seats(alunos, vagas, orientadores) {
        if (!orientadores) return { kind: 'none', titulo: 'Nenhum orientador ainda', texto: 'Busque pelo nome e adicione quem orienta nesta campanha.' };
        if (vagas >= alunos) return { kind: 'ok', titulo: `${plural(vagas, 'vaga', 'vagas')} para ${plural(alunos, 'aluno', 'alunos')}`, texto: alunos ? 'Há vagas para todos.' : 'As turmas ainda não têm alunos vinculados. As vagas valem quando eles entrarem.' };
        return { kind: 'warn', titulo: `${plural(vagas, 'vaga', 'vagas')} para ${plural(alunos, 'aluno', 'alunos')}: faltam ${alunos - vagas}`,
            texto: 'Adicione orientadores ou aumente as vagas. Você pode continuar e completar depois, mas as inscrições só abrem com vagas para todos.' };
    }
    // F4-V (110): vagas por etapa educacional. Cada etapa das turmas escolhidas tem as suas vagas; um aluno só ocupa vaga
    // da etapa da turma dele. No rascunho, orientador.vagas = {<id_etapa>: n}; um número só (forma antiga) vale em todas.
    // Etapas das turmas escolhidas, na ordem da lista de etapas do servidor, com turmas e alunos de cada uma.
    function stagesOf(st) {
        const order = new Map((st?.etapas || []).map((e, i) => [e.id, i]));
        const out = new Map();
        for (const t of st?.turmas || []) {
            if (!t.selecionada || !t.etapa?.id) continue;
            const s = out.get(t.etapa.id) || { id: t.etapa.id, nome: t.etapa.nome || 'Etapa', turmas: 0, alunos: 0 };
            s.turmas += 1; s.alunos += Number(t.alunos) || 0; out.set(t.etapa.id, s);
        }
        return [...out.values()].sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9) || a.nome.localeCompare(b.nome, 'pt-BR'));
    }
    // Orientador vindo do servidor -> forma da tela: vagas sempre um mapa por etapa (a forma antiga vira o mesmo número
    // em cada etapa escolhida; sem etapa escolhida, o número fica guardado em "legado" e volta igual ao salvar).
    function normalizeOrient(o, stageIds) {
        const raw = o.vagas;
        if (typeof raw === 'number') return { ...o, vagas: Object.fromEntries(stageIds.map(id => [id, raw])), legado: stageIds.length ? null : raw };
        return { ...o, vagas: raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {}, legado: null };
    }
    const seatValue = (o, stageId) => { const v = o.vagas?.[stageId]; return v === undefined || v === null ? '' : v; };
    function stageSeats(stages, orients) {
        return stages.map(s => {
            const vagas = orients.reduce((sum, o) => sum + (Number.isInteger(seatValue(o, s.id)) ? seatValue(o, s.id) : 0), 0);
            const orientadores = orients.filter(o => Number.isInteger(seatValue(o, s.id)) && seatValue(o, s.id) > 0).length;
            return { ...s, vagas, orientadores, faltam: Math.max(0, s.alunos - vagas) };
        });
    }
    // Aviso ao vivo: com uma etapa, o mesmo de sempre; com várias, uma linha por etapa ("N vagas para M alunos").
    function seatsByStage(stages, orients) {
        const rows = stageSeats(stages, orients);
        if (rows.length <= 1) {
            const r = rows[0] || { alunos: 0, vagas: 0 };
            return { ...seats(r.alunos, r.vagas, orients.length), linhas: [] };
        }
        if (!orients.length) return { ...seats(0, 0, 0), linhas: [] };
        const linhas = rows.map(r => ({ id: r.id, nome: r.nome, kind: r.faltam ? 'warn' : 'ok',
            texto: `${r.nome}: ${plural(r.vagas, 'vaga', 'vagas')} para ${plural(r.alunos, 'aluno', 'alunos')}${r.faltam ? `, faltam ${r.faltam}` : ''}` }));
        const short = rows.filter(r => r.faltam);
        if (!short.length) return { kind: 'ok', titulo: 'Vagas para todos em cada etapa', linhas,
            texto: rows.some(r => r.alunos) ? 'Cada aluno só ocupa vaga da etapa da turma dele.' : 'As turmas ainda não têm alunos vinculados. As vagas valem quando eles entrarem.' };
        return { kind: 'warn', titulo: `Faltam vagas em ${listNames(short.map(r => r.nome))}`, linhas,
            texto: 'Cada etapa precisa de vagas para os próprios alunos: a sobra de uma etapa não cobre a outra. Adicione orientadores nela ou aumente as vagas. Você pode continuar e completar depois, mas as inscrições só abrem com vagas para todos.' };
    }
    // O que vai para o servidor. Erro: { error, stageId } (a tela põe o foco no campo). Etapas fora das turmas escolhidas
    // (e ainda ativas) seguem como estavam: o orientador as recupera se a turma voltar.
    function seatsPayload(o, stages, activeIds) {
        const shown = new Set(stages.map(s => s.id)), active = new Set(activeIds);
        if (!stages.length) {
            if (o.legado !== null && o.legado !== undefined) return { vagas: o.legado };
            return { vagas: Object.fromEntries(Object.entries(o.vagas || {}).filter(([id, v]) => active.has(id) && Number.isInteger(v))) };
        }
        const out = {};
        for (const [id, v] of Object.entries(o.vagas || {})) if (!shown.has(id) && active.has(id) && Number.isInteger(v)) out[id] = v;
        let any = false;
        for (const s of stages) {
            const v = seatValue(o, s.id);
            if (v === '') continue;
            if (!Number.isInteger(v) || v < 1 || v > 100) return { error: stages.length > 1 ? `As vagas de ${o.nome} em ${s.nome} vão de 1 a 100.` : `As vagas de ${o.nome} vão de 1 a 100.`, stageId: s.id };
            out[s.id] = v; any = true;
        }
        if (!any) return { error: stages.length > 1 ? `Informe as vagas de ${o.nome} em pelo menos uma etapa, ou tire-o da lista.` : `As vagas de ${o.nome} vão de 1 a 100.`, stageId: stages[0].id };
        return { vagas: out };
    }
    const PENDING = Object.freeze({
        turmas: { step: 2, text: 'Escolha pelo menos uma turma.' },
        orientadores: { step: 3, text: 'Adicione pelo menos um orientador.' },
        orientador_inapto: { step: 3, text: 'Um orientador da lista não está ativo ou não tem perfil de orientação. Remova-o.' },
        orientador_sem_vagas: { step: 3, text: 'Um orientador está sem vagas em todas as etapas das turmas escolhidas. Informe as vagas ou remova-o.' },
        vagas: { step: 3, text: 'Faltam vagas para todos os alunos em pelo menos uma etapa educacional.' },
        datas: { step: 4, text: 'Defina a abertura e o encerramento das inscrições.' },
        encerramento_passado: { step: 4, text: 'O encerramento das inscrições já passou. Escolha outra data.' },
        // F4-P (111): janela antecipada dos alunos com vaga garantida.
        antecipada: { step: 4, text: 'A inscrição antecipada precisa ser antes da abertura das inscrições (e é obrigatória quando há aluno com vaga garantida).' },
    });
    function pendingList(codes) { return (Array.isArray(codes) ? codes : []).map(code => PENDING[code] ? { code, ...PENDING[code] } : { code, step: 5, text: 'Há um item a revisar.' }); }
    function openLabel(abre, now = new Date()) {
        if (!abre) return 'Abrir inscrições';
        return new Date(abre) <= now ? 'Abrir inscrições agora' : `Abrir inscrições em ${longDate(abre, { weekday: false, year: false })}`;
    }
    function copySummary(c) {
        const parts = [];
        if (c.turmas_incluidas || c.turmas_criadas) parts.push(`${plural(c.turmas_incluidas, 'turma incluída', 'turmas incluídas')}${c.turmas_criadas ? ` (${plural(c.turmas_criadas, 'criada', 'criadas')} sem alunos)` : ''}`);
        if (c.turmas_ignoradas) parts.push(`${plural(c.turmas_ignoradas, 'turma ficou', 'turmas ficaram')} de fora (etapa desativada ou código já usado)`);
        if (c.orientadores_incluidos) parts.push(plural(c.orientadores_incluidos, 'orientador incluído', 'orientadores incluídos'));
        if (c.orientadores_ignorados) parts.push(`${plural(c.orientadores_ignorados, 'orientador ficou', 'orientadores ficaram')} de fora (inativo ou sem perfil de orientação)`);
        if (c.prazos_copiados) parts.push(plural(c.prazos_copiados, 'prazo copiado', 'prazos copiados'));
        if (c.prazos_ignorados) parts.push(`${plural(c.prazos_ignorados, 'prazo não foi copiado', 'prazos não foram copiados')} (já existia ou falta a permissão de prazos)`);
        if (c.janela_copiada) parts.push('datas de inscrição preenchidas');
        return parts.length ? `Copiado: ${parts.join('; ')}.` : 'Nada novo para copiar: o que existia já está aqui.';
    }
    const rules = Object.freeze({ STEPS, codeFromName, suggestYear, initials, localValue, instant, longDate, seats, pendingList, openLabel, copySummary, listNames,
        stagesOf, normalizeOrient, stageSeats, seatsByStage, seatsPayload });

    // ------------------------------------------------------------ página
    function start(doc, client) {
        const byId = id => doc.getElementById(id);
        const el = (tag, text, className) => { const n = doc.createElement(tag); if (text !== undefined && text !== null) n.textContent = text; if (className) n.className = className; return n; };
        const icon = (name, extra = '') => {
            const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', `i ${extra}`.trim()); svg.setAttribute('aria-hidden', 'true');
            const use = doc.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', `/assets/metis-icons.svg#${name}`); svg.append(use); return svg;
        };
        const error = byId('wz-error'), status = byId('wz-status'), wizard = byId('wizard');
        const forms = STEPS.map(s => byId(`wz-step${s.n}`));
        let state = null, home = null, step = 1, busy = false, owner = null, orients = [], picker = null;

        function fail(text) { error.textContent = text; error.hidden = !text; if (text) { status.textContent = ''; error.focus?.(); } }
        function say(text) { status.textContent = text; }
        function lock(value) {
            busy = value;
            for (const form of forms) for (const c of form.querySelectorAll('input,select,textarea,button')) c.disabled = value || c.dataset.locked === 'true';
            wizard.setAttribute('aria-busy', String(value));
        }
        async function api(path, { method = 'GET', body } = {}) {
            const auth = await client.auth.getSession(), session = auth?.data?.session;
            if (auth?.error || !session?.access_token || (owner && owner !== session.user?.id)) throw new Error('Sua sessão mudou ou expirou. Entre novamente.');
            owner = session.user?.id || owner;
            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            const timer = setTimeout(() => controller?.abort(), REQUEST_MS);
            try {
                const response = await fetch(path, { method, cache: 'no-store', signal: controller?.signal,
                    headers: { Authorization: `Bearer ${session.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
                    body: body ? JSON.stringify(body) : undefined });
                const payload = await response.json().catch(() => ({}));
                if (response.status === 401) throw new Error('Sua sessão expirou. Entre novamente.');
                if (!response.ok) throw Object.assign(new Error(typeof payload.error === 'string' && payload.error ? payload.error
                    : response.status === 403 ? 'Sua conta não pode criar nem editar campanhas.' : 'Não foi possível salvar agora. Tente de novo.'), { status: response.status, code: payload.code });
                return payload.data;
            } catch (e) {
                if (e?.name === 'AbortError') throw new Error('O servidor demorou para responder. Tente de novo.');
                throw e;
            } finally { clearTimeout(timer); }
        }
        const base = () => `/api/campaign-wizard/${encodeURIComponent(state.id)}`;

        // ---------------------------------------------------- desenho
        function setUrl() {
            if (!state || typeof global.history?.replaceState !== 'function') return;
            global.history.replaceState(null, '', `/campaign-new?id=${encodeURIComponent(state.id)}&passo=${step}`);
        }
        function subtitle(n) {
            if (!state) return n === 1 ? 'Nome e ano letivo' : '';
            const t = state.totais;
            if (n === 1) return state.nome;
            if (n === 2) return t.turmas ? `${plural(t.turmas, 'turma', 'turmas')} · ${plural(t.alunos, 'aluno', 'alunos')}` : 'Nenhuma ainda';
            if (n === 3) return t.orientadores ? `${plural(t.vagas, 'vaga', 'vagas')} até agora` : 'Nenhum ainda';
            if (n === 4) return state.inscricoes.abre_em ? `Abre ${longDate(state.inscricoes.abre_em, { weekday: false, year: false })}` : 'Abertura e encerramento';
            return '';
        }
        function reached() { return state ? Math.max(state.passo || 1, step) : 1; }
        function renderStepper() {
            const list = byId('wz-stepper'); list.replaceChildren();
            for (const s of STEPS) {
                const li = el('li');
                const can = state && s.n <= reached() && s.n !== step;
                const node = el(can ? 'a' : 'span', undefined, 'stepper__step');
                if (can) { node.href = `/campaign-new?id=${encodeURIComponent(state.id)}&passo=${s.n}`; node.addEventListener('click', event => { event.preventDefault(); go(s.n); }); }
                // Concluído = já visitado e sem pendência daquele passo (um passo vazio não ganha o sinal de feito).
                const done = state && s.n < reached() && s.n !== step && !pendingList(state.pendencias).some(p => p.step === s.n);
                if (s.n === step) { node.classList.add('is-current'); node.setAttribute('aria-current', 'step'); }
                else if (done) node.classList.add('is-done');
                const n = el('span', done ? undefined : String(s.n), 'stepper__n num');
                if (done) { n.append(icon('check')); n.append(el('span', 'concluído: ', 'sr-only')); }
                const label = el('span', s.nome);
                const sub = subtitle(s.n); if (sub) label.append(el('small', sub));
                node.append(n, label); li.append(node); list.append(li);
            }
            byId('wz-count').textContent = `Passo ${step} de 5 · ${STEPS[step - 1].nome}`;
        }
        function renderSummary() {
            const dl = byId('wz-summary'); dl.replaceChildren();
            const row = (dt, dd, small, chip) => { const d = el('div'); const v = el('dd', dd); if (chip) { v.append(' '); v.append(chip); } if (small) v.append(el('small', small, 'num')); d.append(el('dt', dt), v); dl.append(d); };
            if (!state) { row('Nome', 'A definir no passo 1'); return; }
            const t = state.totais, chosen = state.turmas.filter(x => x.selecionada);
            row('Nome', `${state.nome} · ano letivo ${state.ano_letivo}`);
            row('Turmas', chosen.length ? listNames(chosen.map(x => x.nome)) : 'A definir no passo 2', chosen.length ? plural(t.alunos, 'aluno', 'alunos') : null);
            const stages = stagesOf(state), rows = stageSeats(stages, orients);
            const vagas = rows.reduce((sum, r) => sum + r.vagas, 0);
            const s = seatsByStage(stages, orients);
            const falta = s.kind === 'ok' ? 'Vagas para todos' : stages.length > 1 ? `Faltam em ${listNames(rows.filter(r => r.faltam).map(r => r.nome))}` : `Faltam ${Math.max(0, t.alunos - vagas)}`;
            row('Orientadores', orients.length ? `${orients.length} · ${plural(vagas, 'vaga', 'vagas')}` : 'A definir no passo 3', orients.length && s.linhas.length ? s.linhas.map(l => l.texto).join('; ') : null,
                orients.length && stages.length ? el('span', falta, `chip ${s.kind === 'ok' ? 'chip--ok' : 'chip--warn'}`) : null);
            row('Inscrições', state.inscricoes.abre_em ? `${longDate(state.inscricoes.abre_em)}` : 'A definir no passo 4', state.inscricoes.encerra_em ? `até ${longDate(state.inscricoes.encerra_em)}` : null);
            for (const d of dl.children) if (/A definir/.test(d.children[1].textContent)) d.children[1].classList.add('muted');
        }
        function copyRows() {
            const origin = state?.origem;
            for (const row of doc.querySelectorAll('[data-copy-row]')) row.hidden = !origin;
            if (!origin) return;
            const labels = { 'wz-copy-turmas': 'Copiar turmas', 'wz-copy-orientadores': 'Copiar orientadores', 'wz-copy-prazos': 'Copiar prazos', 'wz-copy-janela': 'Usar as datas' };
            for (const [id, label] of Object.entries(labels)) { const s = byId(id)?.querySelector('[data-copy-label]'); if (s) s.textContent = `${label} do ${origin.nome}`; }
        }
        function renderStep1() {
            const f = forms[0].elements;
            if (state) {
                f.nome.value = state.nome; f.ano.value = String(state.ano_letivo); f.codigo.value = state.codigo; f.descricao.value = state.descricao || '';
                for (const c of [f.ano, f.codigo, f.origem]) { c.dataset.locked = 'true'; c.disabled = true; }
                byId('wz-codigo-hint').textContent = 'O código e o ano letivo não mudam depois de criado o rascunho.';
                const o = f.origem; o.replaceChildren(el('option', state.origem ? `${state.origem.nome} (${state.origem.ano_letivo})` : 'Começar do zero')); o.firstChild.value = state.origem?.id || '';
                byId('wz-copiar-tudo-field').hidden = true;
                for (const b of forms[0].querySelectorAll('[data-save]')) b.hidden = false;
            }
        }
        function renderStep2() {
            const box = byId('wz-turmas'); box.replaceChildren();
            if (!state.turmas.length) box.append(el('p', 'Nenhuma turma neste ano letivo ainda. Copie do ano anterior ou crie abaixo.', 'orients__vazio'));
            for (const t of state.turmas) {
                const label = el('label', undefined, 'check wz-turma');
                const input = el('input'); input.type = 'checkbox'; input.value = t.id; input.checked = t.selecionada === true; input.name = 'turma';
                const text = el('span', t.nome); text.append(el('small', `${t.codigo} · ${t.etapa?.nome || 'Etapa'}`));
                label.append(input, text, el('span', plural(t.alunos, 'aluno', 'alunos'), 'num'));
                box.append(label);
            }
            const select = byId('wz-turma-etapa'); const current = select.value; select.replaceChildren();
            for (const e of state.etapas) { const o = el('option', `${e.nome} · ${e.unidade}`); o.value = e.id; select.append(o); }
            if (current) select.value = current;
            if (!state.etapas.length) select.append(el('option', 'Nenhuma etapa cadastrada'));
        }
        function renderSeats() {
            const box = byId('wz-vagas'); box.replaceChildren();
            const stages = stagesOf(state);
            const s = stages.length ? seatsByStage(stages, orients)
                : { kind: 'none', titulo: 'Escolha as turmas primeiro', texto: 'As vagas são definidas para cada etapa educacional das turmas escolhidas no passo 2.', linhas: [] };
            box.className = `callout ${s.kind === 'warn' ? 'callout--warn' : s.kind === 'ok' ? 'callout--ok' : ''}`.trim();
            const body = el('div'); body.append(el('strong', s.titulo, 'num'));
            if (s.linhas.length) { const ul = el('ul', undefined, 'wz-etapas'); for (const l of s.linhas) ul.append(el('li', l.texto, 'num')); body.append(ul); }
            body.append(el('p', s.texto));
            box.append(icon(s.kind === 'ok' ? 'circle-check' : s.kind === 'warn' ? 'triangle-alert' : 'info'), body);
            renderSummary();
        }
        function renderOrients(focusId) {
            const box = byId('wz-orients'); box.replaceChildren();
            const stages = stagesOf(state), multi = stages.length > 1;
            box.classList.toggle('orients--etapas', multi);
            if (multi) box.style?.setProperty?.('--etapas', String(stages.length)); else box.style?.removeProperty?.('--etapas');
            const hint = byId('wz-orients-hint');
            hint.textContent = multi ? 'Uma coluna de vagas para cada etapa educacional das turmas escolhidas. Deixe em branco a etapa em que o orientador não está.'
                : stages.length ? '' : 'Escolha as turmas no passo 2 para definir as vagas de cada etapa.';
            hint.hidden = !hint.textContent;
            if (!orients.length) { box.append(el('p', 'Nenhum orientador adicionado.', 'orients__vazio')); renderSeats(); return; }
            const head = el('div', undefined, 'orients__head'); head.setAttribute('aria-hidden', 'true');
            head.append(el('span', 'Orientador'));
            if (multi) for (const st of stages) head.append(el('span', st.nome, 'orients__etapa')); else head.append(el('span', 'Vagas'));
            for (const h of multi ? [''] : ['Área de interesse', '']) head.append(el('span', h));
            box.append(head);
            orients.forEach((o, index) => {
                const row = el('div', undefined, 'orient');
                const who = el('div', undefined, 'orient__who');
                const avatar = el('span', initials(o.nome), `avatar ${color(o.id_professor)}`.trim()); avatar.setAttribute('aria-hidden', 'true');
                const name = el('span'); name.append(el('strong', o.nome));
                const detail = o.apto === false ? 'Sem perfil de orientação ou inativo: remova'
                    : Number.isInteger(o.orientou_na_origem) && state.origem ? (o.orientou_na_origem ? `Orientou ${o.orientou_na_origem} no ${state.origem.nome}` : `Sem orientandos no ${state.origem.nome}`) : null;
                if (detail) name.append(el('small', detail));
                who.append(avatar, name);
                const key = o.id_professor;
                // Uma caixa de vagas por etapa (rótulo com o orientador e a etapa); com uma etapa, a mesma caixa de sempre.
                const fields = [];
                for (const st of stages) {
                    const id = multi ? `v-${key}-${st.id}` : `v-${key}`;
                    const fv = el('div', undefined, 'orient__f'); const lv = el('label', multi ? `Vagas · ${st.nome}` : 'Vagas', 'sr-only'); lv.htmlFor = id; lv.setAttribute('for', id);
                    const vagas = el('input', undefined, 'input num'); vagas.id = id; vagas.type = 'number'; vagas.min = '1'; vagas.max = '100'; vagas.step = '1'; vagas.inputMode = 'numeric';
                    vagas.value = String(seatValue(o, st.id));
                    vagas.setAttribute('aria-label', multi ? `Vagas de ${o.nome} em ${st.nome}` : `Vagas de ${o.nome}`);
                    vagas.addEventListener('input', () => { o.vagas = { ...o.vagas, [st.id]: vagas.value === '' ? '' : Number(vagas.value) }; o.legado = null; renderSeats(); });
                    fv.append(lv, vagas); fields.push(fv);
                }
                if (!stages.length) { const fv = el('div', undefined, 'orient__f'); const dash = el('span', '—', 'muted num'); dash.setAttribute('aria-hidden', 'true'); fv.append(dash); fields.push(fv); }
                const fa = el('div', undefined, 'orient__f orient__f--area'); const la = el('label', 'Área de interesse', 'sr-only'); la.setAttribute('for', `a-${key}`);
                const area = el('input', undefined, 'input'); area.id = `a-${key}`; area.type = 'text'; area.maxLength = 500; area.value = o.area || ''; area.setAttribute('aria-label', `Área de interesse de ${o.nome}`);
                area.addEventListener('input', () => { o.area = area.value; });
                fa.append(la, area);
                const remove = el('button', undefined, 'iconbtn'); remove.type = 'button'; remove.setAttribute('aria-label', `Remover ${o.nome}`); remove.append(icon('trash-2'));
                remove.addEventListener('click', () => { orients.splice(index, 1); renderOrients(); say(`${o.nome} saiu da lista. Salve para confirmar.`); picker?.focus(); });
                if (multi) row.append(who, ...fields, remove, fa); else row.append(who, ...fields, fa, remove);
                box.append(row);
                if (focusId === o.id_professor) (fields[0].querySelector('input') || area).focus?.();
            });
            renderSeats();
        }
        function renderStep4() {
            const f = forms[3].elements;
            f.abre_em.value = localValue(state.inscricoes.abre_em); f.encerra_em.value = localValue(state.inscricoes.encerra_em);
            if (f.inscricao_antecipada_em) f.inscricao_antecipada_em.value = localValue(state.inscricoes.inscricao_antecipada_em);
            hintWindow();
            const box = byId('wz-prazos'); box.replaceChildren();
            if (!state.prazos.length) { box.append(el('p', 'Nenhum prazo ainda. Você pode criar os prazos em Prazos depois de abrir.', 'muted')); return; }
            const dl = el('dl', undefined, 'deflist');
            for (const p of state.prazos) { const d = el('div'); d.append(el('dt', p.titulo), el('dd', `Vence ${longDate(p.vence_em)}`, 'num')); dl.append(d); }
            box.append(dl);
        }
        function hintWindow() {
            const f = forms[3].elements, a = instant(f.abre_em.value), b = instant(f.encerra_em.value);
            byId('wz-janela-hint').textContent = a && b && new Date(b) > new Date(a) ? `${plural(days(a, b), 'dia', 'dias')} de inscrição.` : a && b ? 'O encerramento precisa ser depois da abertura.' : '';
        }
        function renderReview() {
            const box = byId('wz-review'); box.replaceChildren();
            const section = (id, title, n, rows) => {
                const s = el('section', undefined, 'review-sec'); s.setAttribute('aria-labelledby', id);
                const head = el('div', undefined, 'review-sec__head'); const h = el('h3', title, 'h-sub'); h.id = id;
                const edit = el('a', 'Editar'); edit.href = `/campaign-new?id=${encodeURIComponent(state.id)}&passo=${n}`; edit.setAttribute('aria-label', `Editar ${title.toLowerCase()}`);
                edit.addEventListener('click', event => { event.preventDefault(); go(n); });
                head.append(h, edit);
                const dl = el('dl', undefined, 'deflist');
                for (const [dt, dd, small] of rows) { const d = el('div'); const v = typeof dd === 'string' ? el('dd', dd) : (() => { const x = el('dd'); x.append(dd); return x; })(); if (small) v.append(el('small', small, 'num')); d.append(el('dt', dt), v); dl.append(d); }
                s.append(head, dl); box.append(s);
            };
            const t = state.totais, chosen = state.turmas.filter(x => x.selecionada);
            section('r1', 'Identificação', 1, [['Nome', state.nome], ['Ano letivo', String(state.ano_letivo)], ...(state.descricao ? [['Descrição', state.descricao]] : [])]);
            section('r2', 'Turmas participantes', 2, [['Turmas', chosen.length ? listNames(chosen.map(x => x.nome)) : 'Nenhuma', chosen.length ? `${listNames(chosen.map(x => String(x.alunos)))} alunos · ${t.alunos} no total` : null]]);
            const people = el('div', undefined, 'pessoas');
            const stages = stagesOf(state), rows = stageSeats(stages, orients);
            const seatText = o => stages.length > 1
                ? (stages.filter(st => Number.isInteger(seatValue(o, st.id))).map(st => `${st.nome} ${seatValue(o, st.id)}`).join(', ') || 'sem vagas')
                : String(stages.length ? seatValue(o, stages[0].id) || 'sem vagas' : o.vagas_total ?? '—');
            for (const o of orients.slice(0, 6)) { const p = el('span'); const a = el('span', initials(o.nome), `avatar avatar--sm ${color(o.id_professor)}`.trim()); a.setAttribute('aria-hidden', 'true'); p.append(a, `${o.nome} · ${seatText(o)}`); people.append(p); }
            const more = orients.length > 6 ? `e mais ${plural(orients.length - 6, 'orientador', 'orientadores')}` : null;
            const chip = (kind, text) => el('span', text, `chip ${kind === 'ok' ? 'chip--ok' : 'chip--warn'}`);
            const vag = el('span');
            if (stages.length > 1 && t.orientadores) {
                // Uma linha por etapa: "N vagas para M alunos" e o que falta naquela etapa.
                for (const r of rows) { const line = el('span', undefined, 'wz-etapa'); line.append(el('span', `${r.nome}: ${plural(r.vagas, 'vaga', 'vagas')} para ${plural(r.alunos, 'aluno', 'alunos')}`, 'num'), ' ', chip(r.faltam ? 'warn' : 'ok', r.faltam ? `Faltam ${r.faltam}` : 'Vagas para todos')); vag.append(line); }
            } else {
                const s = seats(t.alunos, t.vagas, t.orientadores);
                vag.append(el('span', `${plural(t.vagas, 'vaga', 'vagas')} para ${plural(t.alunos, 'aluno', 'alunos')}`, 'num'), ' ', chip(s.kind, s.kind === 'ok' ? 'Vagas para todos' : s.kind === 'warn' ? `Faltam ${t.alunos - t.vagas}` : 'Sem orientadores'));
            }
            section('r3', 'Orientadores e vagas', 3, [['Orientadores', t.orientadores ? people : 'Nenhum', more], ['Vagas', vag]]);
            const i = state.inscricoes;
            section('r4', 'Inscrições', 4, [['Abertura', i.abre_em ? longDate(i.abre_em) : 'A definir'], ['Encerramento', i.encerra_em ? longDate(i.encerra_em) : 'A definir', i.abre_em && i.encerra_em ? `${plural(days(i.abre_em, i.encerra_em), 'dia', 'dias')} de inscrição` : null],
                ...(i.inscricao_antecipada_em ? [['Inscrição antecipada', longDate(i.inscricao_antecipada_em), 'Só para alunos com vaga garantida']] : []),
                ['Prazos', state.prazos.length ? plural(state.prazos.length, 'prazo', 'prazos') : 'Nenhum (crie em Prazos depois)']]);
            const callout = byId('wz-review-callout'); callout.replaceChildren();
            const pend = pendingList(state.pendencias);
            const body = el('div');
            if (pend.length) {
                callout.className = 'callout callout--warn'; callout.append(icon('triangle-alert'));
                body.append(el('strong', 'Antes de abrir'));
                const ul = el('ul');
                for (const p of pend) { const li = el('li'); const a = el('a', p.text); a.href = `/campaign-new?id=${encodeURIComponent(state.id)}&passo=${p.step}`; a.addEventListener('click', event => { event.preventDefault(); go(p.step); }); li.append(a); ul.append(li); }
                body.append(ul);
            } else {
                callout.className = 'callout callout--advance'; callout.append(icon('info'));
                const quando = new Date(i.abre_em) <= new Date() ? 'Assim que você abrir' : `Em ${longDate(i.abre_em, { weekday: false, year: false })}`;
                body.append(el('strong', 'O que acontece ao abrir'), el('p', `A partir de agora, os alunos de ${listNames(chosen.map(x => x.nome))} passam a ver a campanha e a data de abertura. ${quando}, eles podem escolher o orientador, até ${longDate(i.encerra_em, { weekday: false })}.${i.inscricao_antecipada_em ? ` Os alunos com vaga garantida escolhem antes, a partir de ${longDate(i.inscricao_antecipada_em, { weekday: false, year: false })}.` : ''} Depois de abrir, as mudanças são feitas em Campanhas.`));
            }
            callout.append(body);
            byId('wz-open-label').textContent = openLabel(i.abre_em);
            const open = byId('wz-open'); open.dataset.locked = pend.length ? 'true' : 'false'; open.disabled = busy || pend.length > 0;
            open.setAttribute('aria-describedby', 'wz-review-callout');
        }
        function render() {
            for (const form of forms) form.hidden = Number(form.dataset.step) !== step;
            wizard.classList.toggle('is-review', step === 5);
            if (state) {
                byId('wz-title').textContent = state.nome;
                renderStep1(); renderStep2(); renderOrients(); renderStep4();
                if (step === 5) renderReview();
                copyRows();
            }
            renderStepper(); renderSummary();
        }
        function savedNote() {
            if (!state) return;
            const d = new Date(state.atualizado_em);
            byId('wz-saved').textContent = `Rascunho salvo às ${d.getHours()}h${String(d.getMinutes()).padStart(2, '0')}. Nada fica visível para alunos até você abrir as inscrições.`;
        }
        function adopt(data) {
            state = data;
            const ids = stagesOf(state).map(s => s.id);
            orients = state.orientadores.map(o => normalizeOrient(o, ids));
            savedNote();
        }

        // ---------------------------------------------------- dados de cada passo
        function payload(n) {
            const f = forms[n - 1].elements;
            if (n === 1) {
                const nome = f.nome.value.replace(/\s+/g, ' ').trim();
                if (nome.length < 3) return invalid(f.nome, 'Dê um nome à campanha (pelo menos 3 letras).');
                return { nome, descricao: f.descricao.value.trim() || null };
            }
            if (n === 2) return { turmas: [...forms[1].querySelectorAll('input')].filter(i => i.name === 'turma' && i.checked).map(i => i.value) };
            if (n === 3) {
                const stages = stagesOf(state), active = (state.etapas || []).map(e => e.id), list = [];
                for (const o of orients) {
                    const r = seatsPayload(o, stages, active);
                    if (r.error) return invalid(byId(stages.length > 1 ? `v-${o.id_professor}-${r.stageId}` : `v-${o.id_professor}`), r.error);
                    list.push({ id_professor: o.id_professor, vagas: r.vagas, area: String(o.area || '').trim() || null });
                }
                return { orientadores: list };
            }
            if (n === 4) {
                const a = instant(f.abre_em.value), b = instant(f.encerra_em.value);
                if (a === undefined) return invalid(f.abre_em, 'A data de abertura está incompleta.');
                if (b === undefined) return invalid(f.encerra_em, 'A data de encerramento está incompleta.');
                if (a && b && new Date(b) <= new Date(a)) return invalid(f.encerra_em, 'O encerramento precisa ser depois da abertura.');
                if (!f.inscricao_antecipada_em) return { abre_em: a, encerra_em: b };
                // F4-P (111): opcional; quando preenchida, antes da abertura (o banco confere de novo).
                const ant = instant(f.inscricao_antecipada_em.value);
                if (ant === undefined) return invalid(f.inscricao_antecipada_em, 'A data da inscrição antecipada está incompleta.');
                if (ant && a && new Date(ant) >= new Date(a)) return invalid(f.inscricao_antecipada_em, 'A inscrição antecipada precisa ser antes da abertura das inscrições.');
                return { abre_em: a, encerra_em: b, inscricao_antecipada_em: ant };
            }
            return {};
        }
        // O campo recebe o foco de novo depois de redesenhar o passo (o desenho troca as caixas de vagas).
        let refocus = null;
        function invalid(field, text) { fail(text); field?.focus?.(); refocus = field?.id || null; return null; }
        async function save(extra = {}) {
            const data = payload(step);
            if (!data) return false;
            const body = { ...data, ...extra };
            if (!Object.keys(body).length) return true;
            adopt(await api(base(), { method: 'PUT', body }));
            return true;
        }
        async function guarded(work) {
            if (busy) return;
            fail(''); lock(true);
            try { await work(); } catch (e) { fail(e.message); if (e.status === 409 && state) await reload(); } finally {
                lock(false); render(); if (step === 5 && state) renderReview();
                if (refocus) { byId(refocus)?.focus?.(); refocus = null; }
            }
        }
        async function reload() { try { adopt(await api(base())); } catch { /* o erro anterior já está na tela */ } }
        function go(n) {
            return guarded(async () => {
                if (!state) return;
                const ok = await save(n > (state.passo || 1) ? { passo: n } : {});
                if (!ok) return;
                step = n; setUrl(); render();
                say(`Passo ${n} de 5: ${STEPS[n - 1].nome}.`);
                forms[n - 1].querySelector('h2')?.focus?.();
            });
        }

        // ---------------------------------------------------- ações
        forms[0].elements.nome.addEventListener('input', () => {
            const f = forms[0].elements;
            if (!state && f.codigo.dataset.touched !== 'true') f.codigo.value = codeFromName(`${f.nome.value}`);
        });
        forms[0].elements.codigo.addEventListener('input', () => { forms[0].elements.codigo.dataset.touched = 'true'; });
        forms[0].elements.origem.addEventListener('change', () => { byId('wz-copiar-tudo-field').hidden = !forms[0].elements.origem.value; });
        forms[0].addEventListener('submit', event => { event.preventDefault(); if (state) { go(2); return; } guarded(create); });
        async function create() {
            if (home?.pode_criar !== true) { fail('Sua conta não pode criar campanhas. Peça à coordenação.'); return; }
            const f = forms[0].elements;
            const nome = f.nome.value.replace(/\s+/g, ' ').trim(), codigo = f.codigo.value.trim().toUpperCase(), ano = Number(f.ano.value);
            if (nome.length < 3) { invalid(f.nome, 'Dê um nome à campanha (pelo menos 3 letras).'); return; }
            if (!Number.isInteger(ano) || ano < 2000 || ano > 2100) { invalid(f.ano, 'Informe o ano letivo com 4 dígitos.'); return; }
            if (home?.criacao?.global === false && !home.criacao.anos.includes(ano)) { invalid(f.ano, 'Sua conta só pode criar campanhas nos anos letivos autorizados: ' + home.criacao.anos.join(', ') + '.'); return; }
            if (!CODE.test(codigo)) { invalid(f.codigo, 'O código aceita de 3 a 40 letras sem acento, números, ponto, hífen ou sublinhado.'); return; }
            const origem = UUID.test(f.origem.value) ? f.origem.value : null;
            adopt(await api('/api/campaign-wizard', { method: 'POST', body: { nome, codigo, ano, descricao: f.descricao.value.trim() || null, origem } }));
            let note = 'Rascunho criado.';
            if (origem && byId('wz-copiar-tudo').checked) {
                const r = await api(`${base()}/copiar`, { method: 'POST', body: { partes: ['turmas', 'orientadores', 'prazos', 'inscricoes'] } });
                adopt(r.assistente); note = `Rascunho criado. ${copySummary(r.copia)}`;
            }
            step = 2; setUrl(); byId('wz-drafts-card').hidden = true; render(); say(note);
            forms[1].querySelector('h2')?.focus?.();
        }
        for (const form of forms.slice(1)) {
            form.addEventListener('submit', event => {
                event.preventDefault();
                if (Number(form.dataset.step) === 5) { guarded(openCampaign); return; }
                go(Number(form.dataset.step) + 1);
            });
        }
        for (const form of forms) {
            for (const b of form.querySelectorAll('[data-save]')) b.addEventListener('click', () => guarded(async () => { if (await save()) say(`Rascunho salvo.`); }));
            for (const b of form.querySelectorAll('[data-back]')) b.addEventListener('click', () => go(Math.max(1, step - 1)));
        }
        for (const [id, part] of [['wz-copy-turmas', 'turmas'], ['wz-copy-orientadores', 'orientadores'], ['wz-copy-prazos', 'prazos'], ['wz-copy-janela', 'inscricoes']]) {
            byId(id)?.addEventListener('click', () => guarded(async () => {
                if (!(await save())) return;
                const r = await api(`${base()}/copiar`, { method: 'POST', body: { partes: [part] } });
                adopt(r.assistente); say(copySummary(r.copia));
            }));
        }
        byId('wz-turma-criar')?.addEventListener('click', () => guarded(async () => {
            const etapa = byId('wz-turma-etapa').value, codigo = byId('wz-turma-codigo').value.trim().toUpperCase(), nome = byId('wz-turma-nome').value.replace(/\s+/g, ' ').trim();
            if (!UUID.test(etapa)) { invalid(byId('wz-turma-etapa'), 'Escolha a etapa da turma.'); return; }
            if (!/^[A-Z0-9][A-Z0-9_.-]{1,39}$/.test(codigo)) { invalid(byId('wz-turma-codigo'), 'O código da turma aceita de 2 a 40 letras sem acento e números (ex.: 3C).'); return; }
            if (nome.length < 2) { invalid(byId('wz-turma-nome'), 'Dê um nome à turma (ex.: 3º C).'); return; }
            if (!(await save())) return; // guarda as turmas marcadas antes de criar a nova
            adopt(await api(`${base()}/turmas`, { method: 'POST', body: { etapa, codigo, nome } }));
            byId('wz-turma-codigo').value = ''; byId('wz-turma-nome').value = '';
            say(`Turma ${nome} criada e incluída.`);
        }));
        forms[3].elements.abre_em.addEventListener('input', hintWindow);
        forms[3].elements.encerra_em.addEventListener('input', hintWindow);
        async function openCampaign() {
            if (state.pendencias.length) { fail(pendingList(state.pendencias)[0].text); return; }
            const done = await api(`${base()}/abrir`, { method: 'POST', body: {} });
            const nome = state.nome;
            wizard.hidden = true; byId('wz-saved').textContent = '';
            const box = el('section', undefined, 'callout callout--ok'); box.setAttribute('tabindex', '-1');
            const body = el('div');
            body.append(el('strong', done.estado === 'aberta' ? `${nome}: inscrições abertas` : `${nome}: inscrições agendadas`),
                el('p', done.estado === 'aberta' ? `Os alunos das turmas já podem escolher o orientador, até ${longDate(done.encerra_em)}.` : `As inscrições abrem ${longDate(done.abre_em)} e vão até ${longDate(done.encerra_em)}.`));
            const link = el('a', 'Ir para Campanhas', 'btn btn--sm'); link.href = '/campaign-admin'; body.append(link);
            box.append(icon('circle-check'), body);
            wizard.parentNode.insertBefore(box, wizard);
            state = null; status.textContent = 'Campanha aberta.'; box.focus?.();
            global.history?.replaceState?.(null, '', '/campaign-new');
        }

        function attachPicker() {
            const root = byId('wz-prof-picker');
            if (!global.MetisPicker || !root) return;
            picker = global.MetisPicker.attach(root, {
                label: 'Adicionar orientador', listLabel: 'Professores encontrados',
                note: 'Só aparecem pessoas com perfil de professor. Para incluir alguém de fora, peça à secretaria.',
                search: async (text, { signal }) => {
                    if (!state) throw new Error('Salve o passo 1 primeiro.');
                    const auth = await client.auth.getSession(), session = auth?.data?.session;
                    if (!session?.access_token) throw new Error('Sua sessão expirou. Entre novamente.');
                    const response = await fetch(`/api/busca/professores?campanha=${encodeURIComponent(state.id)}&q=${encodeURIComponent(text)}`, { headers: { Authorization: `Bearer ${session.access_token}` }, signal, cache: 'no-store' });
                    const payload = await response.json().catch(() => ({}));
                    if (!response.ok) throw new Error(response.status === 429 ? 'Muitas buscas em pouco tempo. Aguarde um instante.' : typeof payload.error === 'string' && response.status < 500 ? payload.error : 'A busca está indisponível agora. Tente de novo.');
                    if (!Array.isArray(payload.data?.itens)) throw new Error('A busca está indisponível agora. Tente de novo.');
                    return payload.data;
                },
                onSelect: item => {
                    picker.clear();
                    if (orients.some(o => o.id_professor === item.id)) { say(`${item.rotulo} já está na lista.`); renderOrients(item.id); return; }
                    const stages = stagesOf(state);
                    if (!stages.length) { fail('Escolha as turmas no passo 2 antes de adicionar orientadores: as vagas são definidas por etapa educacional.'); return; }
                    // Uma etapa: 10 vagas, como sempre. Várias: a coordenação diz em quais etapas a pessoa orienta.
                    const one = stages.length === 1;
                    orients.push({ id_professor: item.id, nome: item.rotulo, vagas: one ? { [stages[0].id]: DEFAULT_VAGAS } : {}, legado: null, area: '', apto: true });
                    renderOrients(item.id);
                    say(one ? `${item.rotulo} adicionado com ${DEFAULT_VAGAS} vagas. Ajuste as vagas e salve.`
                        : `${item.rotulo} adicionado. Informe as vagas em cada etapa em que ele orienta, deixe em branco as outras e salve.`);
                },
            });
        }

        // ---------------------------------------------------- carga
        async function boot() {
            attachPicker();
            const params = new URLSearchParams(global.location?.search || '');
            const id = params.get('id');
            if (id && UUID.test(id)) {
                say('Carregando o rascunho…');
                state = { id };
                adopt(await api(base()));
                const wanted = Number(params.get('passo'));
                step = Number.isInteger(wanted) && wanted >= 1 && wanted <= Math.max(state.passo, 1) ? wanted : Math.min(Math.max(state.passo, 1), 5);
                wizard.hidden = false; render(); setUrl(); say(`Rascunho ${state.nome}: passo ${step} de 5.`);
                return;
            }
            home = await api('/api/campaign-wizard');
            const select = forms[0].elements.origem;
            for (const o of home.origens) { const opt = el('option', `${o.nome} (${o.ano_letivo}) · ${plural(o.turmas, 'turma', 'turmas')}, ${plural(o.orientadores, 'orientador', 'orientadores')}`); opt.value = o.id; select.append(opt); }
            if (home.origens.length) { select.value = home.origens[0].id; byId('wz-copiar-tudo-field').hidden = false; }
            forms[0].elements.ano.value = String(home.criacao?.global === false ? home.criacao.anos[0] ?? suggestYear() : suggestYear());
            const drafts = byId('wz-drafts'); drafts.replaceChildren();
            for (const r of home.rascunhos) {
                const item = el('div', undefined, 'list__item'); const main = el('div', undefined, 'list__main');
                main.append(el('strong', r.nome), el('p', `Ano letivo ${r.ano_letivo} · parou no passo ${r.passo} de 5`, 'muted'));
                const link = el('a', 'Continuar', 'btn btn--sm'); link.href = `/campaign-new?id=${encodeURIComponent(r.id)}&passo=${r.passo}`; link.setAttribute('aria-label', `Continuar o rascunho ${r.nome}`);
                item.append(main, link); drafts.append(item);
            }
            byId('wz-drafts-card').hidden = !home.rascunhos.length;
            if (home.pode_criar !== true) { wizard.hidden = true; fail('Sua conta não pode criar campanhas. Peça à coordenação.'); return; }
            wizard.hidden = false; step = 1; render();
            say(home.rascunhos.length ? 'Comece uma campanha nova ou continue um rascunho.' : 'Comece pelo nome e pelo ano letivo.');
        }
        return boot().catch(e => { fail(e.message); });
    }

    async function run() {
        const doc = global.document;
        try {
            if (!global.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
            let ready = null; try { ready = await global.metis.pronto; } catch { /* menu indisponível: o servidor responde */ }
            if (ready?.semAcesso) { doc.getElementById('wz-status').textContent = ''; return; }
            const client = global.metis.cliente;
            if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
            await start(doc, client);
        } catch (e) {
            const box = doc.getElementById('wz-error'); box.textContent = e.message; box.hidden = false; doc.getElementById('wz-status').textContent = ''; box.focus?.();
        }
    }

    const MetisCampaignWizard = Object.freeze({ rules, start });
    if (typeof module === 'object' && module.exports) module.exports = MetisCampaignWizard;
    else {
        global.MetisCampaignWizard = MetisCampaignWizard;
        if (global.document?.getElementById('wizard')) global.metisCampaignWizardReady = run();
    }
})(typeof window !== 'undefined' ? window : globalThis);
