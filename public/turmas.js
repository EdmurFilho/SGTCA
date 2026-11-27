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
        item.addEventListener('click', onClick);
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
    function cycles() { return [...catalog.ciclos].sort((a, b) => b.ano - a.ano); }
    function turmaPath(id) { return `${apiRoot}/${encodeURIComponent(id)}`; }
    function turmaName(turma) { return series().find(item => item.codigo === turma.serie_codigo)?.nome ?? turma.nome; }
    function cycleName(ciclo) { return ciclo.nome || String(ciclo.ano); }
    function activeIn(ciclo) { return catalog.turmas.filter(item => item.ativa && item.id_ciclo === ciclo); }
    function availableSeries(ciclo) {
        const existing = new Set(activeIn(ciclo).map(item => item.serie_codigo));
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
        try { await load(options.ciclo || (options.usarIdComoCiclo ? result?.id : undefined), options.turma); }
        catch {
            $('lista').replaceChildren();
            for (const id of ['nova', 'ordem', 'ano', 'ciclo']) $(id).disabled = true;
            $('erro').textContent = 'Alteração registrada. Atualize a página para consultar os dados.';
        }
    }
    function renderList() {
        const ordem = new Map(series().map(item => [item.codigo, item.ordem]));
        const turmas = activeIn($('ciclo').value).sort((a, b) =>
            (ordem.get(a.serie_codigo) ?? Infinity) - (ordem.get(b.serie_codigo) ?? Infinity)
            || a.nome.localeCompare(b.nome, 'pt-BR'));
        $('lista').replaceChildren(...turmas.map(turma => {
            const line = el('li', '', 'turmas-linha');
            const name = el('span', '', 'turmas-nome');
            name.append(el('strong', turmaName(turma)));
            if (!turma.serie_codigo) name.append(el('span', ' · Série a definir', 'muted'));
            const view = button('Ver alunos', () => run(() => loadDetail(turma.id, true)));
            view.setAttribute('aria-label', `Ver alunos de ${turmaName(turma)}`);
            line.append(name, el('span', `${turma.total_alunos} matrículas`, 'muted'), view);
            return line;
        }));
        $('vazio').hidden = turmas.length > 0;
        $('nova').disabled = !$('ciclo').value || !catalog.etapas.length || !availableSeries($('ciclo').value).length;
    }
    async function load(preferredCycle, preferredTurma) {
        catalog = await api(apiRoot);
        const ciclo = preferredCycle || $('ciclo').value || cycles().find(item => item.vigente)?.id;
        options($('ciclo'), cycles().map(item => [item.id, cycleName(item)]));
        if (catalog.ciclos.some(item => item.id === ciclo)) $('ciclo').value = ciclo;
        $('ciclo').disabled = !catalog.ciclos.length;
        $('ano').disabled = false;
        $('ordem').disabled = !catalog.series.length;
        renderList();
        if (preferredTurma) await loadDetail(preferredTurma);
    }
    async function loadDetail(id, focus = false) {
        $('detalhe').hidden = true;
        detail = null;
        const turma = await api(turmaPath(id));
        if (turma.id_ciclo !== $('ciclo').value) return;
        detail = turma;
        const cycle = catalog.ciclos.find(item => item.id === turma.id_ciclo);
        const hasNextYear = cycles().some(item => item.ano === cycle.ano + 1);
        const canMove = turma.vigente ?? (turma.ativa && cycle.vigente && turma.serie_codigo);
        $('detalhe-titulo').textContent = turmaName(turma);
        $('arquivar').hidden = !turma.ativa || turma.alunos.length > 0;
        $('classificar').hidden = !turma.ativa || !!turma.serie_codigo;
        $('classificar').disabled = !availableSeries(turma.id_ciclo).length;
        $('matricular').hidden = !canMove || !turma.alunos_disponiveis.length;
        const canRollover = turma.ativa && turma.serie_codigo && turma.alunos.length > 0;
        $('passagem').hidden = !canRollover || !hasNextYear;
        $('passagem-aviso').hidden = !canRollover || hasNextYear;
        $('passagem-aviso').textContent = `Cadastre o ano letivo de ${cycle.ano + 1} para registrar a passagem de ano.`;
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
        $('detalhe').hidden = false;
        if (focus) $('detalhe-titulo').focus();
    }
    function moveDestinations(turma) {
        return activeIn(turma.id_ciclo).filter(item => item.id !== turma.id && (item.vigente ?? item.serie_codigo));
    }
    function moveStudent(turma, aluno) {
        open('Trocar turma', 'Confirmar troca', () => save(`${turmaPath(turma.id)}/trocar`, 'POST',
            { id_aluno: aluno.id, id_turma_destino: destination.value }, 'Turma do aluno atualizada.', { turma: turma.id }));
        body.append(el('p', aluno.nome));
        const destination = selectField('Turma de destino', moveDestinations(turma).map(item => [item.id, turmaName(item)]));
        destination.focus();
    }

    $('ano').addEventListener('click', () => {
        open('Novo ano letivo', 'Criar ano letivo', () => save(`${apiRoot}/ciclos`, 'POST',
            { ano: Number(year.value) }, 'Ano letivo disponível.', { usarIdComoCiclo: true }));
        const year = el('input', '', 'input');
        year.type = 'number';
        year.required = true;
        year.min = '2000';
        year.max = '2100';
        field('Ano letivo', year);
        year.focus();
    });
    $('nova').addEventListener('click', () => {
        const ciclo = $('ciclo').value;
        open('Nova turma', 'Criar turma', () => save(apiRoot, 'POST',
            { id_ciclo: ciclo, id_etapa: etapa.value, serie_codigo: serie.value }, 'Turma criada.'));
        body.append(el('p', cycleName(catalog.ciclos.find(item => item.id === ciclo))));
        const serie = selectField('Série escolar', availableSeries(ciclo));
        const etapa = selectField('Etapa do TCA', catalog.etapas.map(item => [item.id, item.nome]));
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
    $('classificar').addEventListener('click', () => {
        const turma = detail;
        open('Definir série', 'Salvar série', () => save(turmaPath(turma.id), 'PATCH',
            { serie_codigo: serie.value }, 'Série definida.', { turma: turma.id }));
        const serie = selectField('Série escolar', availableSeries(turma.id_ciclo));
        serie.focus();
    });
    $('matricular').addEventListener('click', () => {
        const turma = detail;
        open('Matricular aluno', 'Confirmar matrícula', () => save(`${turmaPath(turma.id)}/matricular`, 'POST',
            { id_aluno: student.value }, 'Matrícula registrada.', { turma: turma.id }));
        body.append(el('p', turmaName(turma)));
        const student = selectField('Aluno', turma.alunos_disponiveis.map(aluno => [aluno.id, aluno.nome]));
        student.focus();
    });
    $('passagem').addEventListener('click', () => {
        const turma = detail;
        const currentCycle = catalog.ciclos.find(item => item.id === turma.id_ciclo);
        const nextCycles = cycles().filter(item => item.ano === currentCycle.ano + 1);
        const ordered = series();
        const index = ordered.findIndex(item => item.codigo === turma.serie_codigo);
        const graduating = index === ordered.length - 1;
        const steps = new Map([
            ['avanco', ordered[index + 1]],
            ['repetencia', ordered[index]],
        ]);
        const unidade = catalog.etapas.find(item => item.id === turma.id_etapa)?.id_unidade;
        const decisions = new Map();
        let cycleId = nextCycles.length === 1 ? nextCycles[0].id : '';

        function getDestinations() {
            const sameUnit = new Set(catalog.etapas.filter(item => item.id_unidade === unidade).map(item => item.id));
            const eligible = activeIn(cycleId).filter(item => sameUnit.has(item.id_etapa));
            return new Map([...steps].map(([result, serie]) =>
                [result, eligible.find(item => item.serie_codigo === serie?.codigo)]));
        }

        function edit() {
            open('Registrar passagem de ano', 'Revisar passagem', review);
            body.append(el('p', `${turmaName(turma)} · ${cycleName(currentCycle)}`));
            const cycleChoice = selectField('Ano letivo de destino', nextCycles.map(item => [item.id, cycleName(item)]));
            cycleChoice.value = cycleId;
            const warning = el('p', '', 'muted');
            body.append(warning);
            const rows = el('div', '', 'stack turmas-resultados');
            body.append(rows);

            function renderDecisions() {
                rows.replaceChildren();
                const destinations = getDestinations();
                const missing = [...steps].filter(([key, serie]) => serie && !destinations.get(key))
                    .map(([, serie]) => serie.nome);
                warning.textContent = cycleId && missing.length ?
                    `Cadastre as turmas de destino para liberar avanço ou repetência. Turmas pendentes: ${missing.join(', ')}.` : '';
                for (const aluno of turma.alunos) {
                    const choices = [];
                    if (aluno.ativo) {
                        for (const [key, destination] of destinations) {
                            if (destination) choices.push([key, outcomes[key]]);
                        }
                    }
                    choices.push(['saida', outcomes.saida]);
                    if (graduating) choices.push(['conclusao', outcomes.conclusao]);
                    const input = el('select', '', 'select');
                    input.required = true;
                    options(input, choices, 'Selecione o resultado');
                    if (choices.some(([key]) => key === decisions.get(aluno.id))) input.value = decisions.get(aluno.id);
                    else decisions.delete(aluno.id);
                    input.addEventListener('change', () => decisions.set(aluno.id, input.value));
                    const row = el('label', '', 'turmas-linha');
                    row.append(el('span', aluno.nome, 'turmas-nome'));
                    if (!aluno.ativo) row.append(el('span', 'Conta desativada', 'muted'));
                    row.append(input);
                    rows.append(row);
                }
            }
            cycleChoice.addEventListener('change', () => {
                cycleId = cycleChoice.value;
                renderDecisions();
            });
            renderDecisions();
            cycleChoice.focus();
        }

        function review() {
            const destinations = getDestinations();
            const alunos = turma.alunos.map(aluno => {
                const resultado = decisions.get(aluno.id);
                return { id_aluno: aluno.id, resultado, id_turma_destino: destinations.get(resultado)?.id ?? null };
            });
            open('Revisar passagem de ano', 'Confirmar passagem', () => save(`${turmaPath(turma.id)}/passagem`, 'POST',
                { id_ciclo: cycleId, alunos }, 'Passagem de ano registrada.', { turma: turma.id }));
            body.append(el('p', `${turmaName(turma)} · ${cycleName(currentCycle)} → ${cycleName(nextCycles.find(item => item.id === cycleId))}`));
            const list = el('ul', '', 'turmas-lista');
            for (const [i, aluno] of turma.alunos.entries()) {
                const result = alunos[i].resultado;
                const destination = destinations.get(result);
                const effect = destination ? turmaName(destination) : 'Acesso desativado';
                const row = el('li', '', 'turmas-linha');
                row.append(el('strong', aluno.nome, 'turmas-nome'), el('span', `${outcomes[result]} · ${effect}`));
                list.append(row);
            }
            body.append(list, el('p', 'A confirmação encerra as matrículas de origem. Em caso de saída ou conclusão, o acesso do aluno será desativado automaticamente.'),
                button('Voltar aos resultados', edit));
            $('cancelar').focus();
        }

        edit();
    });
    $('ciclo').addEventListener('change', () => {
        detail = null;
        $('detalhe').hidden = true;
        $('status').textContent = '';
        renderList();
    });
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
