# RUNBOOK — SGTCA no servidor Oracle (TESTE)

Servidor de **teste**, só com dados **fictícios**. AutoPlant e Minecraft têm prioridade: se algo ameaçar os dois,
pare e desfaça (ver `ROLLBACK.md`). Cada etapa só começa com aprovação explícita do dono.

## Regras rápidas

- Portas do SGTCA só em `127.0.0.1`: API `3100`, Kong `18000`, Postgres `15432`. Nada em `0.0.0.0`, nenhuma regra nova
  no UFW, no iptables ou na Oracle.
- Nunca: `docker system/image/volume/network prune`, `docker rm/stop/kill` fora de `sgtca-*`, reiniciar o daemon
  Docker, `docker-compose config`, `cat` em `.env`, `docker inspect` sem `--format`, `pm2 show/env`, `ps aux`.
- Não tocar: `/home/ubuntu/supabase`, contêineres `supabase-*`, `mosquitto`, PM2 `autoplant-mqtt-bridge`,
  `/home/ubuntu/server-mode`, `/usr/local/bin/server-backup`, `/srv/minecraft`, firewall, `/etc/ssh`, fuso/horário.
- Compose: sempre o binário `docker-compose` (v5.1.4) com `-p sgtca-sb` ou `-p sgtca-worker`.
- Antes e depois de cada etapa: `server-mode check autoplant` (0 falhas).

### Como enviar e rodar comandos (PowerShell do dono)

Comandos de mais de uma linha vão num `.sh` com finais **LF** (o `.gitattributes` força LF em `deploy/**`):

```powershell
scp -i $HOME\.ssh\<chave> .\etapa.sh ubuntu@204.216.146.115:/tmp/
ssh -i $HOME\.ssh\<chave> -o BatchMode=yes -o ConnectTimeout=15 ubuntu@204.216.146.115 'bash /tmp/etapa.sh'
```

Não use `Get-Content | ssh` (acrescenta CRLF). Use só aspas simples no comando remoto.

## Onde fica cada coisa

| O quê | Onde | Dono/modo |
|---|---|---|
| Definições revisadas (compose, kong, lista de infra, Dockerfile do worker, imagens) | `/srv/sgtca/infra/` | root:root 0755 (arquivos 0644) |
| Scripts do servidor | `/usr/local/sbin/sgtca-*` | root:root 0755 |
| Unidades systemd | `/etc/systemd/system/sgtca*` | root:root 0644 |
| Segredos do Supabase do SGTCA | `/etc/sgtca/supabase.env` | root:root 0600 |
| Ambiente da API | `/etc/sgtca/sgtca.env` | root:sgtca 0640 |
| Ambiente do worker | `/etc/sgtca/worker.env` | root:root 0600 |
| Imagem do worker (não secreto) | `/etc/sgtca/worker-image.env` | root:root 0644 |
| Ambiente das rotinas | `/etc/sgtca/maintenance.env` | root:sgtca 0640 |
| Deploy: configuração (não secreta), deploy key, known_hosts | `/etc/sgtca/deploy.conf`, `deploy_key`, `github_known_hosts` | root:root 0644 / 0600 / 0644 |
| Destinatário age do backup (chave PÚBLICA) | `/etc/sgtca/backup-recipient.txt` | root:root 0644 |
| URL do túnel (some no reboot) | `/run/sgtca/tunnel.env` | root:sgtca 0640 |
| Releases / release ativa / Node e pnpm | `/opt/sgtca/releases/<sha>`, `/opt/sgtca/current`, `/opt/sgtca/runtime` | root (só `node_modules/` de sgtca-build) / link / root |
| Dados do banco e do Storage | `/srv/sgtca/volumes/db/data`, `/srv/sgtca/volumes/storage` | (contêineres) |
| Backups | `/srv/sgtca/backups/daily/<UTC>/` e `/srv/sgtca/backups/predeploy/` | root 0700 |
| Logs | `journalctl -u sgtca-api` (e demais unidades), `/var/log/sgtca-deploy.log`, `docker logs sgtca-<nome>` (10 MB × 3) | — |

Conferir segredo **sem mostrar**: `sudo test -s /etc/sgtca/sgtca.env && sudo stat -c '%U:%G %a' /etc/sgtca/sgtca.env`.

## Operação do dia a dia

```bash
sudo systemctl start sgtca.target        # liga tudo (recusa se o modo não for study)
sudo systemctl stop sgtca.target         # desliga tudo (stack, worker, API, timers, túnel)
systemctl list-units 'sgtca*' --all
docker ps --filter name=^sgtca- --format '{{.Names}} {{.Status}}'
docker stats --no-stream $(docker ps -q --filter name=^sgtca-)
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3100/health
curl -s http://127.0.0.1:3100/version
sudo sgtca-tunnel start | status | stop  # acesso de teste sob demanda (URL nova a cada início)
sudo sgtca-deploy --status
```

### Antes de entrar no modo Minecraft (obrigatório)

```bash
sudo sgtca-tunnel stop
sudo systemctl stop sgtca.target
docker ps --filter name=^sgtca- -q | wc -l     # deve ser 0
server-mode apply minecraft --apply
```

