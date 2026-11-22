'use strict';

// Referência no formato ABNT (NBR 6023) montada só com os metadados que o acervo já mostra ao leitor.
// Sem autoria pública (a coordenação pode não liberar), a entrada é pelo título, com a primeira palavra em maiúsculas.
// Não inventa dado: instituição, cidade e URL não fazem parte dos metadados, por isso o fecho é "Disponível no Acervo METIS.".
(function (root) {
    const SUFIXOS = new Set(['filho', 'filha', 'junior', 'júnior', 'neto', 'neta', 'sobrinho', 'sobrinha']);
    const MAX_AUTORES = 3;

    // "Marina Tavares" -> "TAVARES, Marina"; "Ana Souza Neto" -> "SOUZA NETO, Ana"; um nome só fica como está.
    function nomeEmEntrada(nome) {
        const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
        if (partes.length === 0) return '';
        if (partes.length === 1) return partes[0];
        let corte = partes.length - 1;
        if (SUFIXOS.has(partes[corte].toLowerCase()) && corte > 1) corte--;
        const sobrenome = partes.slice(corte).join(' ').toLocaleUpperCase('pt-BR');
        // Partículas (da, de, dos…) ficam no prenome: "Maria da Silva" -> "SILVA, Maria da".
        return `${sobrenome}, ${partes.slice(0, corte).join(' ')}`;
    }
    function autoresEmEntrada(autores) {
        const lista = (Array.isArray(autores) ? autores : typeof autores === 'string' ? [autores] : [])
            .map(a => String(a || '').trim()).filter(Boolean);
        if (!lista.length) return '';
        if (lista.length > MAX_AUTORES) return `${nomeEmEntrada(lista[0])} et al`;
        return lista.map(nomeEmEntrada).join('; ');
    }
    function primeiraPalavraMaiuscula(titulo) {
        const partes = titulo.split(/(\s+)/);
        const i = partes.findIndex(p => p.trim());
        if (i >= 0) partes[i] = partes[i].toLocaleUpperCase('pt-BR');
        return partes.join('');
    }
    // Devolve { partes: [{ texto, negrito }], texto } para desenhar sem HTML e copiar como texto simples.
    function montarReferencia(item) {
        const i = item && typeof item === 'object' ? item : {};
        const titulo = String(i.title || '').trim();
        if (!titulo) return null;
        const autores = autoresEmEntrada(i.authors);
        const ano = Number.isInteger(i.year) ? i.year : null;
        const partes = [];
        const juntar = (texto, negrito) => { if (texto) partes.push({ texto, negrito: negrito === true }); };
        if (autores) {
            juntar(`${autores}. `);
            // O subtítulo (depois de ":") não leva negrito, como manda a norma.
            const corte = titulo.indexOf(':');
            if (corte > 0) { juntar(titulo.slice(0, corte), true); juntar(`${titulo.slice(corte)}. `); }
            else juntar(`${titulo}. `, true);
        } else {
            const entrada = primeiraPalavraMaiuscula(titulo);
            const corte = entrada.indexOf(':');
            if (corte > 0) { juntar(entrada.slice(0, corte), true); juntar(`${entrada.slice(corte)}. `); }
            else juntar(`${entrada}. `, true);
        }
        const orientacao = String(i.advisor || '').trim();
        if (orientacao) juntar(`Orientação: ${orientacao}. `);
        if (ano) juntar(`${ano}. `);
        juntar(`Trabalho de Conclusão de Ano (Ensino Médio)${ano ? ` – TCA ${ano}` : ''}. `);
        juntar('Disponível no Acervo METIS.');
        return { partes, texto: partes.map(p => p.texto).join('') };
    }
    const api = Object.freeze({ montarReferencia, nomeEmEntrada });
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.MetisCitacao = api;
})(typeof window !== 'undefined' ? window : null);
