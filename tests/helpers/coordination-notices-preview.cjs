'use strict';
// F2-G: comunicado da coordenação e lembrete de inscrição na demonstração local, só em memória e com dados fictícios.
// Imita as regras da 088 para a tela (só a coordenação da demonstração; um lembrete por dia; chave de envio; até 3 no
// Início), mas NÃO é evidência da autorização real (ver database/tests/coordination-notices-local.cjs).
const { randomUUID } = require('node:crypto');
const { HttpError } = require('../../src/errors');

function configureCoordinationNoticesDemo({ service, coordinator, campaign, students = [], professors = [], now = Date.now }) {
    const stamp = (ms = now()) => new Date(ms).toISOString();
    const until = days => { const d = new Date(now() + days * 86400000); return new Date(`${d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })}T03:00:00Z`).toISOString(); };
    const notices = [
        { id: randomUUID(), texto: 'A secretaria atende em horário especial nesta semana: das 8h às 12h. Documentos da inscrição podem ser entregues até sexta.',
            publico: 'alunos', recorte: 'campanha', campanha: { id: campaign.id, nome: campaign.nome, codigo: campaign.codigo }, turma: null,
            exibir_ate: until(6), criado_em: stamp(now() - 7200e3), escrito_por_voce: true, situacao: 'em_exibicao', encerrado_em: null, motivo_encerramento: null, chave: randomUUID() },
        { id: randomUUID(), texto: 'Reunião de orientadores na quinta, às 14h, na sala 12.', publico: 'orientadores', recorte: 'geral', campanha: null, turma: null,
            exibir_ate: until(-1), criado_em: stamp(now() - 9 * 86400e3), escrito_por_voce: true, situacao: 'expirado', encerrado_em: null, motivo_encerramento: null, chave: randomUUID() },
    ];
    let reminder = null;
    const guard = userId => { if (userId !== coordinator) throw new HttpError(403, 'SGTCA_ACESSO_NEGADO', 'Só a coordenação responsável pode fazer isso.'); };
    const pub = ({ chave, ...n }) => structuredClone(n);
    service.listMyNotices = async ({ userId }) => ({ itens: notices.filter(n => n.situacao === 'em_exibicao'
        && ((students.includes(userId) && n.publico !== 'orientadores') || (professors.includes(userId) && n.publico !== 'alunos')))
        .slice(0, 3).map(n => ({ id: n.id, texto: n.texto, publicado_em: n.criado_em, exibir_ate: n.exibir_ate })) });
    service.listCoordinationNotices = async ({ userId }) => { guard(userId); return { pode_geral: true, limite_texto: 280, validade_maxima_dias: 60, limite_conta_dia: 10,
        publicados_pela_conta_hoje: notices.filter(n => Date.parse(n.criado_em) > now() - 86400e3).length, itens: notices.map(pub) }; };
    service.publishCoordinationNotice = async ({ userId, idempotencyKey, body }) => {
        guard(userId);
        const same = notices.find(n => n.chave === idempotencyKey);
        if (same) return { ...pub(same), ja_existia: true };
        const texto = String(body?.texto || '').replace(/\s+/g, ' ').trim();
        if (!texto || [...texto].length > 280) throw new HttpError(400, 'COMUNICADO_TEXTO_INVALIDO', 'Escreva o comunicado com 1 a 280 caracteres.');
        const n = { id: randomUUID(), texto, publico: body.publico, recorte: body.recorte, campanha: body.recorte === 'campanha' ? { id: campaign.id, nome: campaign.nome, codigo: campaign.codigo } : null,
            turma: body.recorte === 'turma' ? { id: body.turma, nome: '3º A · demonstração', codigo: '3A-DEMO' } : null,
            exibir_ate: new Date(Date.parse(`${body.ate}T03:00:00Z`) + 86400e3).toISOString(),
            criado_em: stamp(), escrito_por_voce: true, situacao: 'em_exibicao', encerrado_em: null, motivo_encerramento: null, chave: idempotencyKey };
        notices.unshift(n); return { ...pub(n), ja_existia: false };
    };
    service.closeCoordinationNotice = async ({ userId, noticeId }) => {
        guard(userId);
        const n = notices.find(x => x.id === noticeId);
        if (!n) throw new HttpError(404, 'COMUNICADO_NAO_ENCONTRADO', 'Este comunicado não existe ou não está ao seu alcance. Atualize a lista.');
        if (n.situacao !== 'em_exibicao') return { ...pub(n), ja_encerrado: true };
        Object.assign(n, { situacao: 'encerrado', encerrado_em: stamp(), motivo_encerramento: 'coordenacao' });
        return { ...pub(n), ja_encerrado: false };
    };
    service.getEnrollmentReminder = async ({ userId, campaignId }) => {
        guard(userId);
        if (campaignId !== campaign.id) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Esta campanha não existe mais. Atualize a página.');
        return { campanha: { id: campaign.id, nome: campaign.nome, codigo: campaign.codigo, estado: 'aberta', encerra_em: campaign.encerra_em }, aberta: true, sem_inscricao: 2,
            limite_conta_dia: 10, enviados_pela_conta_hoje: reminder ? 1 : 0, enviado_hoje: reminder && { ...reminder, por_voce: true }, ultimo_envio: reminder ? { enviado_em: reminder.enviado_em, destinatarios: 2 } : null };
    };
    service.sendEnrollmentReminder = async ({ userId, campaignId, body }) => {
        guard(userId);
        if (campaignId !== campaign.id) throw new HttpError(404, 'SGTCA_CAMPANHA_NAO_ENCONTRADA', 'Esta campanha não existe mais. Atualize a página.');
        if (reminder) return { id: reminder.id, ja_enviado: true, destinatarios: 2, enviado_em: reminder.enviado_em, por_voce: true };
        reminder = { id: randomUUID(), enviado_em: stamp(), destinatarios: 2, frase: body?.frase || null };
        return { id: reminder.id, ja_enviado: false, destinatarios: 2, enviado_em: reminder.enviado_em, por_voce: true };
    };
}

module.exports = { configureCoordinationNoticesDemo };