A guarda de modo impede que o SGTCA suba fora de `study` (unidades com `ExecCondition=+sgtca-mode-guard`;
`sgtca-boot-guard.service` para contêineres `sgtca-*` religados pelo Docker no boot). Ao voltar para `study`:
`sudo systemctl start sgtca.target`.

### Deploy

- Automático: `sgtca-deploy.timer` consulta a branch `test` a cada 5 min. Commit só de aplicação → publicado sozinho
  (testes como `sgtca`, ensaio das migrações, `pg_dump`, migração, troca de link, fumaça, reversão automática).
- Commit que toca infraestrutura (`/srv/sgtca/infra/infra-paths.txt`) → **PAUSA** e registra
  "aguardando aprovação do dono" em `/var/log/sgtca-deploy.log`. Para aprovar:
  1. revisar o diff (`git diff <publicado>..<sha> -- deploy infrastructure ...`);
  2. copiar para `/srv/sgtca/infra/` só o que foi revisado (e reinstalar unidades/scripts se mudaram);
  3. `sudo sgtca-deploy --approve <sha-de-40>`.
- Migração NOVA (`database/migrations/**`) também pausa por padrão: as migrações rodam como superusuário do banco do
  SGTCA. Revise o SQL e aprove; para automatizar, o dono pode pôr `SGTCA_AUTO_MIGRATIONS=yes` em `deploy.conf`
  (ensaio, `pg_dump` e restauração automática continuam valendo).
- Commit com link simbólico ou submódulo é recusado.
- Nunca gere release com `git archive` no Windows: com `core.autocrlf=true` o arquivo sai em CRLF e os checksums das
  migrações deixam de bater com o repositório (aconteceu na Etapa 4; banco de teste recriado na 6b). As releases vêm
  só do espelho do servidor (`sgtca-deploy`).
- Commit que falhou não é tentado de novo automaticamente; corrija com um commit novo ou aprove explicitamente.
- Rollback manual (código, sem mexer no banco): `sudo sgtca-deploy --rollback`.

---

## Etapa 3 — stack `sgtca-sb` mínimo

**Impacto:** ~2,8 GB de limite de RAM somados (uso real menor), ~1,5 GB de disco (só a imagem do Postgres 17 é nova;
kong/gotrue/postgrest/storage reaproveitam as tags já baixadas). Nenhuma porta pública.

1. Ajuste de donos e usuário de build (proposta, a aprovar — impede que um processo `sgtca` comprometido ou o
   código de um commit troque arquivos que o root lê ou executa):

   ```bash
   # usuário só para install/testes do deploy: sem login, sem grupo sgtca (não lê /etc/sgtca), sem docker
   sudo useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin sgtca-build
   sudo chown root:sgtca /srv/sgtca && sudo chmod 0750 /srv/sgtca
   sudo chown root:root /opt/sgtca && sudo chmod 0755 /opt/sgtca      # código sem segredos; releases são do root
   sudo install -d -o root -g root -m 0755 /srv/sgtca/infra /srv/sgtca/infra/compose /srv/sgtca/infra/compose/volumes/db \
        /var/cache/sgtca-build /opt/sgtca/releases
   sudo install -d -o sgtca-build -g sgtca-build -m 0700 /var/cache/sgtca-build/home /var/cache/sgtca-build/pnpm-store
   sudo install -d -o root -g root -m 0700 /srv/sgtca/volumes /srv/sgtca/volumes/db /srv/sgtca/volumes/storage \
        /srv/sgtca/backups /srv/sgtca/deploy /srv/sgtca/rehearsal
   ```

   Rede: conferir que `sgtca-net` existe com 172.29.0.0/24 e não colide com a do AutoPlant
   (`docker network inspect --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}' sgtca-net supabase_default`
   → `172.29.0.0/24` e `172.18.0.0/16`). Se não existir: `docker network create --subnet 172.29.0.0/24 sgtca-net`.

2. Copiar os arquivos revisados do repositório (via `scp` para `/tmp/sgtca-infra/` e depois):

   ```bash
   sudo install -m 0644 /tmp/sgtca-infra/compose/sgtca-sb.yml /tmp/sgtca-infra/compose/sgtca-worker.yml \
        /tmp/sgtca-infra/compose/kong.yml /srv/sgtca/infra/compose/
   sudo install -m 0644 /tmp/sgtca-infra/compose/volumes/db/roles.sql /tmp/sgtca-infra/compose/volumes/db/jwt.sql \
        /srv/sgtca/infra/compose/volumes/db/
   sudo install -m 0644 /tmp/sgtca-infra/infra-paths.txt /srv/sgtca/infra/
   sudo install -m 0755 /tmp/sgtca-infra/sbin/sgtca-* /usr/local/sbin/
   sudo install -m 0644 /tmp/sgtca-infra/systemd/sgtca* /etc/systemd/system/
   sudo install -m 0640 -o root -g sgtca /tmp/sgtca-infra/env/sgtca.env.example /etc/sgtca/sgtca.env
   sudo install -m 0640 -o root -g sgtca /tmp/sgtca-infra/env/maintenance.env.example /etc/sgtca/maintenance.env
   sudo install -m 0600 -o root -g root /tmp/sgtca-infra/env/worker.env.example /etc/sgtca/worker.env
   sudo systemctl daemon-reload
   rm -rf /tmp/sgtca-infra
   ```

