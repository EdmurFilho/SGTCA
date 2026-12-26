'use strict';

const express = require('express');
const { validateNotificationId } = require('../validation');

// F0-C (contrato METIS, seção 4): campo `menu` de GET /api/navigation, menu completo da moldura, na ordem de exibição.
// O menu NÃO cria permissão: cada entrada só existe se o item correspondente em `itens` já foi gerado pela
// mesma sonda que hoje autoriza aquela área (nenhuma sonda nova). Ícones: nomes de public/metis-icons.svg.
// Fora por enquanto: `servidor` (o painel é liberado só pelo terminal e não há sonda pela sessão).
// `mensagens` vale para aluno e orientador: desde a 124, /messages sem projeto lista as conversas do orientador.
const MENU_GROUPS = Object.freeze([['principal', null], ['acompanhar', 'Acompanhar'], ['administrar', 'Administração']]);
const MENU_ENTRIES = Object.freeze([
    // [grupo, id, rótulo, ícone, ids de `itens` que liberam a entrada (o primeiro presente dá o href)]
    ['principal', 'meu-tca', 'Meu TCA', 'file-text', ['student-project']],
    ['principal', 'inscricoes', 'Inscrições', 'flag', ['student-campaigns']],
    ['principal', 'orientandos', 'Orientandos', 'graduation-cap', ['professor-projects']],
    ['principal', 'mensagens', 'Mensagens', 'message-square', ['student-project', 'professor-projects']],
    ['principal', 'minhas-bancas', 'Minhas bancas', 'clipboard-check', ['my-boards']],
    ['principal', 'campanhas', 'Campanhas', 'megaphone', ['campaign-administration']],
    ['principal', 'orientadores', 'Orientadores', 'users', ['campaign-administration']],
    ['principal', 'projetos', 'Projetos', 'folder-open', ['campaign-administration']], // F2-E
    ['principal', 'comunicados', 'Comunicados', 'send', ['campaign-administration']], // F2-G (F2-R2: ícone próprio, diferente de Campanhas)
    ['principal', 'prazos', 'Prazos', 'calendar-clock', ['deadline-admin']],
    ['principal', 'bancas', 'Bancas', 'scale', ['board-administration']],
    ['principal', 'acervo', 'Acervo', 'library', ['institutional-archive']],
    ['principal', 'catalogacao', 'Catalogação', 'archive', ['archive-catalog']],
    ['acompanhar', 'agenda', 'Agenda', 'calendar-days', ['calendar', 'my-deadlines']],
    ['acompanhar', 'relatorios', 'Relatórios', 'chart-column', ['reports']],
    ['administrar', 'contas', 'Contas', 'users', ['accounts']],
    ['administrar', 'turmas', 'Turmas', 'graduation-cap', ['turmas']],
    ['administrar', 'acessos', 'Acessos', 'shield-check', ['access-administration']],
    ['administrar', 'auditoria', 'Auditoria', 'history', ['audit']],
]);
const MENU_HREFS = Object.freeze({ 'student-project': '/project', 'student-campaigns': '/campaigns', 'professor-projects': '/teacher',
    'my-boards': '/my-boards', 'campaign-administration': '/campaign-admin', 'deadline-admin': '/deadline-admin',
    'board-administration': '/board-admin', 'institutional-archive': '/archive', 'archive-catalog': '/archive-admin',
    calendar: '/calendar', 'my-deadlines': '/my-deadlines', reports: '/reports', accounts: '/accounts', turmas: '/turmas',
    'access-administration': '/access-admin', audit: '/audit' });
const MENU_MESSAGES_HREF = '/messages';
// Entradas cujo endereço não é o da fonte que as libera (a fonte só diz QUEM vê; o servidor de cada página decide o acesso).
const MENU_ENTRY_HREFS = Object.freeze({ mensagens: MENU_MESSAGES_HREF, orientadores: '/orientadores', projetos: '/projects-admin', comunicados: '/comunicados' });

