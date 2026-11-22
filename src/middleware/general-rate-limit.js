'use strict';
// F1-M (18/11/2026): limite geral em camadas. Uma escola inteira sai por um endereço só; contar a API logada por
// endereço bloqueava a turma em minutos. Agora, nesta ordem:
//   1. TETO por endereço (todas as requisições contadas): rede de segurança contra enxurrada e tokens falsos.
//      Vem antes de qualquer validação de token, para enxurrada não virar consulta ao Auth.
//   2a. /api/** com token VÁLIDO: conta por conta (300/15 min por pessoa). A conta vem SÓ do resultado de
//       service.authenticate (o mesmo que a rota usa depois; a validação é feita uma vez e guardada em req).
//   2b. Todo o resto (sem token, token inventado ou expirado, /auth/v1, páginas desconhecidas): por endereço,
//       300/15 min, como antes da F1-M.
// /api/config (constantes públicas, sem banco, uma por carregamento de página) só conta no teto.
// "Endereço" = req.ip (que depende de TRUST_PROXY); IPv6 agrupado por /64, para trocar de endereço dentro da
// mesma rede não abrir contador novo. Os limites específicos das rotas (código, senha; entrada: ver auth-proxy, F1-M6) não mudam, e a troca
// de senha com sessão válida conta na conta E no endereço (alsoByAddress).
//
// F1-M6 (18/11/2026): o limite não pode virar consulta ao Auth depois de estourar, nem uma sessão revogada pode
// gastar o limite da conta da vítima:
//   - Antes de validar um token DESCONHECIDO, confere a camada por endereço (contando as validações em andamento).
//     Esgotada, só valida token desconhecido com orçamento do endereço (balde de 5, repõe 1 por segundo); sem
//     orçamento → 429 sem consultar o Auth. Token já confirmado nesta janela (sessão que passou por uma rota
//     autenticada sem 401) é validado sempre e conta na conta: a turma com sessão segue atendida.
//   - O pedido é reservado na conta antes da rota e acertado no fim: se a rota respondeu 401 (p.ex. SESSION_REVOKED,
//     sessão revogada no SGTCA que o Auth ainda aceita), ou se a rota não autentica (404, pública) e a sessão nunca
//     foi confirmada nesta janela, a reserva sai da conta e vai para o endereço; depois de um 401, o token passa a
//     contar só no endereço até o fim da janela. Assim, sessão revogada não gasta o limite da conta da vítima.
const crypto = require('node:crypto');
const net = require('node:net');
const { resolveAuth, bearerToken } = require('./authentication');
const bearerOf = (req) => bearerToken(req.headers.authorization);

const WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_LIMIT = 300;
const ADDRESS_LIMIT = 300;
// F2-R2 (I-5): padrão 100000 (era 15000). Pior caso da abertura (F2-H §4): cada aluno parado 15 min na tela de escolha
// faz até ~95 pedidos; 600 alunos atrás de um único endereço (NAT da escola) = ~57000, com folga de ~1,75x.
// Continua teto: uma conta sozinha para em 300; sem sessão, 300 por endereço; só muita gente logada chega aqui.
// Regra para a implantação: RATE_LIMIT_IP_CEILING >= 150 x alunos atrás do mesmo endereço (deploy/RUNBOOK.md).
const DEFAULT_IP_CEILING = 100000;
// Validações de token desconhecido com a camada por endereço esgotada: balde por endereço.
const UNKNOWN_TOKEN_BURST = 5;
const UNKNOWN_TOKEN_REFILL_MS = 1000;

function ipv6Prefix64(ip) {
    const address = ip.split('%')[0].toLowerCase();
    const [head, tail] = address.split('::');
    const headParts = head ? head.split(':') : [];
    let groups;
    if (tail === undefined) {
        groups = headParts;
    } else {
        const tailParts = tail ? tail.split(':') : [];
        const tailCount = tailParts.reduce((total, part) => total + (part.includes('.') ? 2 : 1), 0);
        groups = [...headParts, ...Array(Math.max(0, 8 - headParts.length - tailCount)).fill('0'), ...tailParts];
    }
    return `${groups.slice(0, 4).map(group => Number.parseInt(group, 16).toString(16)).join(':')}::/64`;
}

// Chave de endereço: IPv4 inteiro; IPv6 pelo prefixo /64; IPv4 mapeado em IPv6 vira IPv4.
function addressKey(ip) {
    if (typeof ip !== 'string' || ip === '') return 'desconhecido';
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
    if (mapped && net.isIPv4(mapped[1])) return mapped[1];
    if (net.isIPv4(ip)) return ip;
    if (net.isIPv6(ip)) return ipv6Prefix64(ip);
    return ip;
}

