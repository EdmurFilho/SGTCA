'use strict';
// F2-B: assistente de nova campanha na demonstração local. Em memória, com dados fictícios, seguindo o contrato da 085:
// só a coordenação da demonstração usa; a cópia traz estrutura (turmas sem alunos, orientadores e vagas, prazos, datas).
// Também responde à busca de professores do seletor (/api/busca/professores) para os rascunhos daqui.
// F4-V (110): duas etapas educacionais (Anos finais: 8º e 9º; Ensino médio: 1º a 3º) e vagas por etapa.
const { randomUUID } = require('node:crypto');
const { HttpError } = require('../../src/errors');

const ETAPA_AF = { id: '7a2b0c10-0b5e-4d6a-9c1f-2f8e3a000002', nome: 'Anos finais', unidade: 'Ensino Fundamental' };
const ETAPA = { id: '7a2b0c10-0b5e-4d6a-9c1f-2f8e3a000001', nome: 'Ensino médio', unidade: 'Ensino Médio' };
const ETAPAS = [ETAPA_AF, ETAPA];
const AF = ETAPA_AF.id, EM = ETAPA.id;
// Vagas de cada um na campanha de origem, por etapa educacional (quem não tem a etapa não orientou nela).
const PROFESSORES = [
    ['7a2b0c10-0b5e-4d6a-9c1f-2f8e3a000101', 'Renato Vasques', { [EM]: 12 }, 'História local, memória e patrimônio'],
    ['7a2b0c10-0b5e-4d6a-9c1f-2f8e3a000102', 'Otávio Siqueira', { [AF]: 10, [EM]: 4 }, 'Estatística aplicada e jogos'],
    ['7a2b0c10-0b5e-4d6a-9c1f-2f8e3a000103', 'Darlene Couto', { [AF]: 6, [EM]: 12 }, 'Literatura e produção de texto'],
    ['7a2b0c10-0b5e-4d6a-9c1f-2f8e3a000104', 'Helena Brandão', { [AF]: 8 }, 'Biologia e saúde'],
    ['7a2b0c10-0b5e-4d6a-9c1f-2f8e3a000105', 'Hélder Matos', { [EM]: 8 }, null],
    ['7a2b0c10-0b5e-4d6a-9c1f-2f8e3a000106', 'Rachel Duarte', { [AF]: 8 }, 'Geografia urbana'],
].map(([id, nome, vagas, area]) => ({ id, nome, vagas, area }));
const sumSeats = v => Object.values(v).reduce((a, b) => a + b, 0);
// Mesma leitura da 110: objeto por etapa; um número só (forma antiga) vale em cada etapa.
const seatsIn = (o, etapa) => typeof o.vagas === 'number' ? o.vagas : (o.vagas?.[etapa] ?? 0);
const ORIGEM = { id: '7a2b0c10-0b5e-4d6a-9c1f-2f8e3a000201', codigo: 'TCA-2026', nome: 'TCA 2026', ano_letivo: 2026 };
const fold = v => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function createCampaignWizardDemo({ coordinatorId, now = () => Date.now() }) {
    const drafts = new Map();
    // Turmas por ano letivo (estrutura). As do ano de origem têm alunos fictícios; as criadas aqui começam vazias.
    const turmas = [];
    for (const ano of [2026, 2027]) {
        for (const [codigo, nome, etapa, alunos] of [['9A', '9º A', AF, 31], ['9B', '9º B', AF, 30], ['3A', '3º A', EM, 30], ['3B', '3º B', EM, 29], ['3C', '3º C', EM, 29]]) {
            turmas.push({ id: randomUUID(), ano, codigo, nome, etapa, alunos });
        }
    }
    const origemPrazos = [
        { tipo: 'entrega_versao', titulo: 'Projeto de pesquisa', vence_em: '2026-04-17T21:00:00.000Z' },
        { tipo: 'entrega_versao', titulo: 'Primeira versão', vence_em: '2026-08-14T21:00:00.000Z' },
        { tipo: 'versao_final', titulo: 'Versão final', vence_em: '2026-11-13T21:00:00.000Z' },
    ];
    const origemJanela = { abre_em: '2026-02-02T11:00:00.000Z', encerra_em: '2026-02-13T21:00:00.000Z' };
    const fail = (status, code, message) => { throw new HttpError(status, code, message); };
    const guard = actor => { if (actor.userId !== coordinatorId) fail(403, 'SGTCA_ACESSO_NEGADO', 'Sua conta não pode criar nem editar campanhas.'); };
    const draft = id => {
        const d = drafts.get(id);
        if (!d) fail(404, 'ASSISTENTE_NAO_E_RASCUNHO', 'Este rascunho não foi encontrado. Volte e comece uma nova campanha.');
        if (d.estado !== 'rascunho') fail(409, 'ASSISTENTE_JA_ABERTA', 'Esta campanha já foi aberta. As mudanças agora são feitas em Campanhas.');
        return d;
    };
    const prof = id => PROFESSORES.find(p => p.id === id);
    function view(d) {
        const lista = turmas.filter(t => t.ano === d.ano_letivo).sort((a, b) => a.codigo.localeCompare(b.codigo));
        const sel = lista.filter(t => d.turmas.has(t.id));
        const etapasSel = ETAPAS.filter(e => sel.some(t => t.etapa === e.id));
        const porEtapa = etapasSel.map(e => ({ id: e.id, nome: e.nome, unidade: e.unidade, turmas: sel.filter(t => t.etapa === e.id).length,
            alunos: sel.filter(t => t.etapa === e.id).reduce((s, t) => s + t.alunos, 0),
            vagas: d.orientadores.reduce((s, o) => s + seatsIn(o, e.id), 0), orientadores: d.orientadores.filter(o => seatsIn(o, e.id) > 0).length }));
        const total = o => etapasSel.reduce((s, e) => s + seatsIn(o, e.id), 0);
        const alunos = sel.reduce((s, t) => s + t.alunos, 0), vagas = porEtapa.reduce((s, e) => s + e.vagas, 0);
        const pend = [];
        if (!sel.length) pend.push('turmas');
        if (!d.orientadores.length) pend.push('orientadores');
        if (sel.length && d.orientadores.some(o => total(o) === 0)) pend.push('orientador_sem_vagas');
        if (sel.length && d.orientadores.length && porEtapa.some(e => e.vagas < e.alunos)) pend.push('vagas');
        if (!d.abre_em || !d.encerra_em) pend.push('datas'); else if (Date.parse(d.encerra_em) <= now()) pend.push('encerramento_passado');
        if (d.inscricao_antecipada_em && d.abre_em && Date.parse(d.inscricao_antecipada_em) >= Date.parse(d.abre_em)) pend.push('antecipada');
        return { id: d.id, codigo: d.codigo, nome: d.nome, estado: d.estado, ano_letivo: d.ano_letivo, descricao: d.descricao, passo: d.passo,
            atualizado_em: d.atualizado_em, agora_servidor: new Date(now()).toISOString(),
            ciclo: { id: `ciclo-${d.ano_letivo}`, codigo: `CICLO-${d.ano_letivo}`, nome: `Ano letivo ${d.ano_letivo}` },
            origem: d.origem ? { ...ORIGEM } : null,
            turmas: lista.map(t => { const e = ETAPAS.find(x => x.id === t.etapa); return { id: t.id, codigo: t.codigo, nome: t.nome, etapa: { id: e.id, nome: e.nome }, alunos: t.alunos, selecionada: d.turmas.has(t.id) }; }),
            etapas: ETAPAS.map(e => ({ ...e })),
            orientadores: d.orientadores.map(o => ({ id_professor: o.id_professor, nome: prof(o.id_professor).nome, vagas: typeof o.vagas === 'number' ? o.vagas : { ...o.vagas }, vagas_total: total(o), area: o.area, apto: true,
                orientou_na_origem: d.origem ? Math.max(0, sumSeats(prof(o.id_professor).vagas) - 2) : null })),
            prazos: d.prazos.map(p => ({ ...p })), inscricoes: { abre_em: d.abre_em, encerra_em: d.encerra_em, inscricao_antecipada_em: d.inscricao_antecipada_em || null, vagas_garantidas: 0 }, por_etapa: porEtapa,
            totais: { turmas: sel.length, alunos, orientadores: d.orientadores.length, vagas, etapas: etapasSel.length }, pendencias: pend };
    }
    const touch = d => { d.atualizado_em = new Date(now()).toISOString(); return view(d); };
    const shift = iso => { const x = new Date(iso); x.setUTCFullYear(x.getUTCFullYear() + 1); return x.toISOString(); };

    const service = Object.freeze({
        async home(actor) {
            guard(actor);
            return { rascunhos: [...drafts.values()].filter(d => d.estado === 'rascunho').map(d => ({ id: d.id, codigo: d.codigo, nome: d.nome, ano_letivo: d.ano_letivo, passo: d.passo, atualizado_em: d.atualizado_em })),
                origens: [{ ...ORIGEM, estado: 'encerrada', turmas: 5, orientadores: PROFESSORES.length - 2, prazos: origemPrazos.length }], pode_criar: true, agora_servidor: new Date(now()).toISOString() };
        },
        async create(actor, i) {
            guard(actor);
            if ([...drafts.values()].some(d => d.codigo === i.codigo.toUpperCase() && d.ano_letivo === i.ano)) fail(409, 'ASSISTENTE_CODIGO_EM_USO', 'Já existe uma campanha com este código neste ano letivo. Troque o código.');
            const d = { id: randomUUID(), codigo: i.codigo.toUpperCase(), nome: i.nome.replace(/\s+/g, ' ').trim(), estado: 'rascunho', ano_letivo: i.ano, descricao: i.descricao || null,
                origem: i.origem === ORIGEM.id, passo: 2, turmas: new Set(), orientadores: [], prazos: [], abre_em: null, encerra_em: null };
            drafts.set(d.id, d); return touch(d);
        },
        async get(actor, id) { guard(actor); return view(draft(id)); },
        async save(actor, id, data) {
            guard(actor); const d = draft(id);
            if ('nome' in data) d.nome = data.nome.replace(/\s+/g, ' ').trim();
            if ('descricao' in data) d.descricao = data.descricao || null;
            if ('passo' in data) d.passo = data.passo;
            if ('turmas' in data) d.turmas = new Set(data.turmas.filter(t => turmas.some(x => x.id === t && x.ano === d.ano_letivo)));
            if ('orientadores' in data) {
                if (data.orientadores.some(o => !prof(o.id_professor))) fail(409, 'SGTCA_PROFESSOR_NAO_AUTORIZADO', 'Um dos orientadores não está ativo ou não tem perfil de orientação.');
                if (data.orientadores.some(o => typeof o.vagas === 'object' && Object.keys(o.vagas).some(k => !ETAPAS.some(e => e.id === k)))) fail(404, 'SGTCA_ETAPA_NAO_ENCONTRADA', 'A etapa escolhida não existe mais. Atualize a página.');
                d.orientadores = data.orientadores.map(o => ({ ...o, vagas: typeof o.vagas === 'number' ? o.vagas : { ...o.vagas } }));
            }
            const abre = 'abre_em' in data ? data.abre_em : d.abre_em, fecha = 'encerra_em' in data ? data.encerra_em : d.encerra_em;
            if (abre && fecha && Date.parse(fecha) <= Date.parse(abre)) fail(400, 'ASSISTENTE_DATAS_INVALIDAS', 'O encerramento precisa ser depois da abertura.');
            d.abre_em = abre; d.encerra_em = fecha;
            // F4-P (111): inscrição antecipada (só a data; os alunos são marcados depois, em Campanhas).
            if ('inscricao_antecipada_em' in data) {
                if (data.inscricao_antecipada_em && abre && Date.parse(data.inscricao_antecipada_em) >= Date.parse(abre)) fail(409, 'ASSISTENTE_ANTECIPADA_INVALIDA', 'A inscrição antecipada precisa ser antes da abertura das inscrições. Ajuste uma das duas datas no passo 4.');
                d.inscricao_antecipada_em = data.inscricao_antecipada_em;
            }
            return touch(d);
        },
        async createClass(actor, id, i) {
            guard(actor); const d = draft(id);
            const codigo = i.codigo.toUpperCase();
            if (turmas.some(t => t.ano === d.ano_letivo && t.codigo === codigo)) fail(409, 'ASSISTENTE_TURMA_EM_USO', 'Já existe uma turma com este código neste ano letivo.');
            const t = { id: randomUUID(), ano: d.ano_letivo, codigo, nome: i.nome.trim(), etapa: ETAPAS.some(e => e.id === i.etapa) ? i.etapa : EM, alunos: 0 };
            turmas.push(t); d.turmas.add(t.id); return touch(d);
        },
        async copy(actor, id, parts) {
            guard(actor); const d = draft(id);
            if (!d.origem) fail(409, 'ASSISTENTE_SEM_ORIGEM', 'Este rascunho começou do zero, sem campanha de referência para copiar.');
            const c = { turmas_criadas: 0, turmas_incluidas: 0, turmas_ignoradas: 0, orientadores_incluidos: 0, orientadores_ignorados: 0, prazos_copiados: 0, prazos_ignorados: 0, anos: d.ano_letivo - ORIGEM.ano_letivo };
            if (parts.includes('turmas')) for (const o of turmas.filter(t => t.ano === ORIGEM.ano_letivo)) {
                let t = turmas.find(x => x.ano === d.ano_letivo && x.codigo === o.codigo);
                if (!t) { t = { id: randomUUID(), ano: d.ano_letivo, codigo: o.codigo, nome: o.nome, etapa: o.etapa, alunos: 0 }; turmas.push(t); c.turmas_criadas++; }
                if (!d.turmas.has(t.id)) { d.turmas.add(t.id); c.turmas_incluidas++; }
            }
            if (parts.includes('orientadores')) {
                // Os dois últimos da lista são do ano de origem só na demonstração da busca; um deles "ficou inativo".
                for (const p of PROFESSORES.slice(0, 4)) {
                    if (d.orientadores.some(o => o.id_professor === p.id)) continue;
                    d.orientadores.push({ id_professor: p.id, vagas: { ...p.vagas }, area: p.area }); c.orientadores_incluidos++;
                }
                c.orientadores_ignorados = d.orientadores.length ? 0 : 1;
            }
            if (parts.includes('prazos')) for (const p of origemPrazos) {
                if (d.prazos.some(x => x.titulo === p.titulo)) { c.prazos_ignorados++; continue; }
                d.prazos.push({ id: randomUUID(), tipo: p.tipo, titulo: p.titulo, abre_em: null, vence_em: shift(p.vence_em) }); c.prazos_copiados++;
            }
            if (parts.includes('inscricoes') && !d.abre_em && !d.encerra_em) { d.abre_em = shift(origemJanela.abre_em); d.encerra_em = shift(origemJanela.encerra_em); c.janela_copiada = true; }
            return { copia: c, assistente: touch(d) };
        },
        async open(actor, id) {
            guard(actor); const d = draft(id); const v = view(d);
            const first = v.pendencias[0];
            const msgs = { turmas: 'Escolha pelo menos uma turma antes de abrir.', orientadores: 'Adicione pelo menos um orientador antes de abrir.', vagas: 'Ainda faltam vagas para todos os alunos de uma etapa.',
                orientador_sem_vagas: 'Cada orientador da lista precisa ter vagas em pelo menos uma etapa das turmas escolhidas.', datas: 'Defina a abertura e o encerramento das inscrições.', encerramento_passado: 'O encerramento das inscrições já passou.', antecipada: 'A inscrição antecipada precisa ser antes da abertura das inscrições.' };
            if (first) fail(409, 'ASSISTENTE_PENDENTE', msgs[first]);
            d.estado = 'agendada';
            return { id: d.id, estado: Date.parse(d.abre_em) <= now() ? 'aberta' : 'agendada', abre_em: d.abre_em, encerra_em: d.encerra_em, agora_servidor: new Date(now()).toISOString() };
        },
    });
    // Busca de professores do seletor: só para os rascunhos desta demonstração.
    const pickerSearchService = Object.freeze({
        async professors(actor, { campaignId, q }) {
            guard(actor); if (!drafts.has(campaignId)) fail(404, 'SEARCH_CONTEXT_NOT_FOUND', 'A campanha não foi encontrada. Atualize a página.');
            const hits = PROFESSORES.filter(p => fold(p.nome).includes(fold(q)));
            return { itens: hits.slice(0, 20).map(p => ({ id: p.id, rotulo: p.nome, detalhe: `p${p.id.slice(-3)}***@escola.example` })), mais: hits.length > 20 };
        },
        // As demais buscas não existem na demonstração (como antes da F2-B): indisponíveis.
        ...Object.fromEntries(['students', 'exceptionProjects', 'cycles', 'catalog', 'auditRecords'].map(name => [name, async () => fail(503, 'SEARCH_UNAVAILABLE', 'A busca está indisponível agora. Tente de novo em instantes.')])),
    });
    return { service, pickerSearchService };
}

module.exports = { createCampaignWizardDemo, WIZARD_DEMO: { ORIGEM, PROFESSORES, ETAPA, ETAPAS } };
