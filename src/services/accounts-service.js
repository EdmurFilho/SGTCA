'use strict';
// 066: contas criadas pela secretaria, troca obrigatória de senha e concessão de funções pela tela.
// Ordem entre Auth e banco (sempre a que não deixa acesso indevido):
//  criar      → banco valida → Auth cria → banco registra conta e turma na mesma transação;
//  redefinir  → banco marca troca pendente (bloqueia a conta) → Auth recebe a senha temporária;
//  desativar  → banco desativa (bloqueia tudo) → Auth bloqueia o login;  reativar → banco → Auth desbloqueia;
//  e-mail     → banco autoriza → Auth troca → banco grava (falhou? volta o e-mail no Auth);
//  trocar senha → banco confirma conta ativa → Auth confere a atual e grava a nova → banco encerra a pendência.
const crypto = require('node:crypto');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const MARKERS = {
    CONTA_ENTRADA_INVALIDA: [400, 'Os dados da conta são inválidos.'],
    CONTA_TURMA_OBRIGATORIA: [400, 'Selecione a turma do aluno.'],
    CONTA_EMAIL_EM_USO: [409, 'Este e-mail já está cadastrado.'],
    CONTA_JA_REGISTRADA: [409, 'Esta conta já está cadastrada.'],
    CONTA_NAO_ENCONTRADA: [404, 'Conta não encontrada.'],
    CONTA_PRIVILEGIADA: [403, 'Esta conta é de gestão; só o gestor de permissões pode alterá-la.'],
    CONTA_PROPRIA: [409, 'Use a troca de senha para a sua própria conta; ela não pode ser desativada nem redefinida aqui.'],
    CONTA_INATIVA: [409, 'Reative a conta antes de redefinir o acesso.'],
    SGTCA_AUTORIZACAO_OCUPADA: [409, 'Outra alteração desta conta está em andamento. Tente novamente.'],
    SGTCA_CONCESSAO_INVALIDA: [400, 'Os dados da concessão são inválidos (justificativa de 8 a 1000 caracteres).'],
    SGTCA_ESCOPOS_INVALIDOS: [400, 'O escopo escolhido é inválido.'],
    SGTCA_CONCESSAO_SOBREPOSTA: [409, 'Esta pessoa já tem essa função nesse escopo e período.'],
    SGTCA_FUNCAO_DESCONHECIDA: [400, 'Função desconhecida ou inativa.'],
    SGTCA_ALVO_NAO_AUTORIZADO: [409, 'A conta precisa estar ativa para receber funções.'],
    SGTCA_ALVO_NAO_ENCONTRADO: [404, 'Conta não encontrada.'],
    SGTCA_REVOGACAO_INVALIDA: [400, 'Justificativa da revogação inválida (8 a 1000 caracteres).'],
    SGTCA_ATRIBUICAO_NAO_ENCONTRADA: [404, 'Concessão não encontrada.'],
    SGTCA_ATRIBUICAO_JA_REVOGADA: [409, 'Esta concessão já foi revogada.'],
    SGTCA_ULTIMO_GESTOR: [409, 'Não é possível revogar o último gestor de permissões ativo.'],
    SGTCA_AUDITORIA_SO_EQUIPE_GLOBAL: [400, 'A função Auditoria só pode ser concedida a contas de equipe e com abrangência na escola inteira.'],
    CONTA_REDEFINIDA_DURANTE_TROCA: [409, 'O acesso desta conta foi redefinido durante a troca. Entre com a senha temporária nova e troque de novo.'],
    TURMAS_NAO_VIGENTE: [409, 'A turma escolhida não está disponível no ciclo vigente.'],
    TURMAS_NAO_ENCONTRADA: [409, 'A turma escolhida não está mais disponível.'],
    TURMAS_MATRICULA_EXISTENTE: [409, 'O aluno já está matriculado neste ciclo.'],
    TURMAS_MATRICULA_ALTERADA: [409, 'A matrícula mudou. Atualize os dados antes de salvar.'],
    TURMAS_MATRICULA_AMBIGUA: [409, 'Há mais de uma matrícula vigente. Confira os vínculos na página Turmas.'],
    TURMAS_ALUNO_INVALIDO: [409, 'Selecione uma conta de aluno ativa para alterar a turma.'],
    TURMAS_DESTINO_INVALIDO: [409, 'Escolha uma turma do mesmo ciclo da matrícula atual.'],
};
const DENIED = ['SGTCA_ACESSO_NEGADO', 'SGTCA_PERMISSAO_NEGADA', 'SGTCA_ATOR_AUSENTE', 'SGTCA_ATOR_INVALIDO', 'SGTCA_ATOR_NAO_AUTORIZADO'];