function buildMenu(itens) {
    // Conta só item liberado: com o href esperado e não desabilitado (Meu TCA exige enabled === true).
    const granted = new Set((Array.isArray(itens) ? itens : []).filter(item => item && Object.hasOwn(MENU_HREFS, item.id)
        && item.href === MENU_HREFS[item.id] && (item.id === 'student-project' ? item.enabled === true : item.enabled !== false)).map(item => item.id));
    const groups = new Map(MENU_GROUPS.map(([id, label]) => [id, { id, label, itens: [] }]));
    groups.get('principal').itens.push({ id: 'inicio', label: 'Início', href: '/home', icon: 'house' });
    for (const [group, id, label, icon, sources] of MENU_ENTRIES) {
        const source = sources.find(item => granted.has(item));
        if (source) groups.get(group).itens.push({ id, label, href: Object.hasOwn(MENU_ENTRY_HREFS, id) ? MENU_ENTRY_HREFS[id] : MENU_HREFS[source], icon });
    }
    return [...groups.values()].filter(group => group.itens.length > 0);
}

function sessionRouter({ service, permissionsService = null, campaignsService = null, archiveService = null, boardService = null, accountsService = null, turmasService = null, deadlinesService = null, auditService = null, authenticate }) {
    // 066: troca de senha pendente (null = estado indisponível; a operação acadêmica continua bloqueada no banco).
    async function accountState(req) {
        if (typeof accountsService?.state !== 'function') return {};
        try { return await accountsService.state({ userId: req.auth.userId, requestId: req.requestId }); }
        catch { return { indisponivel: true }; }
    }
    async function pendingPassword(req) { return (await accountState(req)).trocaSenhaPendente === true; }

    const router = express.Router();

    router.get('/me', authenticate, async (req, res, next) => {
        try {
            const profile = await service.getMyProfile({ userId: req.auth.userId });
            const state = await accountState(req);
            res.set('Cache-Control', 'no-store').json({ data: { perfil: profile, ...(state.trocaSenhaPendente ? { trocaSenhaPendente: true } : {}),
                ...(!state.trocaSenhaPendente && state.mfaPendente ? { mfaPendente: true } : {}) } });
        } catch (error) {
            next(error);
        }
    });

    router.get('/navigation', authenticate, async (req, res, next) => {
        try {
            const state = await accountState(req);
            // 070: sem o estado da conta não dá para saber se falta a verificação: menu vazio (falha fechada).
            if (state.indisponivel) {
                const perfil = await service.getMyProfile({ userId: req.auth.userId });
                res.set('Cache-Control', 'no-store').json({ data: { perfil, itens: [], modulosIndisponiveis: ['conta'] } });
                return;
            }
            if (state.trocaSenhaPendente || state.mfaPendente) {
                const perfil = await service.getMyProfile({ userId: req.auth.userId });
                res.set('Cache-Control', 'no-store').json({ data: { perfil, itens: [],
                    ...(state.trocaSenhaPendente ? { trocaSenhaPendente: true } : { mfaPendente: true }) } });
                return;
            }
            // F0-C: `menu` derivado só dos itens que as sondas já geraram (nenhuma sonda nova); campos de antes intactos.
            const navigation = await buildNavigation(req);
            res.set('Cache-Control', 'no-store').json({ data: { ...navigation, menu: buildMenu(navigation.itens) } });
        } catch (error) {
            next(error);
        }
    });

    // Sondas de /api/navigation, em sequência e na ordem de sempre (os itens saem na mesma ordem). Só para conta em estado aberto.
    // Sequência de propósito: cada sonda abre uma transação própria e o pool PostgreSQL tem no máximo 10 conexões;
    // rodar as ~10 em paralelo deixaria uma única requisição ocupar o pool inteiro.
    async function buildNavigation(req) {
            const navigation = await service.getMyNavigation({ userId: req.auth.userId, requestId:req.requestId });
            if (typeof permissionsService?.getAdminModel === 'function') {
                try {
                    await permissionsService.getAdminModel({ userId: req.auth.userId, requestId: req.requestId });
                    navigation.itens = [...navigation.itens, { id: 'access-administration', label: 'Gestão de acessos',
                        description: 'Consulte funções concedidas e bloqueios das contas da escola.', href: '/access-admin' }];
                } catch (error) {
                    if (error.status === 503) navigation.modulosIndisponiveis = [...(navigation.modulosIndisponiveis || []), 'gestao-acessos'];
                    else if (error.status !== 403 && error.status !== 404) throw error;
                }
            }
            if (typeof accountsService?.list === 'function') {
                try {
                    await accountsService.list({ userId: req.auth.userId, requestId: req.requestId }, { search: '', limit: 1, cursor: null });
                    navigation.itens = [...navigation.itens, { id: 'accounts', label: 'Contas de usuários',
                        description: 'Crie e importe contas, redefina acessos e desative cadastros.', href: '/accounts' }];
                } catch (error) {
                    if (error.status === 503) navigation.modulosIndisponiveis = [...(navigation.modulosIndisponiveis || []), 'contas'];
                    else if (error.status !== 403 && error.status !== 404) throw error;
                }
            }
            if (typeof turmasService?.authorize === 'function') {
                try {
                    await turmasService.authorize({ userId: req.auth.userId, requestId: req.requestId });
                    navigation.itens = [...navigation.itens, { id: 'turmas', label: 'Turmas',
                        description: 'Organize as turmas e registre a passagem dos alunos entre anos letivos.', href: '/turmas' }];
                } catch (error) {
                    if (error.status === 503) navigation.modulosIndisponiveis = [...(navigation.modulosIndisponiveis || []), 'turmas'];
                    else if (error.status !== 403 && error.status !== 404) throw error;
                }
            }
            if (campaignsService) {
                try {
                    const available = await campaignsService.list({ userId: req.auth.userId, requestId: req.requestId });
                    const campaigns = Array.isArray(available?.campanhas) ? available.campanhas : [];
                    const manages = available?.pode_criar === true || campaigns.some(item => item.acoes?.gerenciar === true);
                    const enrollmentOpen = campaigns.some(item=>item.estado==='aberta' && item.acoes?.consultar===true);
                    if (manages || enrollmentOpen) navigation.itens = [...navigation.itens, manages ? {
                        id: 'campaign-administration', label: 'Administração de campanhas',
                        description: 'Configure campanhas, elegibilidade, ofertas e intervenções.', href: '/campaign-admin',
                    } : {
                        id: 'student-campaigns', label: 'Inscrições',
                        description: 'Escolha uma oferta disponível na campanha acadêmica.', href: '/campaigns',
                    }];
                } catch (error) {
                    if (error.status === 503) navigation.modulosIndisponiveis = [...(navigation.modulosIndisponiveis || []), 'campanhas'];
                    else if (error.status !== 403 && error.status !== 404) throw error;
                }
            }
            if (archiveService) {
                if (!navigation.itens.some(item=>item.id==='institutional-archive')) navigation.itens = [...navigation.itens, {
                    id: 'institutional-archive', label: 'Acervo de TCAs',
                    description: 'Pesquise trabalhos concluídos de turmas anteriores por título, tema e ano.', href: '/archive',
                }];
                if (typeof archiveService.listAdministration === 'function') {
                    try {
                        await archiveService.listAdministration({ userId: req.auth.userId, requestId: req.requestId, page: 1 });
                        navigation.itens = [...navigation.itens, {
                            id: 'archive-catalog', label: 'Catalogação do acervo',
                            description: 'Registre e organize trabalhos históricos antes da publicação.', href: '/archive-admin',
                        }];
                    } catch (error) {
                        if (error.status === 503) navigation.modulosIndisponiveis = [...(navigation.modulosIndisponiveis || []), 'catalogacao-acervo'];
                        else if (error.status !== 403 && error.status !== 404) throw error;
                    }
                }
            }
            // Relatórios (065): para quem gerencia campanhas ou o acervo; o banco confere cada relatório.
            if (navigation.itens.some(item => item.id === 'campaign-administration' || item.id === 'archive-catalog')) {
                navigation.itens = [...navigation.itens, { id: 'reports', label: 'Relatórios',
                    description: 'Inscrições e vagas, bancas e notas e acervo, com exportação para planilha.', href: '/reports' }];
            }
            if (boardService && typeof boardService.listProjects === 'function') {
                try {
                    const available = await boardService.listProjects({
                        userId: req.auth.userId, requestId: req.requestId, limit: 1, cursor: null,
                    });
                    if (Array.isArray(available?.projetos) && available.projetos.length > 0) {
                        navigation.itens = [...navigation.itens, {
                            id: 'board-administration', label: 'Coordenação de bancas',
                            description: 'Componha bancas e registre decisões de leitura e avaliação.', href: '/board-admin',
                        }];
                    }
                } catch (error) {
                    if (error.status === 503) navigation.modulosIndisponiveis = [...(navigation.modulosIndisponiveis || []), 'coordenacao-bancas'];
                    else if (error.status !== 403 && error.status !== 404) throw error;
                }
            }
            if (boardService && typeof boardService.listMyBoards === 'function') {
                try {
                    const available = await boardService.listMyBoards({
                        userId: req.auth.userId, requestId: req.requestId, limit: 1, cursor: null,
                    });
                    if (Array.isArray(available?.bancas) && available.bancas.length > 0) {
                        navigation.itens = [...navigation.itens, {
                            id: 'my-boards', label: 'Minhas bancas',
                            description: 'Consulte os trabalhos das bancas em que você participa, conforme liberação.', href: '/my-boards',
                        }];
                    }
                } catch (error) {
                    if (error.status === 503) navigation.modulosIndisponiveis = [...(navigation.modulosIndisponiveis || []), 'minhas-bancas'];
                    else if (error.status !== 403 && error.status !== 404) throw error;
                }
            }
            if (typeof boardService?.listCalendar === 'function') {
                try {
                    const available = await boardService.listCalendar({ userId: req.auth.userId,
                        requestId: req.requestId, limit: 1, cursor: null });
                    if (Array.isArray(available?.apresentacoes) && available.apresentacoes.length > 0) {
                        navigation.itens = [...navigation.itens, { id: 'calendar', label: 'Minhas apresentações',
                            description: 'Consulte data, horário, local e formato das apresentações em que participa.', href: '/calendar' }];
                    }
                } catch (error) {
                    if (error.status === 503) navigation.modulosIndisponiveis = [...(navigation.modulosIndisponiveis || []), 'calendario'];
                    else if (error.status !== 403 && error.status !== 404) throw error;
                }
            }
            // Prazos (067): gestão para quem tem prazos.gerenciar em alguma campanha; consulta para aluno/orientador com projeto.
            if (deadlinesService) {
                const who = { userId: req.auth.userId, requestId: req.requestId };
                const items = [
                    [async () => (await deadlinesService.campaigns(who)).length > 0, { id: 'deadline-admin', label: 'Prazos e prorrogações',
                        description: 'Defina prazos da campanha e conceda prorrogações individuais ou coletivas.', href: '/deadline-admin' }],
                    [async () => (await deadlinesService.mine(who)).projetos.length > 0, { id: 'my-deadlines', label: 'Prazos',
                        description: 'Consulte os prazos gerais e as prorrogações dos seus projetos.', href: '/my-deadlines' }],
                ];
                for (const [available, item] of items) {
                    try { if (await available()) navigation.itens = [...navigation.itens, item]; }
                    catch (error) {
                        if (error.status === 503) navigation.modulosIndisponiveis = [...new Set([...(navigation.modulosIndisponiveis || []), 'prazos'])];
                        else if (error.status !== 403 && error.status !== 404) throw error;
                    }
                }
            }
            // Auditoria (068): só para quem tem auditoria.consultar global (checagem sem registrar consulta).
            if (typeof auditService?.canQuery === 'function') {
                try {
                    if (await auditService.canQuery({ userId: req.auth.userId, requestId: req.requestId })) navigation.itens = [...navigation.itens, { id: 'audit',
                        label: 'Auditoria', description: 'Consulte quem fez o quê e quando, com filtros e exportação.', href: '/audit' }];
                } catch (error) {
                    if (error.status === 503) navigation.modulosIndisponiveis = [...new Set([...(navigation.modulosIndisponiveis || []), 'auditoria'])];
                    else if (error.status !== 403 && error.status !== 404) throw error;
                }
            }
            // Meus dados (069), verificação em duas etapas (070) e trocar senha ficam em Configurações (/settings),
            // no menu de perfil do canto da barra superior, e não como cartões da página inicial.
            return navigation;
    }

    router.get('/notifications', authenticate, async (req, res, next) => {
        try {
            const result = await service.listNotifications({
                userId: req.auth.userId,
                requestId: req.requestId,
                limit: req.query.limit,
                cursor: req.query.cursor,
                unread: req.query.unread,
            });
            res.set('Cache-Control', 'no-store').json({
                data: { notificacoes: result.itens, naoLidas: result.naoLidas, proximoCursor: result.proximoCursor ?? null },
            });
        } catch (error) {
            next(error);
        }
    });

    router.patch('/notifications/:notificationId/read', authenticate, async (req, res, next) => {
        try {
            const notificationId = validateNotificationId(req.params.notificationId);
            const notification = await service.markNotificationRead({
                userId: req.auth.userId,
                requestId: req.requestId,
                notificationId,
            });
            res.set('Cache-Control', 'no-store').json({ success: true, data: { notificacao: notification } });
        } catch (error) {
            next(error);
        }
    });

    return router;
}

module.exports = { sessionRouter, buildMenu };
