'use strict';

const express = require('express');
const { validateNotificationId } = require('../validation');

function sessionRouter({ service, permissionsService = null, campaignsService = null, archiveService = null, boardService = null, accountsService = null, deadlinesService = null, auditService = null, authenticate }) {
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
            if (campaignsService) {
                try {
                    const available = await campaignsService.list({ userId: req.auth.userId, requestId: req.requestId });
                    const campaigns = Array.isArray(available?.campanhas) ? available.campanhas : [];
                    const manages = campaigns.some(item => item.acoes?.gerenciar === true);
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
            // LGPD (069): todos podem baixar os próprios dados; a coordenação vê ali também a retenção.
            navigation.itens = [...navigation.itens, { id: 'my-data', label: 'Meus dados',
                description: 'Baixe os principais dados que o SGTCA guarda sobre a sua conta.', href: '/my-data' }];
            navigation.itens = [...navigation.itens, { id: 'mfa', label: 'Verificação em duas etapas',
                description: 'Proteja a sua conta com um código do aplicativo autenticador.', href: '/mfa' }];
            res.set('Cache-Control', 'no-store').json({ data: navigation });
        } catch (error) {
            next(error);
        }
    });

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

module.exports = { sessionRouter };
