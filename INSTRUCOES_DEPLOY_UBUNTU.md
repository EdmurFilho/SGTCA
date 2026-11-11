# Implantação segura do SGTCA no Ubuntu

**Atualização documental: 02/11/2026.** Estado operacional não verificado nesta revisão; modelos e comandos exigem homologação antes de qualquer uso oficial.

> **Revisão de segurança de 23/09/2026:** o exemplo da seção 5 foi substituído por um proxy integral para o Express, sem `root`, `alias` ou `try_files` apontando para o repositório. O arquivo é um modelo local ainda não homologado em Nginx ou TLS externo. Consulte os itens A01 e A09 das [Diretrizes de segurança e LGPD](./DIRETRIZES_SEGURANCA_E_LGPD.md). Antes de qualquer liberação, cumpra o checklist da seção 10 das diretrizes e selecione uma versão LTS de Node ainda suportada.

Este guia é um modelo pendente de homologação operacional, não uma implantação aprovada. Consulte o [estado atual e handoff](./docs/ESTADO_ATUAL_SGTCA.md). Nenhum comando foi executado nesta revisão documental. P1–P7 local não autoriza publicação, infraestrutura remota ou descarte de dados reais.

Este guia descreve a topologia inicial recomendada: Nginx público, API Node.js restrita ao localhost e Supabase self-hosted. Não há modo de produção suportado sem a API, pois as mutações críticas precisam passar pela autorização e validação do servidor.

## 1. Requisitos

- Ubuntu LTS atualizado;
- Node.js 24 LTS, atualizado dentro dessa série; não instalar uma versão sem suporte apenas porque seu número é maior;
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
SERVE_STATIC=true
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

O worker de documentos tem implementação local separada da API; provisionamento, credenciais e agendamento exigem homologação. Consulte os modelos de inspeção e conversão em infrastructure/. DOCX não está aprovado no fluxo produtivo e imagens/base vencidas não habilitam processamento.

## 5. Nginx e HTTPS

Use o modelo versionado em [`deploy/nginx/sgtca.conf`](./deploy/nginx/sgtca.conf) como ponto de partida para `/etc/nginx/sites-available/sgtca`. Ele encaminha **todas** as rotas ao Express em `127.0.0.1:3001`; o Nginx não lê arquivos da aplicação e não publica a raiz do repositório. A lista explícita do Express continua sendo a única fronteira para páginas e assets.

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name REPLACE_WITH_FQDN;

    ssl_certificate /etc/ssl/sgtca/REPLACE_WITH_FULLCHAIN.pem;
    ssl_certificate_key /etc/ssl/sgtca/REPLACE_WITH_PRIVATE_KEY.pem;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 5s;
        proxy_read_timeout 30s;
    }
}
```

Substitua todos os valores `REPLACE_WITH_*` conforme o domínio, a autoridade certificadora e a política TLS aprovados pela instituição. O arquivo versionado inclui também o redirecionamento HTTP para HTTPS, limites e cabeçalhos encaminhados. `TRUST_PROXY=1` só é correto enquanto houver exatamente um proxy confiável entre o cliente e o Express, e a API deve continuar vinculada a `127.0.0.1`.

Antes de recarregar um servidor, valide a configuração completa com `sudo nginx -t` e teste pela URL externa: login, rotas curtas, assets, `/api/health/live`, cabeçalhos, HTTPS e respostas 403/404 para sentinelas internas. Este repositório não executou `nginx -t`, não instalou nem recarregou Nginx e não homologou certificado ou rede externa.

No virtual host público do Supabase, publique somente as rotas de autenticação
necessárias ao navegador. Bloqueie acesso externo a `/rest/v1/`, `/storage/v1/`
e `/realtime/v1/`. A API acessará esses serviços por `SUPABASE_INTERNAL_URL`.

Os fluxos principais atuais entregam bytes privados pela API autenticada. Homologar todos os consumidores antes de bloquear a borda real; Auth/Storage reais e URL externa ainda não foram homologados. O modelo não prova configuração implantada.

A preparação atual aceita PDF até 15 MiB com quarentena e confirmação separadas. DOCX permanece pendente; o ensaio real do conversor não gerou PDF. O limite do Nginx não substitui validação, inspeção e autorização.

## 6. Banco e migrações

O arquivo `sgtca_infraestrutura.sql` é um bootstrap legado destrutivo e está bloqueado por padrão. Nunca o use para atualizar um banco existente.

Há 47 migrações na fonte; 045–047 aplicadas estão congeladas. Inventarie versões e hashes antes de aplicar incrementais pendentes. O último ensaio de entrega oficial ainda tem falha local. Para cada migração pendente em `database/migrations/`:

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
- Nginx sem `root`, `alias` ou `try_files` para a raiz do repositório;
- `TRUST_PROXY=1` somente porque existe um Nginx local confiável;
- CORS limitado ao domínio real;
- service role fora do diretório público;
- MFA habilitado para coordenação;
- migrações aplicadas em homologação;
- backup externo e restauração testados;
- logs sem tokens, documentos ou conteúdo de comentários;
- alertas de disco, RAM, fila e backup configurados;
- teste de carga realizado antes das inscrições.
