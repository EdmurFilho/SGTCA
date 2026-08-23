'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const frontendFiles = ['index.html', 'dashboard_aluno.html', 'dashboard_professor.html'];

for (const file of frontendFiles) {
    test(`${file} não acessa diretamente tabelas ou Storage`, () => {
        const content = readFileSync(join(__dirname, '..', file), 'utf8');
        assert.doesNotMatch(content, /\.(?:from|rpc)\s*\(/);
        assert.doesNotMatch(content, /\.storage\b/);
    });
}

test('o login não contém URL ou JWT do projeto Supabase hardcoded', () => {
    const content = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
    assert.doesNotMatch(content, /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/);
    assert.doesNotMatch(content, /https:\/\/[a-z0-9]+\.supabase\.co/i);
});

test('o login mantém o formulário na página e sinaliza credenciais inválidas', () => {
    const content = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
    assert.match(content, /evento\.preventDefault\(\)/);
    assert.match(content, /window\.sgtcaLoginReady/);
    assert.doesNotMatch(content, /onsubmit=/);
    assert.match(content, /E-mail ou senha incorretos/);
    assert.match(content, /field-group--error/);
    assert.match(content, /aria-invalid/);
});

test('frontends carregam o cliente Supabase pela própria origem', () => {
    for (const file of frontendFiles) {
        const content = readFileSync(join(__dirname, '..', file), 'utf8');
        assert.match(content, /\/vendor\/supabase\.js/);
        assert.doesNotMatch(content, /cdn\.jsdelivr\.net/);
    }
});
