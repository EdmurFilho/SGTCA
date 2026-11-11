# Ensaio local de carga das campanhas

> **Atualização editorial em 02/11/2026.** **Estado atual:** o roteiro continua pendente de execução. Não há latências observadas nem aceite de carga; não tratar critérios deste documento como teste executado. Consulte o [estado atual](./ESTADO_ATUAL_SGTCA.md).


**Situação:** PENDENTE DE EXECUÇÃO pelo runner PostgreSQL local.

Este ensaio cobre o aceite P1 de 200 alunos sintéticos disputando simultaneamente cinco vagas de uma única oferta. Ele usa `database/tests/campaign-load.cjs`, a RPC real `sgtca.inscrever_em_campanha`, o gateway transacional da aplicação, uma credencial dedicada mantida apenas em memória e um pool com no máximo dez conexões. A fila do pool integra a latência medida: as 200 promessas são iniciadas antes de `Promise.allSettled`, sem repetição automática.

A medida abrange gateway, RPC e espera no pool. Não é benchmark HTTP e não inclui autenticação, Express, proxy ou rede externa.

O cenário cria apenas fixtures sintéticas em uma base isolada cujo nome começa com `sgtca_test_`. A oferta começa com zero ocupações. Cada tentativa possui aluno, contexto de ator e identificador de requisição próprios. Uma oferta única mantém explícita a contenção sobre a mesma capacidade e sobre a guarda de autorização do mesmo orientador.

O módulo exporta uma função assíncrona com este contrato:

```js
await campaignLoad({
  adminQuery, // SQL administrativo somente na base sintética
  database,
  host,
  port,
  test,       // registrador do runner
  randomUUID,
});
```

O retorno, depois da execução, é um objeto sanitizado com quantidade de tentativas, tamanho do pool, capacidade, sucessos, conflitos separados, erros inesperados sem mensagem SQL, latências `p50`, `p95` e `max`, e invariantes. `SGTCA_VAGAS_ESGOTADAS` e `SGTCA_AUTORIZACAO_OCUPADA` são classificados como conflitos esperados. `AUTORIZACAO_OCUPADA` não representa inscrição confirmada e não entra no total de sucessos.

O teste exige as seguintes evidências comportamentais:

- exatamente cinco confirmações para capacidade cinco;
- `confirmadas = ocupadas` e `ocupadas <= capacidade`;
- ausência de aluno duplicado na campanha;
- quantidade de eventos `campanha.inscricao_confirmada` igual aos sucessos, com atores distintos;
- contexto de ator e `request_id` vazio após as transações em todas as dez conexões adquiridas do pool;
- nenhum erro inesperado.

Ao finalizar, a conexão é encerrada e a credencial dedicada é preservada somente como evidência sem capacidade de autenticação: o vínculo com `sgtca_api` é revogado e o papel recebe `NOLOGIN` e `PASSWORD NULL`. Senha, variáveis de ambiente e mensagens brutas do banco não integram o relatório.

## Reprodução coordenada

O runner deve aplicar ao banco sintético as migrações pelo menos até `202609150009_academic_campaigns.sql` e então registrar este módulo com o mesmo `adminQuery` usado pela integração do gateway. O módulo não inicia ou encerra PostgreSQL, não cria ou remove banco, não altera runner ou migrações e não acessa rede externa.

Até a execução coordenada ocorrer, não há valores observados de latência, distribuição de conflitos ou consumo de recursos. Este roteiro não define limiar de produção. A homologação posterior deve registrar máquina, versão do PostgreSQL, migrações aplicadas e o objeto retornado, e interpretar desempenho dentro da capacidade operacional pretendida. O ensaio local comprova somente o comportamento observado nessa base sintética; não substitui homologação de infraestrutura, rede, Auth ou ambiente oficial.
