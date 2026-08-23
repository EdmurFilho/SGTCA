# Implantação segura do SGTCA no Ubuntu

Este guia descreve a topologia inicial recomendada: Nginx público, API Node.js restrita ao localhost e Supabase self-hosted. Não há modo de produção suportado sem a API, pois as mutações críticas precisam passar pela autorização e validação do servidor.

## 1. Requisitos

- Ubuntu LTS atualizado;
- Node.js 20 ou superior;
- pnpm 11.19.0;
- Nginx;
- Supabase self-hosted em funcionamento;
- TLS válido;
- usuário de sistema exclusivo e sem login interativo;
- destino de backup fora do servidor.

## 2. Instalação da aplicação

Exemplo de diretório:

```bash
sudo install -d -o sgtca -g sgtca -m 0750 /var/www/sgtca
cd /var/www/sgtca
sudo -u sgtca pnpm install --frozen-lockfile --prod
```

Não execute a aplicação como `root` e não instale dependências sem o lockfile.

## 3. Variáveis de ambiente

Crie `/etc/sgtca/sgtca.env`, pertencente a `root:sgtca`, com modo `0640`:

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=3001
TRUST_PROXY=1
CORS_ORIGIN=https://sgtca.suaescola.edu.br
SUPABASE_URL=https://supabase.suaescola.edu.br
SUPABASE_INTERNAL_URL=http://127.0.0.1:8000
SUPABASE_PUBLISHABLE_KEY=CHAVE_PUBLICAVEL
SUPABASE_SECRET_KEY=CHAVE_SECRETA
```

Aplicação das permissões:

```bash
sudo install -d -o root -g sgtca -m 0750 /etc/sgtca
sudo chown root:sgtca /etc/sgtca/sgtca.env
sudo chmod 0640 /etc/sgtca/sgtca.env
```

A `SUPABASE_SECRET_KEY` nunca deve aparecer no frontend, em logs, no Git ou em mensagens de erro.

`SUPABASE_URL` é usada pelo navegador somente para autenticação. A API utiliza
`SUPABASE_INTERNAL_URL` para acessar banco e serviços pela rede privada.

## 4. Serviço systemd

Crie `/etc/systemd/system/sgtca-api.service`:

```ini
[Unit]
Description=API do SGTCA
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=sgtca
Group=sgtca
WorkingDirectory=/var/www/sgtca
EnvironmentFile=/etc/sgtca/sgtca.env
ExecStart=/usr/bin/node /var/www/sgtca/server.js
Restart=on-failure
RestartSec=5
TimeoutStopSec=20
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
MemoryMax=1G
TasksMax=128

[Install]
WantedBy=multi-user.target
```

Ative o serviço:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sgtca-api
sudo systemctl status sgtca-api
```

O worker de documentos terá um serviço separado quando o módulo de upload for implementado; ele receberá limites mais rígidos e não terá acesso à rede durante conversões.

## 5. Nginx e HTTPS

Exemplo básico para `/etc/nginx/sites-available/sgtca`:

```nginx
server {
    listen 443 ssl http2;
    server_name sgtca.suaescola.edu.br;

    root /var/www/sgtca;
    index index.html;

    client_max_body_size 16m;

    location /api/ {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 5s;
        proxy_read_timeout 30s;
    }

    location / {
        try_files $uri $uri/ =404;
    }
}
```

Configure o certificado TLS conforme o padrão da escola. Redirecione HTTP para HTTPS e teste a configuração antes de recarregar o Nginx.

No virtual host público do Supabase, publique somente as rotas de autenticação
necessárias ao navegador. Bloqueie acesso externo a `/rest/v1/`, `/storage/v1/`
e `/realtime/v1/`. A API acessará esses serviços por `SUPABASE_INTERNAL_URL`.

O limite do Nginx é apenas a primeira barreira. A futura rota de upload também validará tamanho, tipo, assinatura, estrutura e quantidade de versões na aplicação.

## 6. Banco e migrações

O arquivo `sgtca_infraestrutura.sql` é um bootstrap legado destrutivo e está bloqueado por padrão. Nunca o use para atualizar um banco existente.

Para cada migração em `database/migrations/`:

1. faça e valide um backup;
2. aplique primeiro em homologação;
3. execute os testes;
4. revise o plano de rollback;
5. aplique em produção dentro de uma janela controlada;
6. registre responsável, horário e resultado.

## 7. Verificação operacional

```bash
curl --fail https://sgtca.suaescola.edu.br/api/health/live
curl --fail https://sgtca.suaescola.edu.br/api/health/ready
journalctl -u sgtca-api --since today
```

- `/live` confirma que o processo responde;
- `/ready` confirma que a dependência principal está acessível;
- falha em `/ready` deve retirar a instância de tráfego, mas não provocar reinícios contínuos sem diagnóstico.

## 8. Checklist antes da produção

- HTTPS válido e renovação testada;
- firewall permitindo somente as portas necessárias;
- API escutando apenas em `127.0.0.1`;
- `TRUST_PROXY=1` somente porque existe um Nginx local confiável;
- CORS limitado ao domínio real;
- service role fora do diretório público;
- MFA habilitado para coordenação;
- migrações aplicadas em homologação;
- backup externo e restauração testados;
- logs sem tokens, documentos ou conteúdo de comentários;
- alertas de disco, RAM, fila e backup configurados;
- teste de carga realizado antes das inscrições.
