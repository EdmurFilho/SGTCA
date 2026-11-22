'use strict';
// F3-C: avaliação da banca na demonstração local (só com reviewDemo). Dados fictícios em memória.
// O cálculo imita a fórmula do modelo (média ponderada pelos pesos, uma casa, arredondamento ao mais próximo); o cálculo
// real é do banco (053/093) e não roda aqui. Entra com orientadora@example.test e abra /board-evaluation?banca=<id abaixo>.
const { HttpError } = require('../../src/errors');
const { samplePdf } = require('./advisor-review-preview.cjs');

const EVAL_BOARD_ID = '9a3e4567-e89b-42d3-a456-426614174093';
const EVAL_VERSION_ID = '9b3e4567-e89b-42d3-a456-426614174093';

function createAvaliacaoDemo({ memberId, now = () => Date.now() }) {
    const criteria = [
        { ordem: 1, nome: 'Problema e objetivos', descricao: 'O problema está bem delimitado e os objetivos respondem a ele.', peso: 2, nota_maxima: 10 },
        { ordem: 2, nome: 'Fundamentação e método', descricao: 'Usa referências adequadas e explica como os dados foram reunidos e analisados.', peso: 3, nota_maxima: 10 },
        { ordem: 3, nome: 'Resultados e discussão', descricao: 'Os resultados respondem aos objetivos e conversam com a fundamentação.', peso: 3, nota_maxima: 10 },
        { ordem: 4, nome: 'Apresentação oral', descricao: 'Clareza, domínio do tema, uso do tempo e respostas às perguntas da banca.', peso: 2, nota_maxima: 10 },
    ];
    let state = { estado: 'rascunho', versao_controle: 1, parecer: null, confirmada_em: null,
        notas: [{ ordem: 1, nota: 8, comentario: 'Recorte claro e bem justificado. O terceiro objetivo poderia ser mais específico.' }, { ordem: 2, nota: 7.5, comentario: null }] };
    const bytes = samplePdf();
    const guard = (userId, boardId) => { if (userId !== memberId || boardId !== EVAL_BOARD_ID) throw new HttpError(403, 'BOARD_FORBIDDEN', 'Banca não autorizada.'); };
    function calc(notas) {
        if (notas.length !== criteria.length) return null;
        const weight = criteria.reduce((t, c) => t + c.peso, 0);
        return Math.round(notas.reduce((t, n) => t + n.nota * criteria.find(c => c.ordem === n.ordem).peso, 0) / weight * 10) / 10;
    }
    function check(grades) {
        const seen = new Set();
        for (const g of grades) {
            const c = criteria.find(x => x.ordem === g.ordem);
            if (!c || seen.has(g.ordem) || g.nota > c.nota_maxima || Math.round(g.nota * 10) / 10 !== g.nota) {
                throw new HttpError(400, 'AVALIACAO_NOTA_INVALIDA', 'Há nota inválida.');
            }
            seen.add(g.ordem);
        }
    }
    const dto = () => ({ ...structuredClone(state), nota_maxima: 10, casas_decimais: 1, equacao_avaliador: '(c1*p1 + c2*p2 + c3*p3 + c4*p4) / (p1 + p2 + p3 + p4)',
        avaliacao_fim: new Date(now() + 3 * 86400000).toISOString(), criterios: structuredClone(criteria),
        nota_calculada: calc(state.notas), calculo_invalido: false });
    return {
        boardItem: { id_banca: EVAL_BOARD_ID, posicao: 'orientador', estado_acesso: 'avaliacao_liberada', tema: 'A memória da ferrovia na formação do bairro', id_versao: EVAL_VERSION_ID },
        boardService: {
            async getMyEvaluation({ userId, boardId }) { guard(userId, boardId); return dto(); },
            async saveEvaluation({ userId, boardId, expectedVersion, opinion, grades }) {
                guard(userId, boardId); check(grades);
                if (state.estado === 'confirmada') throw new HttpError(409, 'AVALIACAO_CONFIRMADA_IMUTAVEL', 'Já confirmada.');
                if (expectedVersion !== state.versao_controle) throw new HttpError(409, 'AVALIACAO_VERSAO_DIVERGENTE', 'Versão divergente.');
                state = { ...state, estado: 'rascunho', versao_controle: state.versao_controle + 1, parecer: opinion || null,
                    notas: grades.map(g => ({ ordem: g.ordem, nota: g.nota, comentario: g.comentario ?? null })) };
                return dto();
            },
            async calculateMyGrade({ userId, boardId, grades }) {
                guard(userId, boardId); check(grades);
                if (state.estado === 'confirmada') throw new HttpError(409, 'AVALIACAO_CONFIRMADA_IMUTAVEL', 'Já confirmada.');
                const grade = calc(grades);
                return { completa: grade !== null, faltam: criteria.length - grades.length, nota_calculada: grade, calculo_invalido: false };
            },
            async confirmEvaluation({ userId, boardId, expectedVersion }) {
                guard(userId, boardId);
                if (state.estado === 'confirmada') throw new HttpError(409, 'AVALIACAO_CONFIRMADA_IMUTAVEL', 'Já confirmada.');
                if (expectedVersion !== state.versao_controle) throw new HttpError(409, 'AVALIACAO_VERSAO_DIVERGENTE', 'Versão divergente.');
                if (state.notas.length !== criteria.length) throw new HttpError(409, 'AVALIACAO_INCOMPLETA', 'Incompleta.');
                state = { ...state, estado: 'confirmada', versao_controle: state.versao_controle + 1, confirmada_em: new Date(now()).toISOString() };
                return dto();
            },
        },
        async document({ memberId: who, boardId, versionId, preview }) {
            guard(who, boardId);
            if (versionId !== EVAL_VERSION_ID) throw new HttpError(403, 'DOCUMENT_FORBIDDEN', 'Versão não autorizada.');
            return { blob: new Blob([bytes], { type: 'application/pdf' }), mimeType: 'application/pdf', fileName: 'Versão da banca (fictícia).pdf', size: bytes.length, preview };
        },
    };
}

module.exports = { createAvaliacaoDemo, EVAL_BOARD_ID };
