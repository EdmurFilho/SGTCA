'use strict';

// F1-A: regras do resumo do Início do aluno (GET /api/me/resumo). Funções puras: recebem o que os serviços
// existentes já devolveram (já autorizado no banco) e montam a Trilha, a próxima ação, as pendências, os prazos
// e as movimentações. Nada aqui consulta banco nem confia em dado vindo do navegador.
//
// Tabela estado → etapa da Trilha (a mesma do relatório F1-A; cada linha tem teste em tests/me-summary.test.js):
//   sem projeto ............................................ Inscrição (atual)
//   inscrito ............................................... Tema (atual): a produção ainda não foi liberada
//   em_producao sem tema proposto .......................... Tema (atual)  — conservador: sem tema não há produção
//   em_producao com tema ................................... Produção (atual)
//   enviado_banca, nota ainda não liberada (ou sem leitura)  Banca (atual) — conservador
//   enviado_banca, nota liberada ao aluno .................. Resultado (atual)
//   ajustes_requeridos (aprovação registrada, ajustes) ..... Resultado (atual): falta confirmar a versão final
//   aprovado, item do acervo publicado ..................... todas concluídas (sem etapa atual)
//   aprovado, sem item publicado (ou acervo sem leitura) ... Acervo (atual) — conservador
// O sistema não registra "tema aprovado": Tema conta como concluída quando a produção foi liberada com tema.

