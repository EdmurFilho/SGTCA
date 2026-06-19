// =============================================================================
// SGTCA — Mini-Backend Node.js / Express
// Arquivo: server.js
//
// RESPONSABILIDADE: Servir as variáveis de ambiente sensíveis ao frontend
// de forma segura, sem expô-las no código-fonte versionado.
//
// SETUP (servidor Ubuntu):
//   1. npm install
//   2. cp .env.example .env && nano .env   (preencha os valores reais)
//   3. node server.js                       (dev)
//      ou: pm2 start server.js --name sgtca-api  (produção)
// =============================================================================

'use strict';

const express    = require('express');
const cors       = require('cors');
const helmet     = require('helmet');
const rateLimit  = require('express-rate-limit');
require('dotenv').config();   // Carrega variáveis do arquivo .env para process.env

// --------------------------------------------------------------------------- //
//  Validação de variáveis obrigatórias na inicialização
// --------------------------------------------------------------------------- //
const REQUIRED_VARS = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'];
REQUIRED_VARS.forEach((varName) => {
    if (!process.env[varName]) {
        console.error(`[SGTCA] ERRO FATAL: Variável de ambiente "${varName}" não definida.`);
        process.exit(1);    // Impede o servidor de subir sem credenciais
    }
});

const app  = express();
const PORT = process.env.PORT || 3001;

// --------------------------------------------------------------------------- //
//  Segurança: Headers HTTP via Helmet
// --------------------------------------------------------------------------- //
app.use(helmet());

// --------------------------------------------------------------------------- //
//  CORS: Permite apenas a origem do frontend configurada no .env
// --------------------------------------------------------------------------- //
app.use(cors({
    origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type', 'Authorization'],
}));

app.use(express.json());

// --------------------------------------------------------------------------- //
//  Rate Limiter global: evita DoS / brute-force na API
// --------------------------------------------------------------------------- //
const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,  // Janela de 15 minutos
    max: 100,                   // Máximo de 100 requisições por IP por janela
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Muitas requisições. Tente novamente em alguns minutos.' },
});
app.use(limiter);

// --------------------------------------------------------------------------- //
//  ROTA: GET /api/config
//  Entrega ao frontend APENAS as variáveis públicas necessárias.
//  A SERVICE_ROLE_KEY NUNCA é enviada ao cliente.
// --------------------------------------------------------------------------- //
app.get('/api/config', (_req, res) => {
    res.json({
        supabaseUrl:  process.env.SUPABASE_URL,
        supabaseAnon: process.env.SUPABASE_ANON_KEY,
        // Outras configs públicas podem ser adicionadas aqui futuramente
    });
});

// --------------------------------------------------------------------------- //
//  ROTA: POST /api/aluno/inscrever
//  Realiza a inscrição do aluno com proteção contra Race Condition (Exploit 2).
//  Executa uma RPC atômica no Supabase usando a service_role (bypass de RLS
//  controlado — o controle real é feito na função SQL com SECURITY DEFINER).
// --------------------------------------------------------------------------- //
const { createClient } = require('@supabase/supabase-js');

// Cliente administrativo (backend apenas) — NUNCA exportado ao frontend
const supabaseAdmin = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Rate limiter específico para a rota de inscrição
const inscricaoLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 5,
    message: { error: 'Muitas tentativas de inscrição. Aguarde 1 minuto.' },
});

app.post('/api/aluno/inscrever', inscricaoLimiter, async (req, res) => {
    try {
        // 1. Extrai e valida o JWT do aluno enviado no header Authorization
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({ error: 'Token de autenticação ausente.' });
        }
        const token = authHeader.split(' ')[1];

        // 2. Verifica o JWT com a instância de usuário (não admin)
        const supabaseUser = createClient(
            process.env.SUPABASE_URL,
            process.env.SUPABASE_ANON_KEY,
            { global: { headers: { Authorization: `Bearer ${token}` } } }
        );

        const { data: { user }, error: authError } = await supabaseUser.auth.getUser();
        if (authError || !user) {
            return res.status(401).json({ error: 'Token inválido ou expirado.' });
        }

        const { id_professor, tema_proposto } = req.body;

        // 3. Valida os campos obrigatórios
        if (!id_professor || !tema_proposto?.trim()) {
            return res.status(400).json({ error: 'Orientador e tema são obrigatórios.' });
        }
        if (tema_proposto.trim().length < 10) {
            return res.status(400).json({ error: 'O tema deve ter pelo menos 10 caracteres.' });
        }

        // 4. Chama a RPC atômica no PostgreSQL (protege contra Race Condition)
        //    A função SQL faz UPDATE + INSERT em uma única transação com FOR UPDATE SKIP LOCKED.
        const { data, error: rpcError } = await supabaseAdmin.rpc('inscrever_aluno_atomico', {
            p_id_aluno:     user.id,
            p_id_professor: id_professor,
            p_tema:         tema_proposto.trim(),
        });

        if (rpcError) {
            // Erros semânticos da função SQL chegam aqui
            if (rpcError.message?.includes('VAGAS_ESGOTADAS')) {
                return res.status(409).json({
                    error: 'As vagas deste orientador se esgotaram agora mesmo. Escolha outro professor.',
                });
            }
            if (rpcError.message?.includes('JA_INSCRITO')) {
                return res.status(409).json({ error: 'Você já possui uma inscrição ativa.' });
            }
            console.error('[SGTCA] Erro RPC inscrever_aluno_atomico:', rpcError);
            return res.status(500).json({ error: 'Erro interno ao processar inscrição.' });
        }

        return res.status(201).json({
            success: true,
            message: 'Inscrição realizada com sucesso!',
            projeto: data,
        });

    } catch (err) {
        console.error('[SGTCA] Erro inesperado em /api/aluno/inscrever:', err);
        return res.status(500).json({ error: 'Erro interno do servidor.' });
    }
});

// --------------------------------------------------------------------------- //
//  Inicialização
// --------------------------------------------------------------------------- //
app.listen(PORT, () => {
    console.log(`[SGTCA] Servidor API rodando na porta ${PORT}`);
    console.log(`[SGTCA] CORS habilitado para: ${process.env.CORS_ORIGIN}`);
});
