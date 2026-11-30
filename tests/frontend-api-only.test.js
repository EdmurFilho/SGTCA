'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const frontendFiles = ['index.html', 'inicio.html', 'dashboard_aluno.html', 'dashboard_professor.html', 'revisao_versao.html', 'mensagens.html', 'notificacoes.html', 'turmas.html'];
const pageAssets = {
    'index.html': ['login-guard.js', 'login.js'],
    'inicio.html': ['home.js'],
    'dashboard_aluno.html': ['pdf-preview.js', 'document-preparations.js', 'advisor-chat-card.js', 'student-dashboard.js'],
    'dashboard_professor.html': ['teacher-dashboard.js'],
    'revisao_versao.html': ['review-version.js'],
    'mensagens.html': ['messages.js'],
    'notificacoes.html': ['notifications-page.js', 'notifications.js'],
    'turmas.html': ['turmas.js'],
};

function pageSource(file) {
    const html = readFileSync(join(__dirname, '..', file), 'utf8');
    const scripts = pageAssets[file].map((asset) => readFileSync(join(__dirname, '..', 'public', asset), 'utf8'));
    return [html, ...scripts].join('\n');
}

function advisorSource() {
    return [readFileSync(join(__dirname, '..', 'revisao_orientador.html'), 'utf8'), readFileSync(join(__dirname, '..', 'public', 'advisor-review.js'), 'utf8')].join('\n');
}

