'use strict';

// F1-H: regras do resumo do Início do orientador (GET /api/me/resumo, perfil professor). Funções puras: recebem o que
// os serviços existentes já devolveram (já autorizado no banco para os projetos do próprio orientador) e montam os
// orientandos, a fila de revisão e os próximos prazos e bancas. Nada aqui consulta banco nem confia em dado do navegador.
//
// A etapa de cada orientando usa a MESMA regra do Início do aluno (student-summary.etapaAtual), com o que o painel do
// orientador já tem (estado e tema): sem leitura de resultado nem de acervo, então Banca e Acervo ficam no lado
// conservador, como na lista de vários trabalhos do aluno.
//
// Fila de revisão: por trabalho em produção ou com ajustes, a versão mais recente (maior número) entra na fila quando
// está pronta e liberada pela inspeção e ainda não tem parecer concluído. Versão antiga já superada por outra não entra
// (o aluno seguiu em frente); versão ainda em inspeção não entra (não dá para abrir). A fila vai da mais antiga para a
// mais nova, pela data de envio.

const summary = require('./student-summary');

const ETAPA_NOME = Object.freeze(Object.fromEntries(summary.ETAPAS));
const ESTADOS_COM_REVISAO = Object.freeze(['em_producao', 'ajustes_requeridos']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIA_MS = 86400000;
const FORMATOS = Object.freeze({ presencial: 'presencial', remoto: 'remota', hibrido: 'híbrida' });

function instante(value) {
    if (typeof value !== 'string') return null;
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
}
function iso(value) { const t = instante(value); return t === null ? null : new Date(t).toISOString(); }

// Destinos do Início do orientador (lista fechada). A revisão leva o projeto e a versão que vieram da RPC autorizada.
const DESTINOS_ORIENTADOR = Object.freeze(['/teacher', '/messages', '/calendar', '/my-deadlines', '/archive', '/my-boards']);
function destinoOrientador(value) {
    if (DESTINOS_ORIENTADOR.includes(value)) return value;
    const m = /^\/advisor-review\?project=([0-9a-f-]{36})&version=([0-9a-f-]{36})$/i.exec(value || '');
    if (m && UUID.test(m[1]) && UUID.test(m[2])) return value.toLowerCase();
    return null;
}

function ultimaVersao(versoes) {
    return (Array.isArray(versoes) ? versoes : []).filter(v => v && Number.isSafeInteger(v.numero_versao))
        .reduce((max, v) => (!max || v.numero_versao > max.numero_versao ? v : max), null);
}
function temParecerConcluido(versao) {
    const revisoes = Array.isArray(versao?.revisoes) ? versao.revisoes : (versao?.revisao ? [versao.revisao] : []);
    return revisoes.some(r => r?.concluida === true);
}
function aguardaParecer(versao) {
    return Boolean(versao) && versao.estado === 'pronto' && versao.inspecao_estado === 'aprovado' && !temParecerConcluido(versao)
        && instante(versao.criado_em) !== null;
}
function diasDesde(value, agora) {
    const t = instante(value);
    return t === null ? null : Math.max(0, Math.floor((agora - t) / DIA_MS));
}

// Um orientando, a partir de um item de getProfessorDashboard (id, tema_proposto, status, aluno_info.nome).
// `versoes` é undefined quando não foram lidas (estado sem revisão, ou além do limite), e então não há "última entrega".
function orientando(projeto, versoes) {
    const etapa = summary.etapaAtual({ projeto: { status: projeto.status, tema_proposto: projeto.tema_proposto } });
    const ultima = ultimaVersao(versoes);
    return {
        aluno: summary.texto(projeto.aluno_info?.nome, 120),
        tema: summary.texto(projeto.tema_proposto, 300),
        estado: projeto.status,
        etapa,
        etapaNome: etapa === null ? 'Concluído' : ETAPA_NOME[etapa] || null,
        ultimaEntrega: Array.isArray(versoes) ? iso(ultima?.criado_em) : null,
        aguardaParecer: Array.isArray(versoes) ? aguardaParecer(ultima) : false,
    };
}

// Item da fila (ou null). O destino é a tela de revisão do orientador, com ids que vieram do servidor.
function itemFila(projeto, versoes, agora) {
    const ultima = ultimaVersao(versoes);
    if (!aguardaParecer(ultima) || typeof projeto?.id !== 'string' || typeof ultima.id !== 'string') return null;
    const destino = destinoOrientador(`/advisor-review?project=${projeto.id}&version=${ultima.id}`);
    if (!destino) return null;
    const paginas = ultima.documentos?.previa?.paginas;
    const rascunho = (Array.isArray(ultima.revisoes) ? ultima.revisoes : []).some(r => r && r.concluida === false);
    return {
        aluno: summary.texto(projeto.aluno_info?.nome, 120),
        tema: summary.texto(projeto.tema_proposto, 300),
        versao: ultima.numero_versao,
        paginas: Number.isSafeInteger(paginas) && paginas > 0 ? paginas : null,
        chegouEm: iso(ultima.criado_em),
        diasEspera: diasDesde(ultima.criado_em, agora),
        rascunho,
        destino,
    };
}

// Da mais antiga para a mais nova; empate pelo nome do aluno (ordem estável e previsível).
function ordenarFila(itens) {
    return [...itens].sort((a, b) => (Date.parse(a.chegouEm) - Date.parse(b.chegouEm))
        || String(a.aluno || '').localeCompare(String(b.aluno || ''), 'pt-BR'));
}

function ordenarOrientandos(lista) {
    return [...lista].sort((a, b) => String(a.aluno || '￿').localeCompare(String(b.aluno || '￿'), 'pt-BR')
        || String(a.tema || '').localeCompare(String(b.tema || ''), 'pt-BR'));
}

// Prazos da campanha (sgtca.meus_prazos, papel orientador: um bloco por orientando) agrupados por prazo, com quantos
// orientandos ainda não cumpriram; mais as bancas agendadas (sgtca.listar_agenda_participante). Só o que está por vir
// ou atrasado; até `limite` itens, em ordem de data.
function prazosOrientador(meus, apresentacoes, agora, limite = 5) {
    const grupos = new Map();
    for (const projeto of Array.isArray(meus?.projetos) ? meus.projetos : []) {
        for (const p of Array.isArray(projeto?.prazos) ? projeto.prazos : []) {
            if (!p || !['pendente', 'atrasado'].includes(p.situacao) || instante(p.vence_efetivo) === null) continue;
            const tipo = ['entrega_versao', 'versao_final', 'informativo'].includes(p.tipo) ? p.tipo : 'informativo';
            const chave = typeof p.id_prazo === 'string' ? p.id_prazo : `${tipo}|${p.titulo}|${p.vence_geral || p.vence_efetivo}`;
            const g = grupos.get(chave) || { tipo, titulo: summary.texto(p.titulo, 120) || 'Prazo', venceEm: iso(p.vence_efetivo), pendentes: 0, atrasados: 0, prorrogado: false };
            if (Date.parse(p.vence_efetivo) < Date.parse(g.venceEm)) g.venceEm = iso(p.vence_efetivo);
            if (p.situacao === 'atrasado') g.atrasados += 1; else g.pendentes += 1;
            if (p.prorrogado === true) g.prorrogado = true;
            grupos.set(chave, g);
        }
    }
    const lista = [...grupos.values()].map(g => (g.tipo === 'informativo' ? { ...g, pendentes: null, atrasados: null } : g));
    for (const a of Array.isArray(apresentacoes) ? apresentacoes : []) {
        const inicio = instante(a?.inicio), fim = instante(a?.fim);
        if (inicio === null || fim === null || fim < agora) continue;
        const local = summary.texto(a.local, 120);
        lista.push({ tipo: 'banca', titulo: 'Banca', venceEm: iso(a.inicio), pendentes: null, atrasados: null, prorrogado: false,
            detalhe: [local, FORMATOS[a.formato] ? `apresentação ${FORMATOS[a.formato]}` : null].filter(Boolean).join(' · ') || null });
    }
    return lista.sort((a, b) => Date.parse(a.venceEm) - Date.parse(b.venceEm)).slice(0, limite);
}

// F4-H (108): o próprio tempo de devolução, na campanha corrente. Só o que a tela precisa: nome da campanha, a média
// em dias corridos (uma casa) e quantas versões entraram. Sem campanha (ou resposta estranha), null.
function devolucao(d) {
    if (!d || typeof d !== 'object' || !d.campanha || typeof d.campanha !== 'object') return null;
    const dias = typeof d.dias === 'number' && Number.isFinite(d.dias) && d.dias >= 0 ? Math.round(d.dias * 10) / 10 : null;
    const versoes = Number.isSafeInteger(d.versoes) && d.versoes >= 0 ? d.versoes : 0;
    return { campanha: summary.texto(d.campanha.nome, 120), dias: versoes ? dias : null, versoes };
}

module.exports = { ESTADOS_COM_REVISAO, DESTINOS_ORIENTADOR, destinoOrientador, ultimaVersao, aguardaParecer, orientando, itemFila,
    ordenarFila, ordenarOrientandos, prazosOrientador, diasDesde, devolucao };
