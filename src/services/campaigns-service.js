'use strict';

const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { createAdmissionGate } = require('../infra/admission-gate');

function confirmedEnrollment(value, offerId) {
    const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
    if (!value || Array.isArray(value) || !['id_inscricao','id_oferta','id_projeto'].every(key =>
        typeof value[key] === 'string' && UUID_PATTERN.test(value[key]))
        || value.id_oferta !== offerId || typeof value.replay !== 'boolean'
        || !validDate(value.confirmada_em) || !validDate(value.agora_servidor)) {
        throw new HttpError(503, 'CAMPAIGN_CONFIRMATION_UNAVAILABLE', 'Não foi possível confirmar o projeto desta inscrição. Consulte a campanha e repita a mesma tentativa, se necessário.');
    }
    return Object.fromEntries(['id_inscricao','id_oferta','id_projeto','confirmada_em','replay','agora_servidor'].map(key => [key,value[key]]));
}

function vacancies(value) {
    const validDate = v => v === null || (typeof v === 'string' && Number.isFinite(Date.parse(v)));
    const count = v => Number.isSafeInteger(v) && v >= 0;
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.id !== 'string' || !UUID_PATTERN.test(value.id)
        || typeof value.estado !== 'string' || !validDate(value.abre_em) || !validDate(value.encerra_em)
        || typeof value.agora_servidor !== 'string' || !validDate(value.agora_servidor)
        || !(value.inscricao_estado === null || ['confirmada', 'cancelada'].includes(value.inscricao_estado))
        || !Array.isArray(value.ofertas) || !value.ofertas.every(o => o && typeof o.id === 'string' && UUID_PATTERN.test(o.id)
            && count(o.capacidade) && Number.isSafeInteger(o.vagas_restantes))) {
        throw new HttpError(503, 'CAMPAIGNS_UNAVAILABLE', 'As campanhas estão temporariamente indisponíveis.');
    }
    return { id: value.id, estado: value.estado, abre_em: value.abre_em, encerra_em: value.encerra_em, agora_servidor: value.agora_servidor,
        inscricao_estado: value.inscricao_estado,
        ofertas: value.ofertas.map(o => ({ id: o.id, capacidade: o.capacidade, vagas_restantes: Math.max(0, o.vagas_restantes) })) };
}

// F2-H (089): abertura ao vivo, só coordenação. Formato conferido campo a campo; só contagens e nomes de exibição.
function openingLive(value) {
    const validDate = v => v === null || (typeof v === 'string' && Number.isFinite(Date.parse(v)));
    const date = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
    const count = v => Number.isSafeInteger(v) && v >= 0;
    const id = v => typeof v === 'string' && UUID_PATTERN.test(v);
    const text = v => typeof v === 'string' && v.length <= 300;
    const t = value?.totais;
    const keys = ['ofertas', 'capacidade', 'ocupadas', 'vagas_restantes', 'ofertas_esgotadas', 'elegiveis', 'sem_inscricao', 'inscritos'];
    if (!value || typeof value !== 'object' || Array.isArray(value) || !id(value.id) || typeof value.estado !== 'string'
        || !(value.nome === null || text(value.nome)) || !(value.codigo === null || text(value.codigo))
        || !validDate(value.abre_em) || !validDate(value.encerra_em) || !date(value.agora_servidor)
        || !t || typeof t !== 'object' || !keys.every(k => count(t[k])) || !validDate(t.ultima_em)
        || !Array.isArray(value.por_minuto) || value.por_minuto.length > 60
        || !value.por_minuto.every(m => m && date(m.minuto) && count(m.inscricoes))
        || !Array.isArray(value.ofertas) || !value.ofertas.every(o => o && id(o.id) && text(o.professor) && (o.etapa === null || text(o.etapa))
            && count(o.capacidade) && count(o.ocupadas) && count(o.vagas_restantes) && typeof o.visivel === 'boolean'
            && validDate(o.ultima_em) && validDate(o.esgotou_em))
        // F4-P (111): subtotais por etapa educacional e a data da janela antecipada (ausentes antes da 111).
        || !(value.inscricao_antecipada_em === undefined || validDate(value.inscricao_antecipada_em))
        || !(value.por_etapa === undefined || (Array.isArray(value.por_etapa) && value.por_etapa.length <= 50
            && value.por_etapa.every(e => e && id(e.id) && text(e.nome) && STAGE_KEYS.every(k => count(e[k])))))) {
        throw new HttpError(503, 'CAMPAIGNS_UNAVAILABLE', 'As campanhas estão temporariamente indisponíveis.');
    }
    return { id: value.id, codigo: value.codigo, nome: value.nome, estado: value.estado, abre_em: value.abre_em, encerra_em: value.encerra_em,
        agora_servidor: value.agora_servidor, inscricao_antecipada_em: value.inscricao_antecipada_em ?? null,
        por_etapa: (value.por_etapa || []).map(e => ({ id: e.id, nome: e.nome, ...Object.fromEntries(STAGE_KEYS.map(k => [k, e[k]])) })),
        totais: { ...Object.fromEntries(keys.map(k => [k, t[k]])), ultima_em: t.ultima_em },
        por_minuto: value.por_minuto.map(m => ({ minuto: m.minuto, inscricoes: m.inscricoes })),
        ofertas: value.ofertas.map(o => ({ id: o.id, professor: o.professor, etapa: o.etapa, capacidade: o.capacidade, ocupadas: o.ocupadas,
            vagas_restantes: o.vagas_restantes, visivel: o.visivel, ultima_em: o.ultima_em, esgotou_em: o.esgotou_em })) };
}

