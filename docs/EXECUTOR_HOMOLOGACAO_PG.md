# Executor local de homologação PostgreSQL com pg

> **Atualização editorial em 02/11/2026.** **Atualização operacional:** psql.exe foi bloqueado pelo Windows Application Control; para homologação local use o helper Node com a dependência pg descrito neste documento. Não desbloqueie nem renomeie o executável e não rode bootstrap contra banco real. O [estado atual do SGTCA](./ESTADO_ATUAL_SGTCA.md) registra 47 migrações-fonte; 045–047 aplicadas e congeladas, mas047 não teve homologação completa: cinco grupos concluíram e o sexto terminou com erroLOCAL sanitizado, sem causa específica comprovada. A última regressão geral verde, 570 aprovações e um ignorado, antecede conversão e047.


Data: 05/10/2026. Escopo: transporte dos testes locais autorizados, com arquivos SQL controlados pelo projeto e dados sintéticos. Não é um serviço da aplicação nem uma interface para SQL fornecido pelo usuário.

## Motivo e limites

O Windows Application Control bloqueou a execução de `psql.exe` em 04/10 antes de criar banco. O bloqueio continua; nenhuma política do Windows foi alterada e o binário não foi renomeado ou desbloqueado. A operação SQL local já estava autorizada. O runner passou a usar a biblioteca `pg` já instalada, executada pelo Node permitido, para a mesma homologação no cluster local.

`database/tests/local-test-client.cjs` e `pg-client-helper.cjs` fixam host `127.0.0.1`, porta `55432` e usuário local. O banco de cenário precisa corresponder ao identificador sintético aleatório criado naquela execução. No banco administrativo, a lista de operações permitidas cobre apenas identidade/versão, preparação mínima dos papéis de plataforma e criação daquele banco sintético. Não lê `.env` ou configurações de serviços reais; a senha local é consumida internamente a partir do arquivo privado da instância e não aparece nos argumentos, logs ou evidências.

Esta lista não transforma SQL confiável em uma sandbox contra scripts maliciosos: a credencial local de homologação é administrativa. Executar somente os arquivos revisados do repositório; não expor o helper por HTTP ou aceitar SQL externo. Os bancos anteriores são preservados.

## Semântica verificada

O executor separa comandos respeitando strings, corpos dollar-quoted e comentários, preservando autocommit e interrupção no primeiro erro. Transações explícitas usam uma conexão e uma falha provoca rollback ao encerrar. Sessões concorrentes mantêm conexões próprias; contexto de ator e `SET ROLE` não são reaproveitados entre chamadas isoladas. Erros são resumidos em códigos/marcadores permitidos, sem SQL, detalhes de linha ou valores privados.

Não é um parser PostgreSQL geral. Comandos interativos do psql, COPY por stdin/stdout, BEGIN ATOMIC e mudanças do modo de strings não são suportados. Buffer de saída e enquadramento ainda são limites do executor destinado a arquivos locais confiáveis, sem exposição a tráfego externo.

## Evidências

- 11/11 testes unitários do cliente passaram, também repetidos por agente independente somente leitura.
- Leitura independente analisou as 37 migrações existentes, com 747 comandos reconhecidos; isso não substitui execução SQL.
- Ensaio PostgreSQL real focado: 9/9 cenários em `sgtca_test_6c4e4e0426460e82`, com migrações 001–037. Inclui autocommit parcial antes de erro, rollback de transação explícita e ausência de contexto em sessão seguinte; mais sete grupos do modelo/envio contextual do canal e baseline.
- A regressão integrada parou em 204/205 cenários executados, banco preservado `sgtca_test_c8ab2f50a2c0e4db`: uma recusa SQLSTATE 0A000 foi resumida como erro genérico e não satisfez o diagnóstico esperado pelo teste de grants/constraint. Não concluir aprovação global. A rodada anterior parou em 51/52 por diagnóstico 42501 sem nome estático da tabela; o resumo foi corrigido com lista explícita e os 11 testes do cliente passaram novamente. Investigar 0A000 e repetir a suíte, preservando testes negativos e migrações aplicadas.

O teste local usa superfície mínima de Auth/Storage. Não homologa JWT, Supabase real, rede, implantação, recuperação, privilégio mínimo integral ou adequação jurídica. O relatório mais recente está em `database/tests/last-sql-test.json`, sem credenciais.


Retomada09/10: a regressão06/10 chegou a208/209 e parou num resumo genérico SQLSTATE22012 esperado como division by zero. O executor recebeu rótulo fixo para esse código;11 testes unitários passaram, sem alterar testes negativos ou grants. Foco038real passou11/11; a nova regressão completa está emexecução.
