'use strict';

const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const CONFLICTS = new Set([
    'BANCA_MEMBROS_INVALIDOS', 'BANCA_ESTADO_INVALIDO', 'BANCA_MEMBROS_REPETIDOS',
    'BANCA_MEMBRO_INATIVO', 'BANCA_MEMBRO_NAO_HABILITADO', 'BANCA_JA_PREPARADA',
    'BANCA_LEITURA_NAO_LIBERADA', 'BANCA_VERSAO_INVALIDA',
    'BANCA_RUBRICA_IMUTAVEL', 'BANCA_RUBRICA_VERSAO_DIVERGENTE',
    'BANCA_RUBRICA_INCOMPLETA', 'BANCA_RUBRICA_NAO_PUBLICADA',
    'BANCA_AGENDA_CONFLITO', 'BANCA_AGENDA_LOCAL_OCUPADO', 'BANCA_AGENDA_VERSAO_DIVERGENTE',
    'BANCA_COMPOSICAO_INVALIDA', 'BANCA_ESTADO_ALTERADO', 'BANCA_NAO_PREPARADA', 'BANCA_PROJETO_ARQUIVADO',
]);
// Frases seguras por código: dizem o que fazer, sem expor tabela, função ou valor interno.
const CONFLICT_MESSAGES = new Map([
    ['BANCA_ESTADO_INVALIDO', 'Este trabalho ainda não está em produção. A banca só pode ser preparada depois que a coordenação iniciar a produção da campanha (aba Produção da campanha).'],
    ['BANCA_MEMBROS_INVALIDOS', 'Os membros escolhidos não formam uma banca válida. Escolha o especialista e o terceiro membro de novo.'],
    ['BANCA_MEMBROS_REPETIDOS', 'A mesma pessoa foi escolhida mais de uma vez. Escolha três pessoas diferentes, incluindo o orientador.'],
    ['BANCA_MEMBRO_INATIVO', 'Uma das pessoas escolhidas está com a conta inativa. Escolha outra pessoa.'],
    ['BANCA_MEMBRO_NAO_HABILITADO', 'Uma das pessoas escolhidas não está habilitada para integrar bancas. Escolha outra pessoa.'],
    ['BANCA_JA_PREPARADA', 'Este trabalho já tem banca preparada. Atualize a lista para ver o estado atual.'],
    ['BANCA_NAO_PREPARADA', 'A banca deste trabalho ainda não foi preparada.'],
    ['BANCA_LEITURA_NAO_LIBERADA', 'A leitura ainda não foi liberada para esta banca.'],
    ['BANCA_VERSAO_INVALIDA', 'A versão final ainda não foi enviada pelo orientador ou não foi aprovada pela inspeção.'],
    ['BANCA_COMPOSICAO_INVALIDA', 'A composição da banca não atende às regras: orientador, especialista e terceiro membro, todos diferentes.'],
    ['BANCA_ESTADO_ALTERADO', 'A banca mudou enquanto você trabalhava. Atualize a lista e confira o projeto.'],
    ['BANCA_PROJETO_ARQUIVADO', 'Este projeto está arquivado e não aceita banca.'],
    ['BANCA_AGENDA_LOCAL_OCUPADO', 'Já existe outra apresentação nesse local e horário. Escolha outro local ou outro horário.'],
    ['BANCA_AGENDA_VERSAO_DIVERGENTE', 'A data desta banca foi alterada por outra pessoa. Abra a banca de novo para ver a data atual.'],
    ['BANCA_RUBRICA_IMUTAVEL', 'A rubrica já foi publicada e não pode mais ser alterada.'],
    ['BANCA_RUBRICA_VERSAO_DIVERGENTE', 'A rubrica foi alterada por outra pessoa. Recarregue antes de salvar.'],
    ['BANCA_RUBRICA_INCOMPLETA', 'A rubrica está incompleta. Confira os critérios e os pesos.'],
    ['BANCA_RUBRICA_NAO_PUBLICADA', 'Publique a rubrica antes de continuar.'],
]);
const FORBIDDEN = new Set([
    'SGTCA_ATOR_AUSENTE', 'SGTCA_ATOR_INVALIDO', 'SGTCA_ATOR_NAO_AUTORIZADO',
    'SGTCA_ACESSO_NEGADO', 'BANCA_NAO_AUTORIZADA',
]);
const BAD_REQUEST = new Set(['BANCA_LIBERACAO_ENTRADA_INVALIDA', 'BANCA_JANELA_INVALIDA', 'BANCA_AGENDA_ENTRADA_INVALIDA', 'BANCA_LISTA_INVALIDA']);
const RUBRIC_BAD_REQUEST = new Set(['BANCA_RUBRICA_ENTRADA_INVALIDA', 'BANCA_RUBRICA_CRITERIO_INVALIDO']);
const EVALUATION_MESSAGES = new Map([
    ['BANCA_AVALIACAO_NAO_LIBERADA', [409, 'A avaliação não está aberta para esta banca neste momento.']],
    ['BANCA_MODELO_NAO_DEFINIDO', [409, 'A coordenação ainda não aplicou um modelo de avaliação a esta banca.']],
    ['BANCA_MODELO_IMUTAVEL', [409, 'O modelo de avaliação desta banca não pode mais ser alterado.']],
    ['MODELO_VERSAO_DIVERGENTE', [409, 'O modelo foi alterado por outra pessoa. Recarregue antes de salvar.']],
    ['MODELO_NAO_ENCONTRADO', [404, 'Modelo de avaliação não encontrado ou substituído por uma versão mais nova.']],
    ['BANCA_MEMBRO_AUSENTE', [409, 'A coordenação registrou sua ausência ou impedimento nesta banca.']],
    ['RESULTADO_NAO_DISPONIVEL', [409, 'A nota final ainda não está completa: faltam avaliações confirmadas.']],
    ['AVALIACAO_VERSAO_DIVERGENTE', [409, 'A avaliação mudou. Recarregue antes de salvar novamente.']],
    ['AVALIACAO_CONFIRMADA_IMUTAVEL', [409, 'A avaliação já foi confirmada e não pode ser alterada.']],
    ['AVALIACAO_INCOMPLETA', [409, 'Preencha a nota de todos os critérios antes de confirmar.']],
    ['AVALIACAO_NAO_ENCONTRADA', [409, 'Salve um rascunho antes de confirmar.']],
    ['AVALIACAO_REQUISICAO_CONFLITANTE', [409, 'Esta requisição já foi usada com outro conteúdo.']],
    ['AVALIACAO_ENTRADA_INVALIDA', [400, 'Os dados da avaliação são inválidos.']],
    ['AVALIACAO_NOTA_INVALIDA', [400, 'Há nota inválida: confira a nota máxima de cada critério e as casas decimais permitidas pelo modelo.']],
    ['AVALIACAO_CALCULO_INVALIDO', [409, 'Com essas notas a equação do modelo não pode ser calculada ou sai da escala. Avise a coordenação para corrigir o modelo.']],
    ['RESULTADO_LIBERADO_OCULTE_ANTES', [409, 'O resultado está liberado ao aluno. Oculte o resultado antes de alterar notas ou ausências e libere de novo depois.']],
    ['CONCLUSAO_ANTES_DA_BANCA', [409, 'A aprovação só pode ser registrada a partir do dia agendado da banca.']],
    ['CONCLUSAO_RESULTADO_NAO_LIBERADO', [409, 'Libere a nota ao aluno antes de registrar a aprovação.']],
    ['CONCLUSAO_SITUACAO_REGISTRADA', [409, 'Há reprovação ou revogação registrada. Cancele a situação antes de registrar a aprovação.']],
    ['CONCLUSAO_SEM_NOTA_FINAL', [409, 'A nota final ainda não está disponível.']],
    ['CONCLUSAO_JA_REGISTRADA', [409, 'A aprovação deste projeto já foi registrada.']],
    ['CONCLUSAO_NAO_AUTORIZADA', [403, 'Só o orientador do projeto ou a coordenação podem confirmar a versão final.']],
    ['CONCLUSAO_ESTADO_INVALIDO', [409, 'O projeto não está em ajustes pós-banca.']],
    ['CONCLUSAO_VERSAO_INVALIDA', [409, 'Escolha uma versão em PDF deste projeto já aprovada pela inspeção.']],
    ['CONCLUSAO_ENVIO_EM_ANDAMENTO', [409, 'Há um envio em processamento. Aguarde a conclusão antes de confirmar a versão final.']],
    ['AVALIACAO_MOTIVO_OBRIGATORIO', [400, 'Informe uma justificativa entre 10 e 1000 caracteres.']],
]);