const STAGE_KEYS = ['ofertas', 'capacidade', 'ocupadas', 'vagas_restantes', 'ofertas_esgotadas', 'elegiveis', 'sem_inscricao'];

// F4-P (111): lista de vagas garantidas da campanha (só coordenação). Só a marca: nada de motivo.
function guaranteedSeats(value) {
    const validDate = v => v === null || (typeof v === 'string' && Number.isFinite(Date.parse(v)));
    const id = v => typeof v === 'string' && UUID_PATTERN.test(v);
    const text = v => v === null || (typeof v === 'string' && v.length <= 300);
    if (!value || typeof value !== 'object' || Array.isArray(value) || !id(value.id_campanha) || typeof value.estado !== 'string'
        || !validDate(value.abre_em) || !validDate(value.encerra_em) || !validDate(value.inscricao_antecipada_em)
        || typeof value.agora_servidor !== 'string' || !validDate(value.agora_servidor)
        || typeof value.pode_marcar !== 'boolean' || typeof value.pode_definir_data !== 'boolean'
        // F4-R4 (112): depois da abertura geral a data só é apagada ou recuada (ausente antes da 112).
        || !(value.data_so_recua === undefined || typeof value.data_so_recua === 'boolean')
        || !Array.isArray(value.alunos) || value.alunos.length > 300
        || !value.alunos.every(a => a && id(a.id) && typeof a.nome === 'string' && text(a.turma) && text(a.etapa)
            && validDate(a.marcada_em) && typeof a.inscrito === 'boolean' && typeof a.elegivel === 'boolean')) {
        throw new HttpError(503, 'CAMPAIGNS_UNAVAILABLE', 'As campanhas estão temporariamente indisponíveis.');
    }
    return { id_campanha: value.id_campanha, estado: value.estado, abre_em: value.abre_em, encerra_em: value.encerra_em,
        inscricao_antecipada_em: value.inscricao_antecipada_em, agora_servidor: value.agora_servidor,
        pode_marcar: value.pode_marcar, pode_definir_data: value.pode_definir_data, data_so_recua: value.data_so_recua === true,
        alunos: value.alunos.map(a => ({ id: a.id, nome: a.nome, turma: a.turma, etapa: a.etapa, marcada_em: a.marcada_em, inscrito: a.inscrito, elegivel: a.elegivel })),
        ...(typeof value.alterou === 'boolean' ? { alterou: value.alterou } : {}) };
}

