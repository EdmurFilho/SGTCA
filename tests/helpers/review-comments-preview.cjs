'use strict';
// Optional memory-only UX fixture. Never inspects uploaded files or authorizes real data.
const { randomUUID } = require('node:crypto');
const { HttpError } = require('../../src/errors');
const { validateCommentBody, commentPage } = require('../../src/services/review-comments-service');

function configureCommentDemo({ memory, service, version, authorize, now }) {
    const comments = new Map(), events = new Map(), requests = new Map();
    const timestamp = () => new Date(now()).toISOString();
    const fail = (status, code) => { throw new HttpError(status, code, 'Ação de comentário indisponível.'); };
    function context(input) {
        const actor = memory.tables.usuarios.find(row => row.id === input.userId);
        const teacher = actor?.funcao === 'professor';
        const project = authorize(input.userId, input.projectId, input.versionId, teacher);
        const selectedVersion = memory.tables.versoes_projeto.find(row => row.id === input.versionId);
        const available = selectedVersion.estado === 'pronto' && selectedVersion.inspecao_estado === 'aprovado';
        const writable = available && selectedVersion.congelada_banca === false
            && ['inscrito', 'em_producao', 'ajustes_requeridos'].includes(project.status);
        return { actor, teacher, writable, project, version: selectedVersion,
            reason: !available ? 'DOCUMENTO_NAO_DISPONIVEL' : !writable ? 'REVISAO_BLOQUEADA' : null };
    }
    const visible = (row, ctx) => row && row.id_versao === ctx.version.id && (row.publicado_em !== null || ctx.teacher && row.id_autor === ctx.actor.id);
    function summary(row, ctx) {
        return { ...structuredClone(row), nome_autor: memory.tables.usuarios.find(user => user.id === row.id_autor)?.nome || 'Orientador',
            acoes: { editar: ctx.writable && row.publicado_em === null && row.id_autor === ctx.actor.id,
                publicar: ctx.writable && row.publicado_em === null && row.id_autor === ctx.actor.id,
                responder: ctx.writable && row.publicado_em !== null && row.estado !== 'resolvido',
                resolver: ctx.writable && ctx.teacher && row.publicado_em !== null && row.estado !== 'resolvido',
                reabrir: ctx.writable && ctx.teacher && row.publicado_em !== null && row.estado === 'resolvido' } };
    }
    function paginate(rows, page) {
        const sorted = rows.filter(row => !page.antes || row.criado_em < page.antes
            || row.criado_em === page.antes && row.id < page.antes_id)
            .sort((a, b) => b.criado_em.localeCompare(a.criado_em) || b.id.localeCompare(a.id));
        const items = sorted.slice(0, page.limite), last = items.at(-1);
        return { items, cursor: sorted.length > items.length ? { antes: last.criado_em, antes_id: last.id } : null };
    }
    service.listVersionComments = async input => {
        const ctx = context(input), page = commentPage(input.query, true);
        const rows = [...comments.values()].filter(row => visible(row, ctx)
            && (!page.estado || row.estado === page.estado) && (!page.autor || row.id_autor === page.autor));
        const result = paginate(rows, page);
        return { projeto: { id: ctx.project.id }, versao: Object.fromEntries(['id', 'id_projeto', 'numero_versao', 'congelada_banca', 'estado', 'inspecao_estado'].map(key => [key, ctx.version[key]])),
            ator: { id: ctx.actor.id, papel: ctx.teacher ? 'orientador' : 'aluno' },
            itens: result.items.map(row => summary(row, ctx)), proxima_pagina: result.cursor,
            acoes: { criar_rascunho: ctx.teacher && ctx.writable }, motivo_indisponibilidade: ctx.reason };
    };
    service.getVersionComment = async input => {
        const ctx = context(input), row = comments.get(input.commentId);
        if (!visible(row, ctx)) fail(404, 'COMMENT_NOT_FOUND');
        const result = paginate(events.get(row.id) || [], commentPage(input.query));
        return { comentario: summary(row, ctx), eventos: result.items.map(event => ({ ...structuredClone(event),
            nome_autor: memory.tables.usuarios.find(user => user.id === event.id_autor)?.nome || 'Participante' })), proxima_pagina: result.cursor };
    };
    service.saveVersionComment = async input => {
        const ctx = context(input), body = validateCommentBody(input.body);
        if (!ctx.writable) fail(409, 'COMMENT_BLOCKED');
        const key = `${ctx.actor.id}:${body.requisicao_cliente}`, signature = JSON.stringify([input.projectId, input.versionId, body]);
        if (requests.has(key)) {
            const saved = requests.get(key);
            if (saved.signature !== signature) fail(409, 'COMMENT_REQUEST_REUSED');
            return structuredClone(saved.result);
        }
        let row = body.id_comentario ? comments.get(body.id_comentario) : null;
        if (body.id_comentario && !visible(row, ctx)) fail(404, 'COMMENT_NOT_FOUND');
        if (row && row.versao_controle !== body.versao_esperada) fail(409, 'COMMENT_CONFLICT');
        const creating = row === null, previous = row?.estado || null;
        if (['rascunho', 'publicar'].includes(body.acao)) {
            if (!ctx.teacher || row && !summary(row, ctx).acoes.editar) fail(403, 'COMMENT_FORBIDDEN');
            if (creating && [...comments.values()].filter(item => item.id_versao === ctx.version.id).length >= 200) fail(409, 'COMMENT_LIMIT');
            if (creating) row = { id: randomUUID(), id_versao: ctx.version.id, id_autor: ctx.actor.id, criado_em: timestamp(), versao_controle: 0, estado: 'aberto', publicado_em: null };
            if (body.texto !== null) { row.texto = body.texto; row.ancora = structuredClone(body.ancora); }
            if (body.acao === 'publicar') row.publicado_em = timestamp();
        } else {
            if (!row || summary(row, ctx).acoes[body.acao] !== true) fail(403, 'COMMENT_FORBIDDEN');
            if (body.acao === 'responder' && (events.get(row.id) || []).filter(event => event.tipo === 'resposta').length >= 200) fail(409, 'COMMENT_LIMIT');
            row.estado = { responder: 'respondido', resolver: 'resolvido', reabrir: 'reaberto' }[body.acao];
        }
        row.versao_controle++; row.atualizado_em = timestamp(); comments.set(row.id, row);
        let event = null;
        if (body.acao !== 'rascunho') {
            event = { id: randomUUID(), id_autor: ctx.actor.id, tipo: { publicar: 'publicacao', responder: 'resposta', resolver: 'resolucao', reabrir: 'reabertura' }[body.acao],
                texto: body.acao === 'responder' ? body.texto : null, estado_anterior: previous, estado_novo: row.estado, criado_em: timestamp() };
            events.set(row.id, [...(events.get(row.id) || []), event]);
        }
        const result = { id_comentario: row.id, id_evento: event?.id || null, versao_controle: row.versao_controle, estado: row.estado, publicado_em: row.publicado_em };
        requests.set(key, { signature, result: structuredClone(result) });
        return result;
    };
    return { comments, events, context }; // F1-G: o acompanhamento de demonstração lê os mesmos comentários
}
module.exports = { configureCommentDemo };