3. Segredos novos (gerados no servidor, nunca exibidos): `sudo sgtca-gen-secrets`.
4. Conferir a arquitetura da imagem do banco antes de baixar:
   `docker manifest inspect supabase/postgres:17.11.0.019 | grep -c arm64` (≥ 1).
5. Subir **só** o stack: `sudo systemctl start sgtca-sb.service` (equivale a `docker-compose -p sgtca-sb ... up -d --wait`).

**Verificar:**

```bash
server-mode check autoplant
sudo docker-compose -p sgtca-sb -f /srv/sgtca/infra/compose/sgtca-sb.yml --env-file /etc/sgtca/supabase.env ps
curl -s -o /dev/null -w 'auth %{http_code}\n' http://127.0.0.1:18000/auth/v1/health   # 401 sem apikey = Kong ok
docker exec sgtca-auth wget -qO- http://127.0.0.1:9999/health >/dev/null && echo 'auth ok'
docker exec sgtca-storage wget -qO- http://127.0.0.1:5000/status >/dev/null && echo 'storage ok'
sudo ss -tlnp | grep -E ':(3100|18000|15432)\b'      # só 127.0.0.1
docker stats --no-stream $(docker ps -q --filter name=^sgtca-)
```

**Desfazer:** `sudo systemctl stop sgtca-sb.service` e
`sudo docker-compose -p sgtca-sb -f /srv/sgtca/infra/compose/sgtca-sb.yml --env-file /etc/sgtca/supabase.env down -v`
(e `sudo rm -rf /srv/sgtca/volumes/db/data /srv/sgtca/volumes/storage/*` para recomeçar do zero).

## Etapa 4 — banco

1. Runtime Node 24 arm64 + pnpm 11.19.0 em `/opt/sgtca/runtime` (tarball oficial do nodejs.org conferido pelo
   `SHASUMS256.txt`; pnpm com `npm install --global --prefix /opt/sgtca/runtime/pnpm --ignore-scripts pnpm@11.19.0`).
2. Primeira release: feita pelo próprio `sgtca-deploy --approve <sha>` depois da Etapa 6b; até lá, manual com o
   mesmo formato (`git archive` em `/opt/sgtca/releases/<sha>`, `REVISION`, tudo do root e só leitura para os demais,
   `node_modules/` de `sgtca-build`).
3. Bootstrap no banco vazio (supabase_admin; o `postgres` do Supabase não é superusuário):
   `sudo sgtca-db bootstrap /opt/sgtca/releases/<sha> --banco-vazio`.
   O ensaio prévio é obrigatório: `sudo sgtca-db ledger-init`, `sudo sgtca-db dump .../pre-bootstrap.dump` e
   `sudo sgtca-db rehearse /opt/sgtca/releases/<sha> <dump>` (PG 17 limpo com só auth/storage do dump + instalação
   completa; e cópia do banco, que sem o esquema sgtca também ensaia a instalação completa).
4. Logins dedicados (`sgtca_api_login`, `sgtca_worker_login`, `sgtca_maint_login`; cada um membro só do seu papel,
   NOINHERIT, sem senha exibida): `sudo sgtca-db create-logins`.
5. Buckets privados: `documentos-tca` vem da migração 003; `acervo-tca` NÃO vem de migração e é criado à parte
   (privado, 15 MiB, só `application/pdf`): `INSERT INTO storage.buckets (id, name, public, file_size_limit,
   allowed_mime_types) VALUES ('acervo-tca','acervo-tca',FALSE,15728640,ARRAY['application/pdf']) ON CONFLICT DO NOTHING;`
6. Dump de linha de base: `sudo sgtca-db dump /srv/sgtca/backups/predeploy/baseline.dump`.

**Verificar:** `sudo sgtca-db status /opt/sgtca/releases/<sha>` (nenhuma pendente) e

```bash
sudo sgtca-db fingerprint                      # contagens por esquema; ledger:65
```

(papéis `sgtca_*`, grants e funções SECURITY DEFINER conferidos pela suíte do repositório em PG 17 local.)

**Desfazer:** `sudo sgtca-db restore-app /srv/sgtca/backups/predeploy/baseline.dump`, ou recriar o stack do zero
(Etapa 3 → desfazer).

## Etapa 5 — processador de documentos

1. Conferir o digest do ÍNDICE multi-arch do ClamAV (não o de uma variante amd64):
   `docker buildx imagetools inspect clamav/clamav:1.4.6-debian13-slim` → deve listar `linux/arm64` e o índice
   `sha256:aedee9da…ae9de` usado no compose e no `sgtca-build-worker`.
2. Fixar a imagem do Node do build por digest do índice em `/srv/sgtca/infra/images.env`
   (`deploy/images.env.example`).
3. Copiar `infrastructure/document-worker/Dockerfile` e `Dockerfile.dockerignore` revisados para
   `/srv/sgtca/infra/document-worker/`.
