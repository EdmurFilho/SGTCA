'use strict';
// Coordenação: modelos de avaliação (critérios, escala, equações, casas decimais) com teste antes de salvar.
// Todo cálculo e validação acontece no servidor; esta tela só monta a definição e mostra o retorno como texto.
window.sgtcaEvaluationModelsReady = (async function () {
  const $ = id => document.getElementById(id);
  const error = $('mod-error'), status = $('mod-status'), editor = $('mod-editor'), list = $('mod-list');
  const POS = [['orientador', 'Orientador'], ['especialista', 'Especialista'], ['terceiro', 'Terceiro membro']];
  const MESSAGES = {
    EQUACAO_INVALIDA_CARACTERE: 'A equação tem um caractere não permitido.',
    EQUACAO_INVALIDA_NUMERO: 'Há um número inválido na equação (use até 4 casas decimais, com vírgula).',
    EQUACAO_VARIAVEL_DESCONHECIDA: 'A equação usa uma variável que não existe',
    EQUACAO_INVALIDA_PARENTESES: 'Os parênteses da equação não fecham corretamente.',
    EQUACAO_INVALIDA_SEQUENCIA: 'A equação tem operadores ou valores fora de ordem.',
    EQUACAO_INVALIDA_FINAL: 'A equação termina de forma incompleta.',
    EQUACAO_INVALIDA_SEPARADOR: 'Use ";" só para separar argumentos de min(), max(), media(), mediap() ou mediana().',
    EQUACAO_INVALIDA_FUNCAO: 'Após min, max ou media é preciso abrir parênteses.',
    EQUACAO_INVALIDA_ARGUMENTOS: 'Uma função tem argumentos demais (máximo 20) ou mediap() não recebeu pares valor;peso.',
    EQUACAO_INVALIDA_PROFUNDIDADE: 'A equação tem parênteses demais um dentro do outro.',
    EQUACAO_INVALIDA_TAMANHO: 'A equação está vazia ou longa demais.',
    EQUACAO_INVALIDA_ESTRUTURA: 'A equação não forma uma conta válida.',
    EQUACAO_DIVISAO_ZERO: 'A equação divide por zero em algum caso (por exemplo, quando uma nota é 0).',
    MODELO_EQUACAO_AVALIADOR_FORA_DA_ESCALA: 'A nota do avaliador sai da escala (abaixo de 0 ou acima da nota máxima) com algumas notas',
    MODELO_EQUACAO_AVALIADOR_INDEFINIDA: 'A nota do avaliador não pode ser calculada com algumas notas (por exemplo, divisão por zero)',
    MODELO_EQUACAO_FINAL_AUSENCIA: 'A nota final precisa funcionar quando um membro falta (ausente não é substituído). Use media(), mediap(), mediana(), min() ou max(), que ignoram ausentes',
    MODELO_EQUACAO_FINAL_INDEFINIDA: 'A nota final não pode ser calculada com algumas notas (por exemplo, divisão por zero)',
    EQUACAO_PESO_INVALIDO: 'Em mediap(), cada peso deve ser um número maior ou igual a zero.',
    MODELO_EQUACAO_FINAL_FORA_DA_ESCALA: 'A nota final sai da escala (abaixo de 0 ou acima da nota máxima) com algumas notas',
    MODELO_CRITERIOS_INVALIDOS: 'Revise os critérios: nome obrigatório e único, nota máxima e peso entre 0,01 e 1000.',
    MODELO_ESCALA_INVALIDA: 'Revise a nota máxima, as casas decimais e o arredondamento.',
    MODELO_NOME_INVALIDO: 'O nome do modelo deve ter de 3 a 120 caracteres.',
    MODELO_CASO_NOTA_INVALIDA: 'Uma nota do exemplo está fora da faixa do critério',
    MODELO_CASO_INVALIDO: 'O exemplo está incompleto.',
    MODELO_ENTRADA_INVALIDA: 'A definição do modelo está incompleta.',
  };
  let client, owner, models = [], editing = null, busy = false;

  function node(tag, text, className) { const n = document.createElement(tag); if (text != null) n.textContent = String(text); if (className) n.className = className; return n; }
  function showError(m) { error.textContent = m || ''; error.hidden = !m; if (m) error.focus?.(); }
  const br = n => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 4 });
  function explain(e) {
    if (!e?.codigo) return 'Não foi possível validar o modelo.';
    const base = MESSAGES[e.codigo] || 'O modelo é inválido.';
    const detail = e.detalhe ? (e.codigo === 'MODELO_CRITERIOS_INVALIDOS' ? ` (critério ${e.detalhe})` : `: ${String(e.detalhe).replace('.', ',')}`) : '';
    return base + (base.endsWith('.') && detail ? '' : detail) + (base.endsWith('.') ? '' : '.');
  }
  function clearPrivate(message) { clearTimeout(liveTimer); models = []; editing = null; list.replaceChildren(); editor.hidden = true; status.textContent = ''; showError(message); }
  async function request(method, path, body) {
    const r = await client.auth.getSession(), s = r.data?.session;
    if (r.error || !s?.access_token || (owner && owner !== s.user?.id)) { clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); throw new Error('sessão'); }
    owner = s.user.id;
    const res = await fetch(path, { method, cache: 'no-store', headers: { Authorization: `Bearer ${s.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    let payload = null; try { payload = await res.json(); } catch { /* sem corpo */ }
    if (res.status === 401) { clearPrivate('Sua sessão expirou. Entre novamente.'); throw new Error('sessão'); }
    if (res.status === 403) { clearPrivate('Sua conta não pode gerenciar modelos de avaliação.'); throw new Error('acesso'); }
    if (!res.ok) throw new Error(typeof payload?.error === 'string' && res.status < 500 ? payload.error : 'Não foi possível concluir. Tente novamente.');
    return payload.data;
  }

  // ---------- critérios ----------
  const critBox = $('mod-criteria');
  function addCriterion(c = {}) {
    if (critBox.children.length >= 20) return;
    const row = node('div', null, 'crit-row crit-row--var');
    const v = node('span', '', 'crit-row__var mono mono--sm');
    const field = (label, type, value, attrs = {}) => { const w = node('div'); const l = node('label', null, 'field'); const i = node('input', null, 'input'); i.type = type; i.value = value ?? '';
      Object.assign(i, attrs); l.append(node('span', label, 'label'), i); w.append(l); return [w, i]; };
    const [wn, n] = field('Nome', 'text', c.nome, { maxLength: 160 });
    const [wd, d] = field('Descrição (opcional)', 'text', c.descricao, { maxLength: 1000 });
    const [wm, m] = field('Nota máxima', 'number', c.nota_maxima ?? 10, { min: '0.01', max: '1000', step: '0.01' });
    const [wp, p] = field('Peso (opcional)', 'number', c.peso ?? 1, { min: '0.01', max: '1000', step: '0.01' });
    const del = node('button', 'Remover', 'btn btn--sm btn--danger-soft'); del.type = 'button';
    del.addEventListener('click', () => { if (critBox.children.length > 1) { row.remove(); renumber(); } });
    row.append(v, wn, wd, wm, wp, del); row._fields = { n, d, m, p };
    critBox.append(row); renumber();
  }
  function renumber() { [...critBox.children].forEach((row, i) => { row.children[0].textContent = 'c' + (i + 1); }); renderCases(); }
  function criteria() {
    return [...critBox.children].map(row => ({ nome: row._fields.n.value.trim(), descricao: row._fields.d.value.trim() || null,
      nota_maxima: Number(row._fields.m.value), peso: Number(row._fields.p.value) }));
  }
  function definition() {
    return { nome: $('mod-name').value.trim(), criterios: criteria(), equacao_avaliador: $('mod-eq-eval').value.trim(),
      equacao_final: $('mod-eq-final').value.trim(), casas_decimais: Number($('mod-decimals').value),
      arredondamento: $('mod-rounding').value, nota_maxima: Number($('mod-max').value) };
  }

  // ---------- presets (só preenchem a equação, que continua editável) ----------
  // F2-F: modelos guiados. Cada fórmula pronta vem com uma frase do que faz; escolher preenche a fórmula, que continua
  // editável. Editar à mão desmarca a escolha (a fórmula vira "própria").
  const EVAL_PRESETS = [
    ['Média simples', 'A nota do membro é a média das notas dos critérios.', cs => `(${cs.map((_, i) => 'c' + (i + 1)).join(' + ')}) / ${cs.length}`],
    ['Média ponderada pelos pesos', 'Critérios com peso maior contam mais na nota do membro.', cs => `(${cs.map((_, i) => `c${i + 1}*p${i + 1}`).join(' + ')}) / (${cs.map((_, i) => `p${i + 1}`).join(' + ')})`],
    ['Proporcional à nota máxima', 'Leva cada critério para a escala do resultado e pondera pelos pesos. Boa quando os critérios têm notas máximas diferentes.', cs => `(${cs.map((c, i) => `c${i + 1}/${br(c.nota_maxima)}*p${i + 1}`).join(' + ')}) / (${cs.map((_, i) => `p${i + 1}`).join(' + ')}) * ${br(Number($('mod-max').value) || 10)}`],
    ['Soma das notas', 'Soma os critérios. Use quando as notas máximas dos critérios somam a nota máxima do resultado.', cs => cs.map((_, i) => 'c' + (i + 1)).join(' + ')],
  ];
  const FINAL_PRESETS = [
    ['Média dos membros', 'Média de orientador, especialista e terceiro membro. Quem faltar fica de fora da conta.', () => 'media(orientador;especialista;terceiro)'],
    ['Orientador com peso 2', 'O orientador vale o dobro de cada um dos outros dois.', () => 'mediap(orientador;2;especialista;1;terceiro;1)'],
    ['Mediana', 'Fica a nota do meio: a mais alta e a mais baixa não puxam o resultado.', () => 'mediana(orientador;especialista;terceiro)'],
  ];
  const presetInputs = { eval: [], final: [] };
  function presetGroup(kind, box, list, field, make) {
    for (const [label, sentence, build] of list) {
      const wrap = node('label', null, 'preset'), radio = node('input'); radio.type = 'radio'; radio.name = `mod-preset-${kind}`; radio.value = label;
      radio.addEventListener('change', () => { if (radio.checked) { $(field).value = make(build); syncPresets(); live(); } });
      const words = node('span'); words.append(node('strong', label), node('small', sentence)); wrap.append(radio, words); box.append(wrap);
      presetInputs[kind].push([radio, () => make(build)]);
    }
  }
  presetGroup('eval', $('mod-presets-eval'), EVAL_PRESETS, 'mod-eq-eval', build => build(criteria()));
  presetGroup('final', $('mod-presets-final'), FINAL_PRESETS, 'mod-eq-final', build => build());
  const squash = value => String(value || '').replace(/\s+/g, '');
  function syncPresets() {
    for (const [kind, field] of [['eval', 'mod-eq-eval'], ['final', 'mod-eq-final']])
      for (const [radio, make] of presetInputs[kind]) radio.checked = squash(make()) === squash($(field).value);
  }

  // ---------- passos do assistente ----------
  let step = 1;
  function goTo(n) {
    step = Math.max(1, Math.min(4, n));
    for (let i = 1; i <= 4; i++) { const section = $(`mod-step-${i}`); if (section) section.hidden = i !== step; }
    for (const button of document.querySelectorAll?.('#mod-steps [data-step]') || []) {
      const k = Number(button.dataset.step);
      button.className = `stepper__step${k === step ? ' is-current' : k < step ? ' is-done' : ''}`;
      if (k === step) button.setAttribute('aria-current', 'step'); else button.removeAttribute?.('aria-current');
    }
    $('mod-prev').hidden = step === 1; $('mod-next').hidden = step === 4; $('mod-save').hidden = step !== 4;
    if (step === 2 && !$('mod-eq-eval').value.trim()) { const first = presetInputs.eval[0]; if (first) { first[0].checked = true; $('mod-eq-eval').value = first[1](); live(); } }
    syncPresets();
  }
  $('mod-prev').addEventListener('click', () => goTo(step - 1));
  $('mod-next').addEventListener('click', () => goTo(step + 1));
  for (const button of document.querySelectorAll?.('#mod-steps [data-step]') || []) button.addEventListener('click', () => goTo(Number(button.dataset.step)));

  // ---------- teste ao vivo ----------
  // Usa o mesmo cálculo do servidor (/test), sem salvar. Espera a pessoa parar de digitar, não repete o mesmo pedido e
  // nunca corre dois ao mesmo tempo (o limite da avaliação é por conta).
  let liveTimer = null, liveLast = '', liveRunning = false, liveAgain = false;
  function autoCases() {
    const cs = criteria(); if (!cs.length) return [];
    const at = f => Object.fromEntries(cs.map((c, i) => [`c${i + 1}`, Math.round((Number(c.nota_maxima) || 0) * f * 100) / 100]));
    return [Object.fromEntries(POS.map(([p]) => [p, at(1)])), Object.fromEntries(POS.map(([p]) => [p, at(0.5)]))];
  }
  function live() { clearTimeout(liveTimer); if (!editor.hidden) liveTimer = setTimeout(runLive, 900); }
  async function runLive() {
    if (editor.hidden || !client) return;
    if (liveRunning || busy) { liveAgain = true; return; }
    const def = definition(); if (def.nome.length < 3) def.nome = 'Modelo em edição';
    if (!def.equacao_avaliador || !def.equacao_final) return;
    const own = cases(), payload = { definicao: def, casos: own.some(c => Object.keys(c).length) ? own : autoCases() };
    const key = JSON.stringify(payload); if (key === liveLast) return;
    liveRunning = true; liveLast = key;
    try { showTest(await request('POST', '/api/board/evaluation-models/test', payload), payload.casos !== own); }
    catch (e) { if (!['sessão', 'acesso'].includes(e.message)) { liveLast = ''; $('mod-test-result').replaceChildren(node('p', e.message, 'muted')); } }
    finally { liveRunning = false; if (liveAgain) { liveAgain = false; live(); } }
  }
  editor.addEventListener('input', event => { if (event?.target?.id === 'mod-eq-eval' || event?.target?.id === 'mod-eq-final') syncPresets(); live(); });
  editor.addEventListener('change', () => live());

  // ---------- exemplos de teste ----------
  const SHORT = ['Orient.', 'Espec.', 'Terceiro']; // na ordem de POS; o nome completo vai no rótulo de cada campo
  const scoped = (scope, text) => { const th = node('th', text); th.scope = scope; return th; };
  const casesBox = $('mod-cases'); let caseValues = [{}];
  function readCases() {
    caseValues = [...casesBox.children].map(box => {
      const out = {};
      for (const input of box.querySelectorAll('input')) { (out[input.dataset.pos] ||= {})[input.dataset.var] = input.value; }
      return out;
    });
  }
  function renderCases() {
    if (casesBox.children.length) readCases();
    casesBox.replaceChildren();
    const cs = criteria();
    caseValues.forEach((values, idx) => {
      const box = node('div', null, 'case table-wrap'); box.append(node('strong', `Exemplo ${idx + 1}`));
      // Uma linha por critério e uma coluna por membro: cabe na largura do cartão com qualquer número de critérios.
      const table = node('table', null, 'table'); const head = node('tr'); head.append(scoped('col', 'Critério'));
      for (const text of SHORT) head.append(scoped('col', text));
      table.append(head);
      cs.forEach((c, i) => {
        const tr = node('tr'); tr.append(scoped('row', `c${i + 1}${c.nome ? ' · ' + c.nome : ''}`));
        for (const [pos, label] of POS) { const td = node('td'); const input = node('input', null, 'input'); input.type = 'number'; input.step = '0.01'; input.min = '0';
          input.dataset.pos = pos; input.dataset.var = 'c' + (i + 1); input.value = values?.[pos]?.['c' + (i + 1)] ?? ''; input.setAttribute('aria-label', `${label}, critério c${i + 1}`);
          td.append(input); tr.append(td); }
        table.append(tr);
      });
      box.append(table); casesBox.append(box);
    });
  }
  function cases() {
    readCases();
    return caseValues.map(c => Object.fromEntries(POS.map(([pos]) => [pos, c[pos] && Object.values(c[pos]).some(v => v !== '')
      ? Object.fromEntries(Object.entries(c[pos]).map(([k, v]) => [k, v === '' ? null : Number(v)])) : null]).filter(([, v]) => v)));
  }
  const fmt = (v, casas) => v == null ? '—' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
  function showTest(r, automatic = false) {
    const box = $('mod-test-result'); box.replaceChildren();
    if (!r.valido) { box.append(node('p', explain(r.erro), 'callout callout--danger')); return false; }
    box.append(node('p', 'As fórmulas funcionam, inclusive com notas zero, máximas e com um membro ausente.', 'callout callout--ok'));
    const casas = Number($('mod-decimals').value);
    // O nome do exemplo ocupa uma linha própria: as quatro notas cabem na coluna estreita sem rolar de lado.
    const table = node('table', null, 'table test-table'); const h = node('tr');
    for (const t of [...SHORT, 'Final']) h.append(scoped('col', t));
    table.append(h);
    const wide = (tag, text, cls) => { const tr = node('tr'), cell = tag === 'th' ? scoped('rowgroup', text) : node('td', text); if (cls) cell.className = cls; cell.colSpan = 4; tr.append(cell); table.append(tr); };
    r.casos.forEach((c, i) => {
      wide('th', automatic ? (i === 0 ? 'Tudo no máximo' : 'Tudo na metade') : `Exemplo ${i + 1}`, 'test-table__case');
      if (c.erro) { wide('td', explain(c.erro), 'bad'); return; }
      const tr = node('tr'); for (const [pos] of POS) tr.append(node('td', fmt(c.avaliadores?.[pos], casas)));
      tr.append(node('td', fmt(c.nota_final, casas), 'test-table__final')); table.append(tr);
      if (c.nota_final == null) wide('td', 'Preencha as notas dos três membros para ver a nota final.', 'muted');
    });
    box.append(table); return true;
  }

  // ---------- lista, edição, salvar ----------
  function openEditor(m) {
    editing = m ? { id_familia: m.id_familia, versao: m.versao } : null;
    $('mod-editor-title').textContent = m ? `Nova versão de "${m.nome}" (atual: v${m.versao})` : 'Novo modelo';
    $('mod-name').value = m?.nome || ''; critBox.replaceChildren(); caseValues = [{}]; casesBox.replaceChildren();
    for (const c of (m?.criterios || [{ nome: '', nota_maxima: 10, peso: 1 }])) addCriterion(c);
    $('mod-max').value = m?.nota_maxima ?? 10; $('mod-decimals').value = String(m?.casas_decimais ?? 1); $('mod-rounding').value = m?.arredondamento || 'baixo';
    $('mod-eq-eval').value = m?.equacao_avaliador || ''; $('mod-eq-final').value = m?.equacao_final || 'media(orientador;especialista;terceiro)';
    $('mod-reason').value = ''; $('mod-test-result').replaceChildren(); editor.hidden = false; liveLast = '';
    $('mod-list-box') && ($('mod-list-box').hidden = true); goTo(1); $('mod-name').focus?.(); live();
  }
  function renderList() {
    list.replaceChildren();
    if (!models.length) { const tr = node('tr'), td = node('td', 'Nenhum modelo ainda. Crie o primeiro com “Novo modelo”.', 'muted'); td.colSpan = 5; tr.append(td); list.append(tr); }
    for (const m of models) {
      const tr = node('tr');
      const name = node('td'); name.append(node('strong', `${m.nome} · v${m.versao}`), node('span', `Nota máxima ${br(m.nota_maxima)}, ${m.casas_decimais} ${m.casas_decimais === 1 ? 'casa decimal' : 'casas decimais'}`, 'model-formula'));
      const crit = node('td', m.criterios.map(c => c.nome).join(', '));
      const presetName = (presets, eq, args) => presets.find(([, , build]) => squash(build(args)) === squash(eq))?.[0];
      const evalCell = node('td'); evalCell.append(node('span', presetName(EVAL_PRESETS, m.equacao_avaliador, m.criterios) || 'Fórmula própria'), node('code', m.equacao_avaliador, 'model-formula'));
      const finalCell = node('td'); finalCell.append(node('span', presetName(FINAL_PRESETS, m.equacao_final) || 'Fórmula própria'), node('code', m.equacao_final, 'model-formula'));
      const action = node('td', null, 't-right'), b = node('button', 'Criar nova versão', 'btn btn--sm'); b.type = 'button'; b.addEventListener('click', () => openEditor(m)); action.append(b);
      tr.append(name, crit, evalCell, finalCell, action); list.append(tr);
    }
  }
  async function load() { models = await request('GET', '/api/board/evaluation-models'); renderList(); status.textContent = ''; }
  async function run(fn) {
    if (busy) return; busy = true; showError('');
    for (const id of ['mod-test', 'mod-save']) $(id).disabled = true;
    try { await fn(); } catch (e) { if (!error.textContent) showError(e.message); }
    finally { busy = false; for (const id of ['mod-test', 'mod-save']) $(id).disabled = false; }
  }
  $('mod-add').addEventListener('click', () => addCriterion());
  $('mod-add-case').addEventListener('click', () => { readCases(); if (caseValues.length < 10) { caseValues.push({}); casesBox.replaceChildren(); renderCases(); } });
  critBox.addEventListener('change', () => renderCases());
  $('mod-new').addEventListener('click', () => openEditor(null));
  $('mod-cancel').addEventListener('click', () => { editor.hidden = true; editing = null; clearTimeout(liveTimer); if ($('mod-list-box')) $('mod-list-box').hidden = false; });
  $('mod-test').addEventListener('click', () => run(async () => {
    showTest(await request('POST', '/api/board/evaluation-models/test', { definicao: definition(), casos: cases() }));
  }));
  $('mod-save').addEventListener('click', () => run(async () => {
    const reason = $('mod-reason').value.trim();
    if (reason.length < 10) throw new Error('Informe o motivo da alteração (pelo menos 10 caracteres).');
    const check = await request('POST', '/api/board/evaluation-models/test', { definicao: definition(), casos: [] });
    if (!showTest(check)) throw new Error('Corrija o modelo antes de salvar.');
    await request('POST', '/api/board/evaluation-models', { definicao: definition(), motivo: reason,
      ...(editing ? { id_familia: editing.id_familia, versao_esperada: editing.versao } : {}) });
    editor.hidden = true; editing = null; clearTimeout(liveTimer); if ($('mod-list-box')) $('mod-list-box').hidden = false; status.textContent = 'Modelo salvo.'; await load(); status.textContent = 'Modelo salvo.';
  }));
  window.addEventListener?.('pagehide', () => clearPrivate(''));
  try {
    // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). A página não busca /api/config nem cria outro cliente.
    if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    let ready = null; try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
    if (ready?.semAcesso) { status.textContent = ''; return; }
    client = window.metis.cliente;
    if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    client.auth.onAuthStateChange?.((event, s) => { if (owner && (event === 'SIGNED_OUT' || s?.user?.id !== owner)) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    await load();
  } catch (e) { status.textContent = ''; if (!error.textContent) showError(e.message); }
})();
