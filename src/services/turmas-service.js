'use strict';

const { HttpError } = require('../errors');
const { mapAccountsError } = require('./accounts-service');

const errors = {
    TURMAS_ENTRADA_INVALIDA: [400, 'Os dados enviados são inválidos.'],
    TURMAS_NAO_ENCONTRADA: [404, 'Turma não encontrada.'],
    TURMAS_NAO_VIGENTE: [409, 'A turma não está vigente.'],
    TURMAS_ALUNO_INVALIDO: [409, 'Selecione uma conta ativa de aluno.'],
    TURMAS_CONFLITO: [409, 'Já existe uma turma para esta série no ano letivo ou a turma foi alterada.'],
    TURMAS_COM_ALUNOS: [409, 'Encerre ou transfira as matrículas antes de arquivar a turma.'],
    TURMAS_COM_CAMPANHA: [409, 'A turma está vinculada a uma campanha em andamento.'],
    TURMAS_DESTINO_INVALIDO: [409, 'Revise o ano, a série e o resultado da passagem.'],
    TURMAS_MATRICULA_EXISTENTE: [409, 'O aluno já tem uma matrícula nesse ano ou uma matrícula aberta impede o encerramento.'],
    TURMAS_MATRICULA_ALTERADA: [409, 'A lista de matrículas mudou. Atualize a turma e tente novamente.'],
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
        list: actor => one(actor, 'SELECT sgtca.turmas_listar_114() AS data'),
        detail: (actor, id) => one(actor, 'SELECT sgtca.turmas_detalhar_114($1) AS data', [id]),
        createCycle: (actor, year) => one(actor, 'SELECT sgtca.turmas_criar_ciclo_114($1) AS data', [year]),
        create: (actor, cycle, stage, series) => one(actor, 'SELECT sgtca.turmas_criar_114($1,$2,$3) AS data', [cycle, stage, series]),
        classify: (actor, id, series) => one(actor, 'SELECT sgtca.turmas_classificar_114($1,$2) AS data', [id, series]),
        order: (actor, series) => one(actor, 'SELECT sgtca.turmas_ordenar_114($1) AS data', [series]),
        archive: (actor, id) => one(actor, 'SELECT sgtca.turmas_arquivar_114($1) AS data', [id]),
        enroll: (actor, id, student) => one(actor, 'SELECT sgtca.turmas_matricular_114($1,$2) AS data', [id, student]),
        move: (actor, id, student, destination) => one(actor, 'SELECT sgtca.turmas_trocar_114($1,$2,$3) AS data', [id, student, destination]),
        rollover: (actor, id, cycle, students) => one(actor, 'SELECT sgtca.turmas_passagem_114($1,$2,$3) AS data',
            [id, cycle, JSON.stringify(students)]),
    });
}

module.exports = { createTurmasService };