function mapBoardError(error) {
    if (error instanceof HttpError) return error;
    if (error?.code === 'P0001' && typeof error.message === 'string') {
        const modelMarker = String(error.message || '').match(/^(MODELO_[A-Z_]+|EQUACAO_[A-Z_]+)$/)?.[1];
        if (error.code === 'P0001' && modelMarker && !EVALUATION_MESSAGES.has(modelMarker)) {
            return new HttpError(400, modelMarker, 'O modelo de avaliação é inválido. Use o botão Testar para ver o problema.');
        }
        const evaluationMarker = [...EVALUATION_MESSAGES.keys()].find(code => error.message.includes(code));
        if (evaluationMarker) {
            const [status, message] = EVALUATION_MESSAGES.get(evaluationMarker);
            return new HttpError(status, evaluationMarker, message);
        }
        const marker = [...FORBIDDEN, ...CONFLICTS, ...BAD_REQUEST, ...RUBRIC_BAD_REQUEST].find(code => error.message.includes(code));
        if (FORBIDDEN.has(marker)) return new HttpError(403, 'BOARD_FORBIDDEN', 'Sua conta não pode gerenciar esta banca.');
        if (marker === 'BANCA_AGENDA_CONFLITO') return new HttpError(409, marker, 'Um participante já possui outra apresentação nesse horário.');
        if (marker === 'BANCA_AGENDA_VERSAO_DIVERGENTE') return new HttpError(409, marker, 'A agenda mudou. Consulte a versão atual antes de registrar outra decisão.');
        if (CONFLICTS.has(marker)) return new HttpError(409, marker, CONFLICT_MESSAGES.get(marker) || 'A composição não atende ao estado ou às permissões exigidas.');
        if (BAD_REQUEST.has(marker) || RUBRIC_BAD_REQUEST.has(marker)) return new HttpError(400, marker, 'Os dados da banca são inválidos.');
    }
    if (error?.code === '40P01' || error?.code === '40001' || error?.code === '55P03') {
        return new HttpError(409, 'BOARD_CONFLICT', 'A banca mudou durante a operação. Atualize e tente novamente.');
    }
    return new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
}