const ETAPAS = Object.freeze([
    ['inscricao', 'Inscrição'], ['tema', 'Tema'], ['producao', 'Produção'],
    ['banca', 'Banca'], ['resultado', 'Resultado'], ['acervo', 'Acervo'],
]);
const ESTADOS_PROJETO = Object.freeze(['inscrito', 'em_producao', 'enviado_banca', 'aprovado', 'ajustes_requeridos']);
const MESES = Object.freeze(['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ZONA = 'America/Sao_Paulo';

function instante(value) {
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
    if (typeof value !== 'string') return null;
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time) : null;
}
function iso(value) { const d = instante(value); return d ? d.toISOString() : null; }
function partes(value) {
    const d = instante(value);
    if (!d) return null;
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: ZONA, day: 'numeric', month: 'numeric',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
    return { dia: Number(p.day), mes: Number(p.month), hora: Number(p.hour), minuto: Number(p.minute) };
}
// "21 nov" / "9 dez, 14h" / "9 dez, 14h30", sempre no horário de Brasília.
function diaMes(value) { const p = partes(value); return p ? `${p.dia} ${MESES[p.mes - 1]}` : ''; }
function hora(value) { const p = partes(value); return p ? `${p.hora}h${p.minuto ? String(p.minuto).padStart(2, '0') : ''}` : ''; }
function diaMesHora(value) { const p = partes(value); return p ? `${diaMes(value)}, ${hora(value)}` : ''; }
function texto(value, max = 300) {
    if (typeof value !== 'string') return null;
    const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    return clean ? clean.slice(0, max) : null;
}
function plural(n, um, varios) { return `${n} ${n === 1 ? um : varios}`; }

// Destinos internos permitidos (lista fechada). Qualquer outro valor vira null: o navegador nunca recebe link montado
// com dado livre.
const DESTINOS = Object.freeze(['/project', '/campaigns', '/calendar', '/my-deadlines', '/my-published', '/messages', '/archive']);
function destino(value) {
    if (DESTINOS.includes(value)) return value;
    const review = /^\/review\?version=([0-9a-f-]{36})$/i.exec(value || '');
    if (review && UUID.test(review[1])) return value.toLowerCase();
    const project = /^\/project\?project=([0-9a-f-]{36})$/i.exec(value || '');
    if (project && UUID.test(project[1])) return value.toLowerCase();
    return null;
}
function acao(rotulo, para) { const href = destino(para); return href ? { rotulo, destino: href } : null; }

function temTema(projeto) { return Boolean(texto(projeto?.tema_proposto)); }

// Etapa atual (id) ou null quando todas foram concluídas. `resultado` e `acervo` são null quando não foram lidos.
function etapaAtual({ projeto, resultado = null, acervo = null }) {
    if (!projeto) return 'inscricao';
    switch (projeto.status) {
        case 'inscrito': return 'tema';
        case 'em_producao': return temTema(projeto) ? 'producao' : 'tema';
        case 'enviado_banca': return resultado?.liberado === true ? 'resultado' : 'banca';
        case 'ajustes_requeridos': return 'resultado';
        case 'aprovado': return acervo?.item?.estado === 'publicado' ? null : 'acervo';
        default: return 'inscricao'; // estado desconhecido: o mais conservador (o serviço já recusa estados fora da lista)
    }
}

function ultimaVersao(versoes) {
    return (Array.isArray(versoes) ? versoes : []).filter(v => Number.isSafeInteger(v?.numero_versao))
        .reduce((max, v) => (!max || v.numero_versao > max.numero_versao ? v : max), null);
}
function entregaPendente(prazos) {
    return (Array.isArray(prazos) ? prazos : []).filter(p => p.tipo === 'entrega_versao' && ['pendente', 'atrasado'].includes(p.situacao))
        .sort((a, b) => Date.parse(a.venceEm) - Date.parse(b.venceEm))[0] || null;
}

function detalheEtapa(id, estado, ctx) {
    const { projeto, campanha, versoes, resultado, acervo, agenda, prazos } = ctx;
    const ultima = ultimaVersao(versoes);
    const enviadas = Array.isArray(versoes) ? versoes.length : 0;
    if (id === 'inscricao') {
        if (estado === 'concluida') return 'Confirmada';
        if (campanha?.estado === 'aberta') return campanha.encerraEm ? `Inscrições até ${diaMes(campanha.encerraEm)}` : 'Inscrições abertas';
        if (campanha?.estado === 'agendada' && campanha.abreEm) return `Abrem em ${diaMes(campanha.abreEm)}`;
        return 'Aguardando a abertura';
    }
    if (id === 'tema') {
        if (estado === 'concluida') return 'Definido';
        if (estado === 'atual') return temTema(projeto) ? 'Aguardando o início da produção' : 'Proponha o tema';
        return 'Depois da inscrição';
    }
    if (id === 'producao') {
        if (estado === 'concluida') return enviadas ? plural(enviadas, 'versão enviada', 'versões enviadas') : 'Concluída';
        if (estado === 'atual') {
            const entrega = entregaPendente(prazos);
            const proxima = (ultima?.numero_versao || 0) + 1;
            if (entrega) return `Versão ${proxima} até ${diaMes(entrega.venceEm)}`;
            return ultima ? `Versão ${ultima.numero_versao} enviada` : 'Nenhuma versão enviada';
        }
        return 'Depois do tema';
    }
    if (id === 'banca') {
        if (estado === 'concluida') return 'Realizada';
        if (agenda?.inicio) return diaMesHora(agenda.inicio);
        return estado === 'atual' ? 'Aguardando a data' : 'Data a definir';
    }
    if (id === 'resultado') {
        if (estado === 'concluida') return 'Aprovado';
        if (estado === 'atual') {
            if (projeto?.status === 'ajustes_requeridos') return 'Ajustes pedidos pela banca';
            return 'Nota liberada';
        }
        return 'Depois da banca';
    }
    // acervo
    if (estado === 'concluida') return acervo?.item?.publicado_em ? `Publicado em ${diaMes(acervo.item.publicado_em)}` : 'Publicado';
    if (estado === 'atual') {
        if (!acervo) return 'Aguardando a catalogação';
        if (acervo.item?.estado === 'retirado') return 'Retirado do acervo';
        if (acervo.item?.estado === 'em_preparo') return 'Em preparação';
        if (acervo.autorizacao === 'pendente') return 'Aguardando sua decisão';
        if (acervo.autorizacao === 'nao_autoriza' || acervo.autorizacao === 'revoga') return 'Sem autorização de publicação';
        return 'Aguardando a catalogação';
    }
    return 'Se aprovado';
}

function montarTrilha(ctx) {
    const atual = etapaAtual(ctx);
    const posicao = atual === null ? ETAPAS.length : ETAPAS.findIndex(([id]) => id === atual);
    const etapas = ETAPAS.map(([id, nome], i) => {
        const estado = i < posicao ? 'concluida' : i === posicao ? 'atual' : 'futura';
        return { id, nome, estado, detalhe: detalheEtapa(id, estado, ctx) };
    });
    return { atual, etapas };
}

function proximaAcao(ctx) {
    const { projeto, campanha, versoes, resultado, acervo, agenda } = ctx;
    if (!projeto) return campanha?.estado === 'aberta' ? acao('Escolher o orientador', '/campaigns') : null;
    const atual = etapaAtual(ctx);
    if (atual === 'tema') return acao(temTema(projeto) ? 'Revisar o tema' : 'Propor o tema', '/project');
    if (atual === 'producao') {
        const ultima = ultimaVersao(versoes);
        return acao(ultima ? `Enviar a versão ${ultima.numero_versao + 1}` : 'Enviar a primeira versão', '/project');
    }
    if (atual === 'banca') return agenda ? acao('Ver a agenda da banca', '/calendar') : acao('Abrir meu TCA', '/project');
    if (atual === 'resultado') {
        if (projeto.status === 'ajustes_requeridos') return acao('Enviar a versão com os ajustes', '/project');
        return resultado?.liberado ? acao('Ver o resultado da banca', '/project') : acao('Abrir meu TCA', '/project');
    }
    if (atual === 'acervo') return acao(acervo?.autorizacao === 'pendente' ? 'Decidir sobre o acervo' : 'Acompanhar a publicação', '/my-published');
    return acao('Ver meu TCA no acervo', '/my-published');
}

function pendencias(ctx) {
    const { projeto, versoes, prazos, acervo } = ctx;
    if (!projeto) return [];
    const lista = [];
    const atual = etapaAtual(ctx);
    if (!temTema(projeto) && ['inscrito', 'em_producao'].includes(projeto.status)) {
        lista.push({ titulo: 'Propor o tema do trabalho', detalhe: 'O orientador acompanha o trabalho a partir do tema.', ...acao('Propor o tema', '/project') });
    }
    if (['producao', 'resultado'].includes(atual)) {
        const ultima = ultimaVersao(versoes);
        const parecer = ultima?.revisao?.concluida === true ? ultima.revisao : null;
        if (parecer && typeof ultima.id === 'string' && UUID.test(ultima.id)) {
            lista.push({ titulo: `Ler o parecer da versão ${ultima.numero_versao}`,
                detalhe: parecer.publicada_em ? `Publicado em ${diaMes(parecer.publicada_em)}` : 'O orientador publicou o parecer.',
                ...acao('Abrir o parecer', `/review?version=${ultima.id}`) });
        }
        const entrega = entregaPendente(prazos);
        if (projeto.status === 'ajustes_requeridos') {
            lista.push({ titulo: 'Enviar a versão com os ajustes da banca', detalhe: 'O orientador ou a coordenação confirma a versão final.', ...acao('Enviar', '/project') });
        } else if (entrega) {
            const proxima = (ultima?.numero_versao || 0) + 1;
            lista.push({ titulo: `Enviar a versão ${proxima}`,
                detalhe: entrega.situacao === 'atrasado' ? `O prazo venceu em ${diaMesHora(entrega.venceEm)}` : `Até ${diaMesHora(entrega.venceEm)}`,
                ...acao('Enviar', '/project') });
        }
    }
    if (atual === 'acervo' && acervo?.autorizacao === 'pendente') {
        lista.push({ titulo: 'Decidir sobre a publicação no acervo', detalhe: 'Você escolhe se o trabalho aparece para as próximas turmas.', ...acao('Decidir', '/my-published') });
    }
    return lista.filter(item => item.destino).slice(0, 4);
}

// Prazos do projeto (de sgtca.meus_prazos) + a banca agendada; só o que ainda está por vir ou atrasado.
function prazosDoProjeto(meus, projetoId) {
    const projeto = (Array.isArray(meus?.projetos) ? meus.projetos : []).find(p => p?.id_projeto === projetoId);
    if (!projeto || !Array.isArray(projeto.prazos)) return [];
    return projeto.prazos.filter(p => p && ['pendente', 'atrasado'].includes(p.situacao) && instante(p.vence_efetivo))
        .map(p => ({ tipo: ['entrega_versao', 'versao_final', 'informativo'].includes(p.tipo) ? p.tipo : 'informativo',
            titulo: texto(p.titulo, 120) || 'Prazo', venceEm: iso(p.vence_efetivo), situacao: p.situacao, prorrogado: p.prorrogado === true }));
}
function agendaFutura(apresentacoes, agora) {
    return (Array.isArray(apresentacoes) ? apresentacoes : []).filter(a => instante(a?.inicio) && instante(a?.fim) && instante(a.fim).getTime() >= agora)
        .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio))[0] || null;
}
const FORMATOS = Object.freeze({ presencial: 'presencial', remoto: 'remota', hibrido: 'híbrida' });
function listaDePrazos(prazos, agenda) {
    const lista = [...(prazos || [])];
    if (agenda) {
        const local = texto(agenda.local, 120);
        lista.push({ tipo: 'banca', titulo: 'Banca', venceEm: iso(agenda.inicio), situacao: 'pendente', prorrogado: false,
            detalhe: [hora(agenda.inicio), local, FORMATOS[agenda.formato] ? `apresentação ${FORMATOS[agenda.formato]}` : null].filter(Boolean).join(' · ') });
    }
    return lista.sort((a, b) => Date.parse(a.venceEm) - Date.parse(b.venceEm)).slice(0, 4);
}

