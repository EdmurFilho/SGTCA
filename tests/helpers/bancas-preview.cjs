'use strict';
// F2-F: bancas fictícias para a demonstração local (Agenda, Resultados e a página de resultado), mais a busca de
// candidatos da composição. Só nomes inventados; nada sai de banco real. Usado por site-preview.cjs.
const { HttpError } = require('../../src/errors');

const uuid = n => `f2f00000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function at(days, hour, minute = 0) {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + days); d.setHours(hour, minute);
    return d.toISOString();
}
const plus = (iso, minutes) => new Date(Date.parse(iso) + minutes * 60000).toISOString();

function createBancasDemo({ coordinatorId }) {
    const member = (posicao, nome, avaliacao = null, ausencia = null) => ({ posicao, nome, avaliacao, ausencia });
    const result = (extra = {}) => ({ modelo_definido: true, completo: false, nota_final: null, nota_maxima: 10, casas_decimais: 1, erro_calculo: null,
        confirmadas: 0, ausencias: 0, liberado_aluno: false, situacao: null, ...extra });
    const board = (n, aluno, tema, orientador, especialista, terceiro, when, extra = {}) => {
        const inicio = when ? at(...when) : null;
        return { id_banca: uuid(n), id_projeto: uuid(100 + n), tema, aluno, estado_projeto: 'enviado_banca', estado_banca: 'enviada',
            membros: [member('orientador', orientador.nome, orientador.av), member('especialista', especialista.nome, especialista.av, especialista.aus), member('terceiro', terceiro.nome, terceiro.av, terceiro.aus)],
            agenda: inicio ? { versao: 1, inicio, fim: plus(inicio, 60), local: when[3] || 'Sala 12', formato: when[4] || 'presencial' } : { versao: 0, inicio: null, fim: null, local: null, formato: null },
            acesso: { leitura_liberada: true, avaliacao_liberada: true, avaliacao_inicio: null, avaliacao_fim: null, suspensa: false, encerrada_em: null },
            rubrica: { publicada: true, versao: 1 }, resultado: result(), conclusao: null, ...extra };
    };
    const items = [
        board(1, 'Heitor Sampaio', 'Energia solar em escolas públicas', { nome: 'Otávio Siqueira', av: 'confirmada' }, { nome: 'Marina Duarte', av: 'confirmada' }, { nome: 'Paulo Reis', av: 'confirmada' },
            [-2, 14, 0, 'Sala 12'], { resultado: result({ completo: true, nota_final: 8.7, confirmadas: 3, liberado_aluno: true }), conclusao: { aprovacao_registrada_em: at(-1, 10), versao_final_confirmada_em: null } }),
        board(2, 'Bianca Rezende', 'Microplásticos no rio da cidade', { nome: 'Helena Brandão', av: 'confirmada' }, { nome: 'Rui Tavares', av: 'confirmada' }, { nome: 'Sônia Lima', av: 'impedido', aus: 'impedido' },
            [1, 9, 0, 'Laboratório 2'], { resultado: result({ completo: true, nota_final: 7.5, confirmadas: 2, ausencias: 1 }) }),
        board(3, 'Tales Moreira', 'Jogos de tabuleiro no ensino de frações', { nome: 'Darlene Couto', av: 'confirmada' }, { nome: 'Igor Fontes', av: 'rascunho' }, { nome: 'Lúcia Prado', av: 'nao_iniciada' },
            [2, 15, 30, 'Sala 8'], { resultado: result({ confirmadas: 1 }) }),
        board(4, 'Yasmin Prado', 'Memória oral do bairro', { nome: 'Renato Vasques', av: 'nao_iniciada' }, { nome: 'Clara Nunes', av: 'nao_iniciada' }, { nome: 'Davi Rocha', av: 'nao_iniciada' },
            [3, 10, 0, 'Auditório', 'hibrido'], { acesso: { leitura_liberada: true, avaliacao_liberada: false, suspensa: false, encerrada_em: null }, resultado: result() }),
        board(5, 'Noah Ferraz', 'Hortas verticais e consumo de água', { nome: 'Otávio Siqueira' }, { nome: 'Marina Duarte' }, { nome: 'Igor Fontes' },
            [4, 13, 0, 'Sala 3'], { estado_banca: 'preparada', estado_projeto: 'em_producao', acesso: { leitura_liberada: false, avaliacao_liberada: false, suspensa: false, encerrada_em: null }, rubrica: { publicada: false, versao: 0 }, resultado: null }),
        board(6, 'Lívia Campos', 'Podcasts e leitura no ensino médio', { nome: 'Helena Brandão' }, { nome: 'Paulo Reis' }, { nome: 'Clara Nunes' },
            null, { estado_banca: 'preparada', estado_projeto: 'em_producao', acesso: { leitura_liberada: false, avaliacao_liberada: false, suspensa: false, encerrada_em: null }, rubrica: { publicada: false, versao: 0 }, resultado: null }),
    ];
    const candidates = ['Marina Duarte', 'Márcio Alves', 'Paulo Reis', 'Rui Tavares', 'Igor Fontes', 'Clara Nunes', 'Sônia Lima', 'Davi Rocha', 'Lúcia Prado']
        .map((nome, i) => ({ id: uuid(500 + i), rotulo: nome, detalhe: `${nome.slice(0, 2).toLowerCase()}***@escola.example` }));
    const fold = v => String(v).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
    const requireCoordinator = userId => { if (userId !== coordinatorId) throw new HttpError(403, 'BOARD_FORBIDDEN', 'Sua conta não pode gerenciar estas bancas de demonstração.'); };
    const whenKey = item => item.agenda.inicio || 'infinity';
    function listCoordination({ userId, filter, since, limit, after }) {
        requireCoordinator(userId);
        let rows = items.filter(item => filter === 'agendadas' ? item.agenda.versao > 0 && (!since || item.agenda.fim >= since)
            : filter === 'sem_data' ? item.agenda.versao === 0 : item.estado_banca === 'enviada');
        rows.sort((a, b) => (whenKey(a) === whenKey(b) ? a.id_banca.localeCompare(b.id_banca) : whenKey(a) === 'infinity' ? 1 : whenKey(b) === 'infinity' ? -1 : whenKey(a).localeCompare(whenKey(b))));
        if (after) { const index = rows.findIndex(item => item.id_banca === after.id); rows = index >= 0 ? rows.slice(index + 1) : rows; }
        const page = rows.slice(0, limit);
        return { itens: page, mais: rows.length > limit, proximo: rows.length > limit ? { quando: whenKey(page.at(-1)), id: page.at(-1).id_banca } : null };
    }
    function getBoardResult({ userId, boardId }) {
        requireCoordinator(userId);
        const item = items.find(x => x.id_banca === boardId && x.resultado);
        if (!item) throw new HttpError(403, 'BOARD_FORBIDDEN', 'Banca não autorizada.');
        const criterios = [{ ordem: 1, nome: 'Clareza do texto', nota_maxima: 10 }, { ordem: 2, nome: 'Método', nota_maxima: 10 }, { ordem: 3, nome: 'Apresentação oral', nota_maxima: 10 }];
        const membros = item.membros.map((m, i) => ({ posicao: m.posicao, estado: m.ausencia || m.avaliacao || 'nao_iniciada', nota: m.avaliacao === 'confirmada' ? [8.5, 7.0, 9.0][i] : null,
            alterada_pela_coordenacao: false, parecer: m.avaliacao === 'confirmada' ? 'Trabalho bem delimitado; a apresentação respondeu às perguntas da banca.' : null,
            notas: m.avaliacao === 'confirmada' ? criterios.map((c, k) => ({ ordem: c.ordem, nota: [8, 9, 8.5][k] - i * 0.5, comentario: k === 0 ? 'Texto claro e bem revisado.' : null })) : [] }));
        return { disponivel: true, modelo_definido: true, completo: item.resultado.completo, nota_final: item.resultado.nota_final, erro_calculo: null, nota_maxima: 10, casas_decimais: 1,
            criterios, liberado_aluno: item.resultado.liberado_aluno, liberado_em: null, situacao: null, situacao_motivo: null, situacao_em: null, pode_gerenciar: true,
            id_projeto: item.id_projeto, conclusao: item.conclusao ? { estado_projeto: 'ajustes_requeridos', ...item.conclusao } : null,
            pode_registrar_aprovacao: true, pode_confirmar_final: true, membros };
    }
    const pickerSearchService = Object.freeze({
        async boardCandidates(actor, { q }) {
            requireCoordinator(actor.userId);
            const found = candidates.filter(c => fold(c.rotulo).includes(fold(q)));
            return { itens: found.slice(0, 20), mais: found.length > 20 };
        },
    });
    // Modelos: um modelo pronto e um "Testar" de mentira (média simples), só para a tela andar na demonstração.
    // O cálculo de verdade é o do banco (testar_modelo_avaliacao, 053).
    const models = [{ id: uuid(900), id_familia: uuid(901), versao: 1, nome: 'TCA 2026 · três critérios', nota_maxima: 10, casas_decimais: 1, arredondamento: 'proximo',
        criterios: [{ nome: 'Clareza do texto', nota_maxima: 10, peso: 1 }, { nome: 'Método', nota_maxima: 10, peso: 2 }, { nome: 'Apresentação oral', nota_maxima: 10, peso: 1 }],
        equacao_avaliador: '(c1*p1 + c2*p2 + c3*p3) / (p1 + p2 + p3)', equacao_final: 'media(orientador;especialista;terceiro)' }];
    function listModels({ userId }) { requireCoordinator(userId); return models; }
    function testModel({ userId, definition, cases }) {
        requireCoordinator(userId);
        const max = Number(definition?.nota_maxima) || 10;
        const casos = (cases || []).map(c => {
            const avaliadores = {};
            for (const [pos, notes] of Object.entries(c || {})) { const v = Object.values(notes || {}).map(Number).filter(Number.isFinite); avaliadores[pos] = v.length ? Math.min(max, v.reduce((a, b) => a + b, 0) / v.length) : null; }
            const present = Object.values(avaliadores).filter(v => v != null);
            return { avaliadores, nota_final: Object.keys(avaliadores).length === 3 && present.length ? present.reduce((a, b) => a + b, 0) / present.length : null };
        });
        return { valido: true, casos };
    }
    return { listCoordination, getBoardResult, listModels, testModel, pickerSearchService, items };
}

module.exports = { createBancasDemo };
