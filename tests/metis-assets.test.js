'use strict';

// Arquivos do sistema de design METIS servidos em /assets: tipos, cache, 404 e conteúdo seguro.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createApp } = require('../src/app');

const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');

const config = {
    nodeEnv: 'test',
    serveStatic: true,
    trustProxy: 1,
    corsOrigins: ['https://sgtca.escola.test'],
    supabaseUrl: 'https://supabase.escola.test',
    supabaseInternalUrl: 'http://127.0.0.1:8000',
    supabaseAnonKey: 'anon-sintetica',
    supabaseServiceRoleKey: 'segredo-sintetico',
    maxUploadBytes: 15 * 1024 * 1024,
};
const service = { async authenticate() { throw new Error('não usado'); }, async checkReadiness() {} };

async function withServer(callback) {
    const app = createApp({ config, service, logger: { log() {}, error() {} } });
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
        return await callback(server.address().port);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

// http.request cru: não normaliza "..", para que a travessia chegue ao servidor como foi escrita.
function get(port, urlPath) {
    return new Promise((resolve, reject) => {
        const request = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET' }, (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
        });
        request.on('error', reject);
        request.end();
    });
}

const METIS_ASSETS = [
    ['metis.css', /^text\/css/, 'no-cache'],
    ['metis-icons.svg', /^image\/svg\+xml/, 'no-cache'],
    ['fonts/inter-latin-wght-normal.woff2', /^font\/woff2$/, 'public, max-age=604800'],
    ['fonts/inter-latin-ext-wght-normal.woff2', /^font\/woff2$/, 'public, max-age=604800'],
    ['fonts/poppins-latin-600-normal.woff2', /^font\/woff2$/, 'public, max-age=604800'],
    ['fonts/poppins-latin-700-normal.woff2', /^font\/woff2$/, 'public, max-age=604800'],
    ...['favicon.svg', 'icone-app.svg', 'colegio-shunji-nishimura.svg', 'colegio-shunji-nishimura-escuro.svg', 'metis-horizontal-claro.svg', 'metis-horizontal-escuro.svg', 'metis-horizontal-branco.svg',
        'metis-simbolo-claro.svg', 'metis-simbolo-escuro.svg', 'metis-simbolo-branco.svg']
        .map((file) => [`brand/${file}`, /^image\/svg\+xml/, 'public, max-age=604800']),
];

test('cada arquivo METIS existente responde 200 com o tipo e o cache certos', async () => {
    await withServer(async (port) => {
        for (const [file, type, cache] of METIS_ASSETS) {
            assert.ok(fs.existsSync(path.join(publicDir, file)), `${file} precisa existir em public/`);
            const response = await get(port, `/assets/${file}`);
            assert.equal(response.status, 200, file);
            assert.match(response.headers['content-type'], type, file);
            assert.equal(response.headers['cache-control'], cache, file);
            assert.equal(response.headers['x-content-type-options'], 'nosniff', file);
            assert.deepEqual(response.body, fs.readFileSync(path.join(publicDir, file)), file);
        }
    });
});

test('arquivo da lista que ainda não existe responde 404 comum, sem caminho de arquivo', async (t) => {
    // Usa os itens da lista que chegam por outras tarefas (F0-B, F0-D) enquanto ainda não existem no disco.
    const pending = ['metis-shell.js', 'metis-theme.js', 'error-page.js'].filter((file) => !fs.existsSync(path.join(publicDir, file)));
    if (pending.length === 0) return t.skip('todos os arquivos da lista já existem neste ramo');
    await withServer(async (port) => {
        for (const file of pending) {
            const response = await get(port, `/assets/${file}`);
            assert.equal(response.status, 404, file);
            const payload = JSON.parse(response.body.toString('utf8'));
            assert.equal(payload.code, 'ROUTE_NOT_FOUND', file);
            assert.doesNotMatch(response.body.toString('utf8'), /ENOENT|public[\\/]|\/home\/|[A-Z]:\\/, file);
        }
    });
});

