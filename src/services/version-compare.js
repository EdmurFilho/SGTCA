'use strict';
// F4-B: forma da resposta da comparação entre duas versões (sgtca.comparar_textos_versoes, migração 102).
// O banco autoriza (mesma regra da prévia, versão por versão) e devolve as duas linhas; aqui só se confere a forma e se
// aplica o limite de caracteres configurado (VERSION_COMPARE_MAX_CHARS). O diff roda no navegador, com limite próprio.
const { HttpError } = require('../errors');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SITUACOES = new Set(['pronto', 'pendente', 'sem_texto', 'grande_demais', 'falhou', 'nao_pdf']);

const unavailable = () => new HttpError(503, 'VERSION_COMPARE_UNAVAILABLE', 'Não foi possível comparar as versões agora. Tente de novo em alguns minutos.');

// Marcadores do banco -> resposta HTTP. A versão de outro projeto cai em DOCUMENTO_NAO_DISPONIVEL ou ENTREGA_NAO_AUTORIZADA.
const COMPARE_ERRORS = Object.freeze({
    ENTREGA_NAO_AUTORIZADA: () => new HttpError(403, 'VERSION_COMPARE_FORBIDDEN', 'Você não pode ver uma das versões escolhidas.'),
    PERFIL_NAO_AUTORIZADO: () => new HttpError(403, 'VERSION_COMPARE_FORBIDDEN', 'Você não pode ver uma das versões escolhidas.'),
    DOCUMENTO_NAO_DISPONIVEL: () => new HttpError(409, 'VERSION_NOT_AVAILABLE', 'Uma das versões ainda não está liberada para leitura. Escolha outra versão.'),
    COMPARACAO_ENTRADA_INVALIDA: () => new HttpError(400, 'INVALID_VERSION_PAIR', 'Escolha duas versões diferentes para comparar.'),
    ENTREGA_ENTRADA_INVALIDA: () => new HttpError(400, 'INVALID_VERSION_PAIR', 'Escolha duas versões diferentes para comparar.'),
});

function normalizeComparison(rows, { a, b, maxChars }) {
    if (!Array.isArray(rows) || rows.length !== 2) throw unavailable();
    const ids = new Set([a.toLowerCase(), b.toLowerCase()]);
    const versoes = rows.map(row => {
        const id = typeof row?.id_versao === 'string' ? row.id_versao.toLowerCase() : '';
        const numero = Number(row?.numero_versao);
        if (!UUID.test(id) || !ids.has(id) || !Number.isSafeInteger(numero) || numero < 1 || !SITUACOES.has(row.situacao)) throw unavailable();
        let situacao = row.situacao;
        let texto = situacao === 'pronto' ? row.texto : null;
        if (situacao === 'pronto' && (typeof texto !== 'string' || !texto.length)) throw unavailable();
        if (texto !== null && texto.length > maxChars) { situacao = 'grande_demais'; texto = null; }
        const enviada = row.enviada_em instanceof Date ? row.enviada_em.toISOString() : (typeof row.enviada_em === 'string' ? row.enviada_em : null);
        const paginas = Number.isSafeInteger(Number(row.paginas)) && Number(row.paginas) > 0 ? Number(row.paginas) : null;
        return { id, numero, enviada_em: enviada, situacao, paginas, caracteres: texto === null ? null : texto.length, texto };
    }).sort((x, y) => x.numero - y.numero);
    if (versoes[0].id === versoes[1].id) throw unavailable();
    // Sempre da mais antiga (antes) para a mais nova (depois), qualquer que seja a ordem pedida.
    return { antes: versoes[0], depois: versoes[1], limite_caracteres: maxChars };
}

module.exports = { normalizeComparison, COMPARE_ERRORS };
