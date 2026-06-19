# SGTCA — Guia de Deploy no Servidor Ubuntu
## Gerenciamento Seguro das Credenciais

---

## Opção 1 (Recomendada): Mini-Backend Node.js + PM2

O arquivo `server.js` já implementa este padrão. Use quando você tem Node.js no servidor.

```bash
# 1. Instale as dependências
cd /var/www/sgtca
npm install

# 2. Configure o arquivo .env
cp .env.example .env
nano .env  # Preencha SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY

# 3. Garanta que o .env só pode ser lido pelo dono do processo
chmod 600 .env

# 4. Instale o PM2 para manter o servidor ativo
npm install -g pm2
pm2 start server.js --name sgtca-api
pm2 save
pm2 startup   # Configura reinício automático após reboot
```

O Nginx faz proxy para o backend:
```nginx
# /etc/nginx/sites-available/sgtca
server {
    listen 80;
    server_name sgtca.suaescola.edu.br;

    # Serve os arquivos HTML estáticos
    root /var/www/sgtca;
    index index.html;

    # Proxy para o mini-backend Node.js (credenciais seguras)
    location /api/ {
        proxy_pass http://localhost:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    location / {
        try_files $uri $uri/ =404;
    }
}
```

---

## Opção 2 (Alternativa): Injeção via Script de Build

Use quando você só tem Nginx e não quer rodar Node.js.

```bash
# script: build.sh — execute antes de cada deploy
#!/bin/bash
set -e

# Carrega o .env
source /var/www/sgtca/.env

# Gera um arquivo config.js que o HTML importará
cat > /var/www/sgtca/config.js << EOF
// Gerado automaticamente pelo build.sh — NÃO edite manualmente
// Este arquivo NÃO deve ser versionado no Git!
window.__SGTCA_CONFIG__ = {
  supabaseUrl: "${SUPABASE_URL}",
  supabaseAnon: "${SUPABASE_ANON_KEY}"
};
EOF

chmod 644 /var/www/sgtca/config.js
echo "config.js gerado com sucesso."
```

No HTML, substitua o fetch por:
```html
<script src="/config.js"></script>
<script type="module">
  // Usa as variáveis injetadas pelo build
  const { supabaseUrl, supabaseAnon } = window.__SGTCA_CONFIG__;
  const supabase = createClient(supabaseUrl, supabaseAnon, { ... });
</script>
```

Adicione ao `.gitignore`:
```
config.js
```

---

## Opção 3 (Máxima Segurança): Nginx sub_filter

O Nginx injeta as variáveis diretamente nas respostas HTTP, sem arquivos intermediários.

```nginx
# /etc/nginx/sites-available/sgtca
server {
    listen 443 ssl;
    server_name sgtca.suaescola.edu.br;

    root /var/www/sgtca;

    # Carrega variáveis do arquivo de ambiente do sistema
    set_by_lua_block $supabase_url { return os.getenv("SUPABASE_URL") }
    set_by_lua_block $supabase_anon { return os.getenv("SUPABASE_ANON_KEY") }

    location ~ \.html$ {
        sub_filter '__SUPABASE_URL__'  '$supabase_url';
        sub_filter '__SUPABASE_ANON__' '$supabase_anon';
        sub_filter_once off;
    }
}
```

No HTML, use os placeholders:
```javascript
const SUPABASE_URL  = '__SUPABASE_URL__';
const SUPABASE_ANON = '__SUPABASE_ANON__';
```

Configure as variáveis de ambiente do sistema no Ubuntu:
```bash
# /etc/environment (carregado globalmente)
SUPABASE_URL="https://SEU_PROJETO.supabase.co"
SUPABASE_ANON_KEY="eyJhbGci..."

# Recarregue após editar
source /etc/environment
sudo systemctl reload nginx
```

---

## ⚠️ Regras de Ouro de Segurança

| ✅ Faça | ❌ Nunca Faça |
|---|---|
| Armazene credenciais no `.env` | Coloque chaves no código-fonte |
| Faça `chmod 600 .env` | Versione o `.env` no Git |
| Use a `ANON_KEY` no frontend | Exponha a `SERVICE_ROLE_KEY` no frontend |
| Execute a RPC atômica pelo backend | Chame diretamente do JS do cliente |
| Configure HTTPS com Let's Encrypt | Rode em HTTP em produção |

---

## Referências

- Supabase RLS: https://supabase.com/docs/guides/auth/row-level-security
- PM2 Docs: https://pm2.keymetrics.io/docs/usage/quick-start/
- Nginx sub_filter: https://nginx.org/en/docs/http/ngx_http_sub_module.html
