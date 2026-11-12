# ROLLBACK — como desfazer cada etapa do SGTCA (teste)

Princípio: desfazer mexe **só** em coisas `sgtca`. Nunca `prune` global, nunca contêiner fora de `sgtca-*`, nunca
reiniciar o daemon Docker. Depois de qualquer reversão: `server-mode check autoplant` (0 falhas) e
`sudo ss -tulpn` sem portas novas.

| Etapa | Desfazer | Observação |
|---|---|---|
| 3 — stack `sgtca-sb` | `sudo systemctl stop sgtca-sb.service`; `sudo docker-compose -p sgtca-sb -f /srv/sgtca/infra/compose/sgtca-sb.yml --env-file /etc/sgtca/supabase.env down -v`; `sudo rm -rf /srv/sgtca/volumes/db/data` e `/srv/sgtca/volumes/storage/*` | Imagem `supabase/postgres:17…` pode ser removida por nome exato (`docker image rm`), as demais tags são compartilhadas com o AutoPlant: **não remover**. |
| 4 — banco | `sudo sgtca-db restore-app /srv/sgtca/backups/predeploy/baseline.dump` ou recriar a etapa 3 do zero | Papéis `sgtca_*` são do cluster do SGTCA (não do AutoPlant). |
| 5 — worker | `sudo systemctl stop sgtca-worker.service`; `sudo docker-compose -p sgtca-worker -f /srv/sgtca/infra/compose/sgtca-worker.yml --env-file /etc/sgtca/worker-image.env down -v`; `docker image rm sgtca-document-worker:<tag>` | O volume `sgtca-clamav-db` sai com `down -v`. |
| 6 — API | `sudo systemctl disable --now sgtca-api.service` | — |
| 6b — deploy automático | `sudo systemctl disable --now sgtca-deploy.timer`; `sudo sgtca-deploy --rollback` (volta o link `current` para a release anterior, sem tocar no banco) | Para voltar também o banco: `sudo sgtca-db restore-app /srv/sgtca/backups/predeploy/<arquivo>.dump` com a API parada. |
| 7 — rotinas | `sudo systemctl disable --now sgtca-archive-cleanup.timer sgtca-docx-cleanup.timer` | — |
| 8 — túnel | `sudo sgtca-tunnel stop` | Transitório: não sobrevive a reboot. |
| 9 — backup | `sudo systemctl disable --now sgtca-backup.timer sgtca-backup-verify.timer` | Backups ficam em `/srv/sgtca/backups` até remoção manual. |
| Tudo | `sudo systemctl stop sgtca.target`; `sudo systemctl disable sgtca.target sgtca-boot-guard.service` e, se for remover de vez, cada etapa acima em ordem inversa; `sudo rm /etc/systemd/system/sgtca* /usr/local/sbin/sgtca-*`; `sudo systemctl daemon-reload` | `/etc/sgtca`, `/srv/sgtca`, `/opt/sgtca` e o usuário `sgtca` foram criados pelo dono (etapas 1–2). |

## Reversão automática do deploy (o que o `sgtca-deploy` faz sozinho)

1. Falha em install/testes/varredura de segredos/ensaio → nada muda em produção; o commit fica marcado como falho.
2. Falha ao aplicar migração → `restore-app` do `pg_dump` de pré-deploy; release anterior mantida.
3. Falha na fumaça (`/health` ou `/version` ≠ sha) → link volta à release anterior, banco restaurado do dump se houve
   migração, worker volta à imagem anterior se foi reconstruído, API reiniciada e fumaça conferida de novo.
4. Tudo registrado em `/var/log/sgtca-deploy.log`. Se a restauração falhar, o log diz "intervenção do dono
   necessária": pare o SGTCA (`sudo systemctl stop sgtca.target`) e restaure manualmente o dump indicado.
