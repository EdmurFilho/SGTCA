'use strict';

const { HttpError } = require('../errors');
const { mapAccountsError } = require('./accounts-service');

const errors = {
    TURMAS_ENTRADA_INVALIDA: [400, 'Os dados enviados são inválidos.'],
    TURMAS_NAO_ENCONTRADA: [404, 'Turma não encontrada.'],
    TURMAS_NAO_VIGENTE: [409, 'A turma não está vigente.'],
    TURMAS_ALUNO_INVALIDO: [409, 'Selecione uma conta ativa de aluno.'],
    TURMAS_CONFLITO: [409, 'Já existe uma turma para esta série ou a turma foi alterada.'],
    TURMAS_COM_ALUNOS: [409, 'Encerre ou transfira as matrículas antes de arquivar a turma.'],
    TURMAS_COM_CAMPANHA: [409, 'A turma está vinculada a uma campanha em andamento.'],
    TURMAS_DESTINO_INVALIDO: [409, 'Revise a turma de destino e o resultado da passagem.'],
    TURMAS_MATRICULA_EXISTENTE: [409, 'O aluno já tem uma matrícula vigente.'],
    TURMAS_MATRICULA_ALTERADA: [409, 'A lista de matrículas mudou. Atualize a turma e tente novamente.'],
    TURMAS_PASSAGEM_REPETIDA: [409, 'A passagem de ano desta turma já foi registrada neste ano letivo e não pode ser feita de novo. Se houve engano, use "Desfazer passagem" (até 7 dias depois) ou troque a turma de cada aluno.'],
    TURMAS_PASSAGEM_NAO_ENCONTRADA: [404, 'Passagem de ano não encontrada. Atualize a página.'],
    TURMAS_PASSAGEM_PRAZO: [409, 'O prazo de 7 dias para desfazer esta passagem terminou. Corrija aluno por aluno: troque a turma em Ver alunos e, se preciso, reative a conta em Contas.'],
    TURMAS_PASSAGEM_ALTERADA: [409, 'Algum aluno desta passagem já mudou de turma depois dela, então ela não pode ser desfeita de uma vez. Corrija aluno por aluno em Ver alunos e em Contas.'],
};

function createTurmasService({ gateway }) {
    async function one(actor, sql, values = []) {
        try {
            return await gateway.withActor(actor, async tx => {
                const result = await tx.query(sql, values);
                return result.rows[0].data;
            });
        } catch (error) {
            const marker = error?.code === 'P0001' && error.message;
            if (Object.hasOwn(errors, marker)) {
                const [status, message] = errors[marker];
                throw new HttpError(status, marker, message);
            }
            if (error?.code === '23505') throw new HttpError(409, 'TURMAS_CONFLITO', errors.TURMAS_CONFLITO[1]);
            const mapped = mapAccountsError(error);
            if (mapped.status !== 503 || error instanceof HttpError) throw mapped;
            throw new HttpError(503, 'TURMAS_UNAVAILABLE', 'O catálogo de turmas está temporariamente indisponível.');
        }
    }
    return Object.freeze({
        authorize: actor => one(actor, 'SELECT sgtca.turmas_autorizar_114() AS data'),
        list: actor => one(actor, 'SELECT sgtca.turmas_listar_117() AS data'),
        detail: (actor, id) => one(actor, 'SELECT sgtca.turmas_detalhar_117($1) AS data', [id]),
        create: (actor, stage, series) => one(actor, 'SELECT sgtca.turmas_criar_117($1,$2) AS data', [stage, series]),
        order: (actor, series) => one(actor, 'SELECT sgtca.turmas_ordenar_114($1) AS data', [series]),
        archive: (actor, id) => one(actor, 'SELECT sgtca.turmas_arquivar_117($1) AS data', [id]),
        enroll: (actor, id, student) => one(actor, 'SELECT sgtca.turmas_matricular_117($1,$2) AS data', [id, student]),
        move: (actor, id, student, destination) => one(actor, 'SELECT sgtca.turmas_trocar_117($1,$2,$3) AS data', [id, student, destination]),
        previewRollover: (actor, classes) => one(actor, 'SELECT sgtca.turmas_prever_passagem_117($1) AS data', [classes]),
        rollover: (actor, classes, students, version) => one(actor, 'SELECT sgtca.turmas_confirmar_passagem_117($1,$2,$3) AS data',
            [classes, JSON.stringify(students), version]),
        rollovers: actor => one(actor, 'SELECT sgtca.turmas_passagens_121() AS data'),
        undoRollover: (actor, id) => one(actor, 'SELECT sgtca.turmas_desfazer_passagem_121($1) AS data', [id]),
    });
}

module.exports = { createTurmasService };
