'use strict';
// F2-G (088): "Lembrar quem não se inscreveu", junto da lista de alunos elegíveis sem inscrição (Relatórios).
// Cria um aviso no sistema (Avisos e sino) para cada aluno elegível sem inscrição. A tela só reflete: quem pode, se a
// campanha está aberta e se o lembrete do dia já saiu decide o servidor. O envio é idempotente (um por campanha por dia):
// o botão fica desligado durante o envio e um segundo clique devolve o envio já feito. Tudo por textContent.
(function (global) {
    const PHRASE_MAX = 160;
    const node = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; };
    const hour = v => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }); };
    const dateTime = v => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', ' às'); };
    // Igual ao texto do banco ('DD/MM "às" HH24"h"MI', Brasília).
    const deadline = v => { const d = new Date(v); if (Number.isNaN(d.getTime())) return '';
        const p = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
            .formatToParts(d).map(x => [x.type, x.value]));
        return `${p.day}/${p.month} às ${p.hour}h${p.minute}`; };
    const alunos = n => `${n} ${n === 1 ? 'aluno' : 'alunos'}`;
    const onePhrase = t => !/[.!?…]\s+\S/.test(t);
    let seq = 0;

    async function call(client, path, options = {}) {
        const r = await client.auth.getSession(), s = r.data?.session;
        if (r.error || !s?.access_token) throw new Error('Sua sessão terminou. Entre novamente.');
        const headers = { Authorization: `Bearer ${s.access_token}` };
        if (options.body) headers['Content-Type'] = 'application/json';
        const res = await fetch(path, { method: options.method || 'GET', cache: 'no-store', headers, body: options.body ? JSON.stringify(options.body) : undefined });
        let payload = null; try { payload = await res.json(); } catch { /* sem corpo */ }
        if (!res.ok) {
            const message = res.status === 401 ? 'Sua sessão expirou. Entre novamente.'
                : typeof payload?.error === 'string' && res.status < 500 ? payload.error : 'O serviço não respondeu agora. Tente de novo em instantes.';
            throw Object.assign(new Error(message), { status: res.status });
        }
        return payload?.data;
    }

    function preview(nome, encerra, frase) {
        return `“As inscrições da campanha "${nome}" estão abertas até ${deadline(encerra)} e você ainda não escolheu orientador. Abra Inscrições para escolher.`
            + (frase ? ` Recado da coordenação: ${frase}` : '') + '”';
    }

    async function mount(root, { campaignId, client }) {
        if (!root || !client || typeof campaignId !== 'string' || !campaignId) return;
        const id = ++seq; root.dataset.reminder = String(id);
        const stale = () => root.dataset.reminder !== String(id) || !root.isConnected;
        root.className = 'stack reminder';
        root.setAttribute('aria-live', 'polite');
        root.replaceChildren(node('p', 'Consultando o lembrete…', 'muted'));
        let st;
        try { st = await call(client, `/api/coordenacao/lembretes/${encodeURIComponent(campaignId)}`); }
        catch (e) { if (!stale()) root.replaceChildren(node('p', e.status === 403 ? 'Só a coordenação da campanha envia lembretes.' : `Não foi possível consultar o lembrete. ${e.message}`, 'muted')); return; }
        if (stale()) return;
        render(st);

        function sent(info, again) {
            const box = node('div', null, 'callout callout--ok'); box.setAttribute('role', 'status');
            const txt = node('div');
            txt.append(node('strong', again ? 'O lembrete de hoje já tinha saído.' : 'Lembrete enviado.'),
                node('p', `Saiu às ${hour(info.enviado_em)} para ${alunos(info.destinatarios)}${info.por_voce ? ', por você' : ''}. Eles veem em Avisos. O próximo pode sair amanhã.`));
            box.append(txt); return box;
        }
        function render(s) {
            if (s.enviado_hoje) { root.replaceChildren(sent(s.enviado_hoje, false)); return; }
            if (!s.aberta) { root.replaceChildren(node('p', 'O lembrete a quem não se inscreveu só pode sair com as inscrições abertas.', 'muted')); return; }
            if (s.sem_inscricao === 0) { root.replaceChildren(node('p', 'Todos os alunos elegíveis já se inscreveram.', 'muted')); return; }
            const bar = node('div', null, 'bulkbar reminder__bar'); bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Lembrete de inscrição');
            const count = node('span'); count.append(node('strong', alunos(s.sem_inscricao)), document.createTextNode(' ainda sem inscrição'));
            const open = node('button', 'Lembrar quem não se inscreveu', 'btn btn--sm bulkbar__end'); open.type = 'button';
            const formId = `reminder-form-${id}`; open.setAttribute('aria-expanded', 'false'); open.setAttribute('aria-controls', formId);
            bar.append(count, open);
            const last = s.ultimo_envio ? node('p', `Último lembrete desta campanha: ${dateTime(s.ultimo_envio.enviado_em)}, para ${alunos(s.ultimo_envio.destinatarios)}.`, 'muted') : null;

            const form = node('form', null, 'card card__body stack reminder__form'); form.id = formId; form.hidden = true; form.noValidate = true;
            const inputId = `reminder-frase-${id}`, hintId = `${inputId}-dica`, errId = `${inputId}-erro`;
            const field = node('div', null, 'field');
            const label = node('label', 'Recado da coordenação (opcional)', 'label'); label.htmlFor = inputId;
            const input = node('input', null, 'input'); input.id = inputId; input.type = 'text'; input.maxLength = PHRASE_MAX; input.autocomplete = 'off';
            input.setAttribute('aria-describedby', `${hintId} ${errId}`);
            const hint = node('p', `Uma frase só, até ${PHRASE_MAX} caracteres. O aviso já diz a campanha, o prazo e onde se inscrever.`, 'field__hint'); hint.id = hintId;
            const err = node('p', '', 'field__error'); err.id = errId; err.setAttribute('role', 'alert');
            field.append(label, input, hint);
            const prevTitle = node('p', 'Os alunos verão:', 'label');
            const prev = node('p', preview(s.campanha.nome, s.campanha.encerra_em, ''), 'muted');
            const actions = node('div', null, 'row row--wrap');
            const submit = node('button', `Enviar lembrete a ${alunos(s.sem_inscricao)}`, 'btn btn--primary'); submit.type = 'submit';
            const cancel = node('button', 'Cancelar', 'btn'); cancel.type = 'button';
            actions.append(submit, cancel);
            const note = node('p', `Um lembrete por campanha por dia. Sua conta pode enviar até ${s.limite_conta_dia} por dia.`, 'field__hint');
            form.append(field, prevTitle, prev, err, actions, note);

            input.addEventListener('input', () => { err.textContent = ''; input.removeAttribute('aria-invalid'); prev.textContent = preview(s.campanha.nome, s.campanha.encerra_em, input.value.replace(/\s+/g, ' ').trim()); });
            const toggle = show => { form.hidden = !show; open.setAttribute('aria-expanded', String(show)); (show ? input : open).focus?.(); };
            open.addEventListener('click', () => toggle(form.hidden));
            cancel.addEventListener('click', () => toggle(false));
            let busy = false;
            form.addEventListener('submit', async event => {
                event.preventDefault();
                if (busy) return;
                const frase = input.value.replace(/\s+/g, ' ').trim();
                if ([...frase].length > PHRASE_MAX || !onePhrase(frase)) {
                    err.textContent = `O recado pode ter no máximo uma frase, com até ${PHRASE_MAX} caracteres.`;
                    input.setAttribute('aria-invalid', 'true'); input.focus?.(); return;
                }
                busy = true; submit.disabled = true; cancel.disabled = true; submit.textContent = 'Enviando…'; err.textContent = '';
                try {
                    const r = await call(client, `/api/coordenacao/lembretes/${encodeURIComponent(campaignId)}`, { method: 'POST', body: frase ? { frase } : {} });
                    if (stale()) return;
                    const box = sent(r, r.ja_enviado === true); root.replaceChildren(box); box.tabIndex = -1; box.focus?.();
                } catch (e) {
                    if (stale()) return;
                    err.textContent = e.message; busy = false; submit.disabled = false; cancel.disabled = false;
                    submit.textContent = `Enviar lembrete a ${alunos(s.sem_inscricao)}`;
                }
            });
            root.replaceChildren(...[bar, form, last].filter(Boolean));
        }
    }
    global.SgtcaEnrollmentReminder = { mount, preview };
})(window);
