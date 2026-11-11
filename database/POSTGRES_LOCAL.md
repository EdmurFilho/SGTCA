# PostgreSQL local do SGTCA

**Atualização documental: 02/11/2026.** Não foi iniciada conexão nem alterado o cluster nesta revisão.

Instância autorizada pelo usuário, preparada em `.local-postgres/` dentro do projeto. Destinada exclusivamente a dados sintéticos. Não é serviço Windows e não inicia com o computador.

Consulte o [estado atual e handoff](../docs/ESTADO_ATUAL_SGTCA.md). Esta revisão documental não iniciou nem alterou o cluster.

## Configuração

- PostgreSQL 17.11 Windows x64, pacote oficial EDB indicado pela página PostgreSQL para Windows.
- Origem: https://sbp.enterprisedb.com/getfile.jsp?fileid=1260491 (listado em https://www.enterprisedb.com/download-postgresql-binaries).
- SHA-256 do ZIP recebido: `4B8DB0930C38F6EF845DB919551DEDDA3B6B845AEB0927B3D79A6E8E9E4537CF`. Registro local para detectar alterações futuras; não foi comparado a checksum independente do fornecedor. `postgres.exe` não tem assinatura Authenticode; a procedência observada é o download HTTPS oficial.
- Endereço fixo: `127.0.0.1:55432`; banco inicial `postgres`; administrador local `sgtca_local`.
- Autenticação SCRAM-SHA-256, senha aleatória de 32 bytes gerada localmente. Não reutiliza credenciais Supabase.
- Credencial em `.local-postgres/pgpass.conf`, nunca versionada ou impressa. A pasta tem ACL limitada ao usuário Windows proprietário e SYSTEM.
- `shared_buffers=128MB`, `work_mem=4MB`, `maintenance_work_mem=64MB`, `max_connections=20`. Estes valores não constituem um limite total de RAM.
- O administrador local é superusuário para preparação de bancos sintéticos; não deve ser usado como identidade da API nem como prova de RLS.

## Uso no PowerShell, a partir da raiz do projeto

```powershell
./database/local-postgres.ps1 start
./database/local-postgres.ps1 status
./database/local-postgres.ps1 stop
```

Para executar a homologação sintética das migrações, com o usuário Windows que criou a instância:

```powershell
./database/local-postgres.ps1 start
node ./database/tests/run-local.cjs
./database/local-postgres.ps1 stop
```

O runner cria banco sintético e usa sua lista explícita de migrações; não presumir cobertura automática das 47 fontes. Há também ensaios específicos de preparação e entrega. Consultar os relatórios no handoff antes de repetir. Não usa .env ou serviços reais; Auth/Storage de plataforma são fixtures. Bancos sintéticos são preservados.

O modo sql do script depende de psql.exe, bloqueado pelo sistema operacional neste ambiente. Preferir os helpers Node/pg existentes, como database/tests/local-test-client.cjs, sem expor credenciais. Não remover ACLs nem desabilitar proteções para contornar o bloqueio. Se o servidor retornar 57P03 durante recuperação, aguardar prontidão e consultar estado/log sanitizado; não reiniciar em ciclo nem remover postmaster.pid.

stop encerra conexões e desfaz transações pendentes; init recusa dados existentes. Não há reset automático.

Execute com o usuário Windows que criou a instância. A proteção da pasta pode exigir execução fora do sandbox do assistente; não remova as ACLs para contornar essa restrição. Não é necessário registrar serviço nem alterar PATH global ou firewall.

## Limites e registros históricos

Há 47 migrações na fonte; 045–047 já aplicadas estão congeladas. A última entrega oficial SQL ainda tem ok:false após cinco grupos e erro local no sexto; isso não invalida nem amplia os resultados históricos abaixo. Ver relatórios atuais no handoff.


O cluster foi criado vazio. Na execução histórica de 30/09/2026, as migrações 001–030 passaram em banco sintético novo com **176 cenários SQL**; a integração foi conferida em 30/09/2026. Ver [homologação local](../docs/HOMOLOGACAO_SQL_LOCAL.md). PostgreSQL isolado não fornece Auth, PostgREST ou Storage: suas superfícies SQL mínimas são fixtures. A aplicação e seu `.env` real não foram redirecionados para este cluster.

A revisão independente e os testes desta instalação ficam em [RELATORIO_CRITICO_POSTGRES_LOCAL.md](../docs/RELATORIO_CRITICO_POSTGRES_LOCAL.md). A prontidão desta ferramenta local não equivale à aprovação do SGTCA para produção.

Registro histórico após instalação: espaço medido aproximadamente 1,20 GiB, incluindo o ZIP. Naquela sessão, a instância foi desligada após os testes para liberar CPU e RAM; isso não informa seu estado atual.

Homologação integrada de 01/10/2026: 192/192 cenários PostgreSQL reais locais passaram com migrações 001–032, banco sintético preservado sgtca_test_41bcffd971b019fd. Agenda e calendário têm revisões focadas independentes registradas em docs/REVISAO_FOCADA_AGENDA_BANCA.md e docs/REVISAO_FOCADA_CALENDARIO.md. A suíte da aplicação passou 321 testes após corrigir retorno BFCache. Navegador real, Auth/Storage e critérios institucionais permanecem pendentes.
