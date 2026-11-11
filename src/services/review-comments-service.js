'use strict';
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const states = ['aberto','respondido','resolvido','reaberto'];
const actions = ['editar','publicar','responder','resolver','reabrir'];
const uuid = v => typeof v === 'string' && UUID_PATTERN.test(v);
const positive = v => Number.isSafeInteger(v) && v > 0;
const date = v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const unavailable = () => new HttpError(503,'COMMENTS_UNAVAILABLE','Os comentários estão temporariamente indisponíveis.');
const invalid = () => new HttpError(400,'INVALID_FIELD','Os dados do comentário são inválidos.');
function keys(o, allowed) { return o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every(k => allowed.includes(k)); }
function anchor(a) {
    if (!keys(a,['pagina','regiao','trecho'])) return false;
    if (a.pagina === null) return a.regiao === null && a.trecho === null;
    if (!Number.isInteger(a.pagina) || a.pagina < 1 || a.pagina > 300 || !(a.trecho === null || typeof a.trecho === 'string' && a.trecho.length <= 300)) return false;
    if (a.regiao === null) return true;
    const r = a.regiao;
    return keys(r,['x','y','largura','altura']) && ['x','y','largura','altura'].every(k => typeof r[k] === 'number' && Number.isFinite(r[k]))
        && r.x >= 0 && r.y >= 0 && r.largura > 0 && r.altura > 0 && r.x + r.largura <= 1 && r.y + r.altura <= 1;
}
function page(q = {}, filters = false) {
    if (!keys(q,filters ? ['estado','autor','antes','antes_id','limite'] : ['antes','antes_id','limite'])) throw invalid();
    const limite = q.limite === undefined ? 20 : typeof q.limite === 'string' && /^[1-9]\d*$/.test(q.limite) ? Number(q.limite) : q.limite;
    if (!positive(limite) || limite > 50 || (q.antes === undefined) !== (q.antes_id === undefined)
        || q.antes !== undefined && (!date(q.antes) || !uuid(q.antes_id))
        || q.estado !== undefined && !states.includes(q.estado) || q.autor !== undefined && !uuid(q.autor)) throw invalid();
    return { limite, antes:q.antes ?? null, antes_id:q.antes_id ?? null, estado:q.estado ?? null, autor:q.autor ?? null };
}
function body(b) {
    if (!keys(b,['id_comentario','acao','requisicao_cliente','versao_esperada','texto','ancora']) || !['rascunho','publicar','responder','resolver','reabrir'].includes(b.acao)
        || !uuid(b.requisicao_cliente) || !(b.id_comentario === null || uuid(b.id_comentario))
        || !Number.isSafeInteger(b.versao_esperada) || (b.id_comentario === null ? b.versao_esperada !== 0 || !['rascunho','publicar'].includes(b.acao) : b.versao_esperada < 1)) throw invalid();
    const publishDraft = b.acao === 'publicar' && b.id_comentario !== null && b.texto === null && b.ancora === null;
    const writing = ['rascunho','publicar','responder'].includes(b.acao) && !publishDraft;
    if (writing ? typeof b.texto !== 'string' || b.texto.trim().length < 5 || b.texto.length > 2000 : b.texto !== null) throw invalid();
    if (['rascunho','publicar'].includes(b.acao) && !publishDraft ? !anchor(b.ancora) : b.ancora !== null) throw invalid();
    return b;
}
const pick = (o, ks) => Object.fromEntries(ks.map(k => [k,o[k]]));
function cursor(c) { if (c === null) return null; if (!c || !date(c.antes) || !uuid(c.antes_id)) throw unavailable(); return pick(c,['antes','antes_id']); }
function summary(r, input) {
    if (!r || !uuid(r.id) || r.id_versao !== input.versionId || !uuid(r.id_autor) || typeof r.nome_autor !== 'string' || r.nome_autor.length > 200
        || !(r.publicado_em === null || date(r.publicado_em)) || !date(r.criado_em) || !date(r.atualizado_em) || !positive(r.versao_controle)
        || !states.includes(r.estado) || !anchor(r.ancora) || typeof r.texto !== 'string' || r.texto.trim().length < 5 || r.texto.length > 2000
        || !r.acoes || actions.some(k => typeof r.acoes[k] !== 'boolean') || r.publicado_em === null && r.id_autor !== input.userId
        || r.publicado_em !== null && (r.acoes.editar || r.acoes.publicar)
        || r.publicado_em === null && (r.acoes.responder || r.acoes.resolver || r.acoes.reabrir)
        || r.estado === 'resolvido' && (r.acoes.responder || r.acoes.resolver)
        || r.estado !== 'resolvido' && r.acoes.reabrir) throw unavailable();
    return {...pick(r,['id','id_versao','id_autor','nome_autor','publicado_em','criado_em','atualizado_em','versao_controle','estado','texto']), ancora:JSON.parse(JSON.stringify(r.ancora)), acoes:pick(r.acoes,actions)};
}
function model(m,input,kind,limit) {
    if (!m || typeof m !== 'object') throw unavailable();
    if (kind === 'save') {
        if (!uuid(m.id_comentario) || input.body.id_comentario && m.id_comentario !== input.body.id_comentario || !(m.id_evento === null || uuid(m.id_evento))
            || !positive(m.versao_controle) || !states.includes(m.estado) || !(m.publicado_em === null || date(m.publicado_em))) throw unavailable();
        return pick(m,['id_comentario','id_evento','versao_controle','estado','publicado_em']);
    }
    if (kind === 'get') {
        const comentario = summary(m.comentario,input);
        if (comentario.id !== input.commentId || !Array.isArray(m.eventos) || m.eventos.length > limit) throw unavailable();
        const eventos = m.eventos.map(e => {
            if (!e || !uuid(e.id) || !uuid(e.id_autor) || typeof e.nome_autor !== 'string' || e.nome_autor.length > 200 || !['resposta','publicacao','resolucao','reabertura'].includes(e.tipo)
                || !(e.texto === null || typeof e.texto === 'string' && e.texto.length >= 5 && e.texto.length <= 2000)
                || ![null,...states].includes(e.estado_anterior) || ![null,...states].includes(e.estado_novo) || !date(e.criado_em)) throw unavailable();
            return pick(e,['id','id_autor','nome_autor','tipo','texto','estado_anterior','estado_novo','criado_em']);
        });
        return {comentario,eventos,proxima_pagina:cursor(m.proxima_pagina)};
    }
    const v = m.versao;
    if (m.projeto?.id !== input.projectId || !v || v.id !== input.versionId || v.id_projeto !== input.projectId || !positive(v.numero_versao)
        || typeof v.congelada_banca !== 'boolean' || !['quarentena','pronto','aguardando_conversao','processando','falha_conversao','rejeitado'].includes(v.estado)
        || !['pendente','aprovado','rejeitado'].includes(v.inspecao_estado) || m.ator?.id !== input.userId || !['aluno','orientador'].includes(m.ator.papel)
        || !Array.isArray(m.itens) || m.itens.length > limit || typeof m.acoes?.criar_rascunho !== 'boolean'
        || ![null,'DOCUMENTO_NAO_DISPONIVEL','REVISAO_BLOQUEADA'].includes(m.motivo_indisponibilidade)) throw unavailable();
    const itens = m.itens.map(r => summary(r,input));
    if (new Set(itens.map(r => r.id)).size !== itens.length || (m.ator.papel === 'aluno' && (m.acoes.criar_rascunho || itens.some(r => r.publicado_em === null || r.acoes.editar || r.acoes.publicar || r.acoes.resolver || r.acoes.reabrir)))
        || (v.congelada_banca || v.estado !== 'pronto' || v.inspecao_estado !== 'aprovado') && (m.acoes.criar_rascunho || itens.some(r => actions.some(k => r.acoes[k])))) throw unavailable();
    return {projeto:{id:input.projectId},versao:pick(v,['id','id_projeto','numero_versao','congelada_banca','estado','inspecao_estado']),ator:pick(m.ator,['id','papel']),itens,proxima_pagina:cursor(m.proxima_pagina),acoes:pick(m.acoes,['criar_rascunho']),motivo_indisponibilidade:m.motivo_indisponibilidade};
}
function createReviewCommentsService({gateway}) {
    async function run(kind,input) {
        if (![input.userId,input.projectId,input.versionId].every(uuid) || kind === 'get' && !uuid(input.commentId)) throw invalid();
        const p = kind === 'save' ? null : page(input.query,kind === 'list');
        const b = kind === 'save' ? body(input.body) : null;
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        const sql = kind === 'list' ? 'SELECT sgtca.modelo_comentarios_versao($1::uuid,$2::uuid,$3::text,$4::uuid,$5::timestamptz,$6::uuid,$7::integer) AS modelo'
            : kind === 'get' ? 'SELECT sgtca.modelo_comentario_versao($1::uuid,$2::uuid,$3::uuid,$4::timestamptz,$5::uuid,$6::integer) AS modelo'
                : 'SELECT sgtca.salvar_comentario_versao($1::uuid,$2::uuid,$3::uuid,$4::text,$5::uuid,$6::integer,$7::text,$8::jsonb) AS modelo';
        const params = [input.projectId,input.versionId,...(kind === 'list' ? [p.estado,p.autor,p.antes,p.antes_id,p.limite] : kind === 'get' ? [input.commentId,p.antes,p.antes_id,p.limite] : [b.id_comentario,b.acao,b.requisicao_cliente,b.versao_esperada,b.texto,b.ancora === null ? null : JSON.stringify(b.ancora)])];
        try { return await gateway.withActor({userId:input.userId,requestId:input.requestId},async ({query}) => {
            const result = await query(sql,params);
            if (result.rows?.length !== 1) throw unavailable();
            return model(result.rows[0].modelo,input,kind,p?.limite);
        }); } catch (e) {
            if (e instanceof HttpError) throw e;
            const status = {COMENTARIO_ACESSO_NEGADO:403,COMENTARIO_INVALIDO:400,COMENTARIO_NAO_ENCONTRADO:404,COMENTARIO_BLOQUEADO:409,COMENTARIO_CONFLITO:409,COMENTARIO_REQUISICAO_CONFLITANTE:409,COMENTARIO_LIMITE:409,SGTCA_ACESSO_NEGADO:403,SGTCA_ATOR_AUSENTE:403,SGTCA_ATOR_INVALIDO:403,SGTCA_PERMISSAO_NEGADA:403,PROJETO_NAO_AUTORIZADO:403,PROJETO_CONTEXTO_AMBIGUO:409,PROJETO_NAO_ENCONTRADO:404,SGTCA_ATOR_NAO_AUTORIZADO:403,PERFIL_NAO_AUTORIZADO:403}[e?.message];
            if (e?.code === 'P0001' && status) throw new HttpError(status,e.message,'Não foi possível concluir esta operação de comentário. Atualize a página e confira seu acesso.');
            throw unavailable();
        }
    }
    return {list:input => run('list',input),get:input => run('get',input),save:input => run('save',input)};
}
module.exports = {createReviewCommentsService, validateCommentBody:body, commentPage:page};