const CONNECTION_CODES = new Set(['ECONNREFUSED','ECONNRESET','EAI_AGAIN','ENETDOWN','ENETUNREACH','EHOSTDOWN','EHOSTUNREACH','ENOTFOUND','EPIPE','ETIMEDOUT','57P01','57P02','57P03']);
const UNAVAILABLE = new Set(['SGTCA_INSCRICAO_EM_TRANSICAO']);
const FORBIDDEN = new Set(['SGTCA_ATOR_AUSENTE','SGTCA_ATOR_INVALIDO','SGTCA_ATOR_NAO_AUTORIZADO','SGTCA_ACESSO_NEGADO','SGTCA_PERMISSAO_NEGADA','SGTCA_ALUNO_NAO_AUTORIZADO','SGTCA_PROFESSOR_NAO_AUTORIZADO','PROJETO_NAO_AUTORIZADO']);
const NOT_FOUND = new Set(['SGTCA_CAMPANHA_NAO_ENCONTRADA','SGTCA_PROJETO_NAO_ENCONTRADO','SGTCA_CICLO_NAO_ENCONTRADO','SGTCA_UNIDADE_NAO_ENCONTRADA','SGTCA_ETAPA_NAO_ENCONTRADA','SGTCA_TURMA_NAO_ENCONTRADA','SGTCA_INSCRICAO_NAO_ENCONTRADA']);
const BAD_REQUEST = new Set(['VAGA_GARANTIDA_INVALIDA','CONFERENCIA_ORDEM_INVALIDA','SGTCA_REINSCRICAO_INVALIDA','CANAL_LIMITE_INVALIDO','CANAL_CURSOR_INVALIDO','SGTCA_CAMPANHA_INVALIDA','SGTCA_CICLO_INVALIDO','SGTCA_UNIDADE_INVALIDA','SGTCA_ETAPA_INVALIDA','SGTCA_TURMA_INVALIDA','SGTCA_VINCULO_INVALIDO','SGTCA_INSCRICAO_INVALIDA','SGTCA_JANELA_INVALIDA','SGTCA_JUSTIFICATIVA_OBRIGATORIA']);
const CONFLICT = new Set(['VAGA_GARANTIDA_SEM_DATA','VAGA_GARANTIDA_FORA_DO_PRAZO','VAGA_GARANTIDA_ALUNO_INVALIDO','VAGA_GARANTIDA_LIMITE','ANTECIPADA_OBRIGATORIA','ANTECIPADA_DEPOIS_DA_ABERTURA','CONFERENCIA_LIMITE','CONFERENCIA_LISTA_MUDOU','CONFERENCIA_ITEM_NAO_ENCONTRADO','SGTCA_CANCELAMENTO_BANCA_EXISTENTE','SGTCA_CANCELAMENTO_PROJETO_ENCERRADO','SGTCA_INSCRICAO_NAO_CANCELADA','SGTCA_REINSCRICAO_SEM_PROJETO','SGTCA_REINSCRICAO_OFERTA_ORIGINAL','SGTCA_PROJETO_NAO_ARQUIVADO','SGTCA_TROCA_ETAPA_DIVERGENTE','SGTCA_TROCA_MESMO_ORIENTADOR','SGTCA_TROCA_PROJETO_ENCERRADO','SGTCA_TROCA_BANCA_EXISTENTE','SGTCA_TROCA_PARECER_PENDENTE','SGTCA_WORKSPACE_INCONSISTENTE','CANAL_SEM_ARQUIVO','SGTCA_CAMPANHA_FECHADA','SGTCA_ALUNO_NAO_ELEGIVEL','SGTCA_INSCRICAO_EXISTENTE','SGTCA_OFERTA_INVALIDA','SGTCA_VAGAS_ESGOTADAS','SGTCA_ELEGIBILIDADE_AUSENTE','SGTCA_ESTADO_FINAL','SGTCA_TURMA_INCOMPATIVEL','SGTCA_CAPACIDADE_ABAIXO_OCUPACAO','SGTCA_INSCRICAO_JA_CANCELADA','SGTCA_OFERTA_INALTERADA','SGTCA_CONTADOR_INCONSISTENTE','SGTCA_AUTORIZACAO_OCUPADA','SGTCA_DESTINO_INVALIDO','SGTCA_CAMPANHA_COM_INSCRICOES']);
const UNPROCESSABLE = new Set(['CONFERENCIA_TEXTO_INVALIDO','PRODUCAO_PARAMETROS_INVALIDOS','PRODUCAO_JUSTIFICATIVA_INVALIDA','PRODUCAO_ALUNO_DIVERGENTE']);
const PRODUCTION_CONFLICTS = new Set(['PRODUCAO_JA_LIBERADA','PRODUCAO_CONTAGEM_DIVERGENTE','PRODUCAO_INCONSISTENCIA','PRODUCAO_CAMPANHA_NAO_ENCERRADA','PRODUCAO_REQUISICAO_REUTILIZADA','PRODUCAO_LOTE_AUSENTE','PRODUCAO_EXCECAO_INVALIDA','PRODUCAO_PROJETO_ESTADO_INVALIDO','PRODUCAO_PESSOA_INATIVA']);
const PUBLIC_MESSAGES = Object.freeze({
    CONFERENCIA_TEXTO_INVALIDO: 'Cada item da lista de conferência deve ter de 3 a 120 caracteres.',
    CONFERENCIA_LIMITE: 'A lista de conferência já tem 8 itens, o máximo. Remova um item para incluir outro.',
    CONFERENCIA_LISTA_MUDOU: 'A lista de conferência mudou enquanto você editava. Ela foi atualizada; confira e tente de novo.',
    CONFERENCIA_ITEM_NAO_ENCONTRADO: 'Este item não está mais na lista de conferência. Ela foi atualizada.',
    PRODUCAO_JA_LIBERADA: 'A produção desta campanha (ou deste projeto) já foi liberada.',
    PRODUCAO_CONTAGEM_DIVERGENTE: 'A quantidade de projetos mudou desde a prévia. Atualize a prévia e confirme novamente.',
    PRODUCAO_INCONSISTENCIA: 'Há inscrições confirmadas sem projeto. Resolva as inconsistências antes de iniciar a produção.',
    PRODUCAO_CAMPANHA_NAO_ENCERRADA: 'A produção só pode ser iniciada depois do encerramento da campanha.',
    PRODUCAO_REQUISICAO_REUTILIZADA: 'Esta confirmação já foi usada com outros dados. Recarregue a página e tente novamente.',
    PRODUCAO_LOTE_AUSENTE: 'O lote de produção desta campanha ainda não foi liberado; a exceção individual não se aplica.',
    PRODUCAO_EXCECAO_INVALIDA: 'Este projeto já fazia parte do lote ou não se qualifica como exceção.',
    PRODUCAO_PROJETO_ESTADO_INVALIDO: 'O projeto não está mais no estado inscrito.',
    PRODUCAO_PESSOA_INATIVA: 'O aluno ou o orientador do projeto não está ativo.',
    PRODUCAO_PARAMETROS_INVALIDOS: 'Os dados informados não são válidos para esta operação.',
    PRODUCAO_JUSTIFICATIVA_INVALIDA: 'A justificativa deve ter entre 10 e 500 caracteres.',
    PRODUCAO_ALUNO_DIVERGENTE: 'O aluno informado não corresponde ao projeto.',
    SGTCA_CAMPANHA_FECHADA: 'A campanha não está aberta para inscrições.',
    SGTCA_ALUNO_NAO_ELEGIVEL: 'Você não está elegível para esta oferta.',
    SGTCA_INSCRICAO_EXISTENTE: 'Já existe uma inscrição nesta campanha.',
    SGTCA_OFERTA_INVALIDA: 'A oferta selecionada não é válida.',
    SGTCA_VAGAS_ESGOTADAS: 'As vagas desta oferta se esgotaram.',
    SGTCA_WORKSPACE_INDISPONIVEL: 'A intervenção está indisponível para esta inscrição. Procure a coordenação.',
    SGTCA_TROCA_ETAPA_DIVERGENTE: 'A troca de orientador só pode ser feita para uma oferta da mesma etapa do projeto.',
    SGTCA_TROCA_MESMO_ORIENTADOR: 'A oferta escolhida é do mesmo orientador.',
    SGTCA_TROCA_PROJETO_ENCERRADO: 'O projeto já foi enviado à banca ou concluído; a troca de orientador não é permitida.',
    SGTCA_TROCA_BANCA_EXISTENTE: 'O projeto já tem banca preparada; a troca de orientador não é permitida.',
    SGTCA_TROCA_PARECER_PENDENTE: 'O orientador atual tem um parecer em rascunho. Ele precisa concluí-lo antes da troca.',
    SGTCA_WORKSPACE_INCONSISTENTE: 'O projeto e a inscrição estão inconsistentes. Procure o suporte técnico.',
    CANAL_SEM_ARQUIVO: 'Este projeto não tem mensagens arquivadas.',
    SGTCA_CANCELAMENTO_BANCA_EXISTENTE: 'O projeto já tem banca preparada; a inscrição não pode ser cancelada.',
    SGTCA_CANCELAMENTO_PROJETO_ENCERRADO: 'O projeto já foi enviado à banca ou concluído; a inscrição não pode ser cancelada.',
    SGTCA_INSCRICAO_NAO_CANCELADA: 'Só é possível reinscrever a partir de uma inscrição cancelada.',
    SGTCA_REINSCRICAO_SEM_PROJETO: 'Esta inscrição não tem projeto para retomar. Use "projeto novo".',
    SGTCA_REINSCRICAO_OFERTA_ORIGINAL: 'Para voltar ao mesmo projeto, o aluno retorna à oferta original. Depois, se precisar, faça a troca de orientador.',
    SGTCA_REINSCRICAO_INVALIDA: 'Os dados da reinscrição são inválidos.',
    SGTCA_PROJETO_NAO_ARQUIVADO: 'Este projeto não está arquivado.',
    // F2-R2 (090, I-6): a volta ao rascunho esconderia a campanha de quem já se inscreveu.
    // F4-P (111): vagas garantidas e inscrição antecipada.
    VAGA_GARANTIDA_SEM_DATA: 'Defina primeiro a data da inscrição antecipada. Depois marque os alunos com vaga garantida.',
    VAGA_GARANTIDA_FORA_DO_PRAZO: 'A abertura geral das inscrições já passou. Não dá mais para marcar alunos; a data da inscrição antecipada só pode ser apagada ou trazida para antes. Desmarcar continua possível.',
    VAGA_GARANTIDA_ALUNO_INVALIDO: 'Este aluno não é de uma turma desta campanha. Escolha um aluno da lista.',
    VAGA_GARANTIDA_LIMITE: 'A campanha chegou ao máximo de 300 alunos com vaga garantida.',
    ANTECIPADA_OBRIGATORIA: 'Há alunos com vaga garantida: a data da inscrição antecipada é obrigatória. Para tirá-la, desmarque esses alunos antes.',
    ANTECIPADA_DEPOIS_DA_ABERTURA: 'A inscrição antecipada precisa ser antes da abertura geral das inscrições. Ajuste uma das duas datas; a da inscrição antecipada fica em Inscrições, seção Vagas garantidas.',
    SGTCA_CAMPANHA_COM_INSCRICOES: 'Esta campanha já tem alunos inscritos e não pode voltar para rascunho, porque eles deixariam de vê-la. Mantenha a campanha como está e ajuste só as datas, ou encerre-a.',
});