test('endereço fora da lista em fonts/ e brand/ e tentativas de travessia não entregam nada', async () => {
    await withServer(async (port) => {
        const blocked = [
            '/assets/fonts/',
            '/assets/fonts/inter.woff2',
            '/assets/fonts/inter-latin-wght-normal.woff',
            '/assets/brand/',
            '/assets/brand/logo.svg',
            '/assets/brand/metis-horizontal-claro.png',
            '/assets/fonts/..%2F..%2Fpackage.json',
            '/assets/fonts/..%2f..%2fpackage.json',
            '/assets/fonts/%2e%2e%2f%2e%2e%2fpackage.json',
            '/assets/fonts/../../package.json',
            '/assets/brand/..%2F..%2Fsrc%2Fapp.js',
            '/assets/brand/%2e%2e/%2e%2e/.env',
            '/assets/fonts/..%5C..%5Cpackage.json',
            '/assets/fonts/inter-latin-wght-normal.woff2%00.js',
            '/assets/metis.css/..%2F..%2Fpackage.json',
            '/assets/fonts/%252e%252e%252fpackage.json',
        ];
        for (const urlPath of blocked) {
            const response = await get(port, urlPath);
            assert.ok(response.status === 403 || response.status === 404, `${urlPath}: ${response.status}`);
            assert.match(response.headers['content-type'], /application\/json/, urlPath);
            const body = response.body.toString('utf8');
            assert.doesNotMatch(body, /"name"\s*:|use strict|wOF2|<svg|SUPABASE/i, urlPath);
        }
    });
});

const css = fs.readFileSync(path.join(publicDir, 'metis.css'), 'utf8');
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

test('metis.css não importa nada e todo url( aponta para arquivo local que existe', () => {
    assert.doesNotMatch(cssNoComments, /@import/i);
    const urls = [...cssNoComments.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)].map((match) => match[2]);
    assert.ok(urls.length >= 4, 'as quatro fontes são referenciadas por url()');
    for (const url of urls) {
        assert.doesNotMatch(url, /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i, `url externa ou absoluta: ${url}`);
        assert.doesNotMatch(url, /(^|\/)\.\.(\/|$)/, `url sai da pasta: ${url}`);
        assert.ok(fs.existsSync(path.join(publicDir, url)), `url aponta para arquivo inexistente: ${url}`);
    }
});

