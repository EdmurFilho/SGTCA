'use strict';
// F1-G: acompanhamento das correções na demonstração local, só em memória. Imita as regras da 076 para a tela
// (aluno dono marca e registra o visto; orientador lê), mas NÃO é evidência da autorização real (ver o ensaio SQL).
const { HttpError } = require('../../src/errors');

function configureFollowupDemo({ memory, service, commentDemo, now }) {
    const marks = new Map(), seen = new Map();
    const stamp = () => new Date(now()).toISOString();
    const deny = () => { throw new HttpError(403, 'ACOMPANHAMENTO_ACESSO_NEGADO', 'Você não tem acesso a estas correções.'); };
    function ctx(input, studentOnly) {
        let c; try { c = commentDemo.context(input); } catch { deny(); }
        if (studentOnly && c.teacher) throw new HttpError(403, 'COMENTARIO_ACESSO_NEGADO', 'Você não tem acesso a estas correções.');
        return c;
    }
    const current = versionId => memory.tables.revisoes_versao.filter(r => r.id_versao === versionId && r.concluida).at(-1) || null;
    const parecer = versionId => { const r = current(versionId); return r ? { numero_revisao: r.numero_revisao, visto_em: seen.get(r.id) || null } : null; };
    service.getReviewFollowup = async input => {
        const c = ctx(input, false);
        const published = [...commentDemo.comments.values()].filter(r => r.id_versao === input.versionId && r.publicado_em)
            .sort((a, b) => a.publicado_em.localeCompare(b.publicado_em) || a.id.localeCompare(b.id));
        return { papel: c.teacher ? 'orientador' : 'aluno', versao: { id: c.version.id, id_projeto: c.project.id, numero_versao: c.version.numero_versao },
            marcas: published.map(r => ({ id_comentario: r.id, estado: marks.get(r.id)?.estado || 'a_fazer', marcado_em: marks.get(r.id)?.em || null,
                respostas: (commentDemo.events.get(r.id) || []).filter(e => e.tipo === 'resposta').slice(-3).map(e => ({ id: e.id, texto: e.texto, criado_em: e.criado_em,
                    do_aluno: e.id_autor === c.project.id_aluno, nome_autor: memory.tables.usuarios.find(u => u.id === e.id_autor)?.nome || null })) })),
            parecer: parecer(input.versionId) };
    };
    service.markReviewCorrection = async input => {
        ctx(input, true);
        if (!input.body || Object.keys(input.body).join() !== 'estado' || !['a_fazer', 'feito'].includes(input.body.estado)) throw new HttpError(400, 'INVALID_FIELD', 'Dados inválidos.');
        const row = commentDemo.comments.get(input.commentId);
        if (!row || row.id_versao !== input.versionId || !row.publicado_em) throw new HttpError(404, 'COMENTARIO_NAO_ENCONTRADO', 'Correção não encontrada.');
        marks.set(row.id, { estado: input.body.estado, em: stamp() });
        return { id_comentario: row.id, estado: input.body.estado, marcado_em: marks.get(row.id).em };
    };
    service.markReviewSeen = async input => {
        ctx(input, true);
        const r = current(input.versionId);
        if (!r) return { parecer: null, registrado_agora: false };
        const first = !seen.has(r.id); if (first) seen.set(r.id, stamp());
        return { parecer: { numero_revisao: r.numero_revisao, visto_em: seen.get(r.id) }, registrado_agora: first };
    };
    const baseReview = service.getProfessorVersionReview;
    service.getProfessorVersionReview = async input => ({ ...(await baseReview(input)), visto_pelo_aluno: parecer(input.versionId) });
}
module.exports = { configureFollowupDemo };
