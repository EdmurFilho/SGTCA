'use strict';

// Local synthetic UI fixture. No dotenv, real Auth, Storage or database connection.
const express = require('express');
const { createApp } = require('../../src/app');
const { createSgtcaService } = require('./session-rpc-memory.cjs');
const { createMemoryAdmin, ids } = require('./active-accounts-admin.cjs');
const port = 4319;
const db = createMemoryAdmin();
function reset() {
    db.state.rpcError = null; db.state.notificationError = null; db.profile(ids.student).ativo = true;
    db.tables.notificacoes = Array.from({ length: 47 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        id_usuario: ids.student, tipo: ['mensagem', 'revisao', 'versao'][i % 3],
        titulo: ['Nova mensagem da orientação', 'Parecer disponível para consulta', 'Versão recebida'][i % 3],
        corpo: ['Sua orientadora enviou uma mensagem sobre as referências do trabalho. Este aviso usa apenas dados fictícios.', 'Há um novo parecer sobre a organização do seu projeto. Abra os detalhes para consultar.', 'O envio da versão foi registrado. Você pode acompanhar o histórico no espaço do projeto.'][i % 3],
        criado_em: new Date(Date.UTC(2026, 8, 11, 15) - i * 3600000).toISOString(),
        lida_em: i % 4 === 0 ? '2026-09-11T15:30:00Z' : null, link: null,
    }));
}
reset();
const app = express();
app.use(express.json());
app.post('/__test/control', (req, res) => {
    if (req.body.reset) reset();
    if (Object.hasOwn(req.body, 'readFailure')) db.state.notificationError = req.body.readFailure ? new Error('Falha sintética') : null;
    if (Object.hasOwn(req.body, 'markFailure')) db.state.rpcError = req.body.markFailure ? new Error('Falha sintética') : null;
    if (Object.hasOwn(req.body, 'active')) db.profile(ids.student).ativo = req.body.active;
    res.json({ ok:true });
});
app.get('/vendor/supabase.js', (_req, res) => res.type('js').set('Cache-Control','no-store').send(`window.supabase={createClient(){return {auth:{async getSession(){return {data:{session:{access_token:'synthetic-student',user:{id:'${ids.student}'}}}}},async signOut(){}}}}};`));
app.use(createApp({ config:{ nodeEnv:'test',serveStatic:true,trustProxy:false,corsOrigins:[`http://127.0.0.1:${port}`],supabaseUrl:`http://127.0.0.1:${port}`,supabaseAnonKey:'synthetic-public-key',maxUploadBytes:15*1024*1024 }, service:createSgtcaService({ supabaseAdmin:db.client }),logger:{ log(){},error(){} } }));
app.listen(port,'127.0.0.1',() => console.log(`Prévia sintética: http://127.0.0.1:${port}/notifications`));
