'use strict';
// F1-B: orientadores fictícios para a demonstração local (/orientadores com coordenacao@example.test).
// Fotos: os retratos fictícios de tests/fixtures/advisor-photo. A "verificação de segurança" é simulada (4 s).
const fs = require('node:fs');
const path = require('node:path');
const { createAdvisorPhotosMemory } = require('./advisor-photos-memory.cjs');
const { createAdvisorPhotosService } = require('../../src/services/advisor-photos-service');

const EXTRA = [
    ['20000000-0000-4000-8000-0000000000a1', 'Helena Brandão', 'Natureza', 10, 3, 'Ecologia urbana e hortas'],
    ['20000000-0000-4000-8000-0000000000a2', 'Otávio Siqueira', 'Matemática', 10, 6, 'Probabilidade nos jogos do dia a dia'],
    ['20000000-0000-4000-8000-0000000000a3', 'Renato Vasques', 'Humanas', 12, 7, 'Memória e patrimônio do bairro'],
    ['20000000-0000-4000-8000-0000000000a4', 'Darlene Couto', 'Linguagens', 10, 8, 'A linguagem das redes e do humor'],
    ['20000000-0000-4000-8000-0000000000a5', 'Rachel Duarte', 'Humanas', 8, 7, 'Cidade, água e uso do solo'],
    ['20000000-0000-4000-8000-0000000000a6', 'Inês Albuquerque', 'Linguagens', 8, 8, 'Música e cultura em língua inglesa'],
];

function createAdvisorPhotosDemo({ usuarios, coordinatorId }) {
    const users = [...usuarios.map(u => ({ id: u.id, nome: u.nome, funcao: u.funcao, ativo: u.ativo === true, gestor: u.id === coordinatorId })),
        ...EXTRA.map(([id, nome]) => ({ id, nome, funcao: 'professor', ativo: true }))];
    const offers = EXTRA.map(([id, , area, capacidade, ocupadas]) => ({ id_professor: id, area, capacidade, ocupadas }));
    const memory = createAdvisorPhotosMemory({ users, offers, autoApproveMs: 4000,
        campaign: { id: '20000000-0000-4000-8000-0000000000c1', nome: 'TCA 2027', codigo: 'TCA-2027', estado: 'aberta' } });
    const fixture = name => fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'advisor-photo', name));
    const coord = users.find(u => u.gestor);
    // Linhas e duas fotos iniciais, gravadas pelo mesmo caminho da API (já aprovadas).
    memory.gateway.withActor({ userId: coord.id }, async tx => {
        for (const [id, , , , , linha] of EXTRA) await tx.query('SELECT sgtca.definir_linha_interesse_orientador($1::uuid,$2::text) AS r', [id, linha]);
        await tx.query('SELECT sgtca.enviar_foto_orientador($1::uuid,$2::bytea,$3::text) AS r', [EXTRA[0][0], fixture('retrato-512.jpg'), 'image/jpeg']);
        await tx.query('SELECT sgtca.enviar_foto_orientador($1::uuid,$2::bytea,$3::text) AS r', [EXTRA[3][0], fixture('retrato-512.webp'), 'image/webp']);
        memory.approveAll();
    });
    return { memory, service: createAdvisorPhotosService({ gateway: memory.gateway }) };
}

module.exports = { createAdvisorPhotosDemo };