4. `sudo sgtca-build-worker /opt/sgtca/releases/<sha>` (grava `/etc/sgtca/worker-image.env`).
5. `sudo systemctl start sgtca-worker.service` (sobe `sgtca-freshclam` e `sgtca-worker`).

**Verificar:** assinaturas com menos de 24 h
(`docker exec sgtca-worker /usr/local/bin/sgtca-inspector-info` → `databaseTimestamp`), EICAR detectado e PDF
limpo aprovado com dados fictícios (fluxo de envio pela API), `docker logs --tail 50 sgtca-worker` sem segredos.
DOCX continua desligado (`DOCX_PREPARATION_ENABLED=false`).

**Desfazer:** `sudo systemctl stop sgtca-worker.service`,
`sudo docker-compose -p sgtca-worker -f /srv/sgtca/infra/compose/sgtca-worker.yml --env-file /etc/sgtca/worker-image.env down -v`,
`docker image rm sgtca-document-worker:<tag>`.

## Etapa 6 — API

`sudo ln -sfn /opt/sgtca/releases/<sha> /opt/sgtca/current && sudo systemctl start sgtca-api.service`

**Verificar:** `curl -s http://127.0.0.1:3100/health` → `{"status":"ok"}`; `/version` → sha;
`journalctl -u sgtca-api -n 100` sem segredos; `systemctl show sgtca-api -p User -p MemoryMax`.
**Desfazer:** `sudo systemctl disable --now sgtca-api`.

### Limite por endereço (`RATE_LIMIT_IP_CEILING`)

Teto de pedidos à API a cada 15 min por endereço de origem, somando todo mundo atrás dele (rede de segurança
contra enxurrada; cada conta continua limitada a 300 a cada 15 min). Uma escola inteira costuma sair por **um único
endereço** (NAT), e o 429 do teto vale para todos ali, inclusive a confirmação da inscrição.

- **Conta (F2-R2):** no pior caso da abertura das inscrições, cada aluno parado 15 min na tela de escolha faz até
  ~95 pedidos (F2-H §4). **Regra: `RATE_LIMIT_IP_CEILING` >= 150 x alunos que podem estar atrás do mesmo endereço
  na abertura** (95 com folga de ~1,5x).
- **Padrão 100000** (sem a variável): cobre 600 alunos com folga (600 x 95 = 57000). Exemplos: 800 alunos → 120000;
  1000 → 150000; o máximo aceito é 200000 (~1300 alunos). Acima disso, a escola precisa sair por mais de um endereço.
- **Ajustar:** em `/etc/sgtca/sgtca.env`, `RATE_LIMIT_IP_CEILING=<valor>`; depois `sudo systemctl restart sgtca-api`.
  Valor fora de 300 a 200000 impede a API de subir (`journalctl -u sgtca-api` diz o motivo).
- **Conferir antes da primeira abertura real:** quantos alunos da maior escola estarão na rede dela na hora, e o
  cabeçalho `RateLimit` de `curl -s -D - http://127.0.0.1:3100/api/config -o /dev/null` (mostra `limit=<teto>`).
- `TRUST_PROXY` precisa estar certo (aqui, `1`): sem ele, todos os pedidos parecem vir do túnel e dividem um teto só.

## Etapa 6b — deploy automático

1. Deploy key SOMENTE LEITURA (gerada no servidor; só a parte pública vai para o GitHub → Settings → Deploy keys,
   sem "Allow write access"):
   `sudo ssh-keygen -t ed25519 -N '' -C sgtca-deploy-readonly -f /etc/sgtca/deploy_key` e
   `sudo cat /etc/sgtca/deploy_key.pub` (pública; pode ser exibida).
2. known_hosts do GitHub conferido contra as impressões digitais publicadas pelo GitHub:
   `ssh-keyscan -t ed25519 github.com | sudo tee /etc/sgtca/github_known_hosts` e
   `ssh-keygen -lf /etc/sgtca/github_known_hosts`.
3. `sudo install -m 0644 deploy.conf.example /etc/sgtca/deploy.conf` (ajustar) e criar a branch `test` no GitHub.
4. `sudo sgtca-deploy --approve <sha-atual>`; depois `sudo systemctl enable --now sgtca-deploy.timer`.

**Verificar:** commit inócuo publicado sozinho; commit que quebra `/health` revertido sozinho; commit que altera
Dockerfile/compose PAUSA; `/version` mostra o sha (`tail -n 50 /var/log/sgtca-deploy.log`).
**Desfazer:** `sudo systemctl disable --now sgtca-deploy.timer`; `sudo sgtca-deploy --rollback`.

## Etapa 7 — rotinas

Duas rotinas com o login de manutenção:

| Timer | Quando (São Paulo) | UTC | Script |
|---|---|---|---|
| `sgtca-archive-cleanup.timer` | todo dia 00:05 | 03:05 | `cleanup-archive-files.cjs` (retiradas vencidas às 00:00 + limpeza) |
| `sgtca-docx-cleanup.timer` | todo dia 01:30 | 04:30 | `cleanup-docx-derivatives.cjs` |

