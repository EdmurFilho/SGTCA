'use strict';
const { randomUUID } = require('node:crypto');
const { HttpError } = require('../../src/errors');
// F3-A: serviço de contas fictício e em memória, só para a demonstração local (tela de Contas).
// Mesma forma de resposta do serviço real (src/services/accounts-service.js); nenhuma regra de segurança mora aqui.
const NOMES = ['Lívia Antunes', 'Heitor Sampaio', 'Renato Vasques', 'Bianca Rezende', 'Cecília Moraes', 'Tales Moreira', 'Helena Brandão', 'Íris Cavalcanti',
    'Marta Figueiredo', 'Davi Nogueira', 'Ana Júlia Prado', 'Bruno Lima', 'Carla Nogueira', 'Elisa Monteiro', 'Fábio Reis', 'Gabriela Dias', 'Jonas Peixoto',
    'Larissa Moura', 'Mateus Ferraz', 'Natália Brito', 'Otávio Campos', 'Paula Siqueira', 'Rafael Tavares', 'Sofia Medeiros', 'Úrsula Pinheiro', 'Vitor Barros',
    'Yara Fontes', 'Zeca Duarte', 'Alice Rangel', 'Breno Ulhoa', 'Cíntia Lobo', 'Diego Falcão', 'Eva Camargo', 'Flávio Nunes', 'Giovana Reis', 'Hugo Peçanha'];
