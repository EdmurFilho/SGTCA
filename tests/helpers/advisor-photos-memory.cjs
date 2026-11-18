'use strict';
// Simulação em memória das RPCs da migração 074 (F1-B), para os testes da API e para a demonstração local.
// Não executa SQL: reproduz as regras para exercitar a API e a tela. A prova do banco é database/tests/advisor-photos-local.cjs.
const { createHash, randomUUID } = require('node:crypto');
const { HttpError } = require('../../src/errors');

const pg = marker => Object.assign(new Error(marker), { code: 'P0001' });

function createAdvisorPhotosMemory({ users, campaign = null, offers = [], autoApproveMs = null, now = () => new Date() } = {}) {
    // users: [{ id, nome, funcao: 'aluno'|'professor'|'avaliador'|'admin', ativo, gestor (campanhas.gerenciar global), trocaSenhaPendente }]
    const profiles = new Map(), photos = [], events = [];
    const find = id => users.find(u => u.id === id);
    const actorOf = userId => {
        const u = find(userId);
        if (!u || u.ativo !== true) throw pg('SGTCA_ATOR_NAO_AUTORIZADO');
        if (u.trocaSenhaPendente) throw new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', 'Troque a senha temporária para continuar.');
        return u;
    };
    const manager = u => { if (u.gestor !== true) throw pg('SGTCA_ACESSO_NEGADO'); return u; };
    const advisor = (id, active = true) => { const u = find(id); if (!u || u.funcao !== 'professor' || (active && !u.ativo)) throw pg('ORIENTADOR_NAO_ENCONTRADO'); return u; };
    const current = (id, estado) => photos.find(p => p.id_professor === id && p.estado === estado);
    const audit = (ator, acao, id, metadados) => events.push({ id_ator: ator, acao, id_recurso: id, metadados, em: now().toISOString() });
    function approve(photo) {
        if (photo.estado !== 'quarentena') return;
        const old = current(photo.id_professor, 'aprovada');
        if (old) { old.estado = 'substituida'; old.conteudo = null; }
        photo.estado = 'aprovada'; photo.inspecionada_em = now().toISOString();
    }
    const calls = {
        listar_orientadores_coordenacao(u) {
            manager(u);
            const list = users.filter(x => x.funcao === 'professor' && x.ativo).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
            return { r: { campanha: campaign, total: list.length, limite: 1000, orientadores: list.map(p => {
                const a = current(p.id, 'aprovada'), q = current(p.id, 'quarentena');
                const mine = offers.filter(o => o.id_professor === p.id);
                const last = photos.filter(f => f.id_professor === p.id && f.estado !== 'descartada').at(-1);
                return { id: p.id, nome: p.nome, linha_interesse: profiles.get(p.id) ?? null,
                    foto: a ? { versao: a.sha256.slice(0, 16), tipo: a.tipo, enviada_em: a.enviada_em } : null,
                    foto_em_verificacao: q ? { enviada_em: q.enviada_em } : null,
                    ultima_recusa: last && ['rejeitada', 'falhou'].includes(last.estado) ? { situacao: last.estado, em: last.enviada_em } : null,
                    vagas: mine.length ? { total: mine.reduce((s, o) => s + o.capacidade, 0), ocupadas: mine.reduce((s, o) => s + o.ocupadas, 0), area: mine[0].area || null } : null };
            }) } };
        },
        definir_linha_interesse_orientador(u, [id, linha]) {
            manager(u);
            const text = linha == null ? null : String(linha).replace(/\s+/g, ' ').trim() || null;
            if (text && text.length > 60) throw pg('ORIENTADOR_LINHA_INVALIDA');
            advisor(id);
            if ((profiles.get(id) ?? null) !== text) audit(u.id, 'orientador.linha_interesse_alterada', id, { caracteres: text ? text.length : 0 });
            profiles.set(id, text);
            return { r: { id, linha_interesse: text } };
        },
        enviar_foto_orientador(u, [id, bytes, tipo]) {
            manager(u);
            if (!Buffer.isBuffer(bytes) || bytes.length < 100 || bytes.length > 409600 || !['image/jpeg', 'image/webp'].includes(tipo)) throw pg('ORIENTADOR_FOTO_INVALIDA');
            advisor(id);
            const pending = current(id, 'quarentena');
            if (pending) { pending.estado = 'descartada'; pending.conteudo = null; }
            const tinha = !!current(id, 'aprovada');
            const photo = { id: randomUUID(), id_professor: id, estado: 'quarentena', conteudo: Buffer.from(bytes), tipo, tamanho: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex'), enviada_em: now().toISOString(), enviada_por: u.id };
            photos.push(photo);
            audit(u.id, 'orientador.foto_enviada', id, { id_foto: photo.id, tipo, tamanho: bytes.length, substitui_foto_atual: tinha, descartou_envio_pendente: !!pending });
            if (autoApproveMs === 0) approve(photo);
            else if (Number.isFinite(autoApproveMs)) setTimeout(() => approve(photo), autoApproveMs).unref?.();
            return { r: { id, foto_em_verificacao: { enviada_em: photo.enviada_em }, tem_foto_atual: tinha } };
        },
        remover_foto_orientador(u, [id]) {
            manager(u); advisor(id, false);
            const a = current(id, 'aprovada'), q = current(id, 'quarentena');
            if (!a && !q) throw pg('ORIENTADOR_SEM_FOTO');
            if (a) { a.estado = 'removida'; a.conteudo = null; }
            if (q) { q.estado = 'descartada'; q.conteudo = null; }
            audit(u.id, 'orientador.foto_removida', id, { removeu_foto_atual: !!a, descartou_envio_pendente: !!q });
            return { r: { id, foto: null, foto_em_verificacao: null } };
        },
        ler_foto_orientador(_u, [id, known]) {
            const p = find(id), a = current(id, 'aprovada');
            if (!p || p.funcao !== 'professor' || !p.ativo || !a) throw pg('ORIENTADOR_SEM_FOTO');
            return { foto_conteudo: known === a.sha256 ? null : a.conteudo, foto_tipo: a.tipo, foto_sha256: a.sha256, foto_tamanho: a.tamanho };
        },
    };
    const gateway = {
        async withActor({ userId }, operation) {
            const u = actorOf(userId);
            return operation({ async query(sql, values = []) {
                const name = Object.keys(calls).find(key => sql.includes(`sgtca.${key}(`));
                if (!name) throw new Error(`RPC não simulada: ${sql}`);
                return { rows: [calls[name](u, values)] };
            } });
        },
    };
    return { gateway, photos, events, profiles, approve, approveAll: () => photos.filter(p => p.estado === 'quarentena').forEach(approve),
        reject: () => photos.filter(p => p.estado === 'quarentena').forEach(p => { p.estado = 'rejeitada'; p.conteudo = null; }) };
}

module.exports = { createAdvisorPhotosMemory };