// Janela fixa por chave (como o armazenamento em memória do express-rate-limit), com relógio injetável.
function createWindowCounter({ windowMs, now }) {
    const entries = new Map();
    let lastSweep = now();
    return {
        hit(key) {
            const time = now();
            if (time - lastSweep >= windowMs) {
                for (const [entryKey, entry] of entries) if (entry.resetAt <= time) entries.delete(entryKey);
                lastSweep = time;
            }
            let entry = entries.get(key);
            if (!entry || entry.resetAt <= time) {
                entry = { count: 0, resetAt: time + windowMs };
                entries.set(key, entry);
            }
            entry.count += 1;
            return { count: entry.count, resetAt: entry.resetAt };
        },
        // Contagem atual sem somar (0 se a janela venceu).
        peek(key) {
            const entry = entries.get(key);
            return entry && entry.resetAt > now() ? { count: entry.count, resetAt: entry.resetAt } : { count: 0, resetAt: now() + windowMs };
        },
        // Desfaz um hit da MESMA janela (reserva que não se confirmou).
        undo(key, resetAt) {
            const entry = entries.get(key);
            if (entry && entry.resetAt === resetAt && entry.count > 0) entry.count -= 1;
        },
        size: () => entries.size,
    };
}

function parseCeiling(value) {
    return Number.isSafeInteger(value) && value >= ADDRESS_LIMIT ? value : DEFAULT_IP_CEILING;
}