function marker(error) {
    if (error?.code !== 'P0001' || typeof error.message !== 'string') return null;
    return [...UNAVAILABLE, ...FORBIDDEN, ...NOT_FOUND, ...BAD_REQUEST, ...CONFLICT, ...UNPROCESSABLE, ...PRODUCTION_CONFLICTS, 'SGTCA_WORKSPACE_INDISPONIVEL']
        .find(value => new RegExp(`(^|[^A-Z0-9_])${value}($|[^A-Z0-9_])`).test(error.message)) || null;
}

function mapDatabaseError(error) {
    if (error instanceof HttpError) return error;
    if (error?.code === '42883' || error?.code === '42P01' || error?.code === '3F000') {
        return new HttpError(503, 'CAMPAIGNS_NOT_CONFIGURED', 'As campanhas ainda não estão configuradas.');
    }
    if ((typeof error?.code === 'string' && (error.code.startsWith('08') || error.code.startsWith('53'))) || CONNECTION_CODES.has(error?.code)) {
        return new HttpError(503, 'CAMPAIGNS_UNAVAILABLE', 'As campanhas estão temporariamente indisponíveis.');
    }
    if (error?.code === '57014') return new HttpError(503, 'CAMPAIGNS_UNAVAILABLE', 'As campanhas estão temporariamente indisponíveis.');
    if (error?.code === '55P03') return new HttpError(409, 'CAMPAIGN_BUSY', 'A campanha está processando outra operação. Tente novamente.');
    if (error?.code === '40P01' || error?.code === '40001') return new HttpError(409, 'CAMPAIGN_CONFLICT', 'A campanha mudou durante a operação. Tente novamente.');
    // F4-P (111): a abertura geral não pode ficar antes (ou na mesma hora) da inscrição antecipada.
    if (error?.code === '23514' && error?.constraint === 'chk_campanha_antecipada_111') {
        return new HttpError(409, 'ANTECIPADA_DEPOIS_DA_ABERTURA', PUBLIC_MESSAGES.ANTECIPADA_DEPOIS_DA_ABERTURA);
    }
    if (error?.code === '23505' || error?.code === '23514' || error?.code === '23P01') {
        return new HttpError(409, 'CAMPAIGN_CONFLICT', 'A operação conflita com o estado atual da campanha.');
    }
    const code = marker(error);
    if (UNAVAILABLE.has(code)) return new HttpError(503, code, 'As inscrições estão temporariamente indisponíveis. Atualize a campanha ou tente novamente mais tarde.');
    if (code === 'SGTCA_WORKSPACE_INDISPONIVEL') return new HttpError(409, code, PUBLIC_MESSAGES[code]);
    if (FORBIDDEN.has(code)) return new HttpError(403, code, 'Sua conta não possui acesso ativo a esta operação.');
    if (NOT_FOUND.has(code)) return new HttpError(404, code, 'O recurso solicitado não foi encontrado.');
    if (UNPROCESSABLE.has(code)) return new HttpError(422, code, PUBLIC_MESSAGES[code]);
    if (PRODUCTION_CONFLICTS.has(code)) return new HttpError(409, code, PUBLIC_MESSAGES[code]);
    if (BAD_REQUEST.has(code)) return new HttpError(400, code, 'Os dados informados não são válidos para esta operação.');
    if (CONFLICT.has(code)) return new HttpError(409, code, PUBLIC_MESSAGES[code] || 'A operação conflita com o estado atual da campanha.');
    return new HttpError(500, 'CAMPAIGN_OPERATION_FAILED', 'Não foi possível concluir a operação de campanha.');
}