function tokenNames(selector) {
    const start = cssNoComments.indexOf(`${selector} {`);
    assert.ok(start >= 0, `bloco ${selector} ausente`);
    const body = cssNoComments.slice(start, cssNoComments.indexOf('}', start));
    return new Set([...body.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
}

test('tokens de tema existem no claro e no escuro', () => {
    const light = tokenNames(':root');
    const dark = tokenNames('[data-theme="dark"]');
    // Tudo o que o tema escuro redefine existe no claro.
    for (const name of dark) assert.ok(light.has(name), `${name} existe só no escuro`);
    // Os papéis que mudam com o tema existem nos dois (o que não muda, como a marca e o tipo, fica só no claro).
    const themed = ['--bg', '--surface', '--sunken', '--line', '--line-strong', '--ink', '--ink-2', '--ink-3', '--on-color', '--brand',
        '--action', '--action-hover', '--action-soft', '--action-ink', '--advance', '--advance-soft', '--advance-ink',
        '--ok', '--ok-soft', '--ok-ink', '--warn', '--warn-soft', '--warn-ink', '--danger', '--danger-soft', '--danger-ink',
        '--rail-bg', '--rail-line', '--shadow-pop', '--shadow-modal'];
    for (const name of themed) {
        assert.ok(light.has(name), `${name} ausente no claro`);
        assert.ok(dark.has(name), `${name} ausente no escuro`);
    }
    // Todo var(--x) usado no arquivo está definido em algum lugar dele.
    const defined = new Set([...cssNoComments.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
    const used = new Set([...cssNoComments.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1]));
    const optional = new Set(['--v', '--i', '--n', '--p', '--steps']); // definidos pela página, com reserva
    for (const name of used) assert.ok(defined.has(name) || optional.has(name), `var(${name}) sem definição`);
});

test('componentes da consolidação e da moldura estão no metis.css', () => {
    const classes = [
        // moldura (F0-B)
        'skip-link', 'sheet', 'sheet__head', 'sheet__body', 'palette__list', 'rail__note', 'menu-perfil',
        // consolidação dos protótipos
        'retrato', 'retrato--sm', 'retrato--md', 'retrato--xl', 'retrato--redondo', 'fotobox', 'recorte', 'range', 'ok-text', 'conta',
        'sec__head', 'drawer__head', 'drawer__body', 'drawer__foot', 'dl', 'deflist', 'btn--danger-soft', 'table--stack', 'prazo',
        'fila', 'msgitem', 'bars', 'attn', 'wizard', 'formbar', 'orients', 'picker__more', 'work', 'ficha', 'citar', 'filtro',
        'codigo', 'campo-senha', 'leitor', 'folha', 'corr', 'crit', 'regua', 'ori',
    ];
    for (const name of classes) assert.match(cssNoComments, new RegExp(`\\.${name}(?![\\w-])`), `.${name} ausente`);
    assert.match(cssNoComments, /\.menu__item\[aria-current="page"\]/);
    assert.match(cssNoComments, /\.menu__item\.is-current/);
    // .menu-perfil é fixo mesmo sendo também .pop (que é absoluto)
    assert.match(cssNoComments, /\.pop\.menu-perfil\s*\{[^}]*position:\s*fixed/);
});

test('sprite de ícones não tem script, manipulador de evento nem referência externa', () => {
    const svg = fs.readFileSync(path.join(publicDir, 'metis-icons.svg'), 'utf8');
    assert.doesNotMatch(svg, /<script/i);
    assert.doesNotMatch(svg, /<foreignObject/i);
    assert.doesNotMatch(svg, /\son[a-z]+\s*=/i);
    assert.doesNotMatch(svg, /javascript:/i);
    // único endereço permitido é o namespace do SVG; nenhum href/src/url para fora
    const urls = [...svg.matchAll(/(?:href|src)\s*=\s*["']([^"']*)["']|url\(([^)]*)\)/gi)].map((match) => match[1] ?? match[2]);
    for (const url of urls) assert.match(url.trim(), /^#/, `referência externa no sprite: ${url}`);
    assert.ok((svg.match(/<symbol\s/g) || []).length > 20, 'o sprite precisa ter os símbolos');
});

test('metis.css é a única folha de estilo: nenhuma página nem script referencia outra, e não sobrou arquivo órfão', () => {
    const folhas = fs.readdirSync(publicDir).filter((name) => name.endsWith('.css'));
    assert.ok(folhas.includes('metis.css'));
    assert.deepEqual(folhas, ['metis.css']);
    const fontes = [
        ...fs.readdirSync(root).filter((name) => name.endsWith('.html')).map((name) => path.join(root, name)),
        ...fs.readdirSync(publicDir).filter((name) => name.endsWith('.js')).map((name) => path.join(publicDir, name)),
    ];
    for (const file of fontes) {
        const text = fs.readFileSync(file, 'utf8');
        for (const match of text.matchAll(/\/assets\/([\w.-]+\.css)/g)) {
            assert.equal(match[1], 'metis.css', `${path.basename(file)} referencia ${match[1]}`);
        }
    }
});

test('nenhuma página nem script mostra "SGTCA" na tela (só nomes técnicos permitidos)', () => {
    for (const name of fs.readdirSync(root).filter((file) => file.endsWith('.html'))) {
        const html = fs.readFileSync(path.join(root, name), 'utf8').replace(/value="sgtca"/g, '');
        assert.doesNotMatch(html, /sgtca/i, `${name} mostra SGTCA`);
    }
    // Nos scripts: identificadores (window.Sgtca*, sgtca*Ready), códigos de erro, cabeçalho, chaves, nome do arquivo baixado,
    // emissor da verificação em duas etapas (decisão do dono pendente) e etiquetas de console não aparecem na tela.
    const permitido = /window\.sgtca\w+|window\.Sgtca\w+|root\.sgtca\w+|'sgtca[:.][\w.:-]+'|\bSGTCA_[A-Z_]+|X-SGTCA-Painel|\[SGTCA\] Erro|issuer: 'SGTCA'|friendlyName: `SGTCA|meus-dados-sgtca-|origin === 'sgtca'|sgtca: 'do sistema'|Sgtca[A-Z]\w*|sgtca\w*Ready|sgtca\w*Csv/g;
    for (const name of fs.readdirSync(publicDir).filter((file) => file.endsWith('.js'))) {
        const text = fs.readFileSync(path.join(publicDir, name), 'utf8').replace(permitido, '');
        assert.doesNotMatch(text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''), /sgtca/i, `${name} mostra SGTCA`);
    }
});
