'use strict';
// Autorização de publicação no acervo (aluno): decisão obrigatória antes do primeiro envio; depois pode revogar ou autorizar de novo.
// Todo texto vem do servidor e é inserido como texto. O formulário de envio fica oculto até a decisão.
window.SgtcaArchiveConsent = function ({ root, uploadForm, getSession, getOwner, apiBase = '', onChange = null }) {
  let project = null, state = null, epoch = 0, busy = false;
  const node = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; };
  async function call(method, path, body) {
    const my = epoch, session = await getSession();
    if (!session?.access_token || session.user?.id !== getOwner()) throw new Error('A sessão mudou. Entre novamente.');
    const res = await fetch(`${apiBase}/api/aluno/projetos/${encodeURIComponent(project)}/autorizacao-acervo${path}`, { method, cache: 'no-store',
      headers: { Authorization: `Bearer ${session.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let payload = null; try { payload = await res.json(); } catch { /* sem corpo */ }
    if (my !== epoch) throw new Error('cancelado');
    if (!res.ok) throw new Error(typeof payload?.error === 'string' && res.status < 500 ? payload.error : 'Não foi possível consultar a autorização do acervo.');
    return payload.data;
  }
  // Aviso opcional à página (a Trilha do Meu TCA precisa saber se o trabalho já está publicado). Só leitura do estado.
  function avisar() { try { onChange?.(state); } catch { /* a página decide */ } }
  function render(message = '') {
    avisar();
    root.replaceChildren();
    if (!state) { uploadForm.hidden = false; return; }
    const pending = !state.decisao;
    uploadForm.hidden = pending;
    if (pending) {
      const box = node('div', null, 'consent-box');
      box.append(node('h2', 'Autorização de publicação no acervo', 'docs-action-label h-sec'));
      box.append(node('p', 'Antes do primeiro envio, informe se autoriza que a versão final aprovada do seu trabalho fique disponível no acervo do METIS. Esta escolha não afeta a sua avaliação.'));
      const text = node('div', state.termo.texto, 'consent-text'); text.tabIndex = 0; text.setAttribute('aria-label', 'Texto do termo de autorização');
      box.append(text);
      const name = `consent-${Math.random().toString(36).slice(2)}`;
      const option = (value, label) => { const l = node('label', null, 'consent-option'); const r = node('input'); r.type = 'radio'; r.name = name; r.value = value; l.append(r, document.createTextNode(' ' + label)); return l; };
      box.append(option('sim', 'Autorizo a disponibilização no acervo'), option('nao', 'Não autorizo'));
      const save = node('button', 'Registrar minha decisão', 'btn btn--primary'); save.type = 'button';
      save.addEventListener('click', async () => {
        const chosen = box.querySelector(`input[name="${name}"]:checked`)?.value;
        if (!chosen) { render('Escolha uma das opções.'); return; }
        await run(() => call('POST', '', { autoriza: chosen === 'sim', versao_termo: state.termo.versao }),
          chosen === 'sim' ? 'Autorização registrada. Agora você pode enviar o arquivo.' : 'Decisão registrada. Agora você pode enviar o arquivo.');
      });
      box.append(save);
      if (message) box.append(node('p', message, 'repository-feedback'));
      root.append(box);
      return;
    }
    const line = node('p', null, 'consent-status');
    line.append(document.createTextNode(state.decisao === 'autorizada' ? 'Você autorizou a publicação do trabalho no acervo. '
      : state.decisao === 'revogada' ? 'Você revogou a autorização de publicação no acervo. ' : 'Você não autorizou a publicação do trabalho no acervo. '));
    if (state.decisao === 'autorizada' && state.publicado_no_acervo === true) {
      // 063: publicado — a retirada só por "Meus TCAs no acervo" (pedido que vale no dia seguinte, cancelável).
      line.append(document.createTextNode('Seu TCA está publicado no acervo. Para retirá-lo, use "Meus TCAs no acervo", no alto desta página.'));
    } else if (state.decisao === 'autorizada') {
      const link = node('button', 'Revogar autorização de publicação no acervo', 'link-button'); link.type = 'button';
      link.addEventListener('click', () => {
        root.querySelector('.consent-confirm')?.remove();
        const confirm = node('span', null, 'consent-confirm');
        const yes = node('button', 'Confirmar revogação', 'link-button'); yes.type = 'button';
        const no = node('button', 'Cancelar', 'link-button'); no.type = 'button';
        yes.addEventListener('click', () => run(() => call('POST', '/revogar'), 'Autorização revogada.'));
        no.addEventListener('click', () => confirm.remove());
        confirm.append(document.createTextNode(' Você poderá autorizar de novo depois. '), yes, document.createTextNode(' · '), no);
        line.append(confirm);
      });
      line.append(link);
    } else {
      const link = node('button', 'Autorizar a publicação no acervo', 'link-button'); link.type = 'button';
      link.addEventListener('click', () => {
        if (root.querySelector('.consent-later')) return;
        const box = node('div', null, 'consent-box consent-later');
        const text = node('div', state.termo.texto, 'consent-text'); text.tabIndex = 0; text.setAttribute('aria-label', 'Texto do termo de autorização');
        const yes = node('button', 'Autorizo a disponibilização no acervo', 'btn-primary'); yes.type = 'button';
        const no = node('button', 'Cancelar', 'link-button'); no.type = 'button';
        yes.addEventListener('click', () => run(() => call('POST', '/autorizar', { versao_termo: state.termo.versao }), 'Autorização registrada.'));
        no.addEventListener('click', () => box.remove());
        box.append(text, yes, document.createTextNode(' '), no);
        root.append(box);
      });
      line.append(link);
    }
    root.append(line);
    if (message) root.append(node('p', message, 'repository-feedback'));
  }
  async function run(fn, done) {
    if (busy) return; busy = true;
    for (const b of root.querySelectorAll('button')) b.disabled = true;
    try { state = await fn(); render(done); }
    catch (e) { if (e.message !== 'cancelado') render(e.message); }
    finally { busy = false; for (const b of root.querySelectorAll('button')) b.disabled = false; }
  }
  return Object.freeze({
    async setProject(id) {
      epoch++; project = id; state = null; root.replaceChildren(); uploadForm.hidden = true;
      try { state = await call('GET', ''); render(); }
      catch (e) { if (e.message !== 'cancelado') { root.replaceChildren(node('p', e.message, 'repository-feedback')); } }
    },
    clear() { epoch++; project = null; state = null; root.replaceChildren(); uploadForm.hidden = false; },
  });
};