for (const file of frontendFiles) {
    test(`${file} não acessa diretamente tabelas ou Storage`, () => {
        const content = pageSource(file);
        assert.doesNotMatch(content, /\.(?:from|rpc)\s*\(/);
        assert.doesNotMatch(content, /\.storage\b/);
    });
}

test('o login não contém URL ou JWT do projeto Supabase hardcoded', () => {
    const content = pageSource('index.html');
    assert.doesNotMatch(content, /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/);
    assert.doesNotMatch(content, /https:\/\/[a-z0-9]+\.supabase\.co/i);
});

test('o login mantém o formulário na página e sinaliza credenciais inválidas', () => {
    const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
    const content = pageSource('index.html');
    assert.match(content, /evento\.preventDefault\(\)/);
    assert.match(content, /window\.sgtcaLoginReady/);
    assert.doesNotMatch(content, /onsubmit=/);
    assert.match(content, /E-mail ou senha incorretos/);
    assert.match(content, /field-group--error/);
    assert.match(content, /aria-invalid/);
    assert.match(html, /<form[^>]*method="post"[^>]*action="\/api\/login-unavailable"/);
    assert.match(html, /<button[^>]*id="submit-btn"[\s\S]*?type="submit"[\s\S]*?disabled/);
    assert.match(html, /<noscript>[\s\S]*JavaScript está desativado/);
});

test('frontends carregam o cliente Supabase pela própria origem', () => {
    for (const file of frontendFiles) {
        const content = readFileSync(join(__dirname, '..', file), 'utf8');
        assert.match(content, /\/vendor\/supabase\.js/);
        assert.doesNotMatch(content, /cdn\.jsdelivr\.net/);
    }
});

test('frontends executam somente scripts externos permitidos pela CSP', () => {
    for (const file of frontendFiles) {
        const content = readFileSync(join(__dirname, '..', file), 'utf8');
        assert.doesNotMatch(content, /<script(?![^>]*\bsrc=)[^>]*>/i, file);
        assert.doesNotMatch(content, /\son[a-z]+\s*=|javascript:/i, file);
        for (const asset of pageAssets[file].filter((name) => name !== 'notifications.js')) {
            assert.match(content, new RegExp(`/assets/${asset.replace('.', '\\.')}`), `${file}: ${asset}`);
        }
    }
});

test('dashboard do aluno oferece alteração de tema pela API', () => {
    const content = pageSource('dashboard_aluno.html');
    assert.match(content, /id="form-editar-tema"/);
    assert.match(content, /\/api\/aluno\/projeto\/tema/);
    assert.match(content, /method:\s*'PATCH'/);
    assert.match(content, /Envios em preparação/);
    assert.match(content, /Versões oficiais/);
    assert.doesNotMatch(content, /Abrir meu Google Docs/);
});

test('painéis usam o repositório versionado pela API sem depender do Google Docs', () => {
    const student = pageSource('dashboard_aluno.html');
    const professor = pageSource('dashboard_professor.html');
    assert.match(student, /\/api\/aluno\/projeto\/versoes/);
    assert.match(student, /X-File-Name/);
    assert.match(student, /\/api\/aluno\/projetos\/\$\{encodeURIComponent\(id\)\}\/preparacoes/);
    assert.match(professor, /\/api\/professor\/projetos\/\$\{projectId\}\/versoes/);
    assert.doesNotMatch(professor, /Google Docs|docs\.google\.com|google_docs_link/);
});

test('versões corrigidas abrem visualizador próprio e recebem marcação verde', () => {
    const student = pageSource('dashboard_aluno.html');
    const viewer = pageSource('revisao_versao.html');
    const professor = advisorSource(); // o parecer é escrito em /advisor-review (o editor embutido do painel do professor foi removido)
    assert.match(student, /version-item--corrected/);
    assert.match(student, /\/review\?version=/);
    assert.match(viewer, /Correções do orientador/);
    assert.match(viewer, /\/revisao/);
    assert.match(professor, /Salvar rascunho privado/);
    assert.match(professor, /method:\s*'PUT'/);
});

test('parecer publicado usa histórico, justificativa e renderização textual', () => {
    const viewer = pageSource('revisao_versao.html');
    const professor = advisorSource();
    assert.match(viewer, /version\?\.revisoes/);
    assert.match(viewer, /text\.textContent = item\.parecer/);
    assert.match(viewer, /reason\.textContent = `Motivo da correção:/);
    assert.match(professor, /versao_esperada:/);
    assert.match(professor, /requisicao_cliente:/);
    assert.match(professor, /justificativa_correcao:/);
    assert.match(professor, /crypto\.randomUUID\(\)/);
    assert.doesNotMatch(viewer, /innerHTML\s*=.*(?:parecer|justificativa)/);
});

test('envio à banca carrega e fixa explicitamente a versão aprovada mais recente', () => {
    const professor = pageSource('dashboard_professor.html');
    assert.match(professor, /modal-versao-select/);
    assert.match(professor, /\/api\/professor\/projetos\/\$\{encodeURIComponent\(projeto\.id\)\}\/versoes/);
    assert.match(professor, /selectLatestApprovedVersion\(versions\)/);
    assert.match(professor, /id_projeto:\s*projeto\.id,[\s\S]*id_versao:\s*selectedVersionId/);
    assert.match(professor, /BOARD_NOT_READY/);
    assert.match(professor, /BOARD_VERSION_INVALID/);
    assert.match(professor, /não libera leitura do documento nem avaliação/);
    assert.doesNotMatch(professor, /id_projeto:\s*projeto\.id\s*\}/);
    assert.doesNotMatch(professor, /innerHTML\s*=.*(?:nome_original|nomeAluno)/);
});

test('regra real de seleção recusa versão antiga aprovada quando a mais nova está pendente', () => {
    const source = readFileSync(join(__dirname, '..', 'public', 'teacher-dashboard.js'), 'utf8');
    const start = source.indexOf('const BOARD_UUID =');
    const end = source.indexOf('const API_BASE =', start);
    assert.ok(start >= 0 && end > start, 'helpers de seleção devem permanecer antes da inicialização DOM');
    const context = {};
    vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.rules = { latestValidVersion, selectLatestApprovedVersion, isBoardVersionId, isModalGenerationCurrent };`, context);

    const older = { id: '123e4567-e89b-42d3-a456-426614174001', numero_versao: 1, estado: 'pronto', inspecao_estado: 'aprovado' };
    const newest = { id: '123e4567-e89b-42d3-a456-426614174002', numero_versao: 2, estado: 'quarentena', inspecao_estado: 'pendente' };
    assert.equal(context.rules.latestValidVersion([older, newest]).id, newest.id);
    assert.equal(context.rules.selectLatestApprovedVersion([older, newest]), null);
    assert.equal(context.rules.selectLatestApprovedVersion([{ ...newest, estado: 'pronto', inspecao_estado: 'aprovado' }]).id, newest.id);
    assert.equal(context.rules.isBoardVersionId('../fora-do-projeto'), false);
    assert.equal(context.rules.isModalGenerationCurrent(4, 4, true), true);
    assert.equal(context.rules.isModalGenerationCurrent(4, 5, true), false, 'resposta da geração anterior deve ser ignorada');
    assert.equal(context.rules.isModalGenerationCurrent(4, 4, false), false, 'resposta após fechar o modal deve ser ignorada');
    assert.match(source, /modalBancaGeneration \+= 1/);
    assert.match(source, /if \(!requestIsCurrent\(\)\) return;/);
    assert.match(source, /btnModalConfirm\.disabled = true;[\s\S]*?btnModalConfirm\.classList\.remove\('loading'\)/);
});

test('página inicial e Meu Projeto TCA são páginas separadas', () => {
    const login = pageSource('index.html');
    const home = pageSource('inicio.html');
    const project = pageSource('dashboard_aluno.html');
    assert.match(login, /aluno:\s+'\/home'/);
    assert.match(home, /\/api\/navigation/);
    assert.match(home, /Página inicial/);
    assert.doesNotMatch(home, /form-upload-documento/);
    assert.match(project, /form-upload-documento/);
    assert.doesNotMatch(project, /workspace-shortcuts/);
    assert.match(project, /<metis-shell/); // o caminho para o Início é o menu da moldura
    assert.doesNotMatch(project, /href="\/inicio\.html"/);
});

test('canal de mensagens usa apenas a API e evita polling em aba oculta', () => {
    const messages = pageSource('mensagens.html');
    const home = pageSource('inicio.html');
    assert.match(messages, /pendingMessage=\{id:crypto\.randomUUID\(\),content\}/);
    assert.match(messages, /client_request_id:pendingMessage\.id/);
    assert.match(messages, /document\.visibilityState==='visible'/);
    assert.match(messages, /\/api\/message-channel\/model/);
    assert.match(messages, /\/api\/message-channel\/\$\{channelId\}\/messages/);
    assert.match(home, /\/assets\/notifications.js/);
    const notifications = readFileSync(join(__dirname, '..', 'public', 'notifications.js'), 'utf8');
    assert.match(notifications, /\/api\/notifications/);
});