function movimentacoes({ versoes, resultado, acervo, orientador }) {
    const feed = [];
    for (const v of Array.isArray(versoes) ? versoes : []) {
        if (!Number.isSafeInteger(v?.numero_versao)) continue;
        if (instante(v.criado_em)) feed.push({ tipo: 'versao', texto: `Você enviou a versão ${v.numero_versao}`, em: iso(v.criado_em) });
        for (const r of Array.isArray(v.revisoes) ? v.revisoes : []) {
            if (r?.concluida === true && instante(r.publicada_em)) {
                feed.push({ tipo: 'parecer', texto: `${orientador || 'O orientador'} publicou o parecer da versão ${v.numero_versao}`, em: iso(r.publicada_em) });
            }
        }
    }
    if (resultado?.liberado && instante(resultado.liberado_em)) feed.push({ tipo: 'resultado', texto: 'A coordenação liberou a nota da banca', em: iso(resultado.liberado_em) });
    const c = resultado?.conclusao;
    if (c && instante(c.aprovacao_registrada_em)) feed.push({ tipo: 'resultado', texto: 'A coordenação registrou a aprovação da banca', em: iso(c.aprovacao_registrada_em) });
    if (c && instante(c.versao_final_confirmada_em)) {
        feed.push({ tipo: 'resultado', texto: Number.isSafeInteger(c.versao_final_numero) ? `A versão ${c.versao_final_numero} foi confirmada como final` : 'A versão final foi confirmada', em: iso(c.versao_final_confirmada_em) });
    }
    if (acervo?.item?.estado === 'publicado' && instante(acervo.item.publicado_em)) feed.push({ tipo: 'acervo', texto: 'Seu TCA foi publicado no acervo', em: iso(acervo.item.publicado_em) });
    return feed.sort((a, b) => Date.parse(b.em) - Date.parse(a.em)).slice(0, 5);
}

module.exports = { ETAPAS, ESTADOS_PROJETO, DESTINOS, etapaAtual, montarTrilha, proximaAcao, pendencias, prazosDoProjeto,
    agendaFutura, listaDePrazos, movimentacoes, destino, diaMes, diaMesHora, texto, temTema };
