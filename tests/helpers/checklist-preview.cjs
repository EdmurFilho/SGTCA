'use strict';
// F1-J: lista de conferência na demonstração (memória). Mesmas regras do banco (075): até 8 itens, 3 a 120
// caracteres, editar troca o id; a confirmação com lista exige exatamente os itens atuais. Só para ver as telas.
const { randomUUID } = require('node:crypto');
const { HttpError } = require('../../src/errors');

function configureChecklistDemo({ service, campaignsService }) {
    // Começa vazia, como uma campanha nova: a coordenação inclui os itens em /campaign-admin (Lista de conferência).
    let items = [];
    const dto = campaignId => ({ id_campanha: campaignId, limite: 8, tamanho_maximo: 120, itens: items.map((x, i) => ({ id: x.id, ordem: i + 1, texto: x.texto })) });
    const fail = (status, code, message) => { throw new HttpError(status, code, message); };
    const text = value => { const t = String(value ?? '').replace(/\s+/g, ' ').trim(); if (t.length < 3 || t.length > 120) fail(422, 'CONFERENCIA_TEXTO_INVALIDO', 'Cada item da lista de conferência deve ter de 3 a 120 caracteres.'); return t; };
    const manage = async input => { await campaignsService.getAdministration(input); };
    const extended = Object.freeze({ ...campaignsService,
        async getChecklist(i) { await manage(i); return dto(i.campaignId); },
        async createChecklistItem(i) { await manage(i); const t = text(i.text); if (items.length >= 8) fail(409, 'CONFERENCIA_LIMITE', 'A lista de conferência já tem 8 itens, o máximo. Remova um item para incluir outro.'); items.push({ id: randomUUID(), texto: t }); return dto(i.campaignId); },
        async updateChecklistItem(i) { await manage(i); const t = text(i.text); const k = items.findIndex(x => x.id === i.itemId); if (k < 0) fail(409, 'CONFERENCIA_ITEM_NAO_ENCONTRADO', 'Este item não está mais na lista de conferência. Ela foi atualizada.'); if (items[k].texto !== t) items[k] = { id: randomUUID(), texto: t }; return dto(i.campaignId); },
        async removeChecklistItem(i) { await manage(i); const before = items.length; items = items.filter(x => x.id !== i.itemId); if (items.length === before) fail(409, 'CONFERENCIA_ITEM_NAO_ENCONTRADO', 'Este item não está mais na lista de conferência. Ela foi atualizada.'); return dto(i.campaignId); },
        async orderChecklist(i) { await manage(i); const ids = i.itemIds; if (ids.length !== items.length || !items.every(x => ids.includes(x.id))) fail(409, 'CONFERENCIA_LISTA_MUDOU', 'A lista de conferência mudou enquanto você editava. Ela foi atualizada; confira e tente de novo.'); items = ids.map(id => items.find(x => x.id === id)); return dto(i.campaignId); },
    });
    service.getStudentChecklist = async input => { await service.listStudentDocumentPreparations({ ...input, query: {} }); return { id_projeto: input.projectId, itens: dto(null).itens.map(({ id, ordem, texto }) => ({ id, ordem, texto })) }; };
    const confirm = service.confirmStudentDocumentPreparation;
    service.confirmStudentDocumentPreparation = async input => {
        const marked = input.checkedItems || [];
        if (marked.some(id => !items.some(x => x.id === id))) fail(422, 'CONFERENCIA_DESATUALIZADA', 'A lista de conferência mudou desde que você a abriu. Confira os itens de novo e confirme.');
        if (items.some(x => !marked.includes(x.id))) fail(422, 'CONFERENCIA_INCOMPLETA', 'Marque todos os itens da lista de conferência antes de confirmar a versão oficial.');
        return confirm(input);
    };
    return extended;
}
module.exports = { configureChecklistDemo };
