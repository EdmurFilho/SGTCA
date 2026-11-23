'use strict';

// F1-A: GET /api/me/resumo — o que o Início precisa para o perfil de quem pede. Só leitura.
// Montado SÓ com métodos de serviço que já existem e já autorizam no banco (nenhum SQL novo, nenhuma migração):
//   perfil ........ service.getMyProfile                 (sgtca.consultar_perfil_sessao)
//   projeto ....... service.getStudentDashboard          (perfil + sgtca.consultar_projeto_proprio)
//   vários ........ service.listStudentProjects          (perfil + sgtca.listar_projetos_proprios), só se ambíguo
//   versões ....... service.listStudentVersions          (perfil + resolver_projeto_proprio + listar_versoes_projeto_contextual)
//   prazos ........ deadlinesService.mine                (sgtca.meus_prazos)
//   banca ......... boardService.listCalendar            (sgtca.listar_agenda_participante), em produção ou com a banca
//   resultado ..... boardService.getMyResult             (sgtca.consultar_meu_resultado_banca), da banca em diante
//   acervo ........ archiveConsentService.myArchive      (sgtca.listar_meus_tcas_acervo), só aprovado
//   inscrição ..... campaignsService.list                (sgtca.listar_campanhas), só sem projeto
// A identidade vem só do token (req.auth.userId): nada de query, corpo ou cabeçalho escolhe o aluno ou o projeto.
// Cada bloco secundário que responde 503 vira "indisponível" sem derrubar a rota; 403/404 de bloco vira bloco vazio;
// estados da conta (senha temporária, verificação em duas etapas, sessão encerrada) e erros inesperados sobem.
// As chamadas são em sequência (cada uma abre uma transação; o pool tem 10 conexões), como em /api/navigation.
//
// F1-H: professor (orientador) recebe os orientandos, a fila de revisão e os próximos prazos e bancas:
//   orientandos ... service.getProfessorDashboard        (consultar_perfil_orientador + listar_projetos_orientados), até 50
//   versões ....... service.listProfessorProjectVersions (perfil + listar_versoes_projeto_contextual), por projeto em
//                   produção ou com ajustes, até MAX_PROJETOS_FILA; o id do projeto vem da RPC acima, nunca do cliente
//   prazos ........ deadlinesService.mine                (sgtca.meus_prazos: projetos do próprio orientador)
//   bancas ........ boardService.listCalendar            (sgtca.listar_agenda_participante: bancas de que participa)
//   devolução ..... reportsService.myTurnaround          (sgtca.minha_devolucao_orientador, F4-H/108: só o próprio número)
// Custo: 5 + 2 × (trabalhos em produção ou com ajustes, até 12) transações; sem orientandos, 2.

const express = require('express');
const rateLimit = require('express-rate-limit');
const summary = require('../services/student-summary');
const advisor = require('../services/advisor-summary');

const CONTA = new Set(['PASSWORD_CHANGE_REQUIRED', 'MFA_REQUIRED', 'PROFILE_FORBIDDEN', 'PROFILE_INACTIVE', 'PROFILE_NOT_FOUND', 'ROLE_FORBIDDEN', 'SESSION_REVOKED']);
const ETAPA_NOME = Object.fromEntries(summary.ETAPAS);
const MAX_ORIENTANDOS = 50;
const MAX_PROJETOS_FILA = 12;

