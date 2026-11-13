'use strict';
// Menu de perfil (13/11/2026): botão com as iniciais no canto da barra superior, com nome e e-mail, "Configurações"
// (trocar senha, verificação em duas etapas, meus dados e o que vier depois) e "Sair". Uso:
//   SgtcaProfileMenu.mount(elemento, { nome, email, itens: [{ label, href }], onLogout: async () => {} })
// Novas opções gerais entram na página /settings; itens próprios de uma página entram em `itens`.
(function () {
    function initials(nome, email) {
        const parts = String(nome || '').trim().split(/\s+/).filter(Boolean);
        if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return String(email || '?').slice(0, 1).toUpperCase();
    }
    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }
    function safeHref(href) { return typeof href === 'string' && /^\/(?!\/)[a-z0-9_./?=&#-]*$/i.test(href) ? href : null; }

    function mount(root, options = {}) {
        if (!root) return null;
        root.replaceChildren();
        root.classList.add('sgtca-profile');
        const button = el('button', 'sgtca-profile-button');
        button.type = 'button';
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
        const avatar = el('span', 'sgtca-profile-avatar', initials(options.nome, options.email));
        avatar.setAttribute('aria-hidden', 'true');
        button.append(avatar);
        button.setAttribute('aria-label', `Menu do perfil de ${options.nome || options.email || 'usuário'}`);

        const menu = el('div', 'sgtca-profile-dropdown');
        menu.setAttribute('role', 'menu');
        menu.hidden = true;
        const head = el('div', 'sgtca-profile-head');
        head.append(el('strong', '', options.nome || 'Usuário'));
        if (options.email) head.append(el('span', '', options.email));
        menu.append(head);

        const entries = [...(Array.isArray(options.itens) ? options.itens : []), { label: 'Configurações', href: '/settings' }];
        for (const item of entries) {
            const href = safeHref(item?.href);
            if (!href || typeof item.label !== 'string') continue;
            const link = el('a', 'sgtca-profile-item', item.label);
            link.href = href;
            link.setAttribute('role', 'menuitem');
            menu.append(link);
        }
        const logout = el('button', 'sgtca-profile-item sgtca-profile-logout', 'Sair');
        logout.type = 'button';
        logout.setAttribute('role', 'menuitem');
        logout.addEventListener('click', async () => {
            logout.disabled = true;
            try { if (typeof options.onLogout === 'function') await options.onLogout(); }
            finally { window.location.href = '/'; }
        });
        menu.append(logout);

        const items = () => [...menu.querySelectorAll('.sgtca-profile-item')];
        function close(focus) {
            if (menu.hidden) return;
            menu.hidden = true; button.setAttribute('aria-expanded', 'false');
            if (focus) button.focus();
        }
        function open() { menu.hidden = false; button.setAttribute('aria-expanded', 'true'); items()[0]?.focus(); }
        button.addEventListener('click', () => (menu.hidden ? open() : close(false)));
        document.addEventListener('click', event => { if (!root.contains(event.target)) close(false); });
        root.addEventListener('keydown', event => {
            if (event.key === 'Escape') { close(true); return; }
            if (menu.hidden || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
            event.preventDefault();
            const list = items(); const index = list.indexOf(document.activeElement);
            list[(index + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
        });
        root.append(button, menu);
        return { close };
    }

    window.SgtcaProfileMenu = Object.freeze({ mount, initials });
})();