function mapError(error) {
    if (error instanceof HttpError) return error;
    if (error?.code === 'P0001' && typeof error.message === 'string') {
        if (DENIED.some(marker => error.message.includes(marker))) return new HttpError(403, 'ACCOUNTS_FORBIDDEN', 'Sua conta não pode realizar esta operação.');
        const marker = Object.keys(MARKERS).find(item => error.message.includes(item));
        if (marker) return new HttpError(MARKERS[marker][0], marker, MARKERS[marker][1]);
    }
    if (['40P01', '40001', '55P03'].includes(error?.code)) return new HttpError(409, 'ACCOUNTS_CONFLICT', 'A conta mudou durante a operação. Tente novamente.');
    return new HttpError(503, 'ACCOUNTS_UNAVAILABLE', 'A gestão de contas está temporariamente indisponível.');
}

// Senha temporária: 16 caracteres sem ambiguidade (sem 0/O, 1/l/I), com maiúscula, minúscula e dígito.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
function temporaryPassword(random = crypto.randomInt) {
    for (;;) {
        let raw = '';
        for (let i = 0; i < 16; i++) raw += ALPHABET[random(ALPHABET.length)];
        if (/[A-Z]/.test(raw) && /[a-z]/.test(raw) && /[2-9]/.test(raw)) return raw.match(/.{4}/g).join('-');
    }
}

function passwordProblem(password, email) {
    if (typeof password !== 'string') return 'Informe a nova senha.';
    if (Array.from(password).length < 12) return 'A nova senha precisa ter pelo menos 12 caracteres.';
    if (Buffer.byteLength(password, 'utf8') > 72) return 'A nova senha é longa demais (máximo de 72 bytes).';
    if (/[\u0000-\u001f\u007f]/.test(password)) return 'A nova senha tem caracteres inválidos.';
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(re => re.test(password)).length;
    if (classes < 2) return 'Misture pelo menos dois tipos de caractere (letras, números ou símbolos).';
    if (/^(.)\1+$/.test(password)) return 'A nova senha não pode repetir um único caractere.';
    const local = typeof email === 'string' ? email.split('@')[0].toLowerCase() : '';
    if (local.length >= 4 && password.toLowerCase().includes(local)) return 'A nova senha não pode conter o seu e-mail.';
    return null;
}

function account(row) {
    if (!row || typeof row !== 'object' || !UUID_PATTERN.test(row.id) || typeof row.nome !== 'string' || typeof row.email !== 'string'
        || !['aluno', 'professor', 'avaliador', 'admin'].includes(row.tipo) || typeof row.ativo !== 'boolean') {
        throw new Error('Resposta de conta inválida.');
    }
    return { id: row.id.toLowerCase(), nome: row.nome, email: row.email, tipo: row.tipo, ativo: row.ativo,
        trocaSenhaPendente: row.troca_senha_pendente === true, privilegiada: row.privilegiada === true,
        gerenciavel: row.gerenciavel === true };
}

