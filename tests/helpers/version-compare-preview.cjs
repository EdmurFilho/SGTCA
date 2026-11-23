'use strict';
// F4-B: comparação de versões na demonstração local (reviewDemo), com textos FICTÍCIOS. Acrescenta a versão 2 do
// projeto de exemplo e simula sgtca.comparar_textos_versoes com a mesma autorização da prévia do exemplo.
const { HttpError } = require('../../src/errors');
const { normalizeComparison } = require('../../src/services/version-compare');

const VERSION2 = '123e4567-e89b-42d3-a456-426614174013';
const TEXT1 = [
    'A memória da ferrovia na formação do bairro',
    'Quem desce hoje a Rua dos Ferroviários dificilmente percebe que o traçado curvo da calçada acompanha o antigo ramal de cargas. A linha foi desativada nos anos 1970, mas o desenho que ela imprimiu ao bairro continua visível nas esquinas em ângulo e nos nomes das ruas.',
    'Este trabalho pretende mostrar a importância da ferrovia para o bairro. Para isso, conversamos com moradores e consultamos fotografias antigas.',
    'O capítulo 2 reconstrói a chegada da ferrovia. O capítulo 3 analisa as entrevistas. O capítulo 4 traz as conclusões.',
].join('\n');
const TEXT2 = [
    'A memória da ferrovia na formação do bairro',
    'Quem desce hoje a Rua dos Ferroviários dificilmente percebe que o traçado curvo da calçada acompanha o antigo ramal de cargas. A linha foi desativada em 1978, mas o desenho que ela imprimiu ao bairro continua visível nas esquinas em ângulo, nos galpões convertidos em oficinas e nos nomes das ruas. O bairro nasceu com a estação, inaugurada em 1911.',
    'Este trabalho investiga como a memória da ferrovia participa da identidade do bairro. Para testá-la, entrevistamos moradores antigos e comparamos seus relatos com as fotografias guardadas pela associação de moradores.',
    'O capítulo 2 reconstrói a chegada da ferrovia e o loteamento das chácaras vizinhas. O capítulo 3 analisa as entrevistas, organizadas em três temas. Por fim, o capítulo 4 discute o que permanece dessa memória no bairro atual.',
].join('\n');

function configureCompareDemo({ memory, service, version, authorize, now }) {
    if (!memory.tables.versoes_projeto.some(row => row.id === VERSION2)) {
        memory.tables.versoes_projeto.push({ ...version, id: VERSION2, numero_versao: 2, nome_original: 'Exemplo sintético de revisão (versão 2).pdf',
            criado_em: new Date(now() + 60000).toISOString() });
    }
    const texts = new Map([[version.id, TEXT1], [VERSION2, TEXT2]]);
    function compare({ actorId, projectId, a, b, teacher, maxChars }) {
        if (a === b) throw new HttpError(400, 'INVALID_VERSION_PAIR', 'Escolha duas versões diferentes para comparar.');
        for (const id of [a, b]) {
            try { authorize(actorId, projectId, id, teacher); }
            catch { throw new HttpError(403, 'VERSION_COMPARE_FORBIDDEN', 'Você não pode ver uma das versões escolhidas.'); }
        }
        const rows = [a, b].map(id => {
            const row = memory.tables.versoes_projeto.find(item => item.id === id);
            const text = texts.get(id);
            return { id_versao: id, numero_versao: row.numero_versao, enviada_em: row.criado_em, situacao: text ? 'pronto' : 'pendente',
                caracteres: text ? text.length : null, paginas: text ? 1 : null, texto: text || null };
        });
        return normalizeComparison(rows, { a, b, maxChars });
    }
    service.compareStudentVersions = async ({ projectId, studentId, a, b, maxChars }) =>
        compare({ actorId: studentId, projectId: projectId || version.id_projeto, a, b, teacher: false, maxChars });
    service.compareProfessorVersions = async ({ professorId, projectId, a, b, maxChars }) =>
        compare({ actorId: professorId, projectId, a, b, teacher: true, maxChars });
}

module.exports = { configureCompareDemo, VERSION2, TEXT1, TEXT2 };
