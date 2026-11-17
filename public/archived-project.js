'use strict';
// Projeto arquivado (inscrição cancelada): somente leitura, apenas coordenação. Conteúdo sempre como texto; nada guardado no navegador.
window.sgtcaArchivedProjectReady = (async function () {
  const $ = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const error = $('ap-error'), status = $('ap-status'), content = $('ap-content');
  const ACTION = { cancelamento: 'Inscrição cancelada (projeto arquivado)', reativacao: 'Reinscrição no mesmo projeto', nova_inscricao: 'Reinscrição com projeto novo' };
  const STATE = { inscrito: 'Inscrito', em_producao: 'Em produção', ajustes_requeridos: 'Ajustes requeridos', enviado_banca: 'Enviado à banca', aprovado: 'Aprovado' };
  let owner, projectId;
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; };
  const when = v => { const d = new Date(v); return v == null || Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); };
  function showError(m) { error.textContent = m || ''; error.hidden = !m; if (m) error.focus?.(); }
  function clearPrivate(m) { for (const id of ['ap-summary', 'ap-history', 'ap-versions', 'ap-reviews', 'ap-comments']) $(id).replaceChildren(); content.hidden = true; status.textContent = ''; showError(m); }
  function list(id, items, empty, line) { const box = $(id); box.replaceChildren(); if (!items.length) { box.append(node('p', empty, 'muted')); return; } for (const it of items) { const card = node('article', null, 'member'); for (const [text, cls] of line(it)) card.append(node('p', text, cls)); box.append(card); } }
  function valid(d) { return d && d.id_projeto === projectId && ['historico', 'versoes', 'pareceres', 'comentarios'].every(k => Array.isArray(d[k])); }
  function render(d) {
    const dl = $('ap-summary'); dl.replaceChildren();
    for (const [k, v] of [['Aluno', d.aluno], ['Orientador', d.orientador], ['Tema', d.tema || 'Ainda sem tema'], ['Situação ao arquivar', STATE[d.estado] || d.estado], ['Arquivado em', when(d.arquivado_em)]]) dl.append(node('dt', k), node('dd', v ?? '—'));
    $('ap-messages').href = `/archived-messages?project=${encodeURIComponent(projectId)}`;
    list('ap-history', d.historico, 'Sem registros.', h => [[`${when(h.registrado_em)} — ${ACTION[h.acao] || h.acao}`], [`Motivo: ${h.justificativa || '—'}`, 'muted']]);
    list('ap-versions', d.versoes, 'Nenhuma versão enviada.', v => [[`Versão ${v.numero_versao} — ${v.nome_original}`], [`Enviada em ${when(v.criado_em)} · ${v.estado} · inspeção ${v.inspecao_estado}`, 'muted']]);
    list('ap-reviews', d.pareceres, 'Nenhum parecer publicado.', r => [[`Versão ${r.numero_versao}, revisão ${r.numero_revisao} — ${r.professor || '—'} · ${when(r.publicada_em)}`, 'muted'], [r.parecer]]);
    list('ap-comments', d.comentarios, 'Nenhum comentário publicado.', c => [[`Versão ${c.numero_versao} — ${c.autor || '—'} · ${when(c.publicado_em)} · ${c.estado}`, 'muted'], [c.texto]]);
    content.hidden = false;
  }
  try {
    projectId = new URLSearchParams(window.location.search).get('project');
    if (!uuid.test(projectId || '')) throw new Error('Projeto inválido.');
    projectId = projectId.toLowerCase();
    // Dentro da moldura: cliente, sessão, menu da conta e Sair são da <metis-shell> (window.metis). Quem decide o acesso é o servidor.
    if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    let ready = null;
    try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
    if (ready?.semAcesso) { status.textContent = ''; return; } // a moldura mostra "sem acesso": não chama a API à toa
    const client = window.metis.cliente;
    if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
    client.auth.onAuthStateChange?.((event, s) => { if (owner && (event === 'SIGNED_OUT' || s?.user?.id !== owner)) clearPrivate('Sua sessão mudou ou terminou. Entre novamente.'); });
    window.addEventListener?.('pagehide', () => clearPrivate(''));
    const r = await client.auth.getSession(), s = r.data?.session;
    if (r.error || !s?.access_token) { clearPrivate('Sua sessão expirou. Entre novamente.'); return; }
    owner = s.user?.id;
    const api = await fetch(`/api/campaigns/projects/${projectId}/archived`, { method: 'GET', cache: 'no-store', headers: { Authorization: `Bearer ${s.access_token}` } });
    let payload = null; try { payload = await api.json(); } catch { /* sem corpo */ }
    if (api.status === 401) { clearPrivate('Sua sessão expirou. Entre novamente.'); return; }
    if (api.status === 403) { clearPrivate('Sua conta não pode consultar projetos arquivados desta campanha.'); return; }
    if (!api.ok) throw new Error(typeof payload?.error === 'string' && api.status < 500 ? payload.error : 'Não foi possível carregar. Tente novamente.');
    if (!valid(payload?.data)) throw new Error('A resposta do arquivo está incompleta.');
    render(payload.data); status.textContent = 'Projeto arquivado carregado (somente leitura).';
  } catch (e) { status.textContent = ''; showError(e.message); }
})();
