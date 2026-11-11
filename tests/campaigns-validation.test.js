'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('../src/campaigns-validation');

const a = '123e4567-e89b-42d3-a456-426614174000';
const b = '123e4567-e89b-42d3-a456-426614174001';

test('inscrição de campanha aceita apenas IDs necessários e não propaga ator ou tema', () => {
    assert.deepEqual(v.validateEnrollment({ offerId: a, clientRequestId: b, userId: b, actorId: b, theme: 'não enviar' }), {
        offerId: a, clientRequestId: b,
    });
});

test('configuração exige janela ISO válida para campanha aberta', () => {
    assert.deepEqual(v.validateConfiguration({ state: 'aberta', opensAt: '2026-09-17T10:00:00-03:00', closesAt: '2026-09-17T11:00:00-03:00' }), {
        state: 'aberta', opensAt: '2026-09-17T10:00:00-03:00', closesAt: '2026-09-17T11:00:00-03:00', reason: null,
    });
    assert.throws(() => v.validateConfiguration({ state: 'aberta', opensAt: 'amanhã', closesAt: 'depois' }), error => error.status === 400);
});

test('datas civis inexistentes são recusadas antes da operação SQL', () => {
    assert.throws(() => v.validateCatalog('cycles', {
        code: '2026', name: 'Ciclo 2026', startsOn: '2026-02-30', endsOn: '2026-12-10',
    }), error => error.status === 400 && error.code === 'INVALID_CAMPAIGN_INPUT');
    assert.throws(() => v.validateConfiguration({
        state: 'aberta', opensAt: '2026-02-30T08:00:00-03:00', closesAt: '2026-03-02T18:00:00-03:00',
    }), error => error.status === 400 && error.code === 'INVALID_CAMPAIGN_INPUT');
    assert.throws(() => v.validateCatalog('memberships', {
        studentId: '123e4567-e89b-42d3-a456-426614174000',
        classId: '123e4567-e89b-42d3-a456-426614174001', startsAt: '2026-04-31T09:00Z',
    }), error => error.status === 400 && error.code === 'INVALID_CAMPAIGN_INPUT');
    assert.throws(() => v.validateCatalog('cycles', {
        code: '2026', name: 'Ciclo invertido', startsOn: '2026-12-10', endsOn: '2026-02-10',
    }), error => error.status === 400 && error.code === 'INVALID_CAMPAIGN_INPUT');
});

test('intervenções exigem justificativa limitada e UUIDs', () => {
    assert.throws(() => v.validateCancellation({ enrollmentId: a, reason: 'curto' }), error => error.status === 400);
    assert.throws(() => v.validateReassignment({ enrollmentId: a, newOfferId: "' OR true --", reason: 'Motivo suficiente' }), error => error.status === 400);
    assert.equal(v.validateOffer({ stageId: a, professorId: b, professorDisplayName: ' Docente ', capacity: 4 }).capacity, 4);
});
