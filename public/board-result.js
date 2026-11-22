'use strict';
// Notas e resultado da banca: coordenação (gerencia) e orientador do projeto (somente leitura).
// O servidor decide quem vê e quem altera; esta tela só mostra o retorno como texto e envia ações com motivo.
window.sgtcaBoardResultReady = (async function () {
  const $ = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const error = $('res-error'), status = $('res-status'), panel = $('res-panel'), manage = $('res-manage');
  const LABEL = { orientador: 'Orientador', especialista: 'Especialista', terceiro: 'Terceiro membro' };
  const STATE = { confirmada: 'Nota entregue', rascunho: 'Em preenchimento', nao_iniciada: 'Não iniciada', ausente: 'Ausente', impedido: 'Impedido' };
  const TONE = { confirmada: 'chip--ok', rascunho: 'chip--action', nao_iniciada: 'chip--plain', ausente: 'chip--warn', impedido: 'chip--warn' };
  const CALC = { NOTA_AVALIADOR_INVALIDA: 'A nota de um avaliador não pôde ser calculada ou saiu da escala com as notas dadas. Corrija as notas ou o modelo antes de liberar.',
    NOTA_FINAL_INVALIDA: 'A nota final não pôde ser calculada ou saiu da escala com essas notas. Revise o modelo da banca antes de liberar.' };
  let client, owner, boardId, data = null, busy = false, candidates = null, chosen = null;
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; };
  const fmt = (v, c) => v == null ? '—' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: c, maximumFractionDigits: c });
  function showError(m) { error.textContent = m || ''; error.hidden = !m; if (m) error.focus?.(); }
  function clearPrivate(m) { data = null; candidates = null; $('res-members').replaceChildren(); $('res-final').textContent = ''; panel.hidden = true; manage.hidden = true;
    $('res-conclusion').hidden = true; $('res-candidates').replaceChildren(); $('res-conclusion-actions').replaceChildren(); status.textContent = ''; showError(m); }
  async function request(method, path, body) {
    const r = await client.auth.getSession(), s = r.data?.session;
    if (r.error || !s?.access_token || (owner && owner !== s.user?.id)) { clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); throw new Error('sessão'); }
    owner = s.user.id;
    const res = await fetch(path, { method, cache: 'no-store', headers: { Authorization: `Bearer ${s.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    let payload = null; try { payload = await res.json(); } catch { /* sem corpo */ }
    if (res.status === 401) { clearPrivate('Sua sessão expirou. Entre novamente.'); throw new Error('sessão'); }
    if (res.status === 403) { clearPrivate('Sua conta não pode ver o resultado desta banca.'); throw new Error('acesso'); }
    if (!res.ok) throw new Error(typeof payload?.error === 'string' && res.status < 500 ? payload.error : 'Não foi possível concluir. Tente novamente.');
    return payload.data;
  }
  function reason() {
    const v = $('res-reason').value.trim();
    if (v.length < 10) throw new Error('Informe o motivo (pelo menos 10 caracteres).');
    return v;
  }
  // Só os botões do conteúdo da página: os da moldura (menu da conta, sino, tema) não são desta tela.
  const pageButtons = () => document.querySelectorAll('#res-manage button, #res-conclusion button, #res-members button');
  async function act(fn, done) {
    if (busy) return; busy = true; showError('');
    for (const b of pageButtons()) b.disabled = true;
    try { const r = await fn(); if (r !== undefined) data = r; render(); $('res-reason').value = ''; status.textContent = done; }
    catch (e) { if (!error.textContent && e.message !== 'sessão' && e.message !== 'acesso') showError(e.message); }
    finally { busy = false; for (const b of pageButtons()) b.disabled = false; }
  }
  const post = (path, body) => request('POST', `/api/board/${boardId}/${path}`, body);

  function memberCard(m) {
    const c = data.casas_decimais, card = node('div', null, 'card card__body member');
    const h = node('h4', LABEL[m.posicao], 'h-sub'); h.append(node('span', STATE[m.estado] || m.estado, `chip ${TONE[m.estado] || 'chip--plain'}`));
    if (m.alterada_pela_coordenacao) h.append(node('span', 'alterada pela coordenação', 'chip chip--warn'));
    card.append(h);
    if (m.estado === 'confirmada') {
      card.append(node('p', `Nota: ${fmt(m.nota, c)}`));
      if (m.notas.length) {
        const t = node('table', null, 'table table--flow'); const head = node('tr'); head.append(node('th', 'Critério'), node('th', 'Nota'), node('th', 'Comentário')); t.append(head);
        for (const n of m.notas) {
          const crit = data.criterios.find(x => x.ordem === n.ordem);
          const tr = node('tr'); tr.append(node('td', crit ? `${n.ordem}. ${crit.nome}` : String(n.ordem)), node('td', fmt(n.nota, c)), node('td', n.comentario || '—')); t.append(tr);
        }
        card.append(t);
      }
      if (m.parecer) card.append(node('p', `Parecer: ${m.parecer}`, 'muted'));
    }
    if (!data.pode_gerenciar) return card;
    // Regra do banco (053): com a nota liberada ao aluno, ausência e alteração de notas são recusadas. A tela avisa em vez de oferecer.
    if (data.liberado_aluno) { card.append(node('p', 'Para registrar ausência ou alterar notas, oculte antes a nota do aluno.', 'muted')); return card; }
    const actions = node('div', null, 'actions');
    const button = (label, fn, cls = 'btn btn--sm') => { const b = node('button', label, cls); b.type = 'button'; b.addEventListener('click', fn); actions.append(b); };
    if (m.estado === 'ausente' || m.estado === 'impedido') {
      button('Cancelar ausência/impedimento', () => act(() => post('absence', { posicao: m.posicao, acao: 'cancelar', motivo: reason() }), 'Registro cancelado.'));
    } else if (m.estado !== 'confirmada') {
      button('Registrar ausência', () => act(() => post('absence', { posicao: m.posicao, acao: 'registrar', tipo: 'ausente', motivo: reason() }), 'Ausência registrada.'));
      button('Registrar impedimento', () => act(() => post('absence', { posicao: m.posicao, acao: 'registrar', tipo: 'impedido', motivo: reason() }), 'Impedimento registrado.'));
    } else {
      button('Alterar notas', () => { form.hidden = !form.hidden; });
      const form = node('div', null, 'override'); form.hidden = true;
      const inputs = [];
      for (const crit of data.criterios) {
        const current = m.notas.find(n => n.ordem === crit.ordem);
        const l = node('label', null, 'field'); l.append(node('span', `${crit.ordem}. ${crit.nome} (0 a ${fmt(crit.nota_maxima, c)})`, 'label'));
        const i = node('input', null, 'input'); i.type = 'number'; i.min = '0'; i.max = String(crit.nota_maxima); i.step = c === 0 ? '1' : c === 1 ? '0.1' : '0.01';
        i.value = current ? String(current.nota) : ''; l.append(i); form.append(l); inputs.push([crit, i]);
      }
      const op = node('label', null, 'field'); op.append(node('span', 'Parecer', 'label')); const ta = node('textarea', null, 'textarea'); ta.maxLength = 5000; ta.rows = 2; ta.value = m.parecer || ''; op.append(ta); form.append(op);
      const save = node('button', 'Salvar alteração', 'btn btn--sm'); save.type = 'button';
      save.addEventListener('click', () => act(() => {
        const notas = inputs.map(([crit, i]) => {
          const v = Number(i.value);
          if (i.value.trim() === '' || !Number.isFinite(v) || v < 0 || v > crit.nota_maxima) throw new Error(`Nota inválida no critério ${crit.ordem}.`);
          return { ordem: crit.ordem, nota: v };
        });
        return post('evaluation-override', { posicao: m.posicao, notas, parecer: ta.value.trim() || null, motivo: reason() });
      }, 'Notas alteradas pela coordenação.'));
      form.append(save); card.append(form);
    }
    card.append(actions);
    return card;
  }
  const dateBR = v => { const d = v ? new Date(v) : null; return d && Number.isFinite(d.getTime()) ? d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—'; };
  // Pós-banca (061): coordenação registra a aprovação; orientador ou coordenação confirma a versão final.
  function renderConclusion() {
    const sec = $('res-conclusion'), text = $('res-conclusion-text'), list = $('res-candidates'), box = $('res-conclusion-actions');
    list.replaceChildren(); box.replaceChildren();
    const k = data.conclusao || {};
    if (!k.aprovacao_registrada_em) { sec.hidden = true; return; }
    sec.hidden = false;
    if (k.estado_projeto === 'aprovado') {
      text.textContent = `TCA aprovado. Versão final: versão ${k.versao_final_numero ?? '—'}, confirmada em ${dateBR(k.versao_final_confirmada_em)}.`;
      return;
    }
    text.textContent = `Aprovação registrada em ${dateBR(k.aprovacao_registrada_em)}. O aluno está enviando a versão corrigida; quando estiver boa, confirme a versão final.`;
    if (!data.pode_confirmar_final || k.estado_projeto !== 'ajustes_requeridos' || !data.id_projeto) return;
    const button = (label, fn, cls = 'btn btn--sm') => { const b = node('button', label, cls); b.type = 'button'; b.addEventListener('click', fn); box.append(b); return b; };
    if (!candidates) {
      button('Escolher a versão final', () => act(async () => {
        candidates = await request('GET', `/api/board/projects/${data.id_projeto}/final-version`); chosen = null; return undefined;
      }, ''));
      return;
    }
    if (!candidates.versoes.length) { list.append(node('p', 'Ainda não há versão em PDF aprovada pela inspeção.', 'muted')); return; }
    for (const v of candidates.versoes) {
      const l = node('label', null, 'choice'); const i = node('input'); i.type = 'radio'; i.name = 'res-final-version'; i.value = v.id; i.checked = chosen === v.id;
      i.addEventListener('change', () => { chosen = v.id; });
      l.append(i, node('span', ` Versão ${v.numero_versao} — ${v.nome_original} (${dateBR(v.criado_em)})${v.pos_banca ? ' · enviada após a banca' : ''}`));
      list.append(l);
    }
    button('Confirmar versão final', () => act(async () => {
      if (!chosen) throw new Error('Escolha uma versão.');
      const k2 = await request('POST', `/api/board/projects/${data.id_projeto}/final-version`, { id_versao: chosen });
      candidates = null; chosen = null; return { ...data, conclusao: k2 };
    }, 'Versão final confirmada. O TCA está aprovado.'), 'btn btn--primary');
  }
  function render() {
    const c = data.casas_decimais;
    panel.hidden = false;
    if (data.disponivel === false) {
      // Orientador antes do dia da banca (decisão 06/11): nenhuma nota é enviada pelo servidor.
      const d = data.data_banca ? new Date(data.data_banca) : null;
      $('res-final').textContent = 'Notas indisponíveis por enquanto';
      $('res-flags').textContent = d && Number.isFinite(d.getTime())
        ? `As notas ficam visíveis ao orientador a partir do dia da banca (${d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}).`
        : 'As notas ficam visíveis ao orientador a partir do dia da banca, que ainda não foi agendado.';
      $('res-members').replaceChildren(); manage.hidden = true; $('res-actions').replaceChildren(); $('res-conclusion').hidden = true;
      return;
    }
    $('res-final').textContent = !data.modelo_definido ? 'Modelo de avaliação não aplicado'
      : data.nota_final != null ? `${fmt(data.nota_final, c)} de ${fmt(data.nota_maxima, c)}`
      : data.erro_calculo ? 'Não calculada' : 'Aguardando avaliações';
    const flags = [];
    if (data.erro_calculo) flags.push(CALC[data.erro_calculo] || 'A nota final não pôde ser calculada.');
    flags.push(data.liberado_aluno ? 'Nota liberada ao aluno.' : 'Nota ainda não liberada ao aluno.');
    if (data.situacao) flags.push(`Situação registrada: ${data.situacao === 'reprovado' ? 'reprovado' : 'revogado'}${data.situacao_motivo ? ` (${data.situacao_motivo})` : ''}.`);
    $('res-flags').textContent = flags.join(' ');
    $('res-members').replaceChildren(...data.membros.map(memberCard));
    renderConclusion();
    manage.hidden = !data.pode_gerenciar;
    if ($('res-tabs')) $('res-tabs').hidden = !data.pode_gerenciar;
    const box = $('res-actions'); box.replaceChildren();
    if (!data.pode_gerenciar) return;
    const button = (label, acao, done, show = true) => { if (!show) return; const b = node('button', label, 'btn btn--sm'); b.type = 'button';
      b.addEventListener('click', () => act(() => post('result', { acao, motivo: reason() }), done)); box.append(b); };
    button('Liberar nota ao aluno', 'liberar_aluno', 'Nota liberada ao aluno.', !data.liberado_aluno && data.nota_final != null);
    button('Ocultar nota do aluno', 'ocultar_aluno', 'Nota ocultada do aluno.', data.liberado_aluno);
    button('Registrar reprovação', 'registrar_reprovacao', 'Reprovação registrada.', !data.situacao);
    button('Registrar revogação', 'registrar_revogacao', 'Revogação registrada.', !data.situacao);
    button('Cancelar registro de situação', 'cancelar_situacao', 'Registro de situação cancelado.', Boolean(data.situacao));
    if (data.pode_registrar_aprovacao && data.liberado_aluno && !data.situacao && data.nota_final != null && !data.conclusao?.aprovacao_registrada_em) {
      const b = node('button', 'Registrar aprovação', 'btn btn--primary'); b.type = 'button';
      b.addEventListener('click', () => act(() => post('approval', { motivo: reason() }), 'Aprovação registrada. O aluno foi avisado para enviar a versão corrigida.'));
      box.append(b);
    }
  }
  window.addEventListener?.('pagehide', () => clearPrivate(''));
  try {
    boardId = new URLSearchParams(window.location.search).get('banca');
    if (!uuid.test(boardId || '')) throw new Error('Banca inválida.');
    boardId = boardId.toLowerCase();
    // Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis). A página não busca /api/config nem cria outro cliente.
    if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    let ready = null; try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
    if (ready?.semAcesso) { status.textContent = ''; return; }
    client = window.metis.cliente;
    if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    client.auth.onAuthStateChange?.((event, s) => { if (owner && (event === 'SIGNED_OUT' || s?.user?.id !== owner)) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    data = await request('GET', `/api/board/${boardId}/result`);
    status.textContent = ''; render();
  } catch (e) { status.textContent = ''; if (!error.textContent && e.message !== 'sessão' && e.message !== 'acesso') showError(e.message); }
})();
