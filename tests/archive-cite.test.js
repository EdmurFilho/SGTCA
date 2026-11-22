'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { montarReferencia, nomeEmEntrada } = require('../public/archive-cite.js');

test('nome em entrada ABNT: sobrenome em maiúsculas, partículas no prenome, sufixos com o sobrenome', () => {
  assert.equal(nomeEmEntrada('Marina Tavares'), 'TAVARES, Marina');
  assert.equal(nomeEmEntrada('Maria da Silva'), 'SILVA, Maria da');
  assert.equal(nomeEmEntrada('Ana Souza Neto'), 'SOUZA NETO, Ana');
  assert.equal(nomeEmEntrada('Cher'), 'Cher');
  assert.equal(nomeEmEntrada('  '), '');
});

test('referência: autoria, título em negrito, orientação, ano e fecho; o subtítulo não leva negrito', () => {
  const r = montarReferencia({ title: 'Hortas verticais: um guia', authors: ['Marina Tavares'], advisor: 'Helena Brandão', year: 2025 });
  assert.equal(r.texto, 'TAVARES, Marina. Hortas verticais: um guia. Orientação: Helena Brandão. 2025. Trabalho de Conclusão de Ano (Ensino Médio) – TCA 2025. Disponível no Acervo METIS.');
  assert.deepEqual(r.partes.filter(p => p.negrito).map(p => p.texto), ['Hortas verticais']);
});

test('referência: vários autores com ponto e vírgula; mais de três, o primeiro e "et al"', () => {
  assert.match(montarReferencia({ title: 'T', authors: ['Ana Lima', 'Bia Souza'], year: 2024 }).texto, /^LIMA, Ana; SOUZA, Bia\. /);
  assert.match(montarReferencia({ title: 'T', authors: ['A B', 'C D', 'E F', 'G H'], year: 2024 }).texto, /^B, A et al\. /);
});

test('referência: sem autoria pública a entrada é pelo título, com a primeira palavra em maiúsculas; sem orientação e sem ano, omite', () => {
  const r = montarReferencia({ title: 'a matemática das rifas', authors: [], year: 2023 });
  assert.equal(r.texto, 'A matemática das rifas. 2023. Trabalho de Conclusão de Ano (Ensino Médio) – TCA 2023. Disponível no Acervo METIS.');
  assert.equal(montarReferencia({ title: 'Tema', authors: null }).texto, 'TEMA. Trabalho de Conclusão de Ano (Ensino Médio). Disponível no Acervo METIS.');
  assert.equal(montarReferencia({ authors: ['X Y'] }), null);
  assert.equal(montarReferencia(null), null);
});