const TIPOS = ['aluno', 'aluno', 'professor', 'aluno', 'avaliador', 'aluno', 'professor', 'aluno', 'admin'];
const uuid = n => `623e4567-e89b-42d3-a456-4266141746${String(n).padStart(2, '0')}`;
const TURMAS = new Map([
    ['723e4567-e89b-42d3-a456-426614174701', { codigo: 'SERIE-9', nome: '9º ano' }],
    ['723e4567-e89b-42d3-a456-426614174703', { codigo: 'SERIE-3EM', nome: '3º Ensino Médio' }],
].map(([id, turma]) => [id, { ...turma, id }]));
const classes = [...TURMAS.values()];
const rotulo = t => `${t.nome} (${t.codigo})`;
const sem = value => String(value).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function createAccountsDemo({ managerId, now = Date.now }) {
    const hora = h => new Date(now() - h * 3600000).toISOString();
    const contas = NOMES.map((nome, i) => {
        const tipo = TIPOS[i % TIPOS.length];
        const vinculo = tipo === 'aluno' ? { id: randomUUID(), idTurma: classes[i % 2].id } : null;
        return { id: uuid(i + 1), nome, email: `${sem(nome).replace(/[^a-z]+/g, '.')}@example.test`, tipo, ativo: i !== 9 && i !== 21, pendente: i === 5 || i === 7 || i === 20,
            vinculo, origem: i % 4 === 0 ? 'importacao' : 'cadastro',
            historico: [{ acao: 'conta.criada', quando: hora(24 * 40 + i), ator: 'Jonas Peixoto', tipo, origem: i % 4 === 0 ? 'importacao' : 'cadastro' }] };
    });
    contas[1].historico.unshift({ acao: 'conta.acesso_redefinido', quando: hora(24 * 3), ator: 'Jonas Peixoto' });
    contas[1].historico.splice(1, 0, { acao: 'conta.senha_alterada', quando: hora(24 * 39), ator: 'Heitor Sampaio', atorEhAConta: true, senhaObrigatoria: true });
    contas[9].historico.unshift({ acao: 'conta.desativada', quando: hora(24 * 41), ator: 'Jonas Peixoto', motivo: 'Aluno transferido para outra escola' });
    const eu = { id: managerId, nome: 'Secretaria da demonstração', email: 'coordenacao@example.test', tipo: 'admin', ativo: true, pendente: false, turma: null, origem: 'cadastro', historico: [] };
    contas.push(eu);
    const privilegiada = c => c.tipo === 'admin';
    const turmaDaConta = c => TURMAS.get(c.vinculo?.idTurma)?.nome ?? null;
    const turmasVigentes = () => classes.map(t => ({ id: t.id, rotulo: rotulo(t) }));
    const forma = c => ({ id: c.id, nome: c.nome, email: c.email, tipo: c.tipo, ativo: c.ativo, trocaSenhaPendente: c.pendente, privilegiada: privilegiada(c), gerenciavel: c.id !== managerId && !privilegiada(c) });
    const negar = actor => { if (actor.userId !== managerId) { const e = new Error('Sua conta não pode realizar esta operação.'); e.status = 403; e.code = 'ACCOUNTS_FORBIDDEN'; throw e; } };
    const achar = id => { const c = contas.find(x => x.id === id); if (!c) { const e = new Error('Conta não encontrada.'); e.status = 404; e.code = 'CONTA_NAO_ENCONTRADA'; throw e; } return c; };
    const gerenciavel = c => { if (privilegiada(c)) { const e = new Error('Esta conta é de gestão; só o gestor de permissões pode alterá-la.'); e.status = 403; e.code = 'CONTA_PRIVILEGIADA'; throw e; } return c; };
    const senha = () => `Demo-${Math.random().toString(36).slice(2, 6)}-${Math.random().toString(36).slice(2, 6)}-Xy7q`;
    const registrar = (c, evento) => c.historico.unshift({ quando: new Date(now()).toISOString(), ator: 'Secretaria da demonstração', ...evento });
    const situacao = (c, f) => f === 'ativa' ? c.ativo : f === 'pendente' ? c.ativo && c.pendente : c.ativo === false;
    return Object.freeze({
        async list(actor) { negar(actor); return { contas: [], proximoCursor: null, podeCriarEquipe: false }; }, // sonda do menu de navegação
        async state() { return { trocaSenhaPendente: false, mfaObrigatorio: false, mfaPendente: false }; },
        async listPage(actor, { search, tipo, situacao: sit, pagina, limite }) {
            negar(actor);
            const q = sem(search || '');
            const busca = contas.filter(c => !q || sem(`${c.nome} ${c.email}`).includes(q)).sort((a, b) => sem(a.nome).localeCompare(sem(b.nome)));
            const filtrado = busca.filter(c => (!tipo || c.tipo === tipo) && (!sit || situacao(c, sit)));
            const contTipo = k => busca.filter(c => (!sit || situacao(c, sit)) && (k === 'todas' || c.tipo === k)).length;
            const contSit = k => busca.filter(c => (!tipo || c.tipo === tipo) && (k === 'todas' || situacao(c, k))).length;
            return { pagina, limite, total: filtrado.length, podeCriarEquipe: false,
                resumo: { contas: contas.length, pendentes: contas.filter(c => c.ativo && c.pendente).length },
                contagens: { tipo: Object.fromEntries(['todas', 'aluno', 'professor', 'avaliador', 'admin'].map(k => [k, contTipo(k)])), situacao: Object.fromEntries(['todas', 'ativa', 'pendente', 'desativada'].map(k => [k, contSit(k)])) },
                contas: filtrado.slice((pagina - 1) * limite, pagina * limite).map(c => ({ ...forma(c), turma: turmaDaConta(c) })) };
        },
        async detail(actor, id) {
            negar(actor); const c = achar(id);
            return { ...forma(c), turma: turmaDaConta(c), origem: c.origem, historico: c.historico.map(h => ({ atorEhAConta: false, tipo: null, origem: null, motivo: null, funcao: null, campos: [], senhaObrigatoria: false, ...h })) };
        },
        async create(actor, { nome, email, tipo, idTurma }) {
            negar(actor);
            if (contas.some(c => c.email === email)) { const e = new Error('Este e-mail já está cadastrado.'); e.status = 409; throw e; }
            if (tipo === 'aluno' && !TURMAS.has(idTurma)) throw new HttpError(409, 'TURMAS_NAO_VIGENTE', 'A turma escolhida não está disponível.');
            const vinculo = idTurma ? { id: randomUUID(), idTurma } : null;
            const c = { id: uuid(contas.length + 1), nome, email, tipo, ativo: true, pendente: true, vinculo, origem: 'cadastro', historico: [] };
            registrar(c, { acao: 'conta.criada', tipo, origem: 'cadastro' }); contas.push(c);
            return { conta: { ...forma(c), turma: turmaDaConta(c) }, senhaTemporaria: senha() };
        },
        async listEnrollmentClasses(actor) { negar(actor); return { turmas: turmasVigentes() }; },
        async enrollmentModel(actor, id) {
            negar(actor);
            const c = gerenciavel(achar(id));
            if (c.tipo !== 'aluno' || !c.ativo) throw new HttpError(409, 'TURMAS_ALUNO_INVALIDO', 'Selecione uma conta ativa de aluno.');
            return { idVinculo: c.vinculo?.id ?? null, idTurma: c.vinculo?.idTurma ?? null, turmas: turmasVigentes() };
        },
        async updateEnrollment(actor, id, idTurma, idVinculo) {
            const current = await this.enrollmentModel(actor, id);
            if (!TURMAS.has(idTurma)) throw new HttpError(409, 'TURMAS_NAO_VIGENTE', 'A turma escolhida não está disponível.');
            if (current.idVinculo !== idVinculo) throw new HttpError(409, 'TURMAS_MATRICULA_ALTERADA', 'A matrícula mudou.');
            const c = achar(id);
            if (current.idTurma !== idTurma) c.vinculo = { id: randomUUID(), idTurma };
            return { id: c.vinculo.id };
        },
        async importRows(actor, linhas) { negar(actor); const resultados = []; for (const [i, l] of linhas.entries()) { const r = await this.create(actor, l); const c = contas.find(x => x.id === r.conta.id); c.origem = 'importacao'; c.historico[0].origem = 'importacao'; resultados.push({ linha: l.linha ?? i + 1, ok: true, ...r, ...(l.idTurma ? { turma: { ok: true } } : {}) }); } return { resultados, criadas: resultados.length, interrompida: false }; },
        // F3-B: conferência da importação (o que o banco responderia) e registro da parte importada (aqui, nada a registrar).
        async authorizeImport(actor) { negar(actor); }, // F3-R2 (B-1): só a permissão, antes de ler o arquivo
        async checkImport(actor, { emails, turmas }) { negar(actor); const emUso = new Set(contas.map(c => c.email.toLowerCase())); return { podeCriarEquipe: false, emailsEmUso: new Set(emails.filter(e => emUso.has(e))),
            turmas: new Map(turmas.map(chave => { const achadas = [...TURMAS.values()].filter(t => t.codigo === chave.toUpperCase() || sem(t.nome) === sem(chave)); return [chave, achadas.length === 1 ? { encontradas: 1, id: achadas[0].id, rotulo: `${achadas[0].nome} (${achadas[0].codigo})`, podeVincular: true } : { encontradas: achadas.length, id: null, rotulo: null, podeVincular: false }]; })) }; },
        async recordImport(actor) { negar(actor); return 'demo'; },
        async update(actor, id, { nome, email }) { negar(actor); const c = gerenciavel(achar(id)); registrar(c, { acao: 'conta.atualizada', campos: [c.nome !== nome && 'nome', c.email !== email && 'email'].filter(Boolean) }); c.nome = nome; c.email = email; return forma(c); },
        async setActive(actor, id, ativo, motivo) { negar(actor); const c = gerenciavel(achar(id)); c.ativo = ativo; registrar(c, { acao: ativo ? 'conta.reativada' : 'conta.desativada', motivo }); return { conta: forma(c), loginAtualizado: true }; },
        async resetAccess(actor, id) { negar(actor); const c = gerenciavel(achar(id)); if (!c.ativo) { const e = new Error('Reative a conta antes de redefinir o acesso.'); e.status = 409; throw e; } c.pendente = true; registrar(c, { acao: 'conta.acesso_redefinido' }); return { conta: forma(c), senhaTemporaria: senha() }; },
        async resetMfa(actor, id) { negar(actor); const c = gerenciavel(achar(id)); registrar(c, { acao: 'conta.mfa_redefinida' }); return { id, fatoresRemovidos: 0 }; },
    });
}

module.exports = { createAccountsDemo };