function meSummaryRouter({ service, deadlinesService = null, boardService = null, campaignsService = null, archiveConsentService = null, reportsService = null, authenticate, now = () => Date.now() }) {
    const router = express.Router();
    // Por conta, depois de authenticate (F1-R2): uma turma atrás de um endereço só abre o Início ao mesmo tempo.
    // Quem chega sem token válido nem passa daqui (o limite geral conta esses por endereço).
    const limiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas consultas em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' } });

    // Bloco secundário: devolve o valor, ou null (vazio ou indisponível). 503 e serviço ausente entram em `indisponivel`.
    async function bloco(nome, disponivel, chamada, indisponivel) {
        if (!disponivel) { indisponivel.add(nome); return null; }
        try { return await chamada(); }
        catch (error) {
            if (CONTA.has(error?.code) || error?.status === 401) throw error;
            if (error?.status === 503) { indisponivel.add(nome); return null; }
            if (error?.status === 403 || error?.status === 404) return null;
            throw error;
        }
    }

    function campanhaVisivel(lista) {
        const campanhas = Array.isArray(lista?.campanhas) ? lista.campanhas : [];
        const consultavel = campanhas.filter(c => c && c.acoes?.consultar === true);
        const escolhida = consultavel.find(c => c.estado === 'aberta') || consultavel.find(c => c.estado === 'agendada');
        if (!escolhida) return null;
        return { nome: summary.texto(escolhida.nome, 120), estado: escolhida.estado,
            abreEm: typeof escolhida.abre_em === 'string' ? escolhida.abre_em : null, encerraEm: typeof escolhida.encerra_em === 'string' ? escolhida.encerra_em : null };
    }

    async function resumoAluno(who) {
        const indisponivel = new Set();
        const vazio = situacao => ({ situacao, projeto: null, trilha: null, proximaAcao: null, pendencias: [], prazos: null,
            movimentacoes: null, campanha: null, projetos: null, indisponivel: [...indisponivel] });
        let projeto = null, situacao = 'projeto';
        try {
            projeto = (await service.getStudentDashboard({ studentId: who.userId, requestId: who.requestId }))?.projeto || null;
            if (!projeto) situacao = 'sem-projeto';
        } catch (error) {
            if (CONTA.has(error?.code) || error?.status === 401) throw error;
            if (error?.status === 409 && error.code === 'PROJETO_CONTEXTO_AMBIGUO') situacao = 'varios-projetos';
            else if (error?.status === 503) { indisponivel.add('projeto'); return vazio('indisponivel'); }
            else if (error?.status === 403) return vazio('sem-acesso');
            else throw error;
        }

        if (situacao === 'varios-projetos') {
            const lista = await bloco('projeto', typeof service.listStudentProjects === 'function',
                () => service.listStudentProjects({ studentId: who.userId, requestId: who.requestId, limit: 10, cursor: null }), indisponivel);
            const projetos = (Array.isArray(lista?.projetos) ? lista.projetos : []).map(p => {
                const etapa = summary.etapaAtual({ projeto: { status: p.estado, tema_proposto: p.tema } });
                return { tema: summary.texto(p.tema, 300), orientador: summary.texto(p.orientador_nome, 120), etapa, etapaNome: ETAPA_NOME[etapa] || null,
                    destino: summary.destino(`/project?project=${p.id_projeto}`) };
            }).filter(p => p.destino);
            return { ...vazio('varios-projetos'), projetos: lista ? projetos : null, maisProjetos: Boolean(lista?.proximo_cursor),
                indisponivel: [...indisponivel] };
        }

        if (situacao === 'sem-projeto') {
            const lista = await bloco('campanhas', typeof campaignsService?.list === 'function', () => campaignsService.list(who), indisponivel);
            const campanha = campanhaVisivel(lista);
            const ctx = { projeto: null, campanha };
            return { ...vazio('sem-projeto'), campanha, trilha: summary.montarTrilha(ctx), proximaAcao: summary.proximaAcao(ctx), prazos: [], movimentacoes: [],
                indisponivel: [...indisponivel] };
        }

        const status = projeto.status;
        const versoes = await bloco('versoes', typeof service.listStudentVersions === 'function',
            () => service.listStudentVersions({ studentId: who.userId, requestId: who.requestId }), indisponivel);
        const meus = await bloco('prazos', typeof deadlinesService?.mine === 'function', () => deadlinesService.mine(who), indisponivel);
        let agenda = null, resultado = null, acervo = null;
        if (['em_producao', 'enviado_banca'].includes(status)) {
            const cal = await bloco('banca', typeof boardService?.listCalendar === 'function',
                () => boardService.listCalendar({ ...who, limit: 5, cursor: null }), indisponivel);
            agenda = summary.agendaFutura(cal?.apresentacoes, now());
        }
        if (['enviado_banca', 'ajustes_requeridos', 'aprovado'].includes(status)) {
            resultado = await bloco('resultado', typeof boardService?.getMyResult === 'function',
                () => boardService.getMyResult({ ...who, projectId: projeto.id }), indisponivel);
        }
        if (status === 'aprovado') {
            const meusTcas = await bloco('acervo', typeof archiveConsentService?.myArchive === 'function', () => archiveConsentService.myArchive(who), indisponivel);
            acervo = (Array.isArray(meusTcas?.tcas) ? meusTcas.tcas : []).find(t => t?.id_projeto === projeto.id) || null;
        }
        const prazos = meus ? summary.prazosDoProjeto(meus, projeto.id) : null;
        const orientador = summary.texto(projeto.usuarios_professor?.nome, 120);
        const ctx = { projeto, versoes: Array.isArray(versoes) ? versoes : null, prazos, agenda, resultado, acervo };
        return {
            situacao: 'projeto',
            projeto: { tema: summary.texto(projeto.tema_proposto, 300), estado: status, orientador: orientador ? { nome: orientador } : null },
            trilha: summary.montarTrilha(ctx),
            proximaAcao: summary.proximaAcao(ctx),
            pendencias: summary.pendencias(ctx),
            prazos: indisponivel.has('prazos') && !agenda ? null : summary.listaDePrazos(prazos, agenda),
            movimentacoes: indisponivel.has('versoes') ? null : summary.movimentacoes({ versoes, resultado, acervo, orientador }),
            campanha: null, projetos: null,
            indisponivel: [...indisponivel],
        };
    }

    // F1-H: Início do orientador. A identidade é só a do token; os projetos são os que o banco devolveu como orientados.
    async function resumoOrientador(who) {
        const indisponivel = new Set();
        const vazio = situacao => ({ situacao, orientandos: null, totalOrientandos: 0, maisOrientandos: false, fila: null, filaIncompleta: false,
            prazos: null, indisponivel: [...indisponivel] });
        let painel;
        try {
            painel = await service.getProfessorDashboard({ professorId: who.userId, requestId: who.requestId, limit: MAX_ORIENTANDOS, cursor: null });
        } catch (error) {
            if (CONTA.has(error?.code) || error?.status === 401) throw error;
            if (error?.status === 503) { indisponivel.add('orientandos'); return vazio('indisponivel'); }
            if (error?.status === 403) return vazio('sem-acesso');
            throw error;
        }
        const projetos = (Array.isArray(painel?.projetos) ? painel.projetos : []).filter(p => p && typeof p.id === 'string');
        if (!projetos.length) return { ...vazio('sem-orientandos'), orientandos: [], fila: [], prazos: [] };

        // Fila: versões só dos trabalhos em que cabe parecer. Um 503 encerra a leitura (a fila fica indisponível,
        // em vez de parcial: "a mais antiga" não pode mentir); 403/404 de um projeto (saiu da orientação) só o pula.
        const agora = now();
        const candidatos = projetos.filter(p => advisor.ESTADOS_COM_REVISAO.includes(p.status));
        const versoes = new Map();
        let filaDisponivel = typeof service.listProfessorProjectVersions === 'function';
        for (const p of candidatos.slice(0, MAX_PROJETOS_FILA)) {
            if (!filaDisponivel) break;
            try {
                const lista = await service.listProfessorProjectVersions({ professorId: who.userId, projectId: p.id, requestId: who.requestId });
                if (Array.isArray(lista)) versoes.set(p.id, lista);
            } catch (error) {
                if (CONTA.has(error?.code) || error?.status === 401) throw error;
                if (error?.status === 503) { filaDisponivel = false; break; }
                if (error?.status === 403 || error?.status === 404) continue;
                throw error;
            }
        }
        if (!filaDisponivel) { indisponivel.add('fila'); versoes.clear(); }
        const fila = filaDisponivel
            ? advisor.ordenarFila(projetos.map(p => advisor.itemFila(p, versoes.get(p.id), agora)).filter(Boolean))
            : null;

        const meus = await bloco('prazos', typeof deadlinesService?.mine === 'function', () => deadlinesService.mine(who), indisponivel);
        const cal = await bloco('banca', typeof boardService?.listCalendar === 'function',
            () => boardService.listCalendar({ ...who, limit: 10, cursor: null }), indisponivel);
        const semPrazos = indisponivel.has('prazos') && indisponivel.has('banca');
        // F4-H: o próprio tempo de devolução (o banco usa o ator; nunca o de outro orientador). Sem o serviço, o bloco
        // só não aparece; 503 entra em `indisponivel`.
        const devolucao = typeof reportsService?.myTurnaround === 'function'
            ? advisor.devolucao(await bloco('devolucao', true, () => reportsService.myTurnaround(who), indisponivel)) : null;
        return {
            situacao: 'orientandos',
            orientandos: advisor.ordenarOrientandos(projetos.map(p => advisor.orientando(p, versoes.get(p.id)))),
            totalOrientandos: projetos.length,
            maisOrientandos: typeof painel?.paginacao?.proximo_cursor === 'string',
            fila,
            filaIncompleta: filaDisponivel && candidatos.length > MAX_PROJETOS_FILA,
            prazos: semPrazos ? null : advisor.prazosOrientador(meus, cal?.apresentacoes, agora),
            devolucao,
            indisponivel: [...indisponivel],
        };
    }

    router.get('/me/resumo', authenticate, limiter, async (req, res, next) => {
        try {
            const who = { userId: req.auth.userId, requestId: req.requestId };
            const perfil = await service.getMyProfile(who);
            const base = { perfil: { nome: perfil.nome, funcao: perfil.funcao }, tipo: perfil.funcao };
            const resumo = perfil.funcao === 'aluno' ? await resumoAluno(who)
                : perfil.funcao === 'professor' ? await resumoOrientador(who) : null;
            res.set('Cache-Control', 'no-store').json({ data: { ...base, resumo } });
        } catch (error) { next(error); }
    });
    return router;
}

module.exports = { meSummaryRouter };
