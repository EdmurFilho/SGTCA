'use strict';
// F4-B: página Comparar versões (/compare). O servidor decide quem vê o quê (a mesma regra da prévia, versão por versão)
// e entrega só o texto das duas versões; o diff roda aqui (public/version-diff.js), com limite. O que saiu aparece riscado
// (<del>) e o que entrou sublinhado (<ins>), com legenda, contagem e texto para leitor de tela: a cor nunca é o único sinal.
// Serve ao navegador (roda sozinho) e aos testes (module.exports: start com um ambiente falso).
(function (root) {
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const fmtData = value => {
        const d = new Date(value);
        return Number.isFinite(d.getTime()) ? d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' }).replace('.', '') : '';
    };
    const plural = (n, um, varios) => `${n.toLocaleString('pt-BR')} ${n === 1 ? um : varios}`;

    // Frase para cada situação de texto que o servidor devolve (nunca código técnico na tela).
    function situationMessage(version, limit) {
        const n = `A versão ${version.numero}`;
        switch (version.situacao) {
            case 'pendente': return `${n} ainda está sendo preparada para a comparação. Tente de novo em alguns minutos.`;
            case 'sem_texto': return `${n} não tem texto para comparar: parece ser um PDF escaneado (só imagem). Abra as duas versões na revisão para comparar a olho.`;
            case 'grande_demais': return `${n} é grande demais para comparar aqui (o limite é de ${limit.toLocaleString('pt-BR')} caracteres por versão). Abra as duas versões na revisão.`;
            case 'falhou': return `Não foi possível ler o texto da ${n.slice(2)}. Abra as duas versões na revisão para comparar a olho.`;
            case 'nao_pdf': return `${n} foi enviada em Word. A comparação só funciona com versões em PDF.`;
            default: return null;
        }
    }

    // Um lado do lado a lado: parágrafos com trechos iguais e só o tipo de mudança daquele lado.
    function renderSide(doc, container, paragraphs, kind) {
        const anchors = [];
        const nodes = paragraphs.map(segments => {
            const p = doc.createElement('p');
            for (const seg of segments) {
                if (seg.type === 'eq') { p.append(seg.text); continue; }
                if (seg.type !== kind) continue;
                const mark = doc.createElement(kind);
                mark.setAttribute('data-mudanca', String(seg.change));
                mark.tabIndex = -1;
                const before = doc.createElement('span'); before.className = 'sr-only';
                before.textContent = kind === 'del' ? '[saiu: ' : '[entrou: ';
                const after = doc.createElement('span'); after.className = 'sr-only'; after.textContent = ']';
                mark.append(before, seg.text, after);
                p.append(mark);
                anchors.push(mark);
            }
            return p;
        });
        container.replaceChildren(...nodes);
        return anchors;
    }

    // F4-R2 (I-2): marcas de cada mudança numa única passada (Map id → nós), na ordem do texto: primeiro o lado antigo,
    // depois o novo. Antes, cada mudança percorria todas as marcas (custo mudanças × marcas).
    function indexAnchors(changes, ...sides) {
        const byId = new Map(changes.map(change => [String(change.id), []]));
        for (const side of sides) for (const node of side) byId.get(node.getAttribute('data-mudanca'))?.push(node);
        return changes.map(change => ({ id: change.id, nodes: byId.get(String(change.id)) }));
    }

    function renderList(doc, list, changes) {
        const items = changes.map((change, index) => {
            const li = doc.createElement('li');
            li.className = 'cmp-mudanca';
            li.setAttribute('data-mudanca', String(change.id));
            li.tabIndex = -1;
            const title = doc.createElement('p'); title.className = 'cmp-mudanca__n';
            title.textContent = `Mudança ${index + 1} de ${changes.length}`;
            li.append(title);
            for (const [kind, label, text] of [['del', 'Saiu', change.removed], ['ins', 'Entrou', change.added]]) {
                if (!text) continue;
                const row = doc.createElement('p'); row.className = 'cmp-mudanca__linha';
                const tag = doc.createElement('strong'); tag.textContent = `${label}: `;
                const mark = doc.createElement(kind); mark.textContent = text;
                row.append(tag, mark);
                li.append(row);
            }
            return li;
        });
        list.replaceChildren(...items);
    }

    function start({ window, document, fetch, Diff }) {
        const $ = id => document.getElementById(id);
        const params = new URLSearchParams(window.location.search);
        const projectParam = params.get('project');
        const projectId = projectParam && UUID.test(projectParam) ? projectParam.toLowerCase() : null;
        const state = { client: null, owner: null, professor: false, versions: [], anchors: [], current: -1, mode: 'lado', epoch: 0 };
        const status = text => { $('cmp-status').textContent = text || ''; };
        const error = text => { $('cmp-erro').textContent = text || ''; };

        const paths = {
            list: () => state.professor ? `/api/professor/projetos/${projectId}/versoes` : `/api/aluno/projeto/versoes${projectId ? `?project=${projectId}` : ''}`,
            compare: (a, b) => state.professor
                ? `/api/professor/projetos/${projectId}/versoes/comparar?a=${a}&b=${b}`
                : `/api/aluno/projeto/versoes/comparar?a=${a}&b=${b}${projectId ? `&project=${projectId}` : ''}`,
            back: b => state.professor ? `/advisor-review?project=${projectId}&version=${b}` : `/review?version=${b}${projectId ? `&project=${projectId}` : ''}`,
        };

        async function request(path) {
            const { data: { session } } = await state.client.auth.getSession();
            if (!session?.access_token || !session.user?.id || (state.owner && session.user.id !== state.owner)) throw new Error('Sua sessão mudou. Entre de novo para comparar as versões.');
            state.owner ||= session.user.id;
            let response;
            try { response = await fetch(path, { headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store' }); }
            catch { throw new Error('Sem conexão com o servidor. Confira a internet e tente de novo.'); }
            const payload = await response.json().catch(() => ({}));
            if (response.status === 429) throw new Error('Muitas comparações em pouco tempo. Aguarde um minuto e tente de novo.');
            if (!response.ok) throw new Error(typeof payload.error === 'string' && payload.error ? payload.error : 'Não foi possível comparar as versões agora. Tente de novo.');
            return payload.data;
        }

        function fillSelect(select, chosen) {
            select.replaceChildren(...state.versions.map(v => {
                const option = document.createElement('option');
                option.value = v.id;
                const ready = v.estado === 'pronto' && v.inspecao_estado === 'aprovado';
                option.textContent = `Versão ${v.numero_versao}${v.criado_em ? ` · ${fmtData(v.criado_em)}` : ''}${ready ? '' : ' (ainda em verificação)'}`;
                option.disabled = !ready;
                if (v.id === chosen) option.selected = true;
                return option;
            }));
            select.value = chosen || '';
        }

        function choose() {
            const ready = state.versions.filter(v => v.estado === 'pronto' && v.inspecao_estado === 'aprovado').sort((x, y) => x.numero_versao - y.numero_versao);
            const byId = id => ready.find(v => v.id === id);
            let b = byId((params.get('b') || params.get('version') || '').toLowerCase()) || ready.at(-1);
            let a = byId((params.get('a') || '').toLowerCase());
            if (!a || a === b) a = [...ready].reverse().find(v => v.numero_versao < (b?.numero_versao ?? 0)) || ready.find(v => v !== b);
            return { a: a?.id || '', b: b?.id || '', count: ready.length };
        }

        function showResult(data) {
            const { antes, depois } = data;
            $('cmp-col-antes-titulo').textContent = `Versão ${antes.numero}${antes.enviada_em ? ` · enviada em ${fmtData(antes.enviada_em)}` : ''}`;
            $('cmp-col-depois-titulo').textContent = `Versão ${depois.numero}${depois.enviada_em ? ` · enviada em ${fmtData(depois.enviada_em)}` : ''}`;
            $('cmp-voltar').href = paths.back(depois.id);
            $('cmp-resultado').setAttribute('aria-label', `Comparação entre a versão ${antes.numero} e a versão ${depois.numero}`);
            const problems = [antes, depois].map(v => situationMessage(v, data.limite_caracteres)).filter(Boolean);
            if (problems.length) {
                $('cmp-resultado').hidden = true;
                status('');
                error(problems.join(' '));
                return;
            }
            const result = Diff.compare(antes.texto, depois.texto);
            if (result.status !== 'ok') {
                $('cmp-resultado').hidden = true;
                status('');
                error(result.status === 'grande_demais'
                    ? 'As versões são grandes demais para comparar aqui. Abra as duas versões na revisão.'
                    : result.status === 'mudancas_demais'
                        ? `As duas versões têm mais de ${result.limite.toLocaleString('pt-BR')} mudanças, mais do que dá para mostrar aqui sem travar a página. `
                          + 'Abra as duas versões na revisão para ler cada uma inteira, ou compare versões mais próximas.'
                        : 'As duas versões mudaram demais para mostrar trecho a trecho. Abra as duas na revisão para ler cada uma inteira.');
                return;
            }
            const left = renderSide(document, $('cmp-texto-antes'), result.left, 'del');
            const right = renderSide(document, $('cmp-texto-depois'), result.right, 'ins');
            renderList(document, $('cmp-lista'), result.changes);
            // Navegação por mudança: na ordem do texto, primeiro o que saiu e depois o que entrou de cada mudança.
            state.anchors = indexAnchors(result.changes, left, right);
            state.current = -1;
            $('cmp-resumo').textContent = result.changes.length
                ? `${plural(result.changes.length, 'mudança', 'mudanças')} entre a versão ${antes.numero} e a versão ${depois.numero}: `
                  + `${plural(result.added, 'palavra entrou', 'palavras entraram')} e ${plural(result.removed, 'palavra saiu', 'palavras saíram')}.`
                : `Nenhuma diferença de texto entre a versão ${antes.numero} e a versão ${depois.numero}.`;
            $('cmp-resultado').hidden = false;
            error('');
            status('Comparação pronta.');
            position();
        }

        function position() {
            const total = state.anchors.length;
            $('cmp-posicao').textContent = !total ? 'Sem mudanças' : state.current < 0 ? plural(total, 'mudança', 'mudanças') : `Mudança ${state.current + 1} de ${total}`;
            $('cmp-anterior').disabled = !total || state.current <= 0;
            $('cmp-proxima').disabled = !total || state.current >= total - 1;
        }

        function go(step) {
            const total = state.anchors.length;
            if (!total) return;
            for (const node of document.querySelectorAll('[data-atual]')) node.removeAttribute('data-atual');
            state.current = Math.max(0, Math.min(total - 1, state.current + step));
            const { id, nodes } = state.anchors[state.current];
            const targets = state.mode === 'lista' ? [...document.querySelectorAll(`#cmp-lista [data-mudanca="${id}"]`)] : nodes;
            for (const node of targets) node.setAttribute('data-atual', '');
            const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
            targets[0]?.scrollIntoView?.({ block: 'center', behavior: smooth ? 'smooth' : 'auto' });
            targets[0]?.focus?.({ preventScroll: true });
            position();
        }

        function setMode(mode) {
            state.mode = mode;
            for (const button of document.querySelectorAll('#cmp-modo button')) button.setAttribute('aria-pressed', String(button.getAttribute('data-modo') === mode));
            $('cmp-colunas').hidden = mode !== 'lado';
            $('cmp-lista').hidden = mode !== 'lista';
            state.current = -1; position();
        }

        async function compare() {
            const a = $('cmp-antes').value, b = $('cmp-depois').value;
            error('');
            if (!UUID.test(a) || !UUID.test(b)) { error('Escolha as duas versões que quer comparar.'); return; }
            if (a === b) { error('Escolha duas versões diferentes para comparar.'); return; }
            const stamp = ++state.epoch;
            $('cmp-comparar').disabled = true;
            status('Comparando as versões…');
            try {
                const data = await request(paths.compare(a, b));
                if (stamp !== state.epoch) return;
                const url = new URL(window.location.href);
                url.searchParams.set('a', data.antes.id); url.searchParams.set('b', data.depois.id);
                window.history?.replaceState?.(null, '', `${url.pathname}${url.search}`);
                showResult(data);
            } catch (failure) {
                if (stamp !== state.epoch) return;
                $('cmp-resultado').hidden = true; status(''); error(failure.message);
            } finally {
                if (stamp === state.epoch) $('cmp-comparar').disabled = false;
            }
        }

        $('cmp-form').addEventListener('submit', event => { event.preventDefault(); compare(); });
        $('cmp-anterior').addEventListener('click', () => go(-1));
        $('cmp-proxima').addEventListener('click', () => go(1));
        for (const button of document.querySelectorAll('#cmp-modo button')) button.addEventListener('click', () => setMode(button.getAttribute('data-modo')));

        async function init() {
            if (!window.metis) throw new Error('Não foi possível abrir a comparação. Atualize a página para tentar de novo.');
            let frame = null;
            try { frame = await window.metis.pronto; } catch { /* sem menu: o servidor responde mesmo assim */ }
            if (frame?.semAcesso) return;
            state.client = window.metis.cliente;
            if (!state.client) throw new Error('Não foi possível abrir a comparação. Atualize a página para tentar de novo.');
            // Só escolhe o caminho da API; quem decide o acesso é o servidor.
            state.professor = frame?.perfil?.funcao === 'professor' || params.get('de') === 'orientador';
            if (state.professor && !projectId) throw new Error('Abra a comparação a partir da revisão de uma versão.');
            status('Carregando as versões…');
            const data = await request(paths.list());
            state.versions = (Array.isArray(data?.versoes) ? data.versoes : []).filter(v => v && UUID.test(v.id || '') && Number.isSafeInteger(v.numero_versao))
                .map(v => ({ ...v, id: v.id.toLowerCase() })).sort((x, y) => x.numero_versao - y.numero_versao);
            const { a, b, count } = choose();
            fillSelect($('cmp-antes'), a); fillSelect($('cmp-depois'), b);
            if (count < 2) {
                status('');
                $('cmp-form').hidden = true;
                $('cmp-vazio').hidden = false;
                return;
            }
            status('');
            await compare();
        }

        return init().catch(failure => { status(''); error(failure.message || 'Não foi possível abrir a comparação.'); });
    }

    const api = { start, renderSide, renderList, situationMessage, indexAnchors };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else start({ window: root, document: root.document, fetch: root.fetch.bind(root), Diff: root.MetisVersionDiff });
})(typeof window !== 'undefined' ? window : globalThis);
