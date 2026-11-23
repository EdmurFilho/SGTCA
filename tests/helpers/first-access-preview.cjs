'use strict';
// F4-D: marca de "já viu" do guia de primeiro acesso na demonstração local, só em memória (por conta e por guia). Imita a
// 104 para a tela e para os testes de interface; NÃO é evidência da regra real (ver database/tests/first-access-guides-local.cjs).
const { FIRST_ACCESS_GUIDES } = require('../../src/services/first-access-service');
const { HttpError } = require('../../src/errors');

function configureFirstAccessDemo({ service, now = Date.now }) {
    const marks = new Map(); // id da conta -> Map(guia -> visto_em)
    const of = userId => { if (!marks.has(userId)) marks.set(userId, new Map()); return marks.get(userId); };
    service.listSeenGuides = async ({ userId }) => ({ itens: [...of(userId)].map(([guia, visto_em]) => ({ guia, visto_em })) });
    service.markGuideSeen = async ({ userId, guide }) => {
        if (!FIRST_ACCESS_GUIDES.includes(guide)) throw new HttpError(400, 'GUIA_INVALIDO', 'Guia desconhecido.');
        const mine = of(userId), had = mine.has(guide);
        if (!had) mine.set(guide, new Date(now()).toISOString());
        return { guia: guide, visto_em: mine.get(guide), ja_existia: had };
    };
    return { marks };
}
module.exports = { configureFirstAccessDemo };