// alsoByAddress(req): rotas da API que, mesmo com sessão válida, continuam somando também no contador do endereço
// (troca de senha), para nenhum limite delas ficar mais frouxo que antes da F1-M.
function generalRateLimit({ service, ipCeiling, now = Date.now, skip = () => false, alsoByAddress = () => false, onLimited }) {
    if (typeof onLimited !== 'function') throw new TypeError('onLimited é obrigatório.');
    const ceilingLimit = parseCeiling(ipCeiling);
    const ceiling = createWindowCounter({ windowMs: WINDOW_MS, now });
    const byAddress = createWindowCounter({ windowMs: WINDOW_MS, now });
    const byAccount = createWindowCounter({ windowMs: WINDOW_MS, now });

    function state(limit, hit) {
        return { limit, remaining: Math.max(0, limit - hit.count), resetSeconds: Math.max(0, Math.ceil((hit.resetAt - now()) / 1000)), exceeded: hit.count > limit };
    }
    // Cabeçalhos draft-7 coerentes: mostram a camada que vai barrar primeiro (menos restantes; empate → a camada
    // da pessoa ou do endereço, que é a mais específica).
    function setHeaders(res, shown) {
        res.set('RateLimit', `limit=${shown.limit}, remaining=${shown.remaining}, reset=${shown.resetSeconds}`);
        res.set('RateLimit-Policy', `${shown.limit};w=${WINDOW_MS / 1000}`);
        if (shown.exceeded) res.set('Retry-After', String(shown.resetSeconds));
    }

    // Marcas por token (HMAC com chave do processo; o token nunca fica em claro na memória do limitador).
    const tokenKey = crypto.randomBytes(32);
    const hashToken = (token) => crypto.createHmac('sha256', tokenKey).update(token).digest('base64url');
    const confirmed = new Map(); // sessão confirmada por uma rota autenticada nesta janela → expira em
    const refused = new Map(); // 401 depois de o Auth aceitar (sessão revogada no SGTCA) → expira em
    const inflight = new Map(); // endereço → validações de token desconhecido em andamento
    const buckets = new Map(); // endereço → { tokens, at }
    let lastSweep = now();
    function sweep() {
        const time = now();
        if (time - lastSweep < WINDOW_MS) return;
        for (const map of [confirmed, refused]) for (const [key, until] of map) if (until <= time) map.delete(key);
        for (const [key, bucket] of buckets) if (time - bucket.at >= UNKNOWN_TOKEN_BURST * UNKNOWN_TOKEN_REFILL_MS) buckets.delete(key);
        lastSweep = time;
    }
    const marked = (map, key) => { const until = map.get(key); return until !== undefined && until > now(); };
    function takeBudget(address) {
        const time = now();
        const bucket = buckets.get(address) || { tokens: UNKNOWN_TOKEN_BURST, at: time };
        const refill = Math.floor((time - bucket.at) / UNKNOWN_TOKEN_REFILL_MS);
        if (refill > 0) { bucket.tokens = Math.min(UNKNOWN_TOKEN_BURST, bucket.tokens + refill); bucket.at += refill * UNKNOWN_TOKEN_REFILL_MS; }
        if (bucket.tokens >= UNKNOWN_TOKEN_BURST) bucket.at = time;
        buckets.set(address, bucket);
        if (bucket.tokens <= 0) return false;
        bucket.tokens -= 1;
        return true;
    }
    function refundBudget(address) {
        const bucket = buckets.get(address);
        if (bucket) bucket.tokens = Math.min(UNKNOWN_TOKEN_BURST, bucket.tokens + 1);
    }
    const addressLayer = (address) => ({ counter: byAddress, key: address, limit: ADDRESS_LIMIT });

    async function chooseLayer(req) {
        const address = addressKey(req.ip);
        if (!req.path.toLowerCase().startsWith('/api/')) return addressLayer(address);
        const raw = bearerOf(req);
        if (!raw) return addressLayer(address);
        const hash = hashToken(raw);
        if (marked(refused, hash)) return addressLayer(address); // sessão recusada pelo SGTCA: só o endereço
        const known = marked(confirmed, hash);
        let budgeted = false;
        if (!known) {
            const busy = byAddress.peek(address).count + (inflight.get(address) || 0);
            if (busy >= ADDRESS_LIMIT) {
                if (!takeBudget(address)) return { ...addressLayer(address), noValidation: true };
                budgeted = true;
            }
            inflight.set(address, (inflight.get(address) || 0) + 1);
        }
        try {
            const pending = resolveAuth(service, req);
            if (pending) {
                try {
                    const auth = await pending;
                    if (auth && typeof auth.userId === 'string' && auth.userId !== '') {
                        if (budgeted) refundBudget(address); // sessão válida não gasta o orçamento do endereço
                        return { counter: byAccount, key: auth.userId, limit: ACCOUNT_LIMIT, address: alsoByAddress(req) ? address : null, hash };
                    }
                } catch { /* token inválido, expirado ou Auth fora: conta por endereço; a rota devolve o erro */ }
            }
            confirmed.delete(hash);
            return addressLayer(address);
        } finally {
            if (!known) {
                const left = (inflight.get(address) || 0) - 1;
                if (left > 0) inflight.set(address, left); else inflight.delete(address);
            }
        }
    }

    // Acerto no fim: a reserva na conta só fica se a rota confirmou a sessão (req.auth e não 401).
    function settle(req, res, layer, accountHit, address) {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            if (res.statusCode !== 401) {
                if (req.auth && typeof req.auth.userId === 'string') { confirmed.set(layer.hash, now() + WINDOW_MS); return; }
                // Rota sem autenticação (404, pública): fica na conta só se a sessão já foi confirmada nesta janela.
                if (marked(confirmed, layer.hash)) return;
            }
            byAccount.undo(layer.key, accountHit.resetAt);
            if (!layer.address) byAddress.hit(address);
            confirmed.delete(layer.hash);
            if (res.statusCode === 401) refused.set(layer.hash, now() + WINDOW_MS);
        };
        res.once('finish', finish);
        res.once('close', finish);
    }

    const middleware = async function generalRateLimitMiddleware(req, res, next) {
        try {
            if (skip(req)) return next();
            sweep();
            const top = state(ceilingLimit, ceiling.hit(addressKey(req.ip)));
            if (top.exceeded) { setHeaders(res, top); return onLimited(req, res); }
            if ((req.method === 'GET' || req.method === 'HEAD') && req.path === '/api/config') { setHeaders(res, top); return next(); }
            const layer = await chooseLayer(req);
            if (layer.noValidation) {
                // Endereço esgotado e sem orçamento para validar token desconhecido: 429 sem consultar o Auth.
                const shown = state(ADDRESS_LIMIT, byAddress.hit(layer.key));
                setHeaders(res, shown);
                return onLimited(req, res);
            }
            const hit = layer.counter.hit(layer.key);
            const layers = [state(layer.limit, hit)];
            if (layer.address) layers.push(state(ADDRESS_LIMIT, byAddress.hit(layer.address)));
            const blocking = layers.find(item => item.exceeded);
            const closest = layers.reduce((best, item) => (item.remaining < best.remaining ? item : best));
            setHeaders(res, blocking || (top.remaining < closest.remaining ? top : closest));
            if (blocking) return onLimited(req, res);
            if (layer.counter === byAccount) settle(req, res, layer, hit, addressKey(req.ip));
            return next();
        } catch (error) {
            return next(error);
        }
    };
    middleware.sizes = () => ({ teto: ceiling.size(), endereco: byAddress.size(), conta: byAccount.size(), confirmados: confirmed.size, recusados: refused.size, baldes: buckets.size });
    return middleware;
}

module.exports = { generalRateLimit, addressKey, createWindowCounter, UNKNOWN_TOKEN_BURST, WINDOW_MS, ACCOUNT_LIMIT, ADDRESS_LIMIT, DEFAULT_IP_CEILING };
