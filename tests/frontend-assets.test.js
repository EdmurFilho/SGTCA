'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const assets = [
    'login-guard.js',
    'login.js',
    'home.js',
    'student-dashboard.js',
    'advisor-chat-card.js',
    'pdf-margem.js',
    'teacher-dashboard.js',
    'review-version.js',
    'messages.js',
    'notifications-page.js',
];

test('assets JavaScript extraídos têm sintaxe válida', () => {
    for (const asset of assets) {
        const path = join(__dirname, '..', 'public', asset);
        assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' }), asset);
    }
});

test('assets não recriam handlers HTML nem URLs javascript', () => {
    for (const asset of assets) {
        const source = readFileSync(join(__dirname, '..', 'public', asset), 'utf8');
        assert.doesNotMatch(source, /setAttribute\(\s*['"]on[a-z]+['"]|javascript:/i, asset);
    }
});
