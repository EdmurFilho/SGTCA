'use strict';
const path = require('node:path');
const { readdirSync } = require('node:fs');
// Lista fechada de assets do pacote fixado. Nunca serve a raiz do projeto.
function registerPdfAssets(app) {
    const root = path.dirname(require.resolve('pdfjs-dist/package.json'));
    const files = new Map([
        ['pdf.mjs', path.join(root, 'build/pdf.mjs')],
        ['pdf.worker.mjs', path.join(root, 'build/pdf.worker.mjs')],
    ]);
    for (const [folder, pattern] of [['standard_fonts', /\.(?:pfb|ttf)$/], ['cmaps', /\.bcmap$/], ['wasm', /^(?:(?:jbig2|openjpeg|qcms_bg)\.wasm|(?:jbig2|openjpeg)_nowasm_fallback\.js)$/]]) {
        for (const file of readdirSync(path.join(root, folder), { withFileTypes: true })) {
            if (file.isFile() && pattern.test(file.name)) files.set(`${folder}/${file.name}`, path.join(root, folder, file.name));
        }
    }
    function serve(req, res, next) {
        const key = req.params.folder ? `${req.params.folder}/${req.params.file}` : req.params.file;
        const file = files.get(key);
        if (!file) return res.sendStatus(404);
        res.set('Cache-Control', 'public, max-age=86400');
        if (key.endsWith('.mjs')) res.type('application/javascript');
        res.sendFile(path.relative(root, file), { root, dotfiles: 'deny', cacheControl: false }, error => error ? next(error) : undefined);
    }
    app.get('/vendor/pdfjs/:file', serve);
    app.get('/vendor/pdfjs/:folder/:file', serve);
}
module.exports = { registerPdfAssets };