function createBoardService({ gateway }) {
    function requireGateway() {
        if (!gateway || typeof gateway.withActor !== 'function') {
            throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
        }
    }
    async function prepare({ userId, requestId, projectId, specialistId, thirdId }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(
                    'SELECT * FROM sgtca.preparar_banca_projeto($1::uuid,$2::uuid,$3::uuid)',
                    [projectId, specialistId, thirdId],
                );
                const row = response.rows?.[0];
                if (response.rows?.length !== 1 || row?.id_projeto !== projectId || row?.estado !== 'preparada'
                    || row?.id_versao_congelada !== null || !row?.id) {
                    throw new Error('Resposta da banca inválida.');
                }
                return { id: row.id, id_projeto: row.id_projeto, estado: row.estado };
            });
        } catch (error) { throw mapBoardError(error); }
    }
    async function listProjects({ userId, requestId, limit, cursor }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(
                    'SELECT * FROM sgtca.listar_projetos_gestao_banca($1::integer,$2::uuid)',
                    [limit, cursor],
                );
                if (!Array.isArray(response.rows) || response.rows.length > limit) throw new Error('Lista de projetos inválida.');
                const projects = response.rows.map(row => {
                    if (!UUID_PATTERN.test(row?.id_projeto) || (row?.tema !== null && typeof row?.tema !== 'string')
                        || typeof row?.estado_projeto !== 'string' || typeof row?.aluno_nome !== 'string'
                        || typeof row?.orientador_nome !== 'string'
                        || (row?.id_banca !== null && !UUID_PATTERN.test(row?.id_banca))
                        || (row?.estado_banca !== null && !['preparada', 'enviada'].includes(row?.estado_banca))) {
                        throw new Error('Projeto retornado inválido.');
                    }
                    return { id_projeto: row.id_projeto, tema: row.tema, estado_projeto: row.estado_projeto,
                        aluno_nome: row.aluno_nome, orientador_nome: row.orientador_nome,
                        id_banca: row.id_banca, estado_banca: row.estado_banca };
                });
                return { projetos: projects, proximo_cursor: projects.length === limit ? projects.at(-1).id_projeto : null };
            });
        } catch (error) { throw mapBoardError(error); }
    }
    async function listMyBoards({ userId, requestId, limit, cursor }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(
                    'SELECT * FROM sgtca.listar_minhas_bancas($1::integer,$2::uuid)', [limit, cursor],
                );
                if (!Array.isArray(response.rows) || response.rows.length > limit) throw new Error('Lista de bancas inválida.');
                const boards = response.rows.map(row => {
                    const available = ['leitura_liberada', 'avaliacao_liberada'].includes(row?.estado_acesso);
                    if (!UUID_PATTERN.test(row?.id_banca)
                        || !['orientador', 'especialista', 'terceiro'].includes(row?.posicao)
                        || !['aguardando_envio', 'aguardando_leitura', 'leitura_liberada', 'avaliacao_liberada'].includes(row?.estado_acesso)
                        || (available ? typeof row?.tema !== 'string' || !UUID_PATTERN.test(row?.id_versao)
                            : row?.tema !== null || row?.id_versao !== null)
                        || (row?.situacao_avaliacao != null && !['nao_aberta', 'aberta', 'suspensa', 'encerrada'].includes(row.situacao_avaliacao))
                        || (row?.ausencia != null && !['ausente', 'impedido'].includes(row.ausencia))) {
                        throw new Error('Banca retornada inválida.');
                    }
                    return { id_banca: row.id_banca, posicao: row.posicao,
                        estado_acesso: row.estado_acesso, tema: row.tema, id_versao: row.id_versao,
                        // 126: a situação da avaliação e a ausência da própria pessoa (nunca a dos outros membros).
                        situacao_avaliacao: row.situacao_avaliacao ?? null, ausencia: row.ausencia ?? null };
                });
                return { bancas: boards, proximo_cursor: boards.length === limit ? boards.at(-1).id_banca : null };
            });
        } catch (error) { throw mapBoardError(error); }
    }
    async function listCandidates({ userId, requestId, projectId, limit, cursor }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(
                    'SELECT * FROM sgtca.listar_candidatos_banca($1::uuid,$2::integer,$3::uuid)',
                    [projectId, limit, cursor],
                );
                if (!Array.isArray(response.rows) || response.rows.length > limit) throw new Error('Lista de candidatos inválida.');
                const candidates = response.rows.map(row => {
                    if (!UUID_PATTERN.test(row?.id_usuario) || typeof row?.nome !== 'string') {
                        throw new Error('Candidato retornado inválido.');
                    }
                    return { id_usuario: row.id_usuario, nome: row.nome };
                });
                return { candidatos: candidates, proximo_cursor: candidates.length === limit ? candidates.at(-1).id_usuario : null };
            });
        } catch (error) { throw mapBoardError(error); }
    }
    function rubricResult(response, boardId) {
        const row = response.rows?.[0];
        const version = Number(row?.versao);
        const count = Number(row?.quantidade_criterios);
        const total = Number(row?.peso_total);
        if (response.rows?.length !== 1 || row?.id_banca !== boardId
            || !Number.isSafeInteger(version) || version < 0
            || !Number.isSafeInteger(count) || count < 0 || count > 20
            || !Number.isFinite(total) || total < 0
            || !['rascunho', 'publicada'].includes(row?.estado)) {
            throw new Error('Resposta da rubrica inválida.');
        }
        return { id_banca: row.id_banca, versao: version, estado: row.estado,
            quantidade_criterios: count, peso_total: total };
    }
    async function getRubric({ userId, requestId, boardId }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(
                    'SELECT * FROM sgtca.consultar_rubrica_gestao_banca($1::uuid)', [boardId],
                );
                const row = response.rows?.[0];
                const criteria = row?.criterios;
                if (response.rows?.length !== 1 || row?.id_banca !== boardId
                    || !['ausente', 'rascunho', 'publicada'].includes(row?.estado)
                    || !Number.isSafeInteger(Number(row?.versao)) || Number(row.versao) < 0
                    || !Array.isArray(criteria) || criteria.length > 20
                    || Number(row?.quantidade_criterios) !== criteria.length
                    || !Number.isFinite(Number(row?.peso_total)) || Number(row.peso_total) < 0) {
                    throw new Error('Rubrica retornada inválida.');
                }
                const items = criteria.map(item => {
                    const weight = Number(item?.peso);
                    if (typeof item?.nome !== 'string' || item.nome.length < 1 || item.nome.length > 160
                        || (item?.descricao !== null && typeof item?.descricao !== 'string')
                        || !Number.isSafeInteger(item?.ordem) || item.ordem < 1 || item.ordem > 20
                        || !Number.isFinite(weight) || weight <= 0) {
                        throw new Error('Critério retornado inválido.');
                    }
                    return { nome: item.nome, descricao: item.descricao, ordem: item.ordem, peso: weight };
                });
                return { id_banca: boardId, versao: Number(row.versao), estado: row.estado,
                    quantidade_criterios: items.length, peso_total: Number(row.peso_total), criterios: items };
            });
        } catch (error) { throw mapBoardError(error); }
    }
    async function configureRubric({ userId, requestId, boardId, expectedVersion, criteria, reason }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(
                    'SELECT * FROM sgtca.configurar_rubrica_banca($1::uuid,$2::integer,$3::jsonb,$4::text)',
                    [boardId, expectedVersion, JSON.stringify(criteria), reason],
                );
                const result = rubricResult(response, boardId);
                if (result.estado !== 'rascunho' || result.versao !== expectedVersion + 1
                    || result.quantidade_criterios !== criteria.length || result.peso_total <= 0) {
                    throw new Error('Resposta de configuração incoerente.');
                }
                return result;
            });
        } catch (error) { throw mapBoardError(error); }
    }
    async function publishRubric({ userId, requestId, boardId, expectedVersion, reason }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(
                    'SELECT * FROM sgtca.publicar_rubrica_banca($1::uuid,$2::integer,$3::text)',
                    [boardId, expectedVersion, reason],
                );
                const result = rubricResult(response, boardId);
                if (result.estado !== 'publicada' || result.versao !== expectedVersion
                    || result.quantidade_criterios < 1 || result.peso_total <= 0) {
                    throw new Error('Resposta de publicação incoerente.');
                }
                return result;
            });
        } catch (error) { throw mapBoardError(error); }
    }
    async function configureRelease({ userId, requestId, boardId, readingEnabled, evaluationEnabled,
        evaluationStartsAt, evaluationEndsAt, reason }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(
                    'SELECT * FROM sgtca.configurar_liberacao_banca($1::uuid,$2::boolean,$3::boolean,$4::timestamptz,$5::timestamptz,$6::text)',
                    [boardId, readingEnabled, evaluationEnabled, evaluationStartsAt, evaluationEndsAt, reason],
                );
                const row = response.rows?.[0];
                if (response.rows?.length !== 1 || row?.id !== boardId || row?.estado !== 'enviada'
                    || row?.leitura_liberada !== readingEnabled || row?.avaliacao_liberada !== evaluationEnabled) {
                    throw new Error('Resposta de liberação inválida.');
                }
                return { id: row.id, id_projeto: row.id_projeto,
                    leitura_liberada: row.leitura_liberada, avaliacao_liberada: row.avaliacao_liberada };
            });
        } catch (error) { throw mapBoardError(error); }
    }
    function scheduleResult(response, boardId) {
        const row = response.rows?.[0];
        const version = Number(row?.versao);
        const date = value => value instanceof Date ? value.toISOString() : value;
        const startsAt = date(row?.inicio), endsAt = date(row?.fim);
        if (response.rows?.length !== 1 || row?.id_banca !== boardId || row?.versao == null
            || !Number.isSafeInteger(version) || version < 0 || version > 2_147_483_647
            || (version === 0 ? startsAt !== null || endsAt !== null || row.local !== null || row.formato !== null
                : typeof startsAt !== 'string' || typeof endsAt !== 'string'
                    || !Number.isFinite(Date.parse(startsAt)) || !Number.isFinite(Date.parse(endsAt))
                    || Date.parse(startsAt) >= Date.parse(endsAt)
                    || typeof row.local !== 'string' || row.local.trim().length < 1 || row.local.length > 300
                    || !['presencial', 'remoto', 'hibrido'].includes(row.formato))) {
            throw new Error('Agenda retornada inválida.');
        }
        return { id_banca: boardId, versao: version, inicio: version ? new Date(startsAt).toISOString() : null,
            fim: version ? new Date(endsAt).toISOString() : null, local: row.local, formato: row.formato };
    }
    async function getSchedule({ userId, requestId, boardId }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => scheduleResult(await tx.query(
                'SELECT * FROM sgtca.consultar_agenda_gestao_banca($1::uuid)', [boardId]), boardId));
        } catch (error) { throw mapBoardError(error); }
    }
    async function listCalendar({ userId, requestId, limit, cursor }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query('SELECT * FROM sgtca.listar_agenda_participante($1::integer,$2::uuid)', [limit, cursor]);
                if (!Array.isArray(response.rows) || response.rows.length > limit) throw new Error('Agenda retornada inválida.');
                const items = response.rows.map(row => {
                    if (!UUID_PATTERN.test(row?.id_banca)) throw new Error('Banca retornada inválida.');
                    const item = scheduleResult({ rows: [row] }, row.id_banca);
                    if (item.versao < 1) throw new Error('Agenda ausente na lista.');
                    return item;
                });
                return { apresentacoes: items, proximo_cursor: items.length === limit ? items.at(-1).id_banca : null };
            });
        } catch (error) { throw mapBoardError(error); }
    }
    async function configureSchedule({ userId, requestId, boardId, expectedVersion, startsAt, endsAt, location, format, reason }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const result = scheduleResult(await tx.query(
                    'SELECT * FROM sgtca.configurar_agenda_banca($1::uuid,$2::integer,$3::timestamptz,$4::timestamptz,$5::text,$6::text,$7::text)',
                    [boardId, expectedVersion, startsAt, endsAt, location, format, reason]), boardId);
                if (result.versao !== expectedVersion + 1 || result.inicio !== startsAt || result.fim !== endsAt
                    || result.local !== location || result.formato !== format) throw new Error('Agenda confirmada incoerente.');
                return result;
            });
        } catch (error) { throw mapBoardError(error); }
    }
    function evaluationDto(response) {
        const d = response.rows?.[0]?.resultado;
        const ok = response.rows?.length === 1 && d && typeof d === 'object'
            && ['nao_iniciada', 'rascunho', 'confirmada'].includes(d.estado)
            && Number.isSafeInteger(d.versao_controle) && d.versao_controle >= 0
            && Number.isFinite(Number(d.nota_maxima)) && Number(d.nota_maxima) > 0 && Number.isSafeInteger(d.casas_decimais)
            && Array.isArray(d.criterios) && d.criterios.length <= 20
            && Array.isArray(d.notas) && d.notas.length <= 20
            && (d.parecer === null || typeof d.parecer === 'string');
        if (!ok) throw new Error('Avaliação retornada inválida.');
        return {
            estado: d.estado, versao_controle: d.versao_controle, parecer: d.parecer,
            nota_maxima: Number(d.nota_maxima), avaliacao_fim: d.avaliacao_fim ?? null,
            confirmada_em: d.confirmada_em ?? null,
            casas_decimais: d.casas_decimais, equacao_avaliador: typeof d.equacao_avaliador === 'string' ? d.equacao_avaliador : null,
            nota_calculada: d.nota_calculada === null || d.nota_calculada === undefined ? null : Number(d.nota_calculada),
            calculo_invalido: d.calculo_invalido === true,
            criterios: d.criterios.map(c => ({ ordem: c.ordem, nome: c.nome, descricao: c.descricao ?? null, peso: Number(c.peso),
                nota_maxima: Number(c.nota_maxima) })),
            notas: d.notas.map(n => ({ ordem: n.ordem, nota: Number(n.nota), comentario: n.comentario ?? null })),
        };
    }
    async function getMyEvaluation({ userId, requestId, boardId }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => evaluationDto(await tx.query(
                'SELECT sgtca.consultar_minha_avaliacao_banca($1::uuid) AS resultado', [boardId])));
        } catch (error) { throw mapBoardError(error); }
    }
    async function saveEvaluation({ userId, requestId, boardId, idempotencyKey, expectedVersion, opinion, grades }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const result = evaluationDto(await tx.query(
                    'SELECT sgtca.salvar_avaliacao_banca($1::uuid,$2::uuid,$3::integer,$4::text,$5::jsonb) AS resultado',
                    [boardId, idempotencyKey, expectedVersion, opinion, JSON.stringify(grades)]));
                if (result.estado !== 'rascunho' || result.versao_controle < 1) throw new Error('Rascunho confirmado incoerente.');
                return result;
            });
        } catch (error) { throw mapBoardError(error); }
    }
    // F3-C (093): nota ao vivo. Só sai o que a tela usa; qualquer outra forma de retorno falha fechado.
    async function calculateMyGrade({ userId, requestId, boardId, grades }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query('SELECT sgtca.calcular_minha_nota_banca($1::uuid,$2::jsonb) AS resultado', [boardId, JSON.stringify(grades)]);
                const r = response.rows?.[0]?.resultado;
                const grade = r?.nota_calculada === null || r?.nota_calculada === undefined ? null : Number(r.nota_calculada);
                if (response.rows?.length !== 1 || !r || typeof r.completa !== 'boolean' || typeof r.calculo_invalido !== 'boolean'
                    || !Number.isSafeInteger(r.faltam) || r.faltam < 0 || r.faltam > 20 || (grade !== null && !Number.isFinite(grade))
                    || (grade !== null && (!r.completa || r.calculo_invalido)) || (r.completa !== (r.faltam === 0))) {
                    throw new Error('Cálculo retornado inválido.');
                }
                return { completa: r.completa, faltam: r.faltam, nota_calculada: grade, calculo_invalido: r.calculo_invalido };
            });
        } catch (error) { throw mapBoardError(error); }
    }
    async function confirmEvaluation({ userId, requestId, boardId, idempotencyKey, expectedVersion }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const result = evaluationDto(await tx.query(
                    'SELECT sgtca.confirmar_avaliacao_banca($1::uuid,$2::uuid,$3::integer) AS resultado',
                    [boardId, idempotencyKey, expectedVersion]));
                if (result.estado !== 'confirmada' || !result.confirmada_em) throw new Error('Confirmação incoerente.');
                return result;
            });
        } catch (error) { throw mapBoardError(error); }
    }
    // Modelos de avaliação (coordenação). O banco valida a definição e calcula; a API só repassa e filtra o retorno.
    async function jsonCall({ userId, requestId }, sql, values) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(sql, values);
                if (response.rows?.length !== 1 || response.rows[0].resultado === undefined) throw new Error('Retorno inválido.');
                return response.rows[0].resultado;
            });
        } catch (error) { throw mapBoardError(error); }
    }
    // Resultado: ausência, alteração pela coordenação, consulta (coordenação/orientador), aluno após liberação.
    function conclusionDto(c) {
        if (!c || typeof c !== 'object') return null;
        return { estado_projeto: typeof c.estado_projeto === 'string' ? c.estado_projeto : null,
            aprovacao_registrada_em: c.aprovacao_registrada_em ?? null, id_versao_final: c.id_versao_final ?? null,
            versao_final_numero: Number.isSafeInteger(c.versao_final_numero) ? c.versao_final_numero : null,
            versao_final_confirmada_em: c.versao_final_confirmada_em ?? null };
    }
    function resultDto(r) {
        if (r?.disponivel === false) return { disponivel: false, data_banca: r.data_banca ?? null, pode_gerenciar: false };
        if (!r || typeof r !== 'object' || !Array.isArray(r.membros) || r.membros.length > 3) {
            throw new HttpError(503, 'BOARD_UNAVAILABLE', 'Não foi possível consultar o resultado.');
        }
        const num = v => (v === null || v === undefined ? null : Number(v));
        return { disponivel: true, modelo_definido: r.modelo_definido === true, completo: r.completo === true, nota_final: num(r.nota_final),
            erro_calculo: typeof r.erro_calculo === 'string' ? r.erro_calculo : null, nota_maxima: num(r.nota_maxima),
            casas_decimais: Number.isSafeInteger(r.casas_decimais) ? r.casas_decimais : 1,
            criterios: Array.isArray(r.criterios) ? r.criterios.map(c => ({ ordem: c.ordem, nome: c.nome, nota_maxima: Number(c.nota_maxima) })) : [],
            liberado_aluno: r.liberado_aluno === true, liberado_em: r.liberado_em ?? null, situacao: r.situacao ?? null,
            situacao_motivo: r.situacao_motivo ?? null, situacao_em: r.situacao_em ?? null, pode_gerenciar: r.pode_gerenciar === true,
            id_projeto: typeof r.id_projeto === 'string' ? r.id_projeto : null, conclusao: conclusionDto(r.conclusao),
            pode_registrar_aprovacao: r.pode_registrar_aprovacao === true, pode_confirmar_final: r.pode_confirmar_final === true,
            membros: r.membros.map(m => ({ posicao: m.posicao, estado: m.estado, nota: num(m.nota), confirmada_em: m.confirmada_em ?? null,
                alterada_pela_coordenacao: m.alterada_pela_coordenacao === true, parecer: typeof m.parecer === 'string' ? m.parecer : null,
                notas: Array.isArray(m.notas) ? m.notas.map(n => ({ ordem: n.ordem, nota: Number(n.nota), comentario: n.comentario ?? null })) : [] })) };
    }
    async function getBoardResult(input) {
        return resultDto(await jsonCall(input, 'SELECT sgtca.consultar_resultado_banca($1::uuid) AS resultado', [input.boardId]));
    }
    async function manageResult(input) {
        return resultDto(await jsonCall(input, 'SELECT sgtca.gerenciar_resultado_banca($1::uuid,$2::text,$3::text) AS resultado',
            [input.boardId, input.action, input.reason]));
    }
    async function registerAbsence(input) {
        await jsonCall(input, 'SELECT sgtca.registrar_ausencia_membro_banca($1::uuid,$2::text,$3::text,$4::text,$5::text) AS resultado',
            [input.boardId, input.position, input.action, input.type, input.reason]);
        return getBoardResult(input);
    }
    async function overrideEvaluation(input) {
        await jsonCall(input, 'SELECT sgtca.alterar_avaliacao_confirmada_banca($1::uuid,$2::text,$3::jsonb,$4::text,$5::text) AS resultado',
            [input.boardId, input.position, JSON.stringify(input.grades), input.opinion, input.reason]);
        return getBoardResult(input);
    }
    async function getMyResult(input) {
        const r = await jsonCall(input, 'SELECT sgtca.consultar_meu_resultado_banca($1::uuid) AS resultado', [input.projectId]);
        if (!r || typeof r.liberado !== 'boolean') throw new HttpError(503, 'BOARD_UNAVAILABLE', 'Não foi possível consultar a nota.');
        if (!r.liberado) return { liberado: false };
        return { liberado: true, liberado_em: r.liberado_em ?? null, nota_final: r.nota_final === null ? null : Number(r.nota_final),
            nota_maxima: Number(r.nota_maxima), casas_decimais: Number.isSafeInteger(r.casas_decimais) ? r.casas_decimais : 1,
            situacao: r.situacao === 'reprovado' || r.situacao === 'revogado' ? r.situacao : null, conclusao: conclusionDto(r.conclusao) };
    }
    // Pós-banca (061): aprovação registrada pela coordenação; versão final pelo orientador ou coordenação.
    async function registerApproval(input) {
        const c = conclusionDto(await jsonCall(input, 'SELECT sgtca.registrar_aprovacao_banca($1::uuid,$2::text) AS resultado',
            [input.boardId, input.reason]));
        if (c?.estado_projeto !== 'ajustes_requeridos') throw new HttpError(503, 'BOARD_UNAVAILABLE', 'Não foi possível registrar a aprovação.');
        return getBoardResult(input);
    }
    async function listFinalCandidates(input) {
        const r = await jsonCall(input, 'SELECT sgtca.listar_candidatas_versao_final($1::uuid) AS resultado', [input.projectId]);
        if (!r || !Array.isArray(r.versoes)) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'Não foi possível listar as versões.');
        return { aprovacao_registrada_em: r.aprovacao_registrada_em ?? null, versoes: r.versoes.map(v => ({ id: v.id,
            numero_versao: v.numero_versao, nome_original: v.nome_original, criado_em: v.criado_em ?? null, pos_banca: v.pos_banca === true })) };
    }
    async function confirmFinalVersion(input) {
        const c = conclusionDto(await jsonCall(input, 'SELECT sgtca.confirmar_versao_final($1::uuid,$2::uuid) AS resultado',
            [input.projectId, input.versionId]));
        if (c?.estado_projeto !== 'aprovado' || c.id_versao_final !== input.versionId) {
            throw new HttpError(503, 'BOARD_UNAVAILABLE', 'Não foi possível confirmar a versão final.');
        }
        return c;
    }
    async function testModel(input) {
        const r = await jsonCall(input, 'SELECT sgtca.testar_modelo_avaliacao($1::jsonb,$2::jsonb) AS resultado',
            [JSON.stringify(input.definition), JSON.stringify(input.cases)]);
        if (!r || typeof r.valido !== 'boolean' || !Array.isArray(r.casos)) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'Não foi possível testar o modelo.');
        return r;
    }
    async function saveModel(input) {
        return jsonCall(input, 'SELECT sgtca.salvar_modelo_avaliacao($1::uuid,$2::integer,$3::jsonb,$4::text) AS resultado',
            [input.familyId, input.expectedVersion, JSON.stringify(input.definition), input.reason]);
    }
    async function listModels(input) {
        const r = await jsonCall(input, 'SELECT sgtca.listar_modelos_avaliacao($1::boolean) AS resultado', [input.history === true]);
        if (!Array.isArray(r)) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'Não foi possível listar os modelos.');
        return r;
    }
    // F3-R2 (I-2): modelos vigentes para a banca (permissão no escopo da banca, 099).
    async function listBoardModels(input) {
        const r = await jsonCall(input, 'SELECT sgtca.listar_modelos_avaliacao_banca($1::uuid) AS resultado', [input.boardId]);
        if (!Array.isArray(r)) throw new HttpError(503, 'BOARD_UNAVAILABLE', 'Não foi possível listar os modelos.');
        return r;
    }
    async function applyModel(input) {
        return jsonCall(input, 'SELECT sgtca.aplicar_modelo_avaliacao_banca($1::uuid,$2::uuid,$3::integer,$4::text) AS resultado',
            [input.boardId, input.modelId, input.expectedRubricVersion, input.reason]);
    }
    async function controlEvaluationWindow({ userId, requestId, boardId, action, reason }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(
                    'SELECT sgtca.controlar_janela_avaliacao_banca($1::uuid,$2::text,$3::text) AS resultado', [boardId, action, reason]);
                const r = response.rows?.[0]?.resultado;
                if (response.rows?.length !== 1 || typeof r?.suspensa !== 'boolean') throw new Error('Controle da janela incoerente.');
                return { suspensa: r.suspensa, encerrada_em: r.encerrada_em ?? null };
            });
        } catch (error) { throw mapBoardError(error); }
    }
    async function getEvaluationProgress({ userId, requestId, boardId }) {
        requireGateway();
        try {
            return await gateway.withActor({ userId, requestId }, async tx => {
                const response = await tx.query(
                    'SELECT sgtca.consultar_andamento_avaliacoes_banca($1::uuid) AS resultado', [boardId]);
                const r = response.rows?.[0]?.resultado;
                if (response.rows?.length !== 1 || !r || !Array.isArray(r.membros) || r.membros.length > 3
                    || typeof r.janela?.aberta_agora !== 'boolean'
                    || r.membros.some(m => !['orientador', 'especialista', 'terceiro'].includes(m?.posicao)
                        || !['nao_iniciada', 'rascunho', 'confirmada'].includes(m?.estado))) {
                    throw new Error('Andamento retornado inválido.');
                }
                return {
                    modelo_definido: r.modelo_definido === true, rubrica_publicada: r.rubrica_publicada === true,
                    janela: { liberada: r.janela.liberada === true, inicio: r.janela.inicio ?? null, fim: r.janela.fim ?? null,
                        suspensa: r.janela.suspensa === true, encerrada_em: r.janela.encerrada_em ?? null, aberta_agora: r.janela.aberta_agora },
                    membros: r.membros.map(m => ({ posicao: m.posicao, estado: m.estado,
                        atualizada_em: m.atualizada_em ?? null, confirmada_em: m.confirmada_em ?? null })),
                };
            });
        } catch (error) { throw mapBoardError(error); }
    }
    // F2-F (087): lista da área de Bancas da coordenação (Agenda, Resultados). A resposta é conferida campo a campo:
    // só sai o que a tela usa; notas por critério e pareceres nunca vêm nesta leitura.
    const POSITIONS = ['orientador', 'especialista', 'terceiro'];
    const time = v => v === null || (typeof v === 'string' && Number.isFinite(Date.parse(v)));
    const nullableNumber = v => v === null || v === undefined || (typeof v === 'number' && Number.isFinite(v));
    function coordinationItem(x) {
        const ok = x && UUID_PATTERN.test(x.id_banca) && UUID_PATTERN.test(x.id_projeto)
            && (x.tema === null || typeof x.tema === 'string') && typeof x.aluno === 'string' && typeof x.estado_projeto === 'string'
            && ['preparada', 'enviada'].includes(x.estado_banca) && Array.isArray(x.membros) && x.membros.length <= 3
            && x.membros.every(m => POSITIONS.includes(m?.posicao) && typeof m.nome === 'string')
            && x.agenda && Number.isSafeInteger(x.agenda.versao) && time(x.agenda.inicio) && time(x.agenda.fim)
            && x.acesso && typeof x.acesso.leitura_liberada === 'boolean' && typeof x.acesso.avaliacao_liberada === 'boolean'
            && x.rubrica && typeof x.rubrica.publicada === 'boolean'
            && (x.resultado === null || (typeof x.resultado === 'object' && nullableNumber(x.resultado.nota_final)
                && Number.isSafeInteger(x.resultado.confirmadas) && Number.isSafeInteger(x.resultado.ausencias)));
        if (!ok) throw new Error('Banca retornada inválida.');
        const r = x.resultado;
        return { id_banca: x.id_banca, id_projeto: x.id_projeto, tema: x.tema, aluno: x.aluno, estado_projeto: x.estado_projeto, estado_banca: x.estado_banca,
            membros: x.membros.map(m => ({ posicao: m.posicao, nome: m.nome, avaliacao: typeof m.avaliacao === 'string' ? m.avaliacao : null,
                ausencia: ['ausente', 'impedido'].includes(m.ausencia) ? m.ausencia : null })),
            agenda: { versao: x.agenda.versao, inicio: x.agenda.inicio, fim: x.agenda.fim,
                local: typeof x.agenda.local === 'string' ? x.agenda.local : null,
                formato: ['presencial', 'remoto', 'hibrido'].includes(x.agenda.formato) ? x.agenda.formato : null },
            acesso: { leitura_liberada: x.acesso.leitura_liberada, avaliacao_liberada: x.acesso.avaliacao_liberada,
                avaliacao_inicio: x.acesso.avaliacao_inicio ?? null, avaliacao_fim: x.acesso.avaliacao_fim ?? null,
                suspensa: x.acesso.suspensa === true, encerrada_em: x.acesso.encerrada_em ?? null },
            rubrica: { publicada: x.rubrica.publicada, versao: Number.isSafeInteger(x.rubrica.versao) ? x.rubrica.versao : 0 },
            resultado: r ? { modelo_definido: r.modelo_definido === true, completo: r.completo === true, nota_final: r.nota_final ?? null,
                nota_maxima: nullableNumber(r.nota_maxima) ? r.nota_maxima ?? null : null,
                casas_decimais: Number.isSafeInteger(r.casas_decimais) ? r.casas_decimais : 1,
                erro_calculo: typeof r.erro_calculo === 'string' ? r.erro_calculo : null, confirmadas: r.confirmadas, ausencias: r.ausencias,
                liberado_aluno: r.liberado_aluno === true, situacao: ['reprovado', 'revogado'].includes(r.situacao) ? r.situacao : null } : null,
            conclusao: x.conclusao ? { aprovacao_registrada_em: x.conclusao.aprovacao_registrada_em ?? null,
                versao_final_confirmada_em: x.conclusao.versao_final_confirmada_em ?? null } : null };
    }
    async function listCoordination({ userId, requestId, filter, since, limit, after }) {
        const r = await jsonCall({ userId, requestId },
            'SELECT sgtca.listar_bancas_coordenacao($1::text,$2::timestamptz,$3::integer,$4::timestamptz,$5::uuid) AS resultado',
            [filter, since, limit, after?.quando ?? null, after?.id ?? null]);
        if (!r || !Array.isArray(r.itens) || r.itens.length > limit || typeof r.mais !== 'boolean'
            || (r.mais ? !r.proximo || !UUID_PATTERN.test(r.proximo.id) || typeof r.proximo.quando !== 'string' : r.proximo !== null)) {
            throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.');
        }
        let itens;
        try { itens = r.itens.map(coordinationItem); } catch { throw new HttpError(503, 'BOARD_UNAVAILABLE', 'A gestão da banca está temporariamente indisponível.'); }
        return { itens, mais: r.mais, proximo: r.mais ? { quando: r.proximo.quando, id: r.proximo.id } : null };
    }
    return Object.freeze({ prepare, configureRelease, listProjects, listCandidates, listMyBoards,
        getRubric, configureRubric, publishRubric, getSchedule, configureSchedule, listCalendar,
        getMyEvaluation, saveEvaluation, calculateMyGrade, confirmEvaluation, controlEvaluationWindow, getEvaluationProgress,
        testModel, saveModel, listModels, listBoardModels, applyModel, getBoardResult, manageResult, registerAbsence, overrideEvaluation, getMyResult,
        registerApproval, listFinalCandidates, confirmFinalVersion, listCoordination });
}

module.exports = { createBoardService };
