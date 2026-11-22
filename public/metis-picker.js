'use strict';
// F2-A: seletor (.picker) no lugar dos campos que pediam identificador. Sem framework, sem dependência.
// Padrão ARIA "combobox com lista": o campo de busca tem role="combobox", aria-expanded, aria-controls e
// aria-activedescendant; as opções ficam num role="listbox". Teclado: ↓ ↑ Home End Enter Esc (e Tab fecha).
// A busca espera um instante depois da última tecla e cancela a anterior (AbortController): só a última resposta vale.
// O valor real (o id) vai para o <input type="hidden"> com o MESMO id/name que o campo de texto tinha: os scripts das
// páginas e os formulários continuam lendo o mesmo lugar. A tela nunca autoriza: quem decide o que aparece é o servidor.
//
// Marcação (a página escreve; o componente completa):
//   <div class="picker" id="…">
//     <div class="input-group"><svg class="i">…search…</svg>
//       <input class="input" id="X-busca" type="text" role="combobox" aria-expanded="false" aria-controls="X-lista" autocomplete="off"></div>
//     <div class="picker__list" hidden></div>
//     <input type="hidden" id="X" name="X">
//   </div>
// Uso: MetisPicker.attach(raiz, { search: (texto, { signal }) => Promise<{ itens:[{id,rotulo,detalhe}], mais }>, minChars: 2 })
(function (global) {
    const DIACRITICS = /[̀-ͯ]/g;
    const fold = value => String(value ?? '').normalize('NFD').replace(DIACRITICS, '').toLowerCase();
    const normalize = value => fold(value).replace(/\s+/g, ' ').trim();
    let counter = 0;

    function initials(name) {
        const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
        return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
    }

    // Trecho que casou com a busca em negrito, comparando sem acento. Sempre como texto (nunca HTML).
    function marked(doc, text, query) {
        const q = normalize(query);
        const plain = [doc.createTextNode(text)];
        if (!q) return plain;
        let flat = ''; const map = [];
        for (let i = 0; i < text.length; i++) for (const ch of fold(text[i])) { flat += ch; map.push(i); }
        const at = flat.indexOf(q);
        if (at < 0) return plain;
        const start = map[at], end = map[at + q.length - 1] + 1;
        const bold = doc.createElement('b'); bold.textContent = text.slice(start, end);
        return [doc.createTextNode(text.slice(0, start)), bold, doc.createTextNode(text.slice(end))].filter(n => n.nodeType === 1 || n.textContent);
    }

    function attach(root, options = {}) {
        if (!root) throw new TypeError('Seletor sem elemento.');
        if (root.metisPicker) return root.metisPicker;
        const doc = root.ownerDocument || global.document;
        const input = options.input || root.querySelector('input[role="combobox"]');
        const popup = options.list || root.querySelector('.picker__list');
        const hidden = options.hidden || root.querySelector('input[type="hidden"]');
        const group = options.group || input.parentNode;
        if (!input || !popup || !hidden || typeof options.search !== 'function') throw new TypeError('Seletor incompleto.');
        const minChars = Number.isInteger(options.minChars) ? options.minChars : 2;
        const delay = Number.isInteger(options.delay) ? options.delay : 250;
        const avatar = options.avatar !== false;
        const uid = `picker${++counter}`;
        const el = (tag, text, className) => { const n = doc.createElement(tag); if (text !== undefined) n.textContent = text; if (className) n.className = className; return n; };

        const listbox = el('div', undefined, 'picker__opts');
        listbox.id = input.getAttribute('aria-controls') || `${uid}-lista`;
        listbox.setAttribute('role', 'listbox');
        listbox.setAttribute('aria-label', options.listLabel || 'Resultados da busca');
        input.setAttribute('aria-controls', listbox.id);
        input.setAttribute('aria-autocomplete', 'list');
        input.setAttribute('aria-expanded', 'false');
        input.setAttribute('autocomplete', 'off');
        input.setAttribute('spellcheck', 'false');
        const live = el('p', '', 'sr-only'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
        const chip = el('div', undefined, 'picker__chip'); chip.hidden = true;
        root.insertBefore(chip, group);
        root.append(live);
        popup.hidden = true;

        let items = [], active = -1, timer = null, controller = null, ticket = 0, selected = null, lastQuery = '';

        function setActive(index) {
            const nodes = listbox.children;
            active = items.length ? Math.max(0, Math.min(index, items.length - 1)) : -1;
            for (let i = 0; i < nodes.length; i++) nodes[i].setAttribute('aria-selected', String(i === active));
            if (active >= 0) {
                input.setAttribute('aria-activedescendant', nodes[active].id);
                nodes[active].scrollIntoView?.({ block: 'nearest' });
            } else input.removeAttribute('aria-activedescendant');
        }
        function open() { popup.hidden = false; input.setAttribute('aria-expanded', 'true'); }
        function close() {
            popup.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1;
        }
        function cancel() {
            clearTimeout(timer); timer = null;
            if (controller) { controller.abort(); controller = null; }
            ticket++;
        }
        // Estado da lista: só mensagem (carregando, vazio, erro, dica) ou opções + rodapé.
        function show(kind, text) {
            items = []; listbox.replaceChildren(); listbox.removeAttribute('aria-busy');
            const parts = [listbox];
            if (kind === 'loading') {
                listbox.setAttribute('aria-busy', 'true');
                const sk = el('div', undefined, 'picker__skel'); sk.setAttribute('aria-hidden', 'true');
                sk.append(el('span', undefined, 'skel'), el('span', undefined, 'skel'));
                parts.push(sk);
            } else {
                const msg = el('p', text, `picker__msg${kind === 'error' ? ' picker__msg--erro' : ''}`);
                parts.push(msg);
            }
            popup.replaceChildren(...parts);
            live.textContent = kind === 'loading' ? 'Buscando…' : text;
            open(); input.removeAttribute('aria-activedescendant'); active = -1;
        }
        function render(data, query) {
            items = data.itens.slice();
            if (!items.length) { show('empty', options.emptyText ? options.emptyText(query) : `Nada encontrado com “${query.trim()}”. Confira a grafia.`); return; }
            listbox.removeAttribute('aria-busy');
            listbox.replaceChildren(...items.map((item, index) => {
                const opt = el('div', undefined, 'picker__opt');
                opt.id = `${listbox.id}-op${index}`;
                opt.setAttribute('role', 'option');
                opt.setAttribute('aria-selected', 'false');
                if (avatar) { const a = el('span', initials(item.rotulo), 'avatar'); a.setAttribute('aria-hidden', 'true'); opt.append(a); }
                const body = el('span', undefined, 'picker__txt');
                const name = el('span', undefined, 'picker__name'); // uma linha só: o trecho em negrito não vira item da coluna
                name.append(...marked(doc, item.rotulo, query));
                body.append(name);
                if (item.detalhe) body.append(el('small', item.detalhe));
                opt.append(body);
                opt.addEventListener('mousedown', event => event.preventDefault()); // o foco fica no campo
                opt.addEventListener('click', () => choose(index));
                return opt;
            }));
            const parts = [listbox];
            if (data.mais) parts.push(el('p', 'Há mais resultados. Continue digitando para encontrar.', 'picker__more'));
            if (options.note) parts.push(el('p', options.note, 'picker__more'));
            popup.replaceChildren(...parts);
            live.textContent = `${items.length} resultado${items.length === 1 ? '' : 's'}${data.mais ? ' (há mais)' : ''}. Use as setas para escolher.`;
            open(); setActive(0);
        }
        async function run(query) {
            cancel();
            const mine = ticket;
            controller = typeof AbortController === 'function' ? new AbortController() : null;
            const signal = controller?.signal;
            show('loading');
            let data;
            try {
                data = await options.search(query, { signal });
                if (!data || !Array.isArray(data.itens)) throw new Error('A busca está indisponível agora. Tente de novo.');
            } catch (error) {
                if (mine !== ticket || signal?.aborted) return; // busca substituída: a nova manda
                controller = null;
                show('error', error?.message || 'A busca está indisponível agora. Tente de novo.');
                return;
            }
            if (mine !== ticket) return;
            controller = null;
            render(data, query);
        }
        function schedule(now = false) {
            const query = input.value;
            lastQuery = query;
            cancel();
            if (normalize(query).length < minChars) {
                if (minChars > 0 && normalize(query).length) show('hint', `Digite pelo menos ${minChars} letras.`);
                else close();
                return;
            }
            if (now || delay === 0) { run(query); return; }
            timer = setTimeout(() => { timer = null; run(query); }, delay);
        }
        function paintChip(item) {
            chip.replaceChildren();
            if (avatar) { const a = el('span', initials(item.rotulo), 'avatar avatar--sm'); a.setAttribute('aria-hidden', 'true'); chip.append(a); }
            const text = el('span', undefined, 'picker__txt');
            text.append(el('strong', item.rotulo));
            if (item.detalhe) text.append(el('small', item.detalhe));
            const remove = el('button', 'Remover', 'btn btn--sm btn--ghost picker__remove');
            remove.type = 'button';
            remove.setAttribute('aria-label', `Remover ${item.rotulo}${options.label ? ` de ${options.label}` : ''}`);
            remove.disabled = input.disabled === true;
            remove.addEventListener('click', () => { clear(); input.focus?.(); });
            chip.append(text, remove);
            chip.hidden = false; group.hidden = true;
            return remove;
        }
        function set(item, { silent = false, focus = false } = {}) {
            if (!item || typeof item.id !== 'string' || !item.id || typeof item.rotulo !== 'string') { clear({ silent }); return; }
            cancel(); close();
            selected = { ...item };
            hidden.value = item.id;
            input.value = '';
            const remove = paintChip(selected);
            if (focus) remove.focus?.();
            if (!silent) {
                hidden.dispatchEvent?.(new global.Event('change', { bubbles: true }));
                options.onSelect?.(selected);
            }
        }
        function choose(index) {
            const item = items[index];
            if (!item) return;
            live.textContent = `${item.rotulo} escolhido.`;
            set(item, { focus: true });
        }
        function clear({ silent = false } = {}) {
            cancel(); close();
            const had = selected !== null || hidden.value !== '';
            selected = null; hidden.value = ''; input.value = '';
            chip.hidden = true; chip.replaceChildren(); group.hidden = false;
            if (had && !silent) {
                hidden.dispatchEvent?.(new global.Event('change', { bubbles: true }));
                options.onClear?.();
            }
        }

        input.addEventListener('input', () => schedule());
        input.addEventListener('focus', () => { if (minChars === 0 && !selected && popup.hidden && options.openOnFocus !== false) schedule(true); });
        input.addEventListener('keydown', event => {
            const key = event.key;
            const listOpen = !popup.hidden && items.length > 0;
            if (key === 'ArrowDown' || key === 'ArrowUp') {
                event.preventDefault();
                if (!listOpen) { if (items.length) { open(); setActive(key === 'ArrowDown' ? 0 : items.length - 1); } else schedule(true); return; }
                setActive(active + (key === 'ArrowDown' ? 1 : -1));
            } else if ((key === 'Home' || key === 'End') && listOpen) {
                event.preventDefault(); setActive(key === 'Home' ? 0 : items.length - 1);
            } else if (key === 'Enter') {
                if (!popup.hidden) event.preventDefault(); // Enter na lista escolhe; nunca envia o formulário sem querer
                if (listOpen && active >= 0) choose(active);
            } else if (key === 'Escape') {
                if (!popup.hidden) { event.preventDefault(); event.stopPropagation?.(); cancel(); close(); }
                else if (input.value) { event.preventDefault(); event.stopPropagation?.(); input.value = ''; lastQuery = ''; }
            } else if (key === 'Tab') { cancel(); close(); }
        });
        root.addEventListener('focusout', event => {
            const next = event.relatedTarget;
            if (!next || !root.contains?.(next)) { cancel(); close(); }
        });
        const form = typeof root.closest === 'function' ? root.closest('form') : null;
        form?.addEventListener('reset', () => setTimeout(() => clear({ silent: true }), 0));

        const api = Object.freeze({
            set: (item, opts) => set(item, { silent: true, ...opts }),
            clear: opts => clear({ silent: true, ...opts }),
            value: () => hidden.value,
            item: () => (selected ? { ...selected } : null),
            close: () => { cancel(); close(); },
            focus: () => (selected ? chip.querySelector?.('button') : input)?.focus?.(),
            search: () => schedule(true),
            get query() { return lastQuery; },
            root,
        });
        root.metisPicker = api;
        return api;
    }

    const MetisPicker = Object.freeze({ attach, normalize, initials });
    if (typeof module === 'object' && module.exports) module.exports = MetisPicker;
    global.MetisPicker = MetisPicker;
})(typeof window !== 'undefined' ? window : globalThis);
