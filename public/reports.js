'use strict';
// Relatórios da coordenação (065). Tudo é escrito com textContent; a exportação CSV usa ";" (Excel em português),
// BOM UTF-8 e neutraliza células que começam com = + - @ (injeção de fórmula em planilhas).
window.sgtcaReportsReady = (async function () {
  const $ = id => document.getElementById(id);
  const error = $('rep-error'), status = $('rep-status'), output = $('rep-output'), generated = $('rep-generated');
  const campaignSelect = $('rep-campaign'), yearInput = $('rep-year');
  const TABS = {
    enrollments: { title: 'Inscrições e vagas', campaign: true },
    registrations: { title: 'Inscrições (uma a uma)', campaign: true },
    boards: { title: 'Bancas e notas', campaign: true },
    places: { title: 'Bancas por local', campaign: true },
    closing: { title: 'Fechamento da campanha', campaign: true },
    archive: { title: 'Acervo', campaign: false },
    minutes: { title: 'Ata da banca', campaign: true },
  };
  let client, owner, busy = false, tab = 'enrollments';
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; };
  const when = v => { if (v == null) return ''; const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }); };
  const grade = (v, places) => typeof v === 'number' && Number.isFinite(v)
    ? v.toLocaleString('pt-BR', { minimumFractionDigits: Number.isSafeInteger(places) ? places : 0, maximumFractionDigits: Number.isSafeInteger(places) ? places : 2 }) : '';
  const yes = v => v ? 'sim' : 'não';
  const LABEL = {
    projeto: { inscrito: 'inscrito', em_producao: 'em produção', enviado_banca: 'com a banca', ajustes_requeridos: 'ajustes pós-banca', aprovado: 'aprovado' },
    banca: { sem_banca: 'sem banca', preparada: 'preparada', enviada: 'enviada' },
    situacao: { reprovado: 'reprovado', revogado: 'revogado' },
    estado: { rascunho: 'rascunho', publicado: 'publicado', retirado: 'retirado', excluido: 'excluído' },
    origem: { historico: 'histórico', sgtca: 'do sistema' },
  };
  const label = (group, v) => (v == null ? '' : (LABEL[group][v] || String(v)));
  function showError(m) { error.textContent = m || ''; if (m) error.focus?.(); }
  const printMode = on => { document.body?.classList?.toggle?.('imprime-ata', on); };
  function clearPrivate(m) { output.replaceChildren(); printMode(false); minutesPicker?.clear?.(); generated.textContent = ''; status.textContent = ''; showError(m); }

  async function request(path) {
    const r = await client.auth.getSession(), s = r.data?.session;
    if (r.error || !s?.access_token || (owner && owner !== s.user?.id)) { clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); throw Object.assign(new Error('sessão'), { handled: true }); }
    owner = s.user.id;
    const res = await fetch(path, { cache: 'no-store', headers: { Authorization: `Bearer ${s.access_token}` } });
    let payload = null; try { payload = await res.json(); } catch { /* sem corpo */ }
    if (res.status === 401) { clearPrivate('Sua sessão expirou. Entre novamente.'); throw Object.assign(new Error('sessão'), { handled: true }); }
    if (!res.ok) throw new Error(typeof payload?.error === 'string' && res.status < 500 ? payload.error : 'Não foi possível gerar o relatório. Tente novamente.');
    return payload?.data;
  }

  // CSV: separador ";", tudo entre aspas, sem fórmulas.
  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  }
  function toCsv(headers, rows) { return '﻿' + [headers, ...rows].map(r => r.map(csvCell).join(';')).join('\r\n'); }
  // B4: mesma tabela em .xlsx (textos nunca viram fórmula; números ficam numéricos).
  function download(name, headers, rows, format = 'csv') {
    const URLApi = window.URL;
    if (!URLApi?.createObjectURL || typeof Blob === 'undefined') { showError('Seu navegador não permite baixar o arquivo.'); return; }
    let blob;
    if (format === 'xlsx') {
      if (!window.sgtcaXlsx) { showError('A exportação para Excel não carregou. Recarregue a página.'); return; }
      blob = new Blob([window.sgtcaXlsx.build({ sheet: name.replace(/\.csv$/, '').slice(0, 31), headers, rows })], { type: window.sgtcaXlsx.MIME });
      name = name.replace(/\.csv$/, '.xlsx');
    } else blob = new Blob([toCsv(headers, rows)], { type: 'text/csv;charset=utf-8' });
    const url = URLApi.createObjectURL(blob);
    const a = node('a'); a.href = url; a.download = name; document.body?.append?.(a); a.click?.(); a.remove?.();
    setTimeout(() => URLApi.revokeObjectURL(url), 1000);
  }
  // F2-I: o fechamento reúne vários relatórios em um .xlsx com uma aba para cada; cada aba segue a regra de texto nunca virar fórmula.
  function downloadBook(name, sheets) {
    const URLApi = window.URL;
    if (!URLApi?.createObjectURL || typeof Blob === 'undefined') { showError('Seu navegador não permite baixar o arquivo.'); return; }
    if (!window.sgtcaXlsx) { showError('A exportação para Excel não carregou. Recarregue a página.'); return; }
    const url = URLApi.createObjectURL(new Blob([window.sgtcaXlsx.build({ sheets })], { type: window.sgtcaXlsx.MIME }));
    const a = node('a'); a.href = url; a.download = name; document.body?.append?.(a); a.click?.(); a.remove?.();
    setTimeout(() => URLApi.revokeObjectURL(url), 1000);
  }
  function summary(items) {
    const dl = node('dl', null, 'report-summary');
    for (const [k, v] of items) { const d = node('div', null, 'card stat'); d.append(node('dt', k, 'stat__label'), node('dd', v == null || v === '' ? '—' : v, 'stat__value num')); dl.append(d); }
    return dl;
  }
  // opts.right: índices das colunas numéricas (alinhadas à direita, algarismos tabulares); opts.note: aviso abaixo do título.
  function table(title, file, headers, rows, opts = {}) {
    const right = new Set(opts.right || []), cellClass = i => (right.has(i) ? 't-right num' : (opts.num || []).includes(i) ? 'num' : null);
    const box = node('section');
    const head = node('div', null, 'row row--between row--wrap');
    head.append(node('h3', title, 'h-sub'));
    if (rows.length) {
      const b = node('button', 'Exportar CSV', 'btn btn--sm'); b.type = 'button'; b.addEventListener('click', () => download(file, headers, rows));
      const x = node('button', 'Exportar Excel', 'btn btn--sm'); x.type = 'button'; x.addEventListener('click', () => download(file, headers, rows, 'xlsx'));
      const both = node('div', null, 'row row--wrap'); both.append(b, x); head.append(both);
    }
    box.append(head);
    if (opts.note) box.append(node('p', opts.note, 'callout callout--warn'));
    if (!rows.length) { box.append(node('p', opts.empty || 'Nada a mostrar.', 'muted')); return box; }
    const wrap = node('div', null, 'table-wrap table-wrap--scroll'), t = node('table', null, `table table--flow${opts.tableClass ? ` ${opts.tableClass}` : ''}`), thead = node('thead'), tr = node('tr'), tbody = node('tbody');
    headers.forEach((h, i) => { const th = node('th', h, cellClass(i)); th.scope = 'col'; tr.append(th); });
    thead.append(tr);
    for (const r of rows) { const row = node('tr'); r.forEach((c, i) => row.append(node('td', c, cellClass(i)))); tbody.append(row); }
    t.append(thead, tbody); wrap.append(t); box.append(wrap);
    return box;
  }
  const slug = () => { const c = campaigns.find(x => x.id === campaignSelect.value); return (c?.codigo || 'campanha').replace(/[^A-Za-z0-9_.-]/g, '_'); };
  // F3-G: gráficos de barras horizontais feitos à mão (HTML e CSS, sem biblioteca). Cada barra tem o número escrito ao lado
  // e o quadro "Ver os números" repete tudo em tabela, então a leitura não depende de cor nem de ver o desenho.
  // cfg.parts: [{ name, tone }] (uma ou mais partes empilhadas); cfg.rows: [{ label, values: [n, ...] }].
  const MAX_BARS = 15;
  function chart(title, file, cfg) {
    const parts = cfg.parts, all = cfg.rows, rows = all.slice(0, cfg.limit || MAX_BARS);
    const sum = r => r.values.reduce((a, b) => a + b, 0), max = Math.max(1, ...rows.map(sum));
    const headers = [cfg.rowName || 'Item', ...parts.map(p => p.name), ...(parts.length > 1 ? ['Total'] : [])];
    const data = all.map(r => [r.label, ...r.values, ...(parts.length > 1 ? [sum(r)] : [])]);
    const box = node('figure', null, 'hbars card'); const body = node('div', null, 'card__body stack');
    const head = node('div', null, 'row row--between row--wrap');
    head.append(node('h3', title, 'h-sub'));
    if (all.length) {
      const c = node('button', 'Baixar números (CSV)', 'btn btn--sm'); c.type = 'button'; c.addEventListener('click', () => download(file, headers, data));
      const x = node('button', 'Baixar números (Excel)', 'btn btn--sm'); x.type = 'button'; x.addEventListener('click', () => download(file, headers, data, 'xlsx'));
      const both = node('div', null, 'row row--wrap'); both.append(c, x); head.append(both);
    }
    body.append(head);
    if (cfg.note) body.append(node('p', cfg.note, 'muted'));
    if (!all.length) { body.append(node('p', cfg.empty || 'Nada a mostrar.', 'muted')); box.append(body); return box; }
    if (parts.length > 1) {
      const lg = node('ul', null, 'hbars__legend');
      for (const p of parts) { const li = node('li'); const sw = node('span', null, `hbars__swatch hbars__seg--${p.tone}`); sw.setAttribute('aria-hidden', 'true'); li.append(sw, node('span', p.name)); lg.append(li); }
      body.append(lg);
    }
    const ol = node('ol', null, 'hbars__list'); ol.setAttribute('aria-label', title);
    for (const r of rows) {
      const li = node('li', null, 'hbars__row'), track = node('span', null, 'hbars__track'); track.setAttribute('aria-hidden', 'true');
      r.values.forEach((v, k) => { if (!(v > 0)) return; const seg = node('i', null, `hbars__seg--${r.tone || parts[k].tone}`); const w = `${Math.max(1.5, v / max * 100).toFixed(2)}%`; if (seg.style?.setProperty) seg.style.setProperty('--w', w); else seg['--w'] = w; track.append(seg); });
      const text = cfg.text ? cfg.text(r) : (parts.length > 1 ? parts.map((p, k) => `${r.values[k]} ${p.name.toLowerCase()}`).join(' · ') : String(r.values[0]));
      li.append(node('span', r.label, 'hbars__label'), track, node('span', text, 'hbars__num num'));
      ol.append(li);
    }
    body.append(ol);
    if (all.length > rows.length) body.append(node('p', `Mostrando ${rows.length} de ${all.length}. Os números completos estão no quadro abaixo e na exportação.`, 'muted'));
    const det = node('details', null, 'hbars__nums'); det.append(node('summary', 'Ver os números deste gráfico'));
    const wrap = node('div', null, 'table-wrap table-wrap--scroll'), t = node('table', null, 'table table--flow'), thead = node('thead'), tr = node('tr'), tbody = node('tbody');
    headers.forEach((h, k) => { const th = node('th', h, k ? 't-right num' : null); th.scope = 'col'; tr.append(th); });
    thead.append(tr);
    for (const r of data) { const row = node('tr'); r.forEach((c, k) => row.append(node('td', c, k ? 't-right num' : null))); tbody.append(row); }
    t.append(thead, tbody); wrap.append(t); det.append(wrap); body.append(det);
    box.append(body);
    box.chartSheet = { sheet: cfg.sheet || title, headers, rows: data };
    return box;
  }
  // Exporta tudo da aba atual em um só Excel, uma aba por quadro (mesmo gerador do fechamento).
  function bookBar(file, sheets) {
    const bar = node('div', null, 'row row--between row--wrap'), b = node('button', 'Exportar tudo desta aba (Excel)', 'btn btn--sm'); b.type = 'button'; b.id = 'rep-book-download';
    b.addEventListener('click', () => downloadBook(file, sheets.filter(x => x.rows.length)));
    bar.append(node('p', 'Um arquivo Excel com uma aba para cada quadro.', 'muted'), b);
    return bar;
  }
  const countBy = (list, key) => { const m = new Map(); for (const x of list) { const k = key(x); m.set(k, (m.get(k) || 0) + 1); } return m; };

  const ST_HEAD = ['Etapa', 'Ofertas', 'Vagas', 'Inscritos', 'Livres'];
  const stRows = d => d.etapas.map(e => [e.etapa, e.ofertas, e.capacidade ?? 0, e.inscritos ?? 0, e.livres ?? 0]);
  const OF_HEAD = ['Orientador', 'Etapa', 'Vagas', 'Inscritos', 'Livres', 'Oferta ativa', 'Área de interesse'];
  const ofRows = d => d.ofertas.map(o => [o.professor, o.etapa, o.capacidade, o.inscritos, o.livres, yes(o.ativa), o.area || '']);
  const NO_HEAD = ['Aluno', 'Turma'];
  const noRows = d => d.sem_inscricao.map(a => [a.aluno, a.turma]);
  function renderEnrollments(d) {
    const guaranteed = Number.isSafeInteger(d.resumo.vagas_garantidas) ? [['Com vaga garantida', d.resumo.vagas_garantidas]] : [];
    const r = d.resumo, n = x => (Number.isFinite(x) ? x : 0);
    const gEtapa = chart('Vagas por etapa', `grafico-vagas-por-etapa-${slug()}.csv`, { sheet: 'Gráfico vagas por etapa', rowName: 'Etapa',
      parts: [{ name: 'Inscritos', tone: 'advance' }, { name: 'Vagas livres', tone: 'muted' }], rows: d.etapas.map(e => ({ label: String(e.etapa), values: [n(e.inscritos), n(e.livres)] })),
      text: x => `${x.values[0]} de ${x.values[0] + x.values[1]} vagas ocupadas`, empty: 'Nenhuma etapa com vagas nesta campanha.' });
    const gAlunos = chart('Situação dos alunos elegíveis', `grafico-situacao-alunos-${slug()}.csv`, { sheet: 'Gráfico situação dos alunos', rowName: 'Situação',
      parts: [{ name: 'Alunos', tone: 'advance' }], rows: [['Inscritos', n(r.inscritos), 'ok'], ['Sem inscrição', n(r.sem_inscricao), 'warn'], ['Cancelados', n(r.cancelados), 'danger']].map(([label, v, tone]) => ({ label, values: [v], tone })),
      text: x => `${x.values[0]} de ${n(r.elegiveis)} elegíveis` });
    const porProf = new Map();
    for (const o of d.ofertas) { const a = porProf.get(o.professor) || [0, 0]; a[0] += n(o.inscritos); a[1] += n(o.livres); porProf.set(o.professor, a); }
    const gProf = chart('Vagas por orientador', `grafico-vagas-por-orientador-${slug()}.csv`, { sheet: 'Gráfico vagas por orientador', rowName: 'Orientador',
      parts: [{ name: 'Inscritos', tone: 'advance' }, { name: 'Vagas livres', tone: 'muted' }], rows: [...porProf].map(([label, v]) => ({ label: String(label), values: v })).sort((a, b) => (b.values[0] + b.values[1]) - (a.values[0] + a.values[1])),
      text: x => `${x.values[0]} de ${x.values[0] + x.values[1]} vagas ocupadas`, empty: 'Nenhuma oferta nesta campanha.' });
    const sheets = [{ sheet: 'Resumo', headers: ['Item', 'Valor'], rows: [['Elegíveis', r.elegiveis], ['Inscritos', r.inscritos], ['Sem inscrição', r.sem_inscricao], ['Cancelados', r.cancelados], ['Vagas', r.vagas], ['Vagas livres', r.vagas_livres], ...guaranteed].map(x => [x[0], x[1] ?? '']) },
      { sheet: 'Vagas por etapa', headers: ST_HEAD, rows: stRows(d) }, { sheet: 'Vagas por orientador', headers: OF_HEAD, rows: ofRows(d) }, { sheet: 'Sem inscrição', headers: NO_HEAD, rows: noRows(d) }];
    output.replaceChildren(
      summary([['Elegíveis', r.elegiveis], ['Inscritos', r.inscritos], ['Sem inscrição', r.sem_inscricao], ['Cancelados', r.cancelados], ['Vagas', r.vagas], ['Vagas livres', r.vagas_livres], ...guaranteed.filter(x => x[1] > 0)]),
      bookBar(`relatorio-inscricoes-e-vagas-${slug()}.xlsx`, sheets),
      gEtapa, gAlunos, gProf,
      table('Vagas por etapa', `vagas-por-etapa-${slug()}.csv`, ST_HEAD, stRows(d)),
      table('Vagas por orientador', `vagas-por-orientador-${slug()}.csv`, OF_HEAD, ofRows(d)),
      table(`Alunos elegíveis sem inscrição${d.sem_inscricao_truncado ? ' (primeiros 1000)' : ''}`, `sem-inscricao-${slug()}.csv`, NO_HEAD, noRows(d)));
    // F2-G: lembrete a quem não se inscreveu, logo acima da lista (public/enrollment-reminder.js; o servidor decide tudo).
    const list = output.lastElementChild, slot = node('div'); slot.id = 'rep-reminder';
    if (list && window.SgtcaEnrollmentReminder && list.insertBefore) { list.insertBefore(slot, list.children?.[1] || null); void window.SgtcaEnrollmentReminder.mount(slot, { campaignId: d.campanha?.id || campaignSelect.value, client }); }
  }
  // F1-D (073): uma linha por inscrição. Horários vêm do banco já em Brasília ("DD/MM/AAAA HH:MM:SS"); o texto livre
  // (motivo) só entra por textContent e, na exportação, pelas mesmas proteções contra fórmula do CSV e do .xlsx.
  const STATE = { confirmada: 'confirmada', cancelada: 'cancelada' };
  const whenSeconds = v => { if (v == null) return ''; const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(',', ''); };
  const localOr = (text, iso) => (typeof text === 'string' && text ? text : whenSeconds(iso));
  // Data do arquivo (AAAA-MM-DD, Brasília) a partir do horário de geração.
  function fileDate(d) {
    const m = typeof d.gerado_em_local === 'string' && d.gerado_em_local.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (m) return `${m[3]}-${m[2]}-${m[1]}`;
    const t = new Date(d.gerado_em);
    return Number.isNaN(t.getTime()) ? 'sem-data' : t.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  }
  function note(i) {
    const parts = [];
    // F4-P (111): só a marca da coordenação; nunca o motivo (que não é registrado).
    if (i.vaga_garantida === true) parts.push('Vaga garantida');
    if (Number.isSafeInteger(i.substitui_ordem)) parts.push(`Reinscrição pela coordenação (substitui a nº ${i.substitui_ordem})`);
    if (i.reativada_em_local) parts.push(`Reativada pela coordenação em ${i.reativada_em_local}`);
    return parts.join('; ');
  }
  const REG_HEAD = ['Ordem', 'Confirmada em (Brasília)', 'Aluno', 'Turma', 'Orientador', 'Etapa', 'Situação', 'Cancelada em (Brasília)', 'Motivo do cancelamento', 'Observação'];
  const regRows = d => d.inscricoes.map(i => [i.ordem, localOr(i.confirmada_em_local, i.confirmada_em), i.aluno, i.turma || '', i.orientador, i.etapa, STATE[i.estado] || String(i.estado ?? ''),
    localOr(i.cancelada_em_local, i.cancelada_em), i.motivo_restrito ? 'sem acesso' : (i.motivo_cancelamento || ''), note(i)]);
  function renderRegistrations(d) {
    const r = d.resumo, list = d.inscricoes;
    const porEtapa = new Map();
    for (const i of list) { const a = porEtapa.get(i.etapa) || [0, 0]; a[i.estado === 'cancelada' ? 1 : 0] += 1; porEtapa.set(i.etapa, a); }
    const gReg = chart('Inscrições por etapa', `grafico-inscricoes-por-etapa-${slug()}.csv`, { sheet: 'Gráfico inscrições por etapa', rowName: 'Etapa',
      parts: [{ name: 'Confirmadas', tone: 'advance' }, { name: 'Canceladas', tone: 'danger' }], rows: [...porEtapa].map(([label, v]) => ({ label: String(label), values: v })),
      note: d.truncado ? `O gráfico conta só as ${list.length} inscrições listadas (limite por consulta).` : null, empty: 'Nenhuma inscrição nesta campanha.' });
    output.replaceChildren(
      summary([['Inscrições', r.total], ['Confirmadas', r.confirmadas], ['Canceladas', r.canceladas], ...(Number.isSafeInteger(d.vagas_garantidas) && d.vagas_garantidas > 0 ? [['Com vaga garantida', d.vagas_garantidas]] : [])]),
      table('Inscrições em ordem de chegada', `inscricoes-${slug()}-${fileDate(d)}.csv`,
        REG_HEAD, regRows(d),
        { right: [0], num: [1, 7], tableClass: 'rep-list', empty: 'Nenhuma inscrição nesta campanha.',
          note: d.truncado ? `Mostrando as primeiras ${list.length} de ${r.total} inscrições (limite por consulta). A exportação também traz só estas linhas.` : null }),
      gReg);
  }
  const BD_HEAD = ['Aluno', 'Orientador', 'Etapa', 'Situação do projeto', 'Banca', 'Data da banca', 'Local', 'Avaliações confirmadas', 'Ausências', 'Membros',
    'Nota final', 'Nota máxima', 'Nota liberada', 'Reprovação/revogação', 'Aprovação registrada em', 'Versão final confirmada em'];
  const bdRows = d => d.projetos.map(p => [p.aluno, p.orientador, p.etapa, label('projeto', p.estado_projeto), p.restrito ? 'sem acesso' : label('banca', p.banca), when(p.data_banca), p.local || '',
    p.avaliacoes_confirmadas ?? '', p.ausencias ?? '', p.membros ?? '', grade(p.nota_final, p.casas_decimais), grade(p.nota_maxima, p.casas_decimais),
    p.liberada == null ? '' : yes(p.liberada),
    label('situacao', p.situacao), when(p.aprovacao_registrada_em), when(p.versao_final_confirmada_em)]);
  // Faixas da nota final em relação à nota máxima do próprio projeto (a escala pode variar entre modelos).
  const FAIXAS = [['Menos de 50% da nota máxima', 0, 50], ['De 50% a 69%', 50, 70], ['De 70% a 89%', 70, 90], ['90% ou mais', 90, Infinity]];
  function renderBoards(d) {
    const r = d.resumo;
    const porSit = countBy(d.projetos, p => label('projeto', p.estado_projeto) || 'sem situação');
    const gSit = chart('Projetos por situação', `grafico-projetos-por-situacao-${slug()}.csv`, { sheet: 'Gráfico projetos por situação', rowName: 'Situação',
      parts: [{ name: 'Projetos', tone: 'advance' }], rows: [...porSit].map(([label, n]) => ({ label, values: [n] })), empty: 'Nenhum projeto nesta campanha.' });
    const pct = d.projetos.filter(p => Number.isFinite(p.nota_final) && Number.isFinite(p.nota_maxima) && p.nota_maxima > 0).map(p => p.nota_final / p.nota_maxima * 100);
    const gNota = chart('Notas finais por faixa', `grafico-notas-por-faixa-${slug()}.csv`, { sheet: 'Gráfico notas por faixa', rowName: 'Faixa',
      parts: [{ name: 'Projetos', tone: 'ok' }], rows: pct.length ? FAIXAS.map(([label, lo, hi]) => ({ label, values: [pct.filter(v => v >= lo && v < hi).length] })) : [],
      text: x => `${x.values[0]} de ${pct.length} com nota final`, empty: 'Nenhum projeto com nota final ainda.' });
    output.replaceChildren(
      summary([['Projetos', r.projetos], ...(r.restritos ? [['Sem acesso à banca', r.restritos]] : []), ['Com banca', r.com_banca], ['Agendadas', r.agendadas], ['Com nota final', r.com_nota_final], ['Notas liberadas', r.liberadas],
        ['Aprovações registradas', r.aprovacoes_registradas], ['Aprovados (versão final)', r.aprovados], ['Reprovados', r.reprovados], ['Revogados', r.revogados],
        ['Nota média', grade(r.nota_media, 2)], ['Menor nota', grade(r.nota_minima)], ['Maior nota', grade(r.nota_maxima_obtida)]]),
      bookBar(`relatorio-bancas-e-notas-${slug()}.xlsx`, [{ sheet: 'Projetos', headers: BD_HEAD, rows: bdRows(d) }, gSit.chartSheet, gNota.chartSheet].filter(Boolean)),
      gSit, gNota,
      table('Projetos', `bancas-e-notas-${slug()}.csv`,
        BD_HEAD, bdRows(d)));
  }
  // 126: quem apresenta e a que horas, separado por local. Usa os mesmos dados de "Bancas e notas" (nada novo no servidor além
  // do fim da apresentação). Locais iguais com acento, maiúscula ou espaço diferente ficam juntos, como na regra da agenda.
  const dayOf = d => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' }).replace('.', '');
  const clockOf = d => (d ? d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }) : '');
  const placeKey = v => String(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const PL_HEAD = ['Data', 'Início', 'Término', 'Aluno'];
  function placesOf(projects) {
    const groups = new Map();
    for (const p of projects) {
      const start = dateOf(p.data_banca); if (!start) continue;
      const name = String(p.local || '').replace(/\s+/g, ' ').trim() || 'Local não informado', key = placeKey(name);
      if (!groups.has(key)) groups.set(key, { name, items: [] });
      groups.get(key).items.push({ start, row: [dayOf(start), clockOf(start), clockOf(dateOf(p.fim_banca)), p.aluno] });
    }
    const order = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
    for (const g of groups.values()) g.items.sort((a, b) => a.start - b.start || order.compare(a.row[3], b.row[3]));
    return [...groups.values()].sort((a, b) => order.compare(a.name, b.name));
  }
  function renderPlaces(d) {
    const places = placesOf(d.projetos), dated = places.reduce((n, g) => n + g.items.length, 0);
    const undated = d.projetos.filter(p => !p.restrito && p.banca && p.banca !== 'sem_banca' && !dateOf(p.data_banca)).map(p => [p.aluno]);
    const restricted = d.projetos.filter(p => p.restrito).length;
    const allHead = ['Local', ...PL_HEAD], all = places.flatMap(g => g.items.map(i => [g.name, ...i.row]));
    const file = `bancas-por-local-${slug()}`;
    const bar = node('div', null, 'row row--between row--wrap'), buttons = node('div', null, 'row row--wrap');
    const csv = node('button', 'Exportar todos os locais (CSV)', 'btn btn--sm'); csv.type = 'button'; csv.id = 'rep-places-csv';
    csv.addEventListener('click', () => download(`${file}.csv`, allHead, all));
    const book = node('button', 'Exportar todos os locais (Excel)', 'btn btn--sm'); book.type = 'button'; book.id = 'rep-places-xlsx';
    book.addEventListener('click', () => downloadBook(`${file}.xlsx`, [{ sheet: 'Todos os locais', headers: allHead, rows: all }, ...places.map(g => ({ sheet: g.name, headers: PL_HEAD, rows: g.items.map(i => i.row) })),
      ...(undated.length ? [{ sheet: 'Sem data', headers: ['Aluno'], rows: undated }] : [])]));
    buttons.append(csv, book); bar.append(node('p', 'O Excel traz uma aba com tudo e uma aba para cada local.', 'muted'), buttons);
    const named = g => g.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40) || 'local';
    output.replaceChildren(
      summary([['Apresentações com data', dated], ['Locais', places.length], ['Bancas sem data', undated.length]]),
      ...(restricted ? [node('p', `${restricted} projeto(s) ficaram de fora porque esta conta não tem acesso à banca.`, 'callout callout--warn')] : []),
      ...(all.length ? [bar] : [node('p', 'Nenhuma banca desta campanha tem data marcada.', 'muted')]),
      ...places.map(g => table(g.name, `${file}-${named(g)}.csv`, PL_HEAD, g.items.map(i => i.row), { num: [0, 1, 2], tableClass: 'rep-places' })),
      ...(undated.length ? [table('Bancas sem data marcada', `${file}-sem-data.csv`, ['Aluno'], undated)] : []));
  }
  // F2-I: fechamento da campanha. Junta os três relatórios já existentes (nada novo no servidor); a coordenação baixa um .xlsx com abas.
  function closingSheets(e, r, b) {
    const warn = [];
    if (r.truncado) warn.push(`Inscrições: só as primeiras ${r.inscricoes.length} de ${r.resumo.total} estão na aba (limite por consulta).`);
    if (e.sem_inscricao_truncado) warn.push(`Sem inscrição: só os primeiros ${e.sem_inscricao.length} alunos estão na aba (limite por consulta).`);
    if (b.resumo?.restritos) warn.push(`Bancas e notas: ${b.resumo.restritos} projeto(s) sem acesso à banca para esta conta.`);
    const at = typeof r.gerado_em_local === 'string' && r.gerado_em_local ? r.gerado_em_local : whenSeconds(r.gerado_em);
    const er = e.resumo, rr = r.resumo, br = b.resumo || {};
    const cmp = r.campanha || {};
    const info = [['Campanha', cmp.nome || ''], ['Código', cmp.codigo || ''], ['Gerado em (Brasília)', at],
      ['Alunos elegíveis', er.elegiveis], ['Inscritos', er.inscritos], ['Sem inscrição', er.sem_inscricao], ['Cancelados', er.cancelados], ['Vagas', er.vagas], ['Vagas livres', er.vagas_livres],
      ['Inscrições registradas (com canceladas)', rr.total], ['Inscrições confirmadas', rr.confirmadas], ['Inscrições canceladas', rr.canceladas],
      ['Projetos', br.projetos], ['Projetos com banca', br.com_banca], ['Projetos com nota final', br.com_nota_final], ['Nota média', grade(br.nota_media, 2)],
      ...warn.map(w => ['Aviso', w])];
    return [
      { sheet: 'Resumo', headers: ['Item', 'Valor'], rows: info },
      { sheet: 'Inscrições', headers: REG_HEAD, rows: regRows(r) },
      { sheet: 'Vagas por orientador', headers: OF_HEAD, rows: ofRows(e) },
      { sheet: 'Vagas por etapa', headers: ST_HEAD, rows: stRows(e) },
      { sheet: 'Sem inscrição', headers: NO_HEAD, rows: noRows(e) },
      { sheet: 'Bancas e notas', headers: BD_HEAD, rows: bdRows(b) }];
  }
  function renderClosing(e, r, b) {
    const sheets = closingSheets(e, r, b), er = e.resumo, rr = r.resumo, file = `fechamento-${slug()}-${fileDate(r)}.xlsx`;
    const box = node('section', null, 'stack');
    const go = node('button', 'Baixar fechamento (Excel)', 'btn btn--primary'); go.type = 'button'; go.id = 'rep-closing-download';
    go.addEventListener('click', () => downloadBook(file, sheets));
    box.append(node('p', `O arquivo traz ${sheets.length} abas: ${sheets.map(x => x.sheet).join(', ')}.`, 'muted'), go);
    for (const w of sheets[0].rows.filter(x => x[0] === 'Aviso')) box.append(node('p', w[1], 'callout callout--warn'));
    output.replaceChildren(
      summary([['Inscrições', rr.total], ['Confirmadas', rr.confirmadas], ['Canceladas', rr.canceladas], ['Vagas', er.vagas], ['Vagas livres', er.vagas_livres], ['Sem inscrição', er.sem_inscricao]]),
      box);
  }
  function renderArchive(d) {
    const t = d.tcas_aprovados, y = d.ano ? `-${d.ano}` : '';
    const gAno = chart('Publicados por ano', `grafico-publicados-por-ano${y}.csv`, { sheet: 'Gráfico publicados por ano', rowName: 'Ano',
      parts: [{ name: 'Publicados', tone: 'advance' }], rows: d.publicados_por_ano.map(s => ({ label: String(s.ano), values: [s.total] })), empty: 'Nenhum trabalho publicado.' });
    const gArea = chart('Publicados por área', `grafico-publicados-por-area${y}.csv`, { sheet: 'Gráfico publicados por área', rowName: 'Área',
      parts: [{ name: 'Publicados', tone: 'advance' }], rows: (d.publicados_por_area || []).map(s => ({ label: String(s.area), values: [s.total] })).sort((a, b) => b.values[0] - a.values[0]), empty: 'Nenhum trabalho publicado.' });
    const sheets = [{ sheet: 'Itens por origem e estado', headers: ['Origem', 'Estado', 'Total'], rows: d.por_estado.map(s => [label('origem', s.origem), label('estado', s.estado), s.total]) },
      { sheet: 'Publicados por ano', headers: ['Ano', 'Total'], rows: d.publicados_por_ano.map(s => [s.ano, s.total]) },
      { sheet: 'Publicados por área', headers: ['Área', 'Total'], rows: (d.publicados_por_area || []).map(s => [s.area, s.total]) },
      { sheet: 'Retiradas pendentes', headers: ['Trabalho', 'Pedido em', 'Vale a partir de'], rows: d.retiradas_pendentes.map(s => [s.titulo, when(s.solicitado_em), when(s.efetivo_em)]) }];
    output.replaceChildren(
      summary([['TCAs aprovados', t.total], ['Autorizam', t.autoriza], ['Não autorizam', t.nao_autoriza], ['Revogaram', t.revoga], ['Sem decisão', t.pendente],
        ['Prontos sem registro', t.prontos_sem_item], ['Publicados', t.publicados]]),
      bookBar(`relatorio-acervo${y}.xlsx`, sheets),
      gAno, gArea,
      table('Itens do acervo por origem e estado', `acervo-por-estado${y}.csv`, ['Origem', 'Estado', 'Total'],
        d.por_estado.map(s => [label('origem', s.origem), label('estado', s.estado), s.total])),
      table('Publicados por ano', `acervo-por-ano${y}.csv`, ['Ano', 'Total'], d.publicados_por_ano.map(s => [s.ano, s.total])),
      table('Publicados por área', `acervo-por-area${y}.csv`, ['Área', 'Total'], (d.publicados_por_area || []).map(s => [s.area, s.total])),
      table('Pedidos de retirada pendentes', `retiradas-pendentes${y}.csv`, ['Trabalho', 'Pedido em', 'Vale a partir de'],
        d.retiradas_pendentes.map(s => [s.titulo, when(s.solicitado_em), when(s.efetivo_em)])));
  }

  // F4-C (103): ata da banca, sob demanda. Nada é gerado sozinho: só quando a coordenação escolhe o aluno e pede.
  // A folha é uma página A4 (estilos em relatorios.html); "Imprimir" leva só a folha e o navegador salva em PDF.
  // Entram só dados que a coordenação já vê: agenda, aluno, tema, orientador, membros com a nota de cada um, nota final
  // e situação. Pareceres e notas por critério não vêm do servidor.
  const FALTA = {
    sem_banca: () => 'A ata ainda não pode ser gerada: este aluno não tem banca composta. Componha a banca em Bancas.',
    banca_nao_enviada: () => 'A ata ainda não pode ser gerada: o trabalho ainda não foi enviado à banca.',
    sem_modelo: () => 'A ata ainda não pode ser gerada: a banca ainda não tem modelo de avaliação aplicado.',
    calculo_invalido: () => 'A ata ainda não pode ser gerada: a nota final não pôde ser calculada com o modelo aplicado. Confira o resultado em Bancas.',
    avaliacoes_pendentes: d => `A ata ainda não pode ser gerada: faltam notas confirmadas${Number.isSafeInteger(d.presentes) && Number.isSafeInteger(d.confirmadas) ? ` (${d.confirmadas} de ${d.presentes} ${d.presentes === 1 ? 'membro presente confirmou' : 'membros presentes confirmaram'})` : ''}. A nota final só existe quando todos os presentes confirmam.`,
  };
  const PAPEL = { orientador: 'Orientador(a)', especialista: 'Especialista', terceiro: 'Terceiro membro' };
  const AUSENCIA = { ausente: 'Ausente', impedido: 'Impedido(a)' };
  const SITUACAO_ATA = { aprovado: 'Aprovado', reprovado: 'Reprovado', revogado: 'Aprovação revogada', nao_registrada: 'Ainda não registrada no METIS' };
  const FORMATO_ATA = { presencial: 'presencial', remoto: 'a distância', hibrido: 'híbrida' };
  const dateOf = v => { const d = v == null ? null : new Date(v); return d && !Number.isNaN(d.getTime()) ? d : null; };
  const longDate = d => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: 'numeric', month: 'long', year: 'numeric' });
  const hour = d => d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).replace(':', 'h');
  let minutesPicker = null;
  function renderMinutes(d) {
    if (!d.pronta) {
      const box = node('div', null, 'callout callout--warn ata-falta'); box.setAttribute('role', 'status');
      box.append(node('p', (FALTA[d.falta] || (() => 'A ata ainda não pode ser gerada: a banca ainda não tem resultado.'))(d)));
      output.replaceChildren(box); printMode(false); return;
    }
    const places = d.casas_decimais, ini = dateOf(d.agenda?.inicio), fim = dateOf(d.agenda?.fim);
    const blank = '______________________________';
    const sheet = node('article', null, 'ata'); sheet.id = 'rep-ata'; sheet.setAttribute('aria-label', `Ata da banca de ${d.aluno}`);
    const top = node('header', null, 'ata__topo'), logo = node('img', null, 'ata__logo');
    logo.src = '/assets/brand/metis-horizontal-claro.svg'; logo.alt = 'METIS';
    top.append(logo, node('p', `${d.campanha.nome}${d.campanha.codigo ? ` (${d.campanha.codigo})` : ''}`, 'ata__campanha'));
    const facts = node('dl', null, 'ata__dados');
    const fact = (k, v) => facts.append(node('dt', k), node('dd', v));
    fact('Aluno(a)', d.aluno);
    fact('Trabalho', d.tema || blank);
    fact('Orientador(a)', d.orientador || blank);
    if (d.etapa) fact('Etapa', d.etapa);
    fact('Data', ini ? longDate(ini) : '____/____/________');
    fact('Horário', ini ? `${hour(ini)}${fim ? ` às ${hour(fim)}` : ''}` : '____h____');
    fact('Local', d.agenda?.local ? `${d.agenda.local}${FORMATO_ATA[d.agenda.formato] ? ` · apresentação ${FORMATO_ATA[d.agenda.formato]}` : ''}` : blank);
    const t = node('table'), thead = node('thead'), hr = node('tr'), tbody = node('tbody');
    for (const h of ['Membro da banca', 'Nota', 'Assinatura']) { const th = node('th', h); th.scope = 'col'; hr.append(th); }
    thead.append(hr);
    for (const m of d.membros) {
      const tr = node('tr'), who = node('td');
      who.append(node('span', m.nome), node('span', PAPEL[m.posicao] || '', 'ata__papel'));
      const absent = AUSENCIA[m.estado];
      tr.append(who, node('td', absent || grade(m.nota, places) || '—', 'ata__nota'), node('td', '', 'ata__assina'));
      tbody.append(tr);
    }
    t.append(thead, tbody);
    const fin = node('div', null, 'ata__final');
    const pNota = node('p'); pNota.append(node('span', 'Nota final: '), node('strong', `${grade(d.nota_final, places)}${Number.isFinite(d.nota_maxima) ? ` de ${grade(d.nota_maxima, places)}` : ''}`));
    const pSit = node('p'); pSit.append(node('span', 'Situação: '), node('strong', SITUACAO_ATA[d.situacao] || ''));
    fin.append(pNota, pSit);
    sheet.append(top, node('h2', 'Ata da banca de avaliação'), facts,
      node('p', 'A banca abaixo assistiu à apresentação do trabalho e registrou no METIS a nota de cada membro presente. A nota final segue o modelo de avaliação aplicado a esta banca.', 'ata__texto'),
      t, fin, node('p', `Ata gerada pela coordenação no METIS em ${when(d.gerado_em)}, com as notas e a situação registradas nesse momento.`, 'ata__rodape'));
    const bar = node('div', null, 'row row--between row--wrap');
    const print = node('button', 'Imprimir ou salvar em PDF', 'btn btn--primary'); print.type = 'button'; print.id = 'rep-minutes-print';
    print.addEventListener('click', () => { if (typeof window.print === 'function') window.print(); else showError('Seu navegador não permite imprimir esta página.'); });
    bar.append(node('p', 'Confira a ata abaixo. Na janela de impressão, escolha “Salvar como PDF” para guardar o arquivo.', 'muted'), print);
    const wrap = node('div', null, 'ata-wrap'); wrap.tabIndex = 0; wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', 'Prévia da ata em folha A4'); wrap.append(sheet);
    output.replaceChildren(bar, wrap); printMode(true);
  }
  async function find(path, signal) {
    const r = await client.auth.getSession(), s = r.data?.session;
    if (r.error || !s?.access_token || (owner && owner !== s.user?.id)) throw new Error('Sua sessão mudou ou expirou. Entre novamente.');
    const res = await fetch(path, { headers: { Authorization: `Bearer ${s.access_token}` }, signal, cache: 'no-store' });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(res.status === 429 ? 'Muitas buscas em pouco tempo. Aguarde um instante e tente de novo.' : res.status === 401 ? 'Sua sessão expirou. Entre novamente.' : typeof payload?.error === 'string' && res.status < 500 ? payload.error : 'A busca está indisponível agora. Tente de novo em instantes.');
    return payload.data;
  }

  function selectTab(name) {
    tab = name; output.replaceChildren(); printMode(false); generated.textContent = ''; showError(''); status.textContent = '';
    for (const k of Object.keys(TABS)) $(`rep-tab-${k}`).setAttribute?.('aria-selected', String(k === name));
    $('rep-title').textContent = TABS[name].title;
    $('rep-campaign-label').hidden = !TABS[name].campaign;
    $('rep-year-label').hidden = TABS[name].campaign;
    $('rep-minutes-field').hidden = name !== 'minutes';
    $('rep-minutes-intro').hidden = name !== 'minutes';
    $('rep-load').textContent = name === 'minutes' ? 'Gerar ata' : 'Gerar relatório';
  }
  async function generate() {
    if (busy) return;
    showError('');
    let path;
    if (TABS[tab].campaign) {
      if (!campaignSelect.value) { showError('Escolha uma campanha.'); return; }
      if (tab === 'minutes') {
        const project = String($('rep-minutes-project').value || '');
        if (!project) { showError('Escolha o aluno (busque pelo nome ou pelo tema) para gerar a ata.'); return; }
        path = `/api/reports/campaigns/${encodeURIComponent(campaignSelect.value)}/board-minutes/${encodeURIComponent(project)}`;
      } else path = `/api/reports/campaigns/${encodeURIComponent(campaignSelect.value)}/${tab === 'closing' ? 'enrollments' : tab === 'places' ? 'boards' : tab}`;
    } else {
      const y = String(yearInput.value || '').trim();
      if (y && !/^\d{4}$/.test(y)) { showError('Informe o ano com quatro dígitos.'); return; }
      path = `/api/reports/archive${y ? `?year=${encodeURIComponent(y)}` : ''}`;
    }
    busy = true; $('rep-load').disabled = true; status.textContent = tab === 'minutes' ? 'Gerando ata…' : 'Gerando relatório…';
    try {
      const d = await request(path);
      if (!d || typeof d !== 'object') throw new Error('O relatório veio incompleto.');
      if (tab === 'closing') {
        const base = `/api/reports/campaigns/${encodeURIComponent(campaignSelect.value)}`;
        const r = await request(`${base}/registrations`), b = await request(`${base}/boards`);
        if (!r || !Array.isArray(r.inscricoes) || !r.resumo || !b || !Array.isArray(b.projetos) || !Array.isArray(d.ofertas) || !Array.isArray(d.etapas) || !Array.isArray(d.sem_inscricao) || !d.resumo) throw new Error('O relatório veio incompleto.');
        renderClosing(d, r, b);
      } else if (tab === 'minutes') renderMinutes(d);
      else if (tab === 'enrollments') renderEnrollments(d); else if (tab === 'registrations') renderRegistrations(d); else if (tab === 'boards') renderBoards(d); else if (tab === 'places') renderPlaces(d); else renderArchive(d);
      generated.textContent = d.gerado_em ? `Gerado em ${when(d.gerado_em)}.` : '';
      status.textContent = '';
    } catch (e) { status.textContent = ''; if (!e.handled) showError(e.message); }
    finally { busy = false; $('rep-load').disabled = false; }
  }

  let campaigns = [];
  for (const k of Object.keys(TABS)) $(`rep-tab-${k}`).addEventListener('click', () => selectTab(k));
  $('rep-load').addEventListener('click', generate);
  window.addEventListener?.('pagehide', () => clearPrivate(''));
  try {
    // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). A página não busca /api/config nem cria outro cliente.
    if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    let ready = null; try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
    if (ready?.semAcesso) { status.textContent = ''; return; }
    client = window.metis.cliente;
    if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    client.auth.onAuthStateChange?.((event, s) => { if (owner && (event === 'SIGNED_OUT' || s?.user?.id !== owner)) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    try {
      const list = await request('/api/campaigns');
      campaigns = (Array.isArray(list?.campanhas) ? list.campanhas : []).filter(c => c?.acoes?.gerenciar === true && typeof c.id === 'string');
    } catch (e) { if (e.handled) throw e; campaigns = []; }
    campaignSelect.replaceChildren(...campaigns.map(c => { const o = node('option', `${c.nome} (${c.codigo})`); o.value = c.id; return o; }));
    // F4-C: seletor do aluno da ata (metis-picker.js). A busca é da campanha escolhida; trocar a campanha limpa a escolha.
    const pickerRoot = $('rep-minutes-picker');
    if (window.MetisPicker && pickerRoot?.querySelector) {
      minutesPicker = window.MetisPicker.attach(pickerRoot, { listLabel: 'Alunos encontrados',
        emptyText: text => `Nenhum aluno desta campanha com “${text.trim()}”. Confira a grafia.`,
        search: (text, { signal }) => find(`/api/busca/atas-banca?campanha=${encodeURIComponent(campaignSelect.value)}&q=${encodeURIComponent(text)}`, signal),
        onSelect: () => { output.replaceChildren(); printMode(false); generated.textContent = ''; showError(''); },
        onClear: () => { if (tab === 'minutes') { output.replaceChildren(); printMode(false); generated.textContent = ''; } } });
    }
    campaignSelect.addEventListener?.('change', () => { minutesPicker?.clear?.(); if (tab === 'minutes') { output.replaceChildren(); printMode(false); generated.textContent = ''; } });
    if (!campaigns.length) { selectTab('archive'); for (const k of Object.keys(TABS).filter(k => TABS[k].campaign)) $(`rep-tab-${k}`).disabled = true; }
    else selectTab('enrollments');
    status.textContent = '';
  } catch (e) { status.textContent = ''; if (!e.handled) showError(e.message); }
  window.sgtcaReportsCsv = toCsv;
})();