function createAccountsService({ gateway, authAdmin, logger = console }) {
    if (!gateway || typeof gateway.withActor !== 'function' || typeof gateway.withPendingPasswordActor !== 'function') {
        throw new TypeError('Gateway PostgreSQL é obrigatório.');
    }
    if (!authAdmin) throw new TypeError('Auth administrativo é obrigatório.');

    async function one(actor, sql, values, pending = false, transform = value => value) {
        const method = pending ? 'withPendingPasswordActor' : 'withActor';
        try {
            return await gateway[method]({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                const result = await tx.query(sql, values);
                if (!Array.isArray(result.rows) || result.rows.length !== 1) throw new Error('Resposta inválida.');
                return transform(result.rows[0].r);
            });
        } catch (error) { throw mapError(error); }
    }
    function warn(event) { try { logger.warn?.(JSON.stringify({ level: 'warn', event })); } catch { /* sem detalhes */ } }

    async function state(actor) {
        const row = await one(actor, 'SELECT sgtca.estado_conta() AS r', [], true);
        return { trocaSenhaPendente: row?.troca_senha_pendente === true, mfaObrigatorio: row?.mfa_obrigatorio === true, mfaPendente: row?.mfa_pendente === true };
    }
    async function generation(actor) {
        const row = await one(actor, 'SELECT sgtca.estado_conta() AS r', [], true);
        const value = Number(row?.geracao);
        if (!Number.isSafeInteger(value) || value < 0) throw mapError(new Error('Resposta inválida.'));
        // 070: troca voluntária de quem precisa de verificação só com a sessão verificada (antes de mexer no Auth).
        if (row?.troca_senha_pendente !== true && row?.mfa_pendente === true) throw new HttpError(403, 'MFA_REQUIRED', 'Confirme a verificação em duas etapas para trocar a senha.');
        return value;
    }

    async function list(actor, { search, limit, cursor }) {
        const row = await one(actor, 'SELECT sgtca.listar_contas($1::text,$2::integer,$3::uuid) AS r', [search, limit, cursor]);
        if (!Array.isArray(row?.contas)) throw mapError(new Error('Resposta inválida.'));
        return { contas: row.contas.map(account), proximoCursor: row.proximo_cursor ?? null, podeCriarEquipe: row.pode_criar_equipe === true };
    }

    // F3-A: a tela de Contas pede uma página só (total e contagens vêm na mesma consulta) e, ao abrir a gaveta, o detalhe.
    const turma = value => (typeof value === 'string' && value ? value : null);
    const count = value => (Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0);
    async function listPage(actor, { search, tipo, situacao, pagina, limite }) {
        const row = await one(actor, 'SELECT sgtca.listar_contas_091($1::text,$2::text,$3::text,$4::integer,$5::integer) AS r', [search, tipo, situacao, pagina, limite]);
        if (!Array.isArray(row?.contas)) throw mapError(new Error('Resposta inválida.'));
        const by = (group, keys) => Object.fromEntries(keys.map(key => [key, count(row.contagens?.[group]?.[key])]));
        return { pagina: pagina, limite, total: count(row.total), podeCriarEquipe: row.pode_criar_equipe === true,
            resumo: { contas: count(row.resumo?.contas), pendentes: count(row.resumo?.pendentes) },
            contagens: { tipo: by('tipo', ['todas', 'aluno', 'professor', 'avaliador', 'admin']), situacao: by('situacao', ['todas', 'ativa', 'pendente', 'desativada']) },
            contas: row.contas.map(item => ({ ...account(item), turma: turma(item.turma) })) };
    }
    async function detail(actor, id) {
        const row = await one(actor, 'SELECT sgtca.detalhe_conta_091($1::uuid) AS r', [id]);
        if (!Array.isArray(row?.historico)) throw mapError(new Error('Resposta inválida.'));
        const text = value => (typeof value === 'string' && value ? value : null);
        return { ...account(row), turma: turma(row.turma), origem: text(row.origem),
            historico: row.historico.filter(item => typeof item?.acao === 'string' && Number.isFinite(Date.parse(item.ocorrido_em))).map(item => ({
                acao: item.acao, quando: new Date(item.ocorrido_em).toISOString(), ator: text(item.ator), atorEhAConta: item.ator_e_a_conta === true,
                tipo: text(item.tipo), origem: text(item.origem), motivo: text(item.motivo), funcao: text(item.funcao), senhaObrigatoria: item.senha_obrigatoria === true,
                campos: Array.isArray(item.campos) ? item.campos.filter(campo => typeof campo === 'string').slice(0, 5) : [] })) };
    }

    function enrollmentClasses(row) {
        if (!Array.isArray(row?.turmas)) throw mapError(new Error('Resposta inválida.'));
        return row.turmas.filter(t => UUID_PATTERN.test(t?.id) && typeof t.rotulo === 'string').map(({ id, rotulo }) => ({ id, rotulo }));
    }

    async function listEnrollmentClasses(actor) {
        const row = await one(actor, 'SELECT sgtca.listar_turmas_cadastro_115() AS r', []);
        return { turmas: enrollmentClasses(row) };
    }

    async function enrollmentModel(actor, id) {
        const row = await one(actor, 'SELECT sgtca.modelo_matricula_conta_115($1::uuid) AS r', [id]);
        const turmas = enrollmentClasses(row);
        const { id_vinculo: idVinculo, id_turma: idTurma } = row;
        if (!(idVinculo === null && idTurma === null)
            && !(UUID_PATTERN.test(idVinculo) && turmas.some(t => t.id === idTurma))) throw mapError(new Error('Resposta inválida.'));
        return { idVinculo, idTurma, turmas };
    }

    async function updateEnrollment(actor, id, idTurma, expectedEnrollment) {
        return one(actor, 'SELECT sgtca.alterar_matricula_conta_115($1::uuid,$2::uuid,$3::uuid) AS r',
            [id, idTurma, expectedEnrollment], false, row => {
                if (!UUID_PATTERN.test(row?.id)) throw new Error('Resposta inválida.');
                return { id: row.id };
            });
    }

    async function create(actor, { nome, email, tipo, idTurma = null }, origem = 'cadastro') {
        const prepared = await one(actor, 'SELECT sgtca.preparar_criacao_conta_115($1::text,$2::text,$3::uuid) AS r', [email, tipo, idTurma]);
        const normalized = prepared?.email;
        if (typeof normalized !== 'string') throw mapError(new Error('Resposta inválida.'));
        const password = temporaryPassword();
        const id = await authAdmin.createUser({ email: normalized, password, nome });
        let registrationReady = false;
        try {
            const conta = await one(actor, 'SELECT sgtca.registrar_conta_115($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::uuid) AS r',
                [id, nome, normalized, tipo, origem, idTurma], false, row => {
                    const result = account({ ...row, privilegiada: tipo === 'admin', gerenciavel: true });
                    if (result.id !== id || result.tipo !== tipo || result.email !== normalized || result.ativo !== true
                        || result.trocaSenhaPendente !== true || (idTurma && row.id_turma !== idTurma)) throw new Error('Resposta inválida.');
                    registrationReady = true;
                    return { ...result, turma: turma(row.turma) };
                });
            return { conta, senhaTemporaria: password };
        } catch (error) {
            // Após o retorno da operação SQL, uma falha de transporte pode ter ocorrido depois do COMMIT.
            if (registrationReady) {
                warn('conta_registro_resultado_incerto');
                throw new HttpError(503, 'CONTA_REGISTRO_INCERTO',
                    'Confira se a conta aparece na lista antes de tentar criar novamente. Se estiver cadastrada, redefina o acesso pela conta.');
            }
            else {
                try { await authAdmin.deleteUser(id); } catch { warn('conta_compensacao_falhou'); }
            }
            throw mapError(error);
        }
    }

    // Nunca descarta senhas já geradas: sem permissão ou serviço indisponível no meio, as linhas restantes voltam
    // como "não processada" junto com as já criadas (antes da primeira criação, o erro sobe normalmente).
    // Cada linha usa a mesma criação do cadastro individual, com matrícula transacional para alunos.
    async function importRows(actor, linhas) {
        const resultados = [];
        let interrompida = null;
        for (const [index, linha] of linhas.entries()) {
            const numero = Number.isSafeInteger(linha.linha) ? linha.linha : index + 1;
            if (interrompida) { resultados.push({ linha: numero, ok: false, erro: 'Não processada (importação interrompida).', codigo: 'NAO_PROCESSADA' }); continue; }
            let created;
            try {
                created = await create(actor, linha, 'importacao');
            } catch (error) {
                const mapped = mapError(error);
                if (mapped.status === 403 || mapped.status === 503) {
                    if (!resultados.some(item => item.ok)) throw mapped;
                    interrompida = mapped;
                }
                resultados.push({ linha: numero, ok: false, erro: mapped.message, codigo: mapped.code });
                continue;
            }
            const item = { linha: numero, ok: true, conta: created.conta, senhaTemporaria: created.senhaTemporaria };
            if (linha.idTurma) item.turma = { ok: true };
            resultados.push(item);
        }
        return { resultados, criadas: resultados.filter(item => item.ok).length, interrompida: interrompida !== null };
    }

    // F3-B: ensaio da importação (só leitura, mesma permissão de quem lista contas). Devolve só quais e-mails já estão
    // em uso (sem dizer de quem) e, para cada turma citada, se ela existe, é única e aceita alunos de quem importa.
    async function checkImport(actor, { emails, turmas }) {
        const row = await one(actor, 'SELECT sgtca.ensaiar_importacao_contas_115($1::text[],$2::text[]) AS r', [emails, turmas]);
        if (!Array.isArray(row?.emails_em_uso) || !Array.isArray(row?.turmas)) throw mapError(new Error('Resposta inválida.'));
        const turmaMap = new Map();
        for (const t of row.turmas) {
            if (typeof t?.chave !== 'string') continue;
            const encontradas = count(t.encontradas);
            const unica = encontradas === 1 && typeof t.id === 'string' && UUID_PATTERN.test(t.id);
            turmaMap.set(t.chave, { encontradas: encontradas === 1 && !unica ? 0 : encontradas, id: unica ? t.id.toLowerCase() : null,
                rotulo: unica && typeof t.rotulo === 'string' ? t.rotulo : null, podeVincular: unica && t.pode_vincular === true });
        }
        return { podeCriarEquipe: row.pode_criar_equipe === true, emailsEmUso: new Set(row.emails_em_uso.filter(e => typeof e === 'string')), turmas: turmaMap };
    }
    // F3-R2 (B-1): só a permissão, antes de ler o arquivo. É a mesma conferência da lista de contas
    // (_exigir_gestao_contas_066, dentro da 092) com listas vazias: uma chamada barata, sem consulta de e-mails nem turmas.
    async function authorizeImport(actor) {
        const row = await one(actor, 'SELECT sgtca.ensaiar_importacao_contas_092($1::text[],$2::text[]) AS r', [[], []]);
        if (!Array.isArray(row?.emails_em_uso)) throw mapError(new Error('Resposta inválida.'));
    }
    // F3-B: resumo de uma parte da importação na auditoria (hash do arquivo e contagens; sem nomes, e-mails nem senhas).
    async function recordImport(actor, { hash, formato, linhas, criadas, recusadas, vinculadas }) {
        return one(actor, 'SELECT sgtca.registrar_importacao_contas_092($1::text,$2::text,$3::integer,$4::integer,$5::integer,$6::integer) AS r',
            [hash, formato, linhas, criadas, recusadas, vinculadas]);
    }

    async function prepare(actor, id, acao, email = null) {
        return account(await one(actor, 'SELECT sgtca.preparar_alteracao_conta($1::uuid,$2::text,$3::text) AS r', [id, acao, email]));
    }

    async function update(actor, id, { nome, email }) {
        const normalized = email.trim().toLowerCase();
        const before = await prepare(actor, id, 'atualizar', normalized); // formato e unicidade conferidos antes do Auth
        const emailChanged = normalized !== before.email.toLowerCase();
        if (emailChanged) await authAdmin.setEmail(id, normalized);
        try {
            return account(await one(actor, 'SELECT sgtca.atualizar_conta($1::uuid,$2::text,$3::text) AS r', [id, nome, normalized]));
        } catch (error) {
            if (emailChanged) { try { await authAdmin.setEmail(id, before.email); } catch { warn('conta_email_reversao_falhou'); } }
            throw mapError(error);
        }
    }

    async function setActive(actor, id, ativo, motivo) {
        await prepare(actor, id, ativo ? 'reativar' : 'desativar');
        const row = account(await one(actor, 'SELECT sgtca.alterar_situacao_conta($1::uuid,$2::boolean,$3::text) AS r', [id, ativo, motivo]));
        try { await authAdmin.setBanned(id, !ativo); }
        catch {
            warn(ativo ? 'conta_desbloqueio_login_pendente' : 'conta_bloqueio_login_pendente');
            return { conta: row, loginAtualizado: false };
        }
        return { conta: row, loginAtualizado: true };
    }

    async function resetAccess(actor, id) {
        await prepare(actor, id, 'redefinir');
        const row = account(await one(actor, 'SELECT sgtca.marcar_redefinicao_acesso($1::uuid) AS r', [id]));
        const password = temporaryPassword();
        await authAdmin.setPassword(id, password);
        return { conta: row, senhaTemporaria: password };
    }

    // 070: perda do celular. O banco autoriza e revoga as sessões; depois os fatores são apagados no Auth.
    async function resetMfa(actor, id) {
        await one(actor, 'SELECT sgtca.registrar_redefinicao_mfa($1::uuid) AS r', [id]);
        const removidos = await authAdmin.resetMfa(id);
        return { id, fatoresRemovidos: removidos };
    }

    async function changePassword(actor, { senhaAtual, novaSenha }) {
        const email = typeof actor.email === 'string' ? actor.email : '';
        const problem = passwordProblem(novaSenha, email);
        if (problem) throw new HttpError(400, 'SENHA_FRACA', problem);
        if (typeof senhaAtual !== 'string' || !senhaAtual || senhaAtual.length > 200) throw new HttpError(400, 'SENHA_ATUAL_INVALIDA', 'Informe a senha atual.');
        if (senhaAtual === novaSenha) throw new HttpError(400, 'SENHA_FRACA', 'A nova senha precisa ser diferente da atual.');
        const geracao = await generation(actor); // conta ativa (a troca pendente é permitida aqui) + geração atual
        if (!email || !(await authAdmin.verifyPassword(email, senhaAtual))) {
            throw new HttpError(400, 'SENHA_ATUAL_INCORRETA', 'A senha atual não confere.');
        }
        await authAdmin.setPassword(actor.userId, novaSenha);
        // Encerra a pendência só se não houve redefinição no meio; revoga as sessões anteriores (a página entra de novo).
        const row = await one(actor, 'SELECT sgtca.concluir_troca_senha($1::bigint) AS r', [geracao], true);
        return { trocaSenhaPendente: row?.troca_senha_pendente === true };
    }

    async function grantModel(actor) {
        const row = await one(actor, 'SELECT sgtca.modelo_concessao_funcoes() AS r', []);
        if (!Array.isArray(row?.funcoes) || !row.escopos || typeof row.escopos !== 'object') throw mapError(new Error('Resposta inválida.'));
        const items = list => (Array.isArray(list) ? list : []).filter(item => UUID_PATTERN.test(item?.id) && typeof item.rotulo === 'string')
            .map(item => ({ id: item.id.toLowerCase(), rotulo: item.rotulo }));
        return { funcoes: row.funcoes.filter(item => typeof item?.codigo === 'string' && typeof item.nome === 'string').map(item => ({ codigo: item.codigo, nome: item.nome })),
            escopos: { global: [], ciclo: items(row.escopos.ciclo), turma: items(row.escopos.turma), campanha: items(row.escopos.campanha) } };
    }

    async function grant(actor, personId, { funcao, escopoTipo, escopoId, terminaEm, motivo }) {
        const id = await one(actor, `SELECT sgtca.conceder_funcao($1::uuid,$2::text,$3::text,$4::uuid,clock_timestamp(),$5::timestamptz,$6::text) AS r`,
            [personId, funcao, escopoTipo, escopoId, terminaEm, motivo]);
        if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw mapError(new Error('Resposta inválida.'));
        return { id: id.toLowerCase() };
    }

    async function revoke(actor, grantId, motivo) {
        const id = await one(actor, 'SELECT sgtca.revogar_funcao_painel($1::uuid,$2::text) AS r', [grantId, motivo]);
        if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw mapError(new Error('Resposta inválida.'));
        return { id: id.toLowerCase() };
    }

    return Object.freeze({ state, list, listPage, detail, listEnrollmentClasses, enrollmentModel, updateEnrollment, create, importRows, authorizeImport, checkImport, recordImport, update, setActive, resetAccess, resetMfa, changePassword, grantModel, grant, revoke });
}

module.exports = { createAccountsService, temporaryPassword, passwordProblem, mapAccountsError: mapError };
