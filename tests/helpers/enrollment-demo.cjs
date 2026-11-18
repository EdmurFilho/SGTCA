'use strict';
// F1-C: opções da demonstração local da inscrição (/campaigns com campanha@example.test): os orientadores fictícios
// da tela Orientadores (F1-B) viram ofertas, com a linha de interesse e a versão da foto aprovada, como a 077 devolve.
const ETAPA = '123e4567-e89b-42d3-a456-426614174012';
const OFERTAS = [
    // [id da oferta, id do professor (advisor-photos-demo), nome, área, capacidade, ocupadas]
    ['30000000-0000-4000-8000-0000000000b1', '20000000-0000-4000-8000-0000000000a1', 'Helena Brandão', 'Natureza', 10, 3],
    ['30000000-0000-4000-8000-0000000000b2', '20000000-0000-4000-8000-0000000000a2', 'Otávio Siqueira', 'Matemática', 10, 6],
    ['30000000-0000-4000-8000-0000000000b3', '20000000-0000-4000-8000-0000000000a3', 'Renato Vasques', 'Humanas', 12, 7],
    ['30000000-0000-4000-8000-0000000000b4', '20000000-0000-4000-8000-0000000000a4', 'Darlene Couto', 'Linguagens', 10, 8],
    ['30000000-0000-4000-8000-0000000000b5', '20000000-0000-4000-8000-0000000000a5', 'Rachel Duarte', 'Humanas', 8, 7],
    ['30000000-0000-4000-8000-0000000000b6', '20000000-0000-4000-8000-0000000000a6', 'Inês Albuquerque', 'Linguagens', 8, 8],
];

function enrollmentDemoOptions(advisorPhotosDemo) {
    return {
        extraOffers: OFERTAS.map(([id, idProfessor, nome, area, capacidade, ocupadas]) => ({ id, id_etapa: ETAPA, id_professor: idProfessor, nome_professor: nome, area_interesse: area, capacidade, ocupadas })),
        presentation(idProfessor) {
            const memory = advisorPhotosDemo()?.memory;
            if (!memory) return null;
            const aprovada = memory.photos.find(p => p.id_professor === idProfessor && p.estado === 'aprovada');
            return { linha_interesse: memory.profiles.get(idProfessor) ?? null, foto_versao: aprovada ? aprovada.sha256.slice(0, 16) : null };
        },
    };
}

module.exports = { enrollmentDemoOptions, ENROLLMENT_DEMO_OFFERS: OFERTAS };