// F1-Q: confirmações de inscrição entram no banco no máximo 4 por vez (o pool tem 10 conexões); as demais esperam em
// memória, na ordem de chegada, até 3 s. A 081 faz a fila por oferta no banco (trava com espera, lock_timeout 1 s);
// esta porta impede que o pico de uma turma no mesmo orientador ocupe o pool inteiro esperando essa trava.
// Pior caso por confirmação: 3 s aqui + 1 s de trava; as outras rotas sempre têm ao menos 6 conexões.
// F2-0: no servidor os valores vêm de config.enrollQueue (ENROLL_DB_CONCURRENCY, ENROLL_QUEUE_WAIT_MS, ENROLL_QUEUE_MAX);
// este padrão é o mesmo que config.js gera com PG_POOL_MAX=10 e fica para quem cria o serviço sem configuração.
const ENROLL_GATE = Object.freeze({ concurrency: 4, maxWaiting: 200, maxWaitMs: 3000 });

function createCampaignsService({ gateway, enrollGate = ENROLL_GATE }) {
    if (!gateway || typeof gateway.withActor !== 'function') throw new TypeError('Gateway PostgreSQL é obrigatório.');
    const gate = createAdmissionGate(enrollGate);
    // Fila cheia ou espera estourada: nada foi ao banco; mesmo código e mensagem do "ocupado" da trava do banco.
    const admitEnrollment = operation => gate.run(operation).catch(error => {
        if (error?.admissionBusy) throw mapDatabaseError(Object.assign(new Error('SGTCA_AUTORIZACAO_OCUPADA'), { code: 'P0001' }));
        throw error;
    });
    async function run(context, query, values = [], column = 'resultado') {
        try {
            return await gateway.withActor(context, async tx => {
                const result = await tx.query(query, values);
                const value = result.rows[0]?.[column];
                if (value === undefined || value === null) throw new Error('Resposta inválida da operação de campanha.');
                return value;
            });
        } catch (error) { throw mapDatabaseError(error); }
    }
    const context = input => ({ userId: input.userId, requestId: input.requestId });
    return Object.freeze({
        list: i => run(context(i), 'SELECT sgtca.listar_campanhas() AS resultado'),
        get: async i => {
            const value = await run(context(i), 'SELECT sgtca.consultar_campanha($1::uuid) AS resultado', [i.campaignId]);
            const enrollment = value?.inscricao;
            if (enrollment && enrollment.estado === 'confirmada'
                && (typeof enrollment.id_projeto !== 'string' || !UUID_PATTERN.test(enrollment.id_projeto))) {
                throw new HttpError(503, 'CAMPAIGN_CONFIRMATION_UNAVAILABLE', 'O projeto desta inscrição está temporariamente indisponível. Atualize a campanha.');
            }
            return value;
        },
        // F1-C (077): só contagens e janela. O formato é conferido aqui: nada além disso sai para o navegador.
        getVacancies: async i => vacancies(await run(context(i), 'SELECT sgtca.consultar_vagas_campanha($1::uuid) AS resultado', [i.campaignId])),
        // F2-H (089): abertura ao vivo para a coordenação (a guarda é a da 065, no banco).
        getOpeningLive: async i => openingLive(await run(context(i), 'SELECT sgtca.consultar_abertura_campanha($1::uuid) AS resultado', [i.campaignId])),
        // F4-P (111): vagas garantidas (marca só da coordenação) e data da inscrição antecipada.
        listGuaranteedSeats: async i => guaranteedSeats(await run(context(i), 'SELECT sgtca.listar_vagas_garantidas($1::uuid) AS resultado', [i.campaignId])),
        setGuaranteedSeat: async i => guaranteedSeats(await run(context(i), 'SELECT sgtca.marcar_vaga_garantida($1::uuid,$2::uuid,$3::boolean) AS resultado', [i.campaignId, i.studentId, i.guaranteed])),
        setEarlyEnrollment: async i => guaranteedSeats(await run(context(i), 'SELECT sgtca.definir_inscricao_antecipada($1::uuid,$2::timestamptz) AS resultado', [i.campaignId, i.earlyAt])),
        getAdministration: i => run(context(i), 'SELECT sgtca.consultar_administracao_campanha($1::uuid) AS resultado', [i.campaignId]),
        enroll: async i => confirmedEnrollment(await admitEnrollment(() => run(context(i), 'SELECT sgtca.inscrever_em_campanha($1::uuid,$2::uuid,$3::uuid) AS resultado', [i.campaignId, i.offerId, i.clientRequestId])), i.offerId),
        configure: i => run(context(i), 'SELECT sgtca.configurar_campanha($1::uuid,$2::text,$3::timestamptz,$4::timestamptz,$5::text) AS resultado', [i.campaignId,i.state,i.opensAt,i.closesAt,i.reason]),
        defineEligibility: i => run(context(i), 'SELECT sgtca.definir_elegibilidade_turma($1::uuid,$2::uuid,$3::text) AS resultado', [i.campaignId,i.classId,i.reason]),
        saveOffer: i => run(context(i), 'SELECT sgtca.criar_oferta_orientacao($1::uuid,$2::uuid,$3::uuid,$4::text,$5::integer,$6::text,$7::text) AS resultado', [i.campaignId,i.stageId,i.professorId,i.professorDisplayName,i.capacity,i.interestArea,i.reason]),
        cancel: i => run(context(i), 'SELECT sgtca.cancelar_inscricao_campanha($1::uuid,$2::text) AS resultado', [i.enrollmentId,i.reason]),
        listAdvisorChanges: i => run(context(i), 'SELECT sgtca.listar_trocas_orientador_campanha($1::uuid) AS resultado', [i.campaignId]),
        getArchivedMessages: i => run(context(i), 'SELECT sgtca.consultar_mensagens_arquivadas_projeto($1::uuid,$2::integer,$3::bigint) AS resultado', [i.projectId, i.limit, i.before]),
        reenroll: i => run(context(i), 'SELECT sgtca.reinscrever_inscricao_campanha($1::uuid,$2::text,$3::uuid,$4::text) AS resultado', [i.enrollmentId, i.mode, i.offerId, i.reason]),
        listArchives: i => run(context(i), 'SELECT sgtca.listar_arquivamentos_campanha($1::uuid) AS resultado', [i.campaignId]),
        getArchivedProject: i => run(context(i), 'SELECT sgtca.consultar_projeto_arquivado($1::uuid) AS resultado', [i.projectId]),
        reassign: i => run(context(i), 'SELECT sgtca.reatribuir_inscricao_campanha($1::uuid,$2::uuid,$3::text) AS resultado', [i.enrollmentId,i.newOfferId,i.reason]),
        getCatalog: i => run(context(i), 'SELECT sgtca.consultar_catalogo_academico($1::uuid) AS resultado', [i.cycleId]),
        createCycle: i => run(context(i), 'SELECT sgtca.criar_ciclo_academico($1::text,$2::text,$3::date,$4::date) AS resultado', [i.code,i.name,i.startsOn,i.endsOn]),
        createUnit: i => run(context(i), 'SELECT sgtca.criar_unidade_academica($1::text,$2::text) AS resultado', [i.code,i.name]),
        createStage: i => run(context(i), 'SELECT sgtca.criar_etapa_academica($1::uuid,$2::text,$3::text) AS resultado', [i.unitId,i.code,i.name]),
        createClass: i => run(context(i), 'SELECT sgtca.criar_turma_academica($1::uuid,$2::uuid,$3::text,$4::text) AS resultado', [i.cycleId,i.stageId,i.code,i.name]),
        createMembership: i => run(context(i), 'SELECT sgtca.vincular_aluno_turma($1::uuid,$2::uuid,COALESCE($3::timestamptz,clock_timestamp())) AS resultado', [i.studentId,i.classId,i.startsAt]),
        getProductionPreview: i => run(context(i), 'SELECT sgtca.previa_inicio_producao_campanha($1::uuid) AS resultado', [i.campaignId]),
        startProduction: i => run(context(i), 'SELECT sgtca.iniciar_producao_campanha($1::uuid,$2::uuid,$3::integer) AS resultado', [i.campaignId, i.clientRequestId, i.expectedCount]),
        startProjectException: i => run(context(i), 'SELECT sgtca.iniciar_producao_projeto_excecao($1::uuid,$2::uuid,$3::uuid,$4::text) AS resultado', [i.projectId, i.studentId, i.clientRequestId, i.justification]),
        // F1-J (075): lista de conferência da campanha.
        getChecklist: i => run(context(i), 'SELECT sgtca.listar_conferencia_campanha($1::uuid) AS resultado', [i.campaignId]),
        createChecklistItem: i => run(context(i), 'SELECT sgtca.criar_item_conferencia($1::uuid,$2::text) AS resultado', [i.campaignId, i.text]),
        updateChecklistItem: i => run(context(i), 'SELECT sgtca.alterar_item_conferencia($1::uuid,$2::uuid,$3::text) AS resultado', [i.campaignId, i.itemId, i.text]),
        removeChecklistItem: i => run(context(i), 'SELECT sgtca.remover_item_conferencia($1::uuid,$2::uuid) AS resultado', [i.campaignId, i.itemId]),
        orderChecklist: i => run(context(i), 'SELECT sgtca.ordenar_itens_conferencia($1::uuid,$2::uuid[]) AS resultado', [i.campaignId, i.itemIds]),
        createCampaign: i => run(context(i), 'SELECT sgtca.criar_campanha($1::uuid,$2::text,$3::text) AS resultado', [i.cycleId,i.code,i.name]),
    });
}

module.exports = { createCampaignsService, mapDatabaseError };
