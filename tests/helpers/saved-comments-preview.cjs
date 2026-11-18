'use strict';
// F1-I: comentários salvos do orientador na demonstração local, só em memória. Imita as regras da 080 para a tela
// (só professor; sempre as frases do próprio ator; até 30, 1 a 300 caracteres; mesma frase não duplica), mas NÃO é
// evidência da autorização real (ver database/tests/saved-comments-local.cjs).
const { randomUUID } = require('node:crypto');
const { HttpError } = require('../../src/errors');
const { normalizeSavedComment } = require('../../src/services/saved-comments-service');

const EXEMPLOS = ['Falta a fonte desta figura (autor, ano e página).', 'Confira a formatação das citações diretas com mais de três linhas.',
    'Explique por que este método responde à sua pergunta de pesquisa.', 'Revise a concordância verbal neste parágrafo.'];

function configureSavedCommentsDemo({ memory, service, ids, now }) {
    const rows = new Map(); // id do professor -> lista
    const stamp = () => new Date(now()).toISOString();
    function owner(userId) {
        const actor = memory.tables.usuarios.find(u => u.id === userId);
        if (!actor || actor.ativo !== true || actor.funcao !== 'professor') throw new HttpError(403, 'COMENTARIOS_SALVOS_NEGADO', 'Os comentários salvos são só para orientadores.');
        if (!rows.has(userId)) rows.set(userId, []);
        return rows.get(userId);
    }
    if (ids?.professor) { const list = owner(ids.professor); EXEMPLOS.forEach((texto, i) => { const t = new Date(now() - (i + 1) * 3600e3).toISOString(); list.push({ id: randomUUID(), texto, criado_em: t, atualizado_em: t }); }); }
    const sorted = list => [...list].sort((a, b) => b.atualizado_em.localeCompare(a.atualizado_em) || a.id.localeCompare(b.id));
    const notFound = () => new HttpError(404, 'COMENTARIO_SALVO_NAO_ENCONTRADO', 'Este comentário salvo não existe mais. Atualize a lista.');
    service.listSavedComments = async ({ userId }) => ({ limite: 30, tamanho_maximo: 300, itens: structuredClone(sorted(owner(userId))) });
    service.saveSavedComment = async ({ userId, savedId, body }) => {
        const list = owner(userId);
        if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'texto') throw new HttpError(400, 'INVALID_FIELD', 'Escreva um comentário de 1 a 300 caracteres.');
        const texto = normalizeSavedComment(body.texto);
        const same = list.find(r => r.texto === texto);
        if (!savedId) {
            if (same) return { ...structuredClone(same), ja_existia: true };
            if (list.length >= 30) throw new HttpError(409, 'COMENTARIOS_SALVOS_LIMITE', 'Você já tem 30 comentários salvos. Remova um para guardar outro.');
            const row = { id: randomUUID(), texto, criado_em: stamp(), atualizado_em: stamp() }; list.push(row);
            return { ...structuredClone(row), ja_existia: false };
        }
        const row = list.find(r => r.id === savedId); if (!row) throw notFound();
        if (same && same.id !== savedId) throw new HttpError(409, 'COMENTARIO_SALVO_DUPLICADO', 'Você já tem um comentário salvo com este texto.');
        if (row.texto !== texto) { row.texto = texto; row.atualizado_em = stamp(); }
        return { ...structuredClone(row), ja_existia: true };
    };
    service.removeSavedComment = async ({ userId, savedId }) => {
        const list = owner(userId), i = list.findIndex(r => r.id === savedId);
        if (i < 0) throw notFound();
        list.splice(i, 1); return { id: savedId, removido: true };
    };
}
module.exports = { configureSavedCommentsDemo };