A terceira (`reconcile-document-blocks.cjs`) **não se aplica** à opção B: ela reconcilia bloqueios de contêineres
`docker run` que o worker em contêiner não cria; no modo `container` ela sai com `nao_aplicavel` sem tocar o banco.

`sudo systemctl enable --now sgtca-archive-cleanup.timer sgtca-docx-cleanup.timer`;
verificar `systemctl list-timers 'sgtca*'` e execução manual `sudo systemctl start sgtca-archive-cleanup.service`
(`journalctl -u sgtca-archive-cleanup -n 20` → JSON de contagens). Desfazer: `disable --now` dos timers.

## Etapa 8 — túnel sob demanda

Instalar `cloudflared` linux-arm64 (pacote oficial `.deb` da Cloudflare, conferindo o checksum) em
`/usr/local/bin/cloudflared`, **sem** `cloudflared service install`. `sudo sgtca-tunnel start` → URL
`https://<aleatório>.trycloudflare.com`. Verificar acesso pela URL e, de fora, que nenhuma porta nova abriu
(`sudo ss -tulpn` igual ao de antes; UFW e Security List intocados). Desfazer: `sudo sgtca-tunnel stop`.

## Etapa 9 — backup

`sudo apt-get install -y age zstd`; colocar a chave **pública** age do dono em `/etc/sgtca/backup-recipient.txt`
(a privada fica só no PC do dono). `sudo systemctl start sgtca-backup-verify.service` (backup + restauração em
banco descartável com paridade estrutural). Habilitar `sgtca-backup.timer` (23:30 SP) e
`sgtca-backup-verify.timer` (sábado 22:00 SP).

Trazer um conjunto (cifrado) para o PC do dono — o Windows não tem `rsync`; cópia temporária na home do ubuntu + `scp`:

```bash
# no servidor
sudo bash -c 'd=$(ls -1d /srv/sgtca/backups/daily/20*Z | tail -n1); install -d -o ubuntu -g ubuntu -m 0700 ~ubuntu/sgtca-backup-pull; install -o ubuntu -g ubuntu -m 0600 "$d"/* ~ubuntu/sgtca-backup-pull/'
```

```powershell
# no PC
scp -i $HOME\.ssh\<chave> "ubuntu@204.216.146.115:sgtca-backup-pull/*" .\backup\
ssh -i $HOME\.ssh\<chave> ubuntu@204.216.146.115 'rm -rf ~/sgtca-backup-pull'
age -d -i $HOME\sgtca-backup-age.key -o db.dump .\backup\db.dump.age   # depois pg_restore num PG 17 local
```

## Etapa 10 — observação (48–72 h)

Testes funcionais com dados fictícios. Parar o SGTCA (`sudo systemctl stop sgtca.target`) se a RAM disponível ficar
abaixo de 3 GB (`free -g`), o disco livre abaixo de 15 % (`df -h /`) ou surgir qualquer custo no Cost Analysis.

## Contas iniciais e de teste (migração 066)

Depois da 066 publicada, as contas do dia a dia são criadas pela secretaria em **Contas de usuários** (`/accounts`)
e as funções são concedidas pelo gestor de permissões em **Gestão de acessos** (`/access-admin`). Para a primeira
conta de gestão (quando ainda não existe ninguém para usar essas telas) e para contas de teste, use o script root:

```bash
sudo install -m 0755 /tmp/sgtca-infra/sbin/sgtca-admin-conta /usr/local/sbin/
sudo sgtca-admin-conta criar --email coordenacao.teste@example.test --nome "Coordenação Teste" --tipo admin \
  --rotulo COORDENACAO_TESTE --primeiro-gestor --funcao coordenacao --motivo "Conta fictícia para o teste completo"
```

- A senha temporária **não aparece na tela**: fica em `/etc/sgtca/usuarios-teste.env` (root, 0600) como
  `<ROTULO>_SENHA`. Leia com `sudo grep COORDENACAO_TESTE_ /etc/sgtca/usuarios-teste.env` e troque no primeiro login
  (a aplicação obriga).
- Sem `SGTCA_CONTA_REAL=sim`, o script só aceita e-mails `@example.test/.com/.org` (dados fictícios).
- `--primeiro-gestor` só funciona se ainda não houver gestor de permissões; `--funcao` concede funções globais
  (`coordenacao`, `secretaria`, `gestor_permissoes`, `administrador_tecnico`). Funções por turma/campanha são
  concedidas na tela de Gestão de acessos.
- Se o banco recusar, o usuário recém-criado no Auth é apagado (compensação) e nada fica gravado.

## Pedido de dados de conta desativada (LGPD, migração 069)

