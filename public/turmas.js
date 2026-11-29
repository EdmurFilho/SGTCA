'use strict';

window.sgtcaTurmasReady = (async function () {
    const $ = id => document.getElementById(`turmas-${id}`);
    const dialog = $('dialog'), form = $('form'), body = $('dialog-corpo');
    const apiRoot = '/api/turmas';
    const outcomes = { avanco: 'Aprovado → próxima série', repetencia: 'Repetente → mesma série',
        saida: 'Saída da escola', conclusao: 'Conclusão da última série' };
    let catalog, detail, userId, action, busy = false;

    function el(tag, text = '', className = '') {
        const item = document.createElement(tag);
        item.textContent = text;
        item.className = className;
        return item;
    }
    function button(text, onClick) {
        const item = el('button', text, 'btn');
        item.type = 'button';
        item.addEventListener('click', () => { if (!busy) onClick(); });
        return item;
    }
    function options(select, entries, placeholder) {
        const previous = select.value;
        select.replaceChildren();
        if (placeholder !== undefined) select.add(new Option(placeholder, ''));
        for (const [value, label] of entries) select.add(new Option(label, value));
        if (entries.some(([value]) => value === previous)) select.value = previous;
    }
    function selectField(label, entries, placeholder = 'Selecione', required = true) {
        const select = el('select', '', 'select');
        select.required = required;
        options(select, entries, placeholder);
        field(label, select);
        return select;
    }
    function field(label, control) {
        const wrapper = el('label', label, 'stack stack--sm');
        wrapper.append(control);
        body.append(wrapper);
    }
    function series() { return [...catalog.series].sort((a, b) => a.ordem - b.ordem); }
    function turmaPath(id) { return apiRoot + '/' + encodeURIComponent(id); }
    function turmaName(turma) { return turma ? series().find(item => item.codigo === turma.serie_codigo)?.nome ?? turma.nome : 'Turma indisponível'; }
    function activeClasses() { return catalog.turmas.filter(item => item.ativa); }
    function isCurrent(turma) { return turma.vigente ?? turma.ativa; }
    function availableSeries() {
        const existing = new Set(catalog.turmas.map(item => item.serie_codigo));
        return series().filter(item => !existing.has(item.codigo)).map(item => [item.codigo, item.nome]);
    }

    async function api(path, method = 'GET', data) {
        const { data: auth } = await window.metis.cliente.auth.getSession();
        const session = auth?.session;
        if (!session?.access_token || (userId && session.user?.id !== userId)) {
            window.location.assign('/');
            throw new Error('Sessão encerrada.');
        }
        userId = session.user.id;
        const headers = { Authorization: `Bearer ${session.access_token}` };
        if (data !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(path, { method, headers, cache: 'no-store', body: JSON.stringify(data) });
        const payload = await response.json().catch(() => null);
        if (response.status === 401) window.location.assign('/');
        if (response.status === 403 && payload?.code === 'PASSWORD_CHANGE_REQUIRED') window.location.assign('/password');
        if (response.status === 403 && payload?.code === 'MFA_REQUIRED') window.location.assign('/mfa');
        if (!response.ok) throw new Error(response.status < 500 && typeof payload?.error === 'string'
            ? payload.error : 'O serviço está indisponível. Tente novamente.');
        return payload?.data;
    }
    async function run(task, target = $('erro')) {
        if (busy) return;
        busy = true;
        target.textContent = '';
        $('confirmar').disabled = true;
        $('cancelar').disabled = true;
        try { await task(); }
        catch (error) { target.textContent = error.message; }
        finally {
            busy = false;
            $('confirmar').disabled = !action;
            $('cancelar').disabled = false;
        }
    }
    function open(title, label, task) {
        $('dialog-titulo').textContent = title;
        $('dialog-erro').textContent = '';
        $('confirmar').textContent = label;
        $('confirmar').hidden = !task;
        $('confirmar').disabled = busy || !task;
        $('cancelar').textContent = task ? 'Cancelar' : 'Fechar';
        action = task;
        body.replaceChildren();
        if (!dialog.open) dialog.showModal();
    }
    async function save(path, method, data, message, options = {}) {
        const result = await api(path, method, data);
        dialog.close();
        $('status').textContent = message;
        // Em caso de falha na atualização, descarte o estado anterior e preserve a confirmação da gravação.
        detail = null;
        $('detalhe').hidden = true;
        try { await load(options.turma); }
        catch {
            $('lista').replaceChildren();
            $('arquivadas').replaceChildren();
            $('arquivo').hidden = true;
            for (const id of ['nova', 'ordem', 'passagem']) $(id).disabled = true;
            $('erro').textContent = 'Alteração registrada. Atualize a página para consultar os dados.';
        }
    }
    function renderList() {
        const ordem = new Map(series().map(item => [item.codigo, item.ordem]));
        const turmas = [...catalog.turmas].sort((a, b) =>
            (ordem.get(a.serie_codigo) ?? Infinity) - (ordem.get(b.serie_codigo) ?? Infinity)
            || a.nome.localeCompare(b.nome, 'pt-BR'));
        function renderRow(turma) {
            const line = el('li', '', 'turmas-linha');
            const name = el('span', '', 'turmas-nome');
            name.append(el('strong', turmaName(turma)));
            if (!turma.serie_codigo) name.append(el('span', ' · Série a definir', 'muted'));
            const view = button(turma.ativa ? 'Ver alunos' : 'Ver histórico', () => run(() => loadDetail(turma.id, true)));
            view.setAttribute('aria-label', `${view.textContent} de ${turmaName(turma)}`);
            line.append(name);
            if (turma.ativa) line.append(el('span', isCurrent(turma) ? `${turma.total_alunos} matrículas` : 'Etapa indisponível', 'muted'));
            line.append(view);
            return line;
        }
        const active = turmas.filter(item => item.ativa);
        const archived = turmas.filter(item => !item.ativa);
        $('lista').replaceChildren(...active.map(renderRow));
        $('arquivadas').replaceChildren(...archived.map(renderRow));
        $('arquivo').hidden = !archived.length;
        $('vazio').hidden = active.length > 0;
        $('nova').disabled = !catalog.etapas.length || !availableSeries().length;
        $('passagem').disabled = !active.some(item => isCurrent(item) && item.total_alunos > 0);
    }
    async function load(preferredTurma) {
        catalog = await api(apiRoot);
        $('ordem').disabled = !catalog.series.length;
        renderList();
        if (preferredTurma) await loadDetail(preferredTurma);
    }
    async function loadDetail(id, focus = false) {
        $('detalhe').hidden = true;
        detail = null;
        const turma = await api(turmaPath(id));
        detail = turma;
        const canMove = turma.ativa && turma.serie_codigo;
        $('detalhe-titulo').textContent = turmaName(turma);
        $('arquivar').hidden = !turma.ativa || turma.alunos.length > 0;
        $('matricular').hidden = !isCurrent(turma) || !turma.alunos_disponiveis.length;
        $('reativar').hidden = turma.ativa || !catalog.etapas.some(item => item.id === turma.id_etapa);
        $('alunos-vazio').hidden = turma.alunos.length > 0;
        $('alunos').replaceChildren(...turma.alunos.map(aluno => {
            const line = el('li', '', 'turmas-linha');
            line.append(el('span', aluno.nome, 'turmas-nome'));
            if (!aluno.ativo) line.append(el('span', 'Conta desativada', 'muted'));
            else if (canMove && moveDestinations(turma).length) {
                const move = button('Trocar turma', () => moveStudent(turma, aluno));
                move.setAttribute('aria-label', `Trocar turma de ${aluno.nome}`);
                line.append(move);
            }
            return line;
        }));
        const history = turma.historico ?? [];
        $('historico').hidden = !history.length;
        $('historico').open = !turma.ativa;
        const dates = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' });
        $('matriculas-encerradas').replaceChildren(...history.map(row => {
            const line = el('li', '', 'turmas-linha');
            const period = dates.format(new Date(row.inicio_em)) + ' – ' + dates.format(new Date(row.fim_em));
            line.append(el('span', row.nome, 'turmas-nome'), el('span', period, 'muted'));
            return line;
        }));
        $('detalhe').hidden = false;
        if (focus) $('detalhe-titulo').focus();
    }
    function moveDestinations(turma) {
        return activeClasses().filter(item => isCurrent(item) && item.id !== turma.id);
    }
    function moveStudent(turma, aluno) {
        open('Trocar turma', 'Confirmar troca', () => save(`${turmaPath(turma.id)}/trocar`, 'POST',
            { id_aluno: aluno.id, id_turma_destino: destination.value }, 'Turma do aluno atualizada.', { turma: turma.id }));
        body.append(el('p', aluno.nome));
        const destination = selectField('Turma de destino', moveDestinations(turma).map(item => [item.id, turmaName(item)]));
        destination.focus();
    }

    $('nova').addEventListener('click', () => {
        open('Nova turma', 'Criar turma', () => save(apiRoot, 'POST',
            { id_etapa: etapa.value, serie_codigo: serie.value }, 'Turma criada.'));
        const serie = selectField('Série escolar', availableSeries());
        const etapa = selectField('Etapa do TCA', catalog.etapas.map(item => [item.id, item.nome]));
        if (catalog.etapas.length === 1) etapa.value = catalog.etapas[0].id;
        serie.focus();
    });
    $('ordem').addEventListener('click', () => {
        const ordered = series();
        open('Ordenar séries', 'Salvar ordem', () => save(`${apiRoot}/series/ordem`, 'PATCH',
            { series: ordered.map(item => item.codigo) }, 'Ordem das séries atualizada.'));
        body.append(el('p', 'A passagem de ano usa esta ordem para identificar a próxima série e a série de conclusão.'));
        const list = el('ol');
        body.append(list);
        function renderOrder(focusCode, direction) {
            list.replaceChildren(...ordered.map((serie, index) => {
                const line = el('li');
                const row = el('div', '', 'turmas-linha');
                row.append(el('span', serie.nome, 'turmas-nome'));
                for (const [label, offset] of [['Subir', -1], ['Descer', 1]]) {
                    const target = index + offset;
                    const move = button(label, () => {
                        [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
                        renderOrder(serie.codigo, offset);
                    });
                    move.setAttribute('aria-label', `${label} ${serie.nome}`);
                    move.disabled = target < 0 || target >= ordered.length;
                    row.append(move);
                }
                line.append(row);
                if (serie.codigo === focusCode) {
                    const buttons = row.querySelectorAll('button');
                    requestAnimationFrame(() => {
                        const preferred = buttons[direction < 0 ? 0 : 1];
                        (preferred.disabled ? buttons[direction < 0 ? 1 : 0] : preferred).focus();
                    });
                }
                return line;
            }));
        }
        renderOrder();
    });
    $('arquivar').addEventListener('click', () => {
        const turma = detail;
        open('Arquivar turma', 'Arquivar turma', () => save(turmaPath(turma.id), 'DELETE', undefined, 'Turma arquivada.'));
        body.append(el('p', `Arquivar ${turmaName(turma)}? O histórico de matrículas ficará preservado.`));
        $('cancelar').focus();
    });
    $('reativar').addEventListener('click', () => {
        const turma = detail;
        open('Reativar turma', 'Reativar turma', () => save(apiRoot, 'POST',
            { id_etapa: turma.id_etapa, serie_codigo: turma.serie_codigo }, 'Turma reativada.', { turma: turma.id }));
        body.append(el('p', `Reativar ${turmaName(turma)} para novas matrículas?`));
        $('cancelar').focus();
    });
    $('matricular').addEventListener('click', () => {
        const turma = detail;
        open('Matricular aluno', 'Confirmar matrícula', () => save(`${turmaPath(turma.id)}/matricular`, 'POST',
            { id_aluno: student.value }, 'Matrícula registrada.', { turma: turma.id }));
        body.append(el('p', turmaName(turma)));
        const student = selectField('Aluno', turma.alunos_disponiveis.map(aluno => [aluno.id, aluno.nome]));
        student.focus();
    });
    function chooseClasses() {
        const selected = new Map();
        open('Registrar passagem de ano', 'Consultar matrículas', async () => {
            const turmas = [...selected].filter(([, input]) => input.checked).map(([id]) => id);
            if (!turmas.length) throw new Error('Selecione pelo menos uma turma.');
            const snapshot = await api(`${apiRoot}/passagem/prever`, 'POST', { turmas });
            if (!snapshot.alunos.length) throw new Error('As turmas selecionadas não têm matrículas vigentes.');
            editResults(turmas, snapshot);
        });
        body.append(el('p', 'Selecione as turmas de origem. Todas as matrículas vigentes dessas turmas serão incluídas.'));
        for (const serie of series()) {
            const turma = activeClasses().find(item => isCurrent(item) && item.serie_codigo === serie.codigo && item.total_alunos > 0);
            if (!turma) continue;
            const row = el('label', '', 'turmas-opcao');
            const input = el('input');
            input.type = 'checkbox';
            input.checked = turma.id === detail?.id;
            selected.set(turma.id, input);
            row.append(input, el('span', `${turmaName(turma)} · ${turma.total_alunos} matrículas`));
            body.append(row);
        }
    }

    function editResults(turmas, snapshot) {
        const byId = new Map(catalog.turmas.map(turma => [turma.id, turma]));
        const decisions = new Map(snapshot.alunos.map(aluno => [aluno.id_vinculo, aluno.ativo ? '' : 'saida']));
        function canPass(aluno) {
            return aluno.resultado === 'conclusao' || Boolean(aluno.id_destino && (aluno.nome_destino || byId.has(aluno.id_destino)));
        }
        function choices(aluno) {
            if (!aluno.ativo) return [['saida', outcomes.saida]];
            const result = canPass(aluno) ? [[aluno.resultado, outcomes[aluno.resultado]]] : [];
            return [...result, ['repetencia', outcomes.repetencia], ['saida', outcomes.saida]];
        }
        function edit() {
            open('Resultados da passagem de ano', 'Revisar passagem', review);
            body.append(el('p', 'Marque todos como aprovados e ajuste as exceções antes de revisar.'));
            const controls = new Map();
            body.append(button('Marcar todos como aprovados', () => {
                let missing = false;
                for (const aluno of snapshot.alunos) {
                    if (!aluno.ativo) continue;
                    const value = canPass(aluno) ? aluno.resultado : '';
                    decisions.set(aluno.id_vinculo, value);
                    controls.get(aluno.id_vinculo).value = value;
                    if (!value) missing = true;
                }
                $('dialog-erro').textContent = missing ? 'Há alunos sem próxima turma disponível. Cadastre a turma ou informe outro resultado.' : '';
            }));
            for (const aluno of snapshot.alunos) {
                const row = el('label', '', 'turmas-linha turmas-resultados');
                const input = el('select', '', 'select');
                input.required = true;
                options(input, choices(aluno), 'Selecione o resultado');
                input.value = decisions.get(aluno.id_vinculo);
                input.addEventListener('change', () => decisions.set(aluno.id_vinculo, input.value));
                controls.set(aluno.id_vinculo, input);
                row.append(el('span', `${aluno.nome} · ${aluno.nome_turma ?? turmaName(byId.get(aluno.id_turma))}`, 'turmas-nome'));
                if (!aluno.ativo) row.append(el('span', 'Conta desativada', 'muted'));
                row.append(input);
                body.append(row);
            }
        }
        function review() {
            if (snapshot.alunos.some(aluno => !decisions.get(aluno.id_vinculo))) throw new Error('Informe o resultado de todos os alunos.');
            const alunos = snapshot.alunos.map(({ id_vinculo }) => ({ id_vinculo, resultado: decisions.get(id_vinculo) }));
            open('Revisar passagem de ano', 'Confirmar passagem', () => save(`${apiRoot}/passagem/confirmar`, 'POST',
                { turmas, alunos, versao: snapshot.versao }, 'Passagem de ano registrada.'));
            const list = el('ul', '', 'turmas-lista');
            for (const [index, aluno] of snapshot.alunos.entries()) {
                const { resultado } = alunos[index];
                const origin = aluno.nome_turma ?? turmaName(byId.get(aluno.id_turma));
                const effect = resultado === 'avanco' ? aluno.nome_destino ?? turmaName(byId.get(aluno.id_destino))
                    : resultado === 'repetencia' ? origin : 'Acesso desativado';
                const row = el('li', '', 'turmas-linha');
                row.append(el('strong', aluno.nome, 'turmas-nome'), el('span', `${origin} · ${outcomes[resultado]} · ${effect}`));
                list.append(row);
            }
            body.append(list, el('p', 'A confirmação registra os resultados de todas as turmas selecionadas. Em caso de saída ou conclusão, o acesso do aluno será desativado.'),
                button('Voltar aos resultados', edit));
            $('cancelar').focus();
        }
        edit();
    }

    $('passagem').addEventListener('click', chooseClasses);

    $('cancelar').addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (action) run(action, $('dialog-erro'));
    });
    try {
        const ready = await window.metis.pronto;
        if (ready?.semAcesso) return;
        await load();
        $('status').textContent = '';
    } catch (error) {
        $('status').textContent = '';
        $('erro').textContent = error.message;
    }
})();
