'use strict';

// F1-R2 (achados 1 e 6 da revisão F1-R): os limites próprios das rotas que uma turma usa ao mesmo tempo contam por
// conta, depois de authenticate. Uma turma de 40 atrás de um endereço só não recebe 429; uma conta sozinha continua
// barrada no MESMO número por pessoa de antes; o envio de arquivo mantém um teto por endereço.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');

const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://example.test', supabaseAnonKey: 'anon' };
const silent = { log() {}, info() {}, warn() {}, error() {} };
const conta = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const projeto = '22222222-2222-4222-8222-222222222222';
const versao = '55555555-5555-4555-8555-555555555551';
const tentativa = '66666666-6666-4666-8666-666666666666';
let seq = 0;
const novoId = () => `77777777-7777-4777-8777-${String(++seq).padStart(12, '0')}`;

function service() {
    return {
        async authenticate(token) {
            const m = /^ok-(\d+)$/.exec(token);
            if (!m) throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.');
            return { userId: conta(Number(m[1])) };
        },
        async getMyProfile() { return { nome: 'Pessoa', funcao: 'coordenacao' }; },
        async markReviewSeen() { return { visto: true }; },
        async saveSavedComment() { return { id: novoId(), texto: 'Frase.' }; },
        async prepareStudentDocument() { return { id: novoId() }; },
        async confirmStudentDocumentPreparation() { return { confirmada: true }; },
        async sendMessageChannelMessage() { return { id: novoId() }; },
    };
}
const deadlinesService = { async mine() { return { papel: 'aluno', projetos: [] }; } };

async function withApp(run) {
    const app = createApp({ config, service: service(), deadlinesService, logger: silent });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try { await run(`http://127.0.0.1:${server.address().port}/api`); }
    finally { await new Promise(resolve => server.close(resolve)); }
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const pedidos = {
    resumo: (base, n) => fetch(`${base}/me/resumo`, { headers: { Authorization: `Bearer ok-${n}` } }),
    visto: (base, n) => fetch(`${base}/review-followup/projects/${projeto}/versions/${versao}/seen`, { method: 'POST', headers: { Authorization: `Bearer ok-${n}` } }),
    frase: (base, n) => fetch(`${base}/saved-comments`, { method: 'POST', headers: { Authorization: `Bearer ok-${n}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ texto: 'Frase.' }) }),
    envio: (base, n) => fetch(`${base}/aluno/projetos/${projeto}/preparacoes`, { method: 'POST',
        headers: { Authorization: `Bearer ok-${n}`, 'Content-Type': 'application/pdf', 'X-File-Name': 'versao.pdf', 'Idempotency-Key': novoId() }, body: PDF }),
    confirmacao: (base, n) => fetch(`${base}/aluno/projetos/${projeto}/preparacoes/${tentativa}/confirmacao`, { method: 'POST',
        headers: { Authorization: `Bearer ok-${n}`, 'Content-Type': 'application/json', 'Idempotency-Key': novoId() }, body: JSON.stringify({ versao_esperada: 1 }) }),
    mensagem: (base, n) => fetch(`${base}/message-channel/${projeto}/messages`, { method: 'POST',
        headers: { Authorization: `Bearer ok-${n}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ client_request_id: novoId(), conteudo: 'Olá.' }) }),
    prazos: (base, n) => fetch(`${base}/deadlines/mine`, { headers: { Authorization: `Bearer ok-${n}` } }),
};

async function contar(base, pedido, contas, porConta) {
    const codes = {};
    for (let vez = 0; vez < porConta; vez++) {
        for (const n of contas) {
            const r = await pedido(base, n); await r.arrayBuffer();
            codes[r.status] = (codes[r.status] || 0) + 1;
        }
    }
    return codes;
}
const turma = Array.from({ length: 40 }, (_, i) => i + 1);

// rota, quantas vezes cada um dos 40 pede (acima do antigo limite por endereço), limite por pessoa, status esperado
for (const [nome, porConta, limite, ok] of [
    ['resumo', 1, 30, 200], ['visto', 2, 60, 200], ['frase', 2, 60, 200],
    ['envio', 2, 60, 201], ['confirmacao', 2, 60, 200], ['mensagem', 1, 30, 201], ['prazos', 2, 60, 200],
]) {
    test(`${nome}: turma de 40 contas no mesmo endereço sem 429; uma conta sozinha barrada depois de ${limite}`, async () => {
        await withApp(async base => {
            assert.deepEqual(await contar(base, pedidos[nome], turma, porConta), { [ok]: 40 * porConta });
            const sozinha = await contar(base, pedidos[nome], [99], limite);
            assert.deepEqual(sozinha, { [ok]: limite }, 'a mesma conta ainda tem o número de antes');
            const r = await pedidos[nome](base, 99);
            assert.equal(r.status, 429);
            assert.equal((await r.json()).code, 'RATE_LIMITED');
            // A conta barrada não afeta a colega no mesmo endereço.
            assert.equal((await pedidos[nome](base, 98)).status, ok);
        });
    });
}

test('sem token: 401 antes do limite por conta (nada de chave "conta:undefined")', async () => {
    await withApp(async base => {
        for (const nome of ['resumo', 'visto', 'frase', 'envio', 'mensagem', 'prazos']) {
            assert.equal((await pedidos[nome](base, 'x')).status, 401, nome);
        }
    });
});

test('envio de versão: teto por endereço de 400 em 15 min, folgado para uma turma de 40 (10 envios cada)', async () => {
    await withApp(async base => {
        const contas = Array.from({ length: 100 }, (_, i) => i + 100);
        assert.deepEqual(await contar(base, pedidos.envio, contas, 4), { 201: 400 });
        const r = await pedidos.envio(base, 300);
        assert.equal(r.status, 429, 'a 401ª do mesmo endereço, mesmo de conta nova, é barrada');
        // O teto vale só para o envio do arquivo: a confirmação continua por conta.
        assert.equal((await pedidos.confirmacao(base, 300)).status, 200);
    });
});