O titular baixa os próprios dados em **Meus dados** (`/my-data`). Conta desativada não entra no sistema; se o titular
pedir os dados: a secretaria reativa a conta em **Contas de usuários** (justificativa "Pedido de acesso aos dados —
LGPD"), gera senha temporária, o titular entra, troca a senha, baixa o arquivo, e a secretaria desativa de novo.
Tudo fica registrado na auditoria. O SGTCA não guarda documentos nem dados de identidade dos alunos.

## Verificação em duas etapas (migração 070)

- Obrigatória para contas de equipe (tipo admin ou funções coordenação, secretaria, gestor de permissões,
  administrador técnico, auditoria). **Exceção (072, decisão do dono em 13/11/2026):** conta cujas funções de equipe
  são só coordenação e/ou secretaria fica dispensada; quem acumula outra função de equipe continua obrigado, e quem
  cadastrou o aplicativo por vontade própria continua precisando dele. No primeiro acesso depois da senha, a pessoa é levada a `/mfa` para cadastrar
  um aplicativo autenticador (TOTP). O Auth lê `GOTRUE_MFA_TOTP_*` do `sgtca-sb.yml` (recriar só o contêiner `auth`).
- Perdeu o celular: o gestor de permissões usa "Redefinir verificação" na Gestão de acessos (contas de equipe) ou a
  secretaria em Contas de usuários (contas comuns). As sessões abertas da pessoa são encerradas.
- Emergência (ninguém da equipe consegue entrar): desligar temporariamente e religar logo depois (fica na auditoria):
  `sudo sgtca-admin-conta mfa-equipe desligar --motivo "..."` … `sudo sgtca-admin-conta mfa-equipe ligar --motivo "..."`.

## Validade do token de login: 15 minutos (fase de testes, 13/11/2026)

O token de acesso passou de 60 para 15 minutos (`JWT_EXP=900`); o navegador renova sozinho com o token de
atualização, então quem usa não percebe, e um token roubado vale por menos tempo. Em servidor já instalado o valor
vem de `/etc/sgtca/supabase.env` (o padrão do compose só vale se a variável faltar). Para aplicar:

```bash
sudo sed -i 's/^JWT_EXP=.*/JWT_EXP=900/' /etc/sgtca/supabase.env
sudo systemctl restart sgtca-sb.service   # recria auth/rest com o novo valor; sessões abertas continuam
```

Para produção, reavaliar (ex.: sessão em cookie HttpOnly no lugar do token no navegador).

## Painel administrativo (migração 071)

Desenho aprovado pelo dono e pelo professor especialista (13/11/2026). Endereço: `/painel` no domínio do SGTCA.

Instalação (infraestrutura, uma vez):
```bash
sudo install -m 0755 /tmp/sgtca-infra/sbin/sgtca-painel /tmp/sgtca-infra/sbin/sgtca-painel-agente /usr/local/sbin/
sudo install -m 0644 /tmp/sgtca-infra/systemd/sgtca-painel-agente.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now sgtca-painel-agente.timer
```

Uso:
1. Quem pode: conta de equipe (tipo admin) com função **administrador técnico** ou **gestor de permissões**, com
   verificação em duas etapas.
2. Liberar: `sudo sgtca-painel liberar --conta EMAIL --minutos 60` (5–240). O código de ativação aparece **só nesse
   terminal**; entregue à pessoa por canal privado. Ela entra no SGTCA, abre `/painel` e digita o código. O navegador
   que ativar fica vinculado (um dispositivo por conta); 5 códigos errados cancelam a liberação.
3. Ações de risco (aprovar deploy, reiniciar API/processador, excluir conta): `sudo sgtca-painel risco --conta EMAIL
   --minutos 15` (5–60, só depois da ativação no navegador). Cada ação pede o código do aplicativo autenticador e a
   digitação do nome da ação.
4. Encerrar antes do prazo: `sudo sgtca-painel encerrar --conta EMAIL`; ver quem está liberado: `sudo sgtca-painel status`.

O painel **não executa nada**: grava pedidos. O agente root (`sgtca-painel-agente.timer`, a cada ~20 s) executa só a
lista fechada (backup, verificação de backup, reiniciar API/processador, aprovar deploy), e só se a liberação e o risco
ainda valem e o pedido tem menos de 2 minutos. **Aprovar deploy pelo painel só vale para pausa por migração nova**;
pausa por infraestrutura continua exigindo `sudo sgtca-deploy --approve` no terminal, depois da revisão e cópia para
`/srv/sgtca/infra`. Excluir conta = desativar, anonimizar nome/e-mail e apagar o login (o histórico permanece sem
identificação). Desligar tudo: `sudo systemctl disable --now sgtca-painel-agente.timer`.

Excluir conta, em detalhe: revoga todas as funções (o gatilho do último gestor de permissões continua valendo), encerra
a liberação de painel da conta, substitui nome e e-mail (pseudonimização: o histórico e a auditoria seguem ligados ao
identificador interno), desativa, revoga sessões e apaga o login no Auth; se o Auth falhar, o login é bloqueado e a tela
avisa para repetir.

Situações comuns:
- **Navegador perdeu o vínculo** (limpou dados, outra janela anônima): o painel recusa como "outro dispositivo". Rode
  `sudo sgtca-painel encerrar --conta EMAIL` e depois `liberar` de novo.
- **Pedido preso** (agente parado, servidor reiniciado no meio): o agente marca `falhou` o que ficou `executando` por mais
  de 70 min e `recusado` o que ficou pendente por mais de 2 min. Com o agente parado: `sudo sgtca-painel status` e
  `sudo sgtca-painel pedidos-limpar` (confira antes que nenhuma ação ainda roda).
- **Aprovar deploy**: o agente chama `sgtca-deploy --approve-migration <sha>`, que reclassifica sob a trava e recusa se
  houver qualquer mudança de infraestrutura; o pedido só fica `concluido` se a release publicada for exatamente o sha.

Limite conhecido: o painel protege contra quem tem só a senha ou só o navegador, mas **não** contra quem já controla o
processo da API (ele poderia gravar pedidos como a conta liberada). Por isso a lista é fechada, as ações de risco exigem
ativação pelo terminal e aprovar deploy não cobre infraestrutura.

## Utilitários de administração do servidor de teste

Quatro scripts Python (`/usr/bin/python3 -I`, só biblioteca padrão) vivem em `deploy/sbin/` e são instalados em
`/usr/local/sbin/` (root:root 0755). Todos exigem `sudo`, chamam antes `sgtca-mode-guard` (recusam rodar fora do modo
de teste) e dependem de `sgtca-db` e do contêiner `sgtca-db`. Use `--help` em cada um para a lista atual.

### `sgtca-teste` — limpeza e reversão do METIS de teste
Subcomandos:
- `reset {--simular | --verificar | --aplicar --confirmar | --validar-reversao} [--somente-conjunto]`: zera os dados de uso mantendo
  cadastro, catálogo de funções e configurações estruturais. `--somente-conjunto` também remove contas fora do conjunto
  inicial (`*.teste@example.test`). Fica: contas e logins, funções globais, catálogo de funções e permissões, unidades,
  etapas, séries (114), turmas permanentes e matrículas vigentes (117), termos do acervo e configurações. Sai: ciclos,
  turmas por ciclo e vínculos antigos, campanhas, inscrições, projetos, avisos, prazos, passagens de ano (117), matrículas
  encerradas, funções com escopo local e arquivos do Storage. `--simular` lista o que sai e o que fica.
  **Auditoria:** na limpeza comum (`reset` sem `--somente-conjunto`) a auditoria (`sgtca.eventos_auditoria` e
  `public.eventos_auditoria`) é conservada inteira: é append-only e nenhuma conta é removida, então a FK de ator para
  `usuarios` continua válida; no fim é acrescentado o evento `teste.ambiente_limpo`. Só os modos que removem contas
  (`reset --somente-conjunto` e `contas limpar`) esvaziam a auditoria, por causa dessa FK; neles sobra apenas o
  `teste.ambiente_limpo`. `--simular` informa qual dos dois casos vale.
  **Cadastros anonimizados** pela exclusão oficial (painel ou `sgtca-contas-teste excluir`) não bloqueiam o `reset` nem
  o `contas limpar`: contam como sintéticos, aparecem em `anonimizadas` no plano e são mantidos (o histórico e a
  auditoria apontam para eles). Só vale o formato exato `excluida+<id sem hífens>@sgtca.invalid` do próprio id,
  com a conta inativa e sem nenhum login no Auth; qualquer desvio continua bloqueando.
  Tabela nova numa migração faz o comando recusar até ser classificada no script (e o teste `deploy-scripts` falha).
- `contas limpar {--simular | --verificar | --aplicar --confirmar}`: remove só contas fora do conjunto aprovado (e seus logins/arquivos).
- `reverter --checkpoint metis-reset-XXXXXXXX --confirmar`: substitui os volumes atuais pelo checkpoint.

Proteções: `--simular` só lê e imprime o plano; `--verificar` reconstrói uma cópia descartável e confere o inventário;
`--aplicar` exige `--confirmar`, imprime o que será esvaziado antes do checkpoint, roda sob trava exclusiva
(`/run/sgtca-teste-reset.lock`; `--verificar` também a usa), exige pilha ativa, só aceita contas sintéticas nos
domínios de teste, recusa se o conjunto de tabelas, buckets ou termos do acervo divergir, pausa timers e serviços,
grava um checkpoint privado do root em `/srv/sgtca/backups/metis-reset-*` e confere o resultado (reverte em caso de
divergência). `reverter` exige o nome exato do checkpoint, dono root e `--confirmar`. As linhas únicas do painel
(`sgtca.painel_status`, 071) e da varredura de textos (`sgtca.textos_versao_varredura`, 109) são preservadas e
recriadas se faltarem; sem a da 109 o worker falha com `TEXTOS_VERSAO_VARREDURA_AUSENTE`.

`sgtca-acessos` (exceto `listar`), `sgtca-recuperar-senha` e `sgtca-contas-teste --aplicar` pegam a mesma trava em modo compartilhado e recusam
rodar durante uma limpeza: uma alteração feita entre o dump e a restauração se perderia sem aviso.

### `sgtca-acessos` — funções institucionais
Subcomandos: `listar`, `conceder`, `revogar`, `trocar-funcao`; todos com `--email` e `--escopo
{global,ciclo,turma,campanha}` (+ `--escopo-id UUID` fora do global). `conceder`/`trocar-funcao` usam `--nova CODIGO`,
`revogar`/`trocar-funcao` usam `--antiga CODIGO`, e tudo que altera exige `--motivo` (8 a 1000 caracteres).

Proteções: só contas fictícias (`example.test|com|org`, `metis.teste`); códigos de função validados e distintos; escopo
não global exige `--escopo-id`; alteração numa única transação com trava, com o operador (`SUDO_USER`) e a justificativa
registrados. `listar` é somente leitura.

### `sgtca-recuperar-senha` — recuperação de conta de teste
Uso: `sudo sgtca-recuperar-senha --email CONTA --motivo "texto"`. Gera uma senha temporária, troca no Auth e registra
início e fim no banco com operador e motivo. A senha é gravada num arquivo em `/run` (umask 077); leia com `sudo cat` e
remova depois com `sudo rm --`, como o próprio comando informa.

Proteções: só e-mails `example.(test|com|org)`; motivo de 8 a 1000 caracteres; trava (`/run/sgtca-recuperar-senha.lock`)
contra duas recuperações simultâneas; a senha nunca vai para a saída padrão nem para o log, e o arquivo é apagado se a
operação não chegar ao fim.

### `sgtca-contas-teste` — preparar contas de teste
Instalação junto com os demais (`sudo install -m 0755 /tmp/sgtca-infra/sbin/sgtca-contas-teste /usr/local/sbin/`).
Todo subcomando exige `--motivo` (8 a 1000 caracteres) e um modo: `--simular` (só lê e mostra o plano) ou
`--aplicar --confirmar`.

- `sudo sgtca-contas-teste excluir --email E [--email E ...] --motivo "texto" {--simular | --aplicar --confirmar}`
  `[--permitir-nao-sintetico --repetir-email E ...]`: exclui pelo mesmo efeito da exclusão do painel
  (`painel_excluir_conta`, cadeia 071→111: encerra funções, fecha o painel, anonimiza nome e e-mail, desativa, corta
  sessões, apaga apresentação, frases, guias e vagas garantidas; auditoria `conta.excluida`) e depois apaga o login no
  Auth (`conta.login_excluido`). Se o Auth falhar, o login é bloqueado e a nova execução retoma só o Auth. Nunca exclui
  as contas fixas do `sgtca-teste` (`*.teste@example.test`) nem conta admin ou com função de gestão. E-mail fora dos
  domínios de teste só com `--permitir-nao-sintetico` e o mesmo e-mail repetido em `--repetir-email`. Qualquer e-mail
  recusado cancela o lote inteiro (nada é alterado). Login do cadastro com outro e-mail no Auth é inconsistente e
  recusado. Como a 071, toda função não revogada recebe `revogada_em` (o gatilho do último gestor vale); a conta
  `auditoria` também é protegida. Recusa se uma migração mudar `painel_excluir_conta`: os nomes e o SHA-256 de
  `pg_get_functiondef` de cada camada são conferidos com os valores fixados no script.
- `sudo sgtca-contas-teste definir-senha --email E {--senha-stdin | --senha-arquivo ARQ}`
  `{--troca-obrigatoria | --sem-troca-obrigatoria} [--permitir-privilegiada] --motivo "texto" {--simular | --aplicar --confirmar}`:
  só contas sintéticas. Conta admin ou com função de gestão ou auditoria só com `--permitir-privilegiada`. A senha vem do terminal (sem eco, digitada duas vezes), da entrada padrão (`< arquivo`) ou de um arquivo
  com modo 600 (dono root ou quem chamou o sudo, sem link). Mesmas regras de senha da aplicação. Corta as sessões
  abertas (como o `sgtca-recuperar-senha`) e registra `conta.senha_definida`.
- `sudo sgtca-contas-teste criar-lote --entrada ARQ.json|ARQ.csv [--senhas-saida ARQ] [--sem-troca-obrigatoria]`
  `[--criar-turmas] --motivo "texto" {--simular | --aplicar --confirmar}`: campos `nome,email,papel,etapa,turma` e,
  opcionais, `senha` e `funcoes` (separadas por `;`). Papéis: `aluno`, `professor`, `avaliador`, `admin`,
  `coordenacao`, `secretaria`, `administrador_tecnico`, `auditoria` (os de gestão criam conta admin com a função;
  `gestor_permissoes` só pelo `sgtca-admin-conta --primeiro-gestor`). Aluno exige etapa (código ou nome) e turma
  (`8`, `9`, `1EM`, `2EM`, `3EM`) e é matriculado na turma permanente; se ela faltar, o comando para com o erro, ou a
  cria/reativa com `--criar-turmas`. Entrada com senhas precisa de modo 600. Senhas geradas vão só para o arquivo
  novo de `--senhas-saida` (modo 600, `email,senha`), gravado conta a conta depois de cada COMMIT; leia com
  `sudo cat` e apague depois de entregar. Falha no banco apaga o login recém-criado (compensação).

Proteções: `sudo`, `sgtca-mode-guard`, a conta `admin.teste@example.test` ativa como marca do banco de teste, trava
própria (`/run/sgtca-contas-teste.lock`) e a trava compartilhada da limpeza em `--aplicar`; a chave de serviço é lida
de `/etc/sgtca/supabase.env` só pelo processo e vai apenas no cabeçalho do Kong local; senhas nunca na linha de
comando, na saída ou no banco. Ensaio local: `python3 -I database/tests/contas-teste-local.py` (PostgreSQL 16 local).
