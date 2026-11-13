'use strict';
// Fase E (071): painel administrativo. A API só grava pedidos de uma lista fechada; quem executa é o agente root.
const { HttpError } = require('../errors');

const MESSAGES = new Map([
    ['PAINEL_SEM_LIBERACAO', [403, 'O painel não está liberado para esta conta neste navegador. Peça a liberação pelo terminal do servidor.']],
    ['PAINEL_EM_USO', [409, 'O painel desta conta já está aberto em outro dispositivo. Encerre lá ou peça uma nova liberação.']],
    ['PAINEL_RISCO_INATIVO', [403, 'As ações de risco não estão ativadas para esta conta (sgtca-painel risco no terminal).']],
    ['PAINEL_CONFIRMACAO_MFA', [403, 'Confirme o código do aplicativo autenticador antes desta ação.']],
    ['PAINEL_PEDIDO_EM_ANDAMENTO', [409, 'Já existe um pedido igual em andamento.']],
    ['PAINEL_ENTRADA_INVALIDA', [400, 'Pedido inválido.']],
    ['SGTCA_ULTIMO_GESTOR', [409, 'Não é possível excluir o último gestor de permissões.']],
    ['CONTA_PRIVILEGIADA', [403, 'Contas de equipe só podem ser alteradas pelo gestor de permissões.']],
    ['CONTA_PROPRIA', [403, 'Você não pode fazer isso com a sua própria conta.']],
    ['CONTA_NAO_ENCONTRADA', [404, 'Conta não encontrada.']],
    ['SGTCA_ACESSO_NEGADO', [403, 'Sua conta não pode usar o painel administrativo.']],
    ['SGTCA_PERMISSAO_NEGADA', [403, 'Sua conta não pode usar o painel administrativo.']],
    ['SGTCA_ATOR_NAO_AUTORIZADO', [403, 'Sua conta não tem acesso.']],
]);
function unavailable() { return new HttpError(503, 'PANEL_UNAVAILABLE', 'O painel está temporariamente indisponível.'); }
function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = typeof error?.message === 'string' ? error.message : '';
    if (error?.code === 'P0001' || error?.code === '42501') {
        for (const [marker, [status, message]] of MESSAGES) if (text.includes(marker)) return new HttpError(status, marker, message);
    }
    return unavailable();
}

function createPanelService({ gateway, authAdmin, logger = console }) {
    async function one(actor, sql, values) {
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try {
            return await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                const r = await tx.query(sql, values);
                if (r.rows?.length !== 1) throw new Error('resposta');
                return r.rows[0].r;
            });
        } catch (error) { throw mapError(error); }
    }
    return Object.freeze({
        activate: (actor, code, session) => one(actor, 'SELECT sgtca.painel_ativar($1::text,$2::text) AS r', [code, session]),
        state: (actor, session) => one(actor, 'SELECT sgtca.painel_estado($1::text) AS r', [session]),
        request: (actor, session, { acao, parametro, confirmacao }) =>
            one(actor, 'SELECT sgtca.painel_pedir($1::text,$2::text,$3::text,$4::text) AS r', [session, acao, parametro, confirmacao]),
        close: (actor, session) => one(actor, 'SELECT sgtca.painel_encerrar($1::text) AS r', [session]),
        endSessions: (actor, session, id) => one(actor, 'SELECT sgtca.painel_encerrar_sessoes($1::text,$2::uuid) AS r', [session, id]),
        // Excluir: o banco anonimiza e revoga; depois o login é apagado no Auth (se falhar, a conta já está inativa).
        async deleteAccount(actor, session, id, confirmacao) {
            const result = await one(actor, 'SELECT sgtca.painel_excluir_conta($1::text,$2::uuid,$3::text) AS r', [session, id, confirmacao]);
            let loginRemovido = true;
            try { await authAdmin.deleteUser(id); }
            catch (error) {
                loginRemovido = false;
                logger.warn?.({ evento: 'painel.exclusao_auth_falhou', id }, 'login não removido no Auth');
                // Sem apagar, ao menos bloqueia o login no Auth (a conta já está inativa e com sessões revogadas no SGTCA).
                try { await authAdmin.setBanned?.(id, true); } catch { /* registrado acima */ }
            }
            return { ...result, loginRemovido };
        },
    });
}

module.exports = { createPanelService };
