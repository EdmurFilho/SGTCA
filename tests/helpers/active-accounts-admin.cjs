'use strict';

// Adaptador de banco/Auth exclusivamente sintético. NÃO implementa autorização:
// os testes devem passar pelo createSgtcaService real para decidir acesso.
const { randomUUID } = require('node:crypto');
const ids = {
    student: '123e4567-e89b-42d3-a456-426614174000',
    professor: '123e4567-e89b-42d3-b456-426614174001',
    project: '123e4567-e89b-42d3-a456-426614174002',
    version: '123e4567-e89b-42d3-a456-426614174003',
    notification: '123e4567-e89b-42d3-a456-426614174004',
    otherStudent: '123e4567-e89b-42d3-a456-426614174005',
    otherProfessor: '123e4567-e89b-42d3-a456-426614174006',
    otherProject: '123e4567-e89b-42d3-a456-426614174007',
    message: '123e4567-e89b-42d3-a456-426614174008',
};
function createMemoryAdmin() {
    const trace = [];
    const state = { rpcError: null, profileError: null };
    const tables = {
        usuarios: [
            { id: ids.student, nome: 'Aluno sintético', email: 'aluno@example.test', funcao: 'aluno', ativo: true },
            { id: ids.professor, nome: 'Orientadora sintética', email: 'orientadora@example.test', funcao: 'professor', ativo: true },
            { id: ids.otherStudent, nome: 'Outro aluno sintético', email: 'outro@example.test', funcao: 'aluno', ativo: true },
            { id: ids.otherProfessor, nome: 'Outro professor sintético', email: 'outroprof@example.test', funcao: 'professor', ativo: true },
        ],
        projetos_tca: [
            { id: ids.project, id_aluno: ids.student, id_professor: ids.professor, status: 'em_producao', tema_proposto: 'Pesquisa com dados sintéticos' },
            { id: ids.otherProject, id_aluno: ids.otherStudent, id_professor: ids.otherProfessor, status: 'em_producao', tema_proposto: 'Outro projeto sintético' },
        ],
        vagas_orientacao: [{ id: randomUUID(), id_professor: ids.professor, limite_vagas: 7, vagas_ocupadas: 1 }],
        versoes_projeto: [{ id: ids.version, id_projeto: ids.project, numero_versao: 1, nome_original: 'sintetico.pdf', tipo_original: 'application/pdf', tamanho_original: 14, chave_original: `${ids.project}/${ids.version}/original.pdf`, estado: 'pronto', inspecao_estado: 'aprovado' }],
        revisoes_versao: [],
        mensagens_projeto: [{ id: ids.message, id_projeto: ids.project, enviado_por: ids.professor, conteudo: 'Esta conversa utiliza apenas dados fictícios.', criado_em: '2026-09-10T13:00:00Z', autor: { nome: 'Orientadora sintética' } }],
        leituras_canal: [],
        notificacoes: [{ id: ids.notification, id_usuario: ids.student, titulo: 'Aviso sintético', corpo: 'Dados fictícios', lida_em: null }],
    };
    const client = {
        auth: { async getUser(token) {
            const id = { 'synthetic-student': ids.student, 'synthetic-professor': ids.professor,
                'synthetic-other-student': ids.otherStudent, 'synthetic-other-professor': ids.otherProfessor }[token];
            return id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { message: 'Invalid synthetic token' } };
        } },
        from(table) {
            trace.push({ kind: 'table', table });
            let fields, mutation, values, max, options, boundary;
            const filters = [];
            const ordering = [];
            const query = {
                select(value, config) { fields = value; options = config; return this; },
                eq(field, value) { filters.push([field, value]); return this; },
                in(field, values) { filters.push([field, new Set(values)]); return this; },
                is(field, value) { filters.push([field, value]); return this; },
                order(field, config) { ordering.push([field, config?.ascending !== false]); return this; },
                or(expression) {
                    const match = expression.match(/^criado_em\.lt\.([^,]+),and\(criado_em\.eq\.([^,]+),id\.lt\.([a-f0-9-]+)\)$/i);
                    if (!match || match[1] !== match[2]) throw new Error('Filtro de paginação não simulado.');
                    boundary = { time: match[1], id: match[3] }; return this;
                },
                limit(value) { max = value; return this; },
                update(value) { mutation = 'update'; values = value; return this; },
                upsert(value) { mutation = 'upsert'; values = value; return this; },
                maybeSingle() { return execute(true); },
                single() { return execute(true); },
                then(resolve, reject) { return execute(false).then(resolve, reject); },
            };
            async function execute(single) {
                if(table === 'usuarios' && state.profileError) return { data: null, error: state.profileError };
                if(table === 'notificacoes' && state.notificationError) return { data: null, error: state.notificationError };
                if(options?.head && state.countError) return { data: null, error: state.countError };
                const records = tables[table];
                if(!records) throw new Error(`Tabela não simulada: ${table}`);
                let rows = records.filter(row => filters.every(([key, value]) => value instanceof Set ? value.has(row[key]) : row[key] === value));
                const count = rows.length;
                const timestamp = value => BigInt(Date.parse(value)) * 1000n + BigInt((value.match(/\.(\d+)/)?.[1] || '').padEnd(6, '0').slice(3, 6));
                if (boundary) rows = rows.filter(row => timestamp(row.criado_em) < timestamp(boundary.time)
                    || (timestamp(row.criado_em) === timestamp(boundary.time) && row.id < boundary.id));
                if (ordering.length) rows.sort((a, b) => {
                    for (const [field, ascending] of ordering) {
                        const left = field === 'criado_em' && a[field] ? timestamp(a[field]) : a[field];
                        const right = field === 'criado_em' && b[field] ? timestamp(b[field]) : b[field];
                        if (left < right) return ascending ? -1 : 1;
                        if (left > right) return ascending ? 1 : -1;
                    }
                    return 0;
                });
                if(mutation) {
                    trace.push({ kind: 'write', table });
                    if(mutation === 'upsert') { records.push(structuredClone(values)); rows = [values]; }
                    else for(const row of rows) Object.assign(row, values);
                }
                if(max !== undefined) rows = rows.slice(0, max);
                rows = structuredClone(rows);
                if(['usuarios', 'notificacoes'].includes(table) && fields) rows = rows.map(row => Object.fromEntries(fields.split(',').filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]])));
                if(table === 'vagas_orientacao') for(const row of rows) row.usuarios = structuredClone(tables.usuarios.find(user => user.id === row.id_professor) || null);
                return { data: options?.head ? null : single ? rows[0] || null : rows, error: null, count: options?.count ? count : null };
            }
            return query;
        },
        async rpc(name, args) {
            trace.push({ kind: 'rpc', name, args });
            if(state.rpcError) return { data: null, error: state.rpcError };
            if(name === 'enviar_mensagem_projeto') {
                let row = tables.mensagens_projeto.find(message => message.enviado_por === args.p_id_ator && message.requisicao_cliente === args.p_requisicao_cliente);
                if(!row) {
                    row = { id: args.p_id, id_projeto: args.p_id_projeto, enviado_por: args.p_id_ator,
                        conteudo: args.p_conteudo, requisicao_cliente: args.p_requisicao_cliente,
                        criado_em: new Date().toISOString(), autor: { nome: 'Participante sintético' } };
                    tables.mensagens_projeto.push(row);
                }
                return { data: structuredClone(row), error: null };
            }
            if(name === 'registrar_versao_projeto') return { data: { id: args.p_id, numero_versao: 2 }, error: null };
            if(name === 'salvar_parecer_orientacao') return { data: { id: args.p_id_revisao, parecer: args.p_parecer, concluida: args.p_concluida, numero_revisao: 1, versao_controle: 1 }, error: null };
            if(name === 'inscrever_aluno_atomico') return { data: { id_projeto: ids.project }, error: null };
            if(name === 'alterar_tema_projeto') return { data: { id: ids.project, tema_proposto: args.p_tema, status: 'em_producao' }, error: null };
            if(name === 'enviar_projeto_banca') {
                if(args.p_id_projeto !== ids.project || args.p_id_professor !== ids.professor) return { data: null, error: { message: 'PROJETO_NAO_ENCONTRADO' } };
                return { data: { id: ids.project, status: 'enviado_banca' }, error: null };
            }
            if(name === 'marcar_leitura_canal') {
                if(args.p_id_projeto !== ids.project) return { data: null, error: { message: 'CANAL_NAO_AUTORIZADO' } };
                return { data: { id_projeto: ids.project, id_usuario: args.p_id_usuario, lido_ate: args.p_lido_ate }, error: null };
            }
            if(name === 'marcar_notificacao_lida') {
                const row = tables.notificacoes.find(item => item.id === args.p_id_notificacao && item.id_usuario === args.p_id_usuario);
                if (!row) return { data: null, error: { message: 'NOTIFICACAO_NAO_ENCONTRADA' } };
                row.lida_em ||= args.p_lida_em;
                return { data: structuredClone(row), error: null };
            }
            throw new Error(`RPC não simulada: ${name}`);
        },
        storage: { from() {
            trace.push({ kind: 'storage' });
            return {
                async upload() { trace.push({ kind: 'upload' }); return { error: null }; },
                async remove() { trace.push({ kind: 'remove' }); return { error: null }; },
                async download() { trace.push({ kind: 'download' }); return { data: new Blob(['%PDF-1.7\n%%EOF'], { type: 'application/pdf' }), error: null }; },
            };
        } },
    };
    return { client, trace, state, tables, profile: id => tables.usuarios.find(row => row.id === id) };
}
module.exports = { createMemoryAdmin, ids };
