'use strict';
// F2-E: dados fictícios da lista de projetos e da tela de Prazos da coordenação, só na demonstração local com reviewDemo.
// Tudo sintético e em memória; nada daqui vai para produção.
const ETAPA = ['tema', 'producao', 'banca', 'resultado', 'acervo', 'concluido'];
const NOMES = ['Ana Júlia Prado', 'Bruno Lima', 'Carla Nogueira', 'Davi Sampaio', 'Elisa Monteiro', 'Fábio Reis', 'Gabriela Dias', 'Heitor Alves', 'Íris Cavalcanti', 'Jonas Peixoto', 'Larissa Moura', 'Mateus Ferraz',
    'Natália Brito', 'Otávio Campos', 'Paula Siqueira', 'Rafael Tavares', 'Sofia Medeiros', 'Tales Moreira', 'Úrsula Pinheiro', 'Vitor Barros', 'Yara Fontes', 'Zeca Duarte', 'Alice Rangel', 'Breno Ulhoa', 'Cíntia Lobo'];
const TEMAS = ['Captação de água da chuva na escola', 'Memória cultural do bairro', 'Compostagem e horta escolar', 'Rádio comunitária e juventude', 'Energia solar em escolas públicas', 'Mobilidade a pé no entorno da escola'];

function uuid(n) { return `523e4567-e89b-42d3-a456-4266141745${String(n).padStart(2, '0')}`; }

function configureCoordinationDemo({ deadlinesService, coordinatorId, now }) {
    const campanha = { id: uuid(1), codigo: 'TCA-2026', nome: 'Campanha TCA 2026', estado: 'aberta', id_ciclo: uuid(2) };
    const dia = n => new Date(now() + n * 86400000).toISOString();
    const todos = NOMES.map((aluno, i) => {
        const etapa = ETAPA[i % ETAPA.length];
        const estado = { tema: 'inscrito', producao: 'em_producao', banca: 'enviado_banca', resultado: i % 2 ? 'ajustes_requeridos' : 'enviado_banca', acervo: 'aprovado', concluido: 'aprovado' }[etapa];
        return { id_projeto: uuid(10 + i), aluno, orientador: i % 3 === 0 ? 'Profa. Helena Brandão' : i % 3 === 1 ? 'Prof. Renato Vasques' : 'Profa. Marta Figueiredo', turma: i % 2 ? '3º B' : '3º A',
            tema: etapa === 'tema' && i % 2 ? null : TEMAS[i % TEMAS.length], estado_projeto: estado, etapa, versoes: etapa === 'tema' ? 0 : 1 + (i % 4),
            ultimo_envio: etapa === 'tema' ? null : etapa === 'producao' ? dia(i % 4 === 1 ? -20 : -(i % 5)) : dia(-(5 + i)) };
    });
    const projectListService = Object.freeze({
        async list(actor, f) {
            if (actor.userId !== coordinatorId) { const e = new Error('Sua conta não pode ver os projetos desta campanha.'); e.status = 403; e.code = 'PROJECTS_FORBIDDEN'; throw e; }
            const q = (f.q || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
            const base = todos.filter(p => (!q || `${p.aluno} ${p.orientador} ${p.tema || ''}`.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().includes(q))
                && (!f.turma || f.turma === uuid(3) && p.turma === '3º A' || f.turma === uuid(4) && p.turma === '3º B')
                && (!f.projeto || p.id_projeto === f.projeto)); // F4-R2 (I-1): filtro pelo id, como a 109
            const contagens = { todas: base.length, inscricao: 0 };
            for (const e of ETAPA) contagens[e] = base.filter(p => p.etapa === e).length;
            const filtrados = base.filter(p => !f.etapa || p.etapa === f.etapa);
            const itens = filtrados.slice((f.pagina - 1) * f.limite, f.pagina * f.limite);
            return { campanhas: [campanha], campanha, pagina: f.pagina, limite: f.limite, agora: new Date(now()).toISOString(), total: filtrados.length, contagens, itens };
        },
        // F2-R2 (I-4): no servidor real, o banco devolve as linhas e registra a exportação na Auditoria.
        async exportRows(actor, input) {
            if (actor.userId !== coordinatorId) { const e = new Error('Sua conta não pode ver os projetos desta campanha.'); e.status = 403; e.code = 'PROJECTS_FORBIDDEN'; throw e; }
            return { campanha, agora: new Date(now()).toISOString(), itens: todos.filter(p => input.campanha === campanha.id && input.ids.includes(p.id_projeto)) };
        },
    });
    // Prazos: a coordenação da demonstração gerencia uma campanha com três prazos e quatro alunos.
    const prazos = [
        { id: uuid(60), id_campanha: campanha.id, tipo: 'entrega_versao', titulo: 'Versão 1', abre_em: null, vence_em: dia(-12), revisao: 1, cancelado: false, prorrogacoes: 1 },
        { id: uuid(61), id_campanha: campanha.id, tipo: 'entrega_versao', titulo: 'Versão 2', abre_em: dia(-10), vence_em: dia(6), revisao: 1, cancelado: false, prorrogacoes: 0 },
        { id: uuid(62), id_campanha: campanha.id, tipo: 'versao_final', titulo: 'Versão para a banca', abre_em: null, vence_em: dia(20), revisao: 2, cancelado: false, prorrogacoes: 0 },
        { id: uuid(63), id_campanha: campanha.id, tipo: 'informativo', titulo: 'Plantão de dúvidas', abre_em: null, vence_em: dia(3), revisao: 1, cancelado: true, prorrogacoes: 0 },
    ];
    const situacoes = ['atrasado', 'pendente', 'cumprido', 'cumprido_com_atraso'];
    const panorama = prazo => ({ prazo, projetos: todos.slice(0, 6).map((p, i) => ({ id_projeto: p.id_projeto, aluno: p.aluno, titulo_projeto: p.tema, orientador: p.orientador, turma: p.turma,
        vence_efetivo: i === 1 ? dia(-8) : prazo.vence_em, situacao: situacoes[i % 4], prorrogado: i === 1,
        prorrogacao: i === 1 ? { id: uuid(70), nova_data: dia(-8), motivo: 'Consulta médica da família', concedida_por: 'Coordenação sintética', concedida_em: dia(-13) } : null })) });
    const wrapped = Object.freeze({ ...deadlinesService,
        async campaigns(actor) { return actor.userId === coordinatorId ? [campanha] : deadlinesService.campaigns(actor); },
        async list(actor) { return prazos; },
        async overview(actor, id) { return panorama(prazos.find(p => p.id === id) || prazos[0]); },
        async history() { return [{ ocorrido_em: dia(-13), acao: 'prorrogacao_concedida', aluno: todos[1].aluno, data_anterior: dia(-12), data_nova: dia(-8), motivo: 'Consulta médica da família', ator: 'Coordenação sintética' }]; },
    });
    return { projectListService, deadlinesService: wrapped };
}
module.exports = { configureCoordinationDemo };
