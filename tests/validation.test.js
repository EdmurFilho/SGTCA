'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateEnrollment, validateProjectTransition } = require('../src/validation');

const uuid = '123e4567-e89b-42d3-a456-426614174000';

test('validação de inscrição normaliza espaços do tema', () => {
    assert.deepEqual(validateEnrollment({
        id_professor: uuid,
        tema_proposto: '  Um   estudo sobre tecnologia escolar  ',
    }), {
        professorId: uuid,
        theme: 'Um estudo sobre tecnologia escolar',
    });
});

test('validação rejeita UUID inválido', () => {
    assert.throws(
        () => validateProjectTransition({ id_projeto: '../../outro-projeto' }),
        /UUID válido/,
    );
});

test('validação limita o tamanho do tema', () => {
    assert.throws(
        () => validateEnrollment({ id_professor: uuid, tema_proposto: 'x'.repeat(301) }),
        /entre 10 e 300/,
    );
});
