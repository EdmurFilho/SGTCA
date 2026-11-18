'use strict';
// F1-H: dados fictícios opcionais para ver o Início do orientador na demonstração local (só com `orientadorDemo`).
// Sem banco e sem autorização real: só embrulha os métodos já usados por GET /api/me/resumo para a orientadora de
// demonstração. Nomes e temas são inventados. Modos: 'cheio' (fila, prazos e bancas), 'vazio' (sem orientandos) e
// 'erro-parcial' (a leitura das versões falha com 503).
const { HttpError } = require('../../src/errors');

const ALUNOS = [
    ['Tales Moreira', 'Imigração italiana e o comércio da rua Direita', 'em_producao', [[1, 21, true], [2, 5, false]]],
    ['Yasmin Prado', 'Cartas de pracinhas: a guerra vista de casa', 'em_producao', [[1, 3, 'rascunho']]],
    ['Davi Nogueira', 'Rádio e política nos anos 1950', 'em_producao', [[2, 12, true], [3, 1, false]]],
    ['Caio Mendonça', 'A enchente de 1983 contada pelos moradores', 'em_producao', [[1, 9, true]]],
    ['Heitor Sampaio', 'Greves operárias na fábrica de tecidos', 'em_producao', [[1, 16, true]]],
    ['Íris Cavalcanti', 'O bonde e a expansão do centro', 'inscrito', []],
    ['Bianca Rezende', 'Mulheres na feira livre: ofício e memória', 'enviado_banca', []],
    ['Sofia Barreto', 'Escola rural e a nucleação dos anos 1970', 'em_producao', [[1, 7, true]]],
];
const pid = i => `a23e4567-e89b-42d3-a456-4266141740${String(10 + i)}`;
const vid = (i, v) => `b23e4567-e89b-42d3-a456-42661417${String(10 + i)}0${v}`;

function configureOrientadorDemo({ mode, service, deadlinesService, ids, now }) {
    if (!mode) return deadlinesService;
    const dia = n => new Date(now() + n * 86400000).toISOString();
    const synthetic = ALUNOS.map(([nome, tema, status, versoes], i) => ({ id: pid(i), nome, tema, status, versoes: versoes.map(([v, ha, revisada]) => ({
        id: vid(i, v), id_projeto: pid(i), numero_versao: v, nome_original: `versao-${v}.pdf`, tipo_original: 'application/pdf', tamanho_original: 1000,
        estado: 'pronto', inspecao_estado: 'aprovado', congelada_banca: false, criado_em: dia(-ha), documentos: { original: { disponivel: false }, previa: { tipo: 'application/pdf', paginas: 20 + 3 * v + i } },
        revisoes: revisada === true ? [{ id: `r${i}${v}`, concluida: true, publicada_em: dia(-ha + 2) }] : revisada === 'rascunho' ? [{ id: `d${i}${v}`, concluida: false, publicada_em: null }] : [],
    })) }));
    const baseDashboard = service.getProfessorDashboard.bind(service);
    service.getProfessorDashboard = async input => {
        const real = await baseDashboard(input);
        if (input.professorId !== ids.professor) return real;
        if (mode === 'vazio') return { ...real, projetos: [], paginacao: { ...real.paginacao, proximo_cursor: null } };
        const extra = synthetic.map(p => ({ id: p.id, tema_proposto: p.tema, status: p.status, aluno_info: { nome: p.nome } }));
        return { ...real, projetos: [...real.projetos, ...extra].slice(0, input.limit || 20), paginacao: { ...real.paginacao, proximo_cursor: null } };
    };
    const baseVersions = service.listProfessorProjectVersions.bind(service);
    service.listProfessorProjectVersions = async input => {
        if (mode === 'erro-parcial') throw new HttpError(503, 'REPOSITORY_UNAVAILABLE', 'Não foi possível consultar as versões. Tente novamente.');
        const p = synthetic.find(x => x.id === input.projectId);
        if (p && input.professorId === ids.professor) return structuredClone(p.versoes);
        return baseVersions(input);
    };
    return Object.freeze({
        ...deadlinesService,
        async mine(input) {
            if (input.userId !== ids.professor || mode === 'vazio') return deadlinesService.mine(input);
            const prazo = (id, titulo, vence, situacao, prorrogado = false) => ({ id_prazo: id, titulo, tipo: 'entrega_versao', abre_em: null, vence_geral: vence, vence_efetivo: vence, prorrogado, situacao, cumprido_em: null });
            return { papel: 'orientador', projetos: synthetic.filter(p => p.status === 'em_producao').map((p, i) => ({ id_projeto: p.id, titulo_projeto: p.tema, aluno: p.nome,
                prazos: i < 4 ? [prazo('f1h-p3', 'Entrega da versão 3', dia(4), 'pendente')] : [] })).concat([{ id_projeto: pid(80), titulo_projeto: 'x', aluno: 'x',
                prazos: [{ id_prazo: 'f1h-final', titulo: 'Versão para a banca', tipo: 'versao_final', abre_em: null, vence_geral: dia(18), vence_efetivo: dia(18), prorrogado: false, situacao: 'pendente', cumprido_em: null }] }]) };
        },
    });
}

module.exports = { configureOrientadorDemo };
