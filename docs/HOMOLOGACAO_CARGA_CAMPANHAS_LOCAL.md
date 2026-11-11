# Homologação local de carga das campanhas

> **Atualização editorial em 02/11/2026.** **Estado atual:** qualquer resultado aqui é limitado ao ensaio e ao estado de migrações indicados na seção correspondente. Não representa benchmark atual de produção; para a situação de J01/J02 e os bloqueios de conclusão, consulte o [estado atual](./ESTADO_ATUAL_SGTCA.md).


Data: 01/10/2026. Escopo: ensaio sintético P1 na RPC PostgreSQL existente, pelo gateway real da aplicação. Não é auditoria crítica final nem autorização para produção.

## Ambiente e execução

Ensaio executado depois do encerramento da suíte SQL completa informado pelo coordenador, na base sintética preservada `sgtca_test_41bcffd971b019fd`, PostgreSQL 17.11 em `127.0.0.1:55432`. Não houve criação/exclusão de banco, serviço externo, acesso a dados reais ou leitura de `.env`.

O runner `database/tests/run-campaign-load.cjs` exige argumento explícito `--database sgtca_test_<16 caracteres hexadecimais>` e usa o administrador local `sgtca_local`, com `pgpass.conf` local referenciado sem imprimir credenciais. Antes de qualquer fixture, confirma banco atual, identidade de sessão/execução e endpoint. Confere o ledger e os hashes SHA-256 das migrações aplicadas contra os arquivos locais. Na execução registrada foram verificadas 32 migrações, de 001 a 032.

Após o ensaio, a validação do runner foi ajustada para permitir migrações novas ainda não aplicadas: exige ao menos 32 entradas no ledger, nunca mais entradas que fontes locais, e igualdade exata do ledger com o prefixo ordenado das fontes. Registra a quantidade efetivamente verificada e arquivos posteriores não aplicados. Não aplica migrações. Essa alteração preventiva não muda o módulo de carga; a carga não foi repetida e o JSON original de resultados foi preservado.

O módulo existente `database/tests/campaign-load.cjs` cria 200 alunos sintéticos e uma oferta com cinco vagas. Dispara 200 chamadas concorrentes ao gateway, com pool de no máximo dez conexões. Não representa 200 conexões PostgreSQL simultâneas nem 200 sessões HTTP/Auth reais. O limite do servidor informado pelo coordenador é de vinte conexões; não foi alterado.

## Resultados

Evidência sanitizada: `database/tests/last-campaign-load.json`.

| Medida | Resultado |
| --- | --- |
| Chamadas concorrentes ao gateway | 200 |
| Capacidade / confirmações | 5 / 5 |
| Recusas por vagas esgotadas | 193 |
| Recusas por autorização ocupada | 2 |
| Erros inesperados | 0 |
| Latência p50 | 340,63 ms |
| Latência p95 | 513,84 ms |
| Latência p99 | 527,74 ms |
| Latência máxima | 530,61 ms |
| Duração do bloco de teste | 619,44 ms |
| Duração total do módulo | 829,42 ms |

As latências por chamada incluem espera no pool e transação do gateway, desde o disparo até o desfecho. A duração do bloco inclui consultas de evidência e verificação das conexões; a duração do módulo inclui preparação de fixtures e fechamento/desativação. Nenhuma delas é latência HTTP ou duração exclusiva de execução SQL. Não foi inventada meta de produção para p95.

Os dois conflitos de autorização ocupada são categorias previstas pelo módulo e não foram repetidos automaticamente. Portanto, o resultado correto é cinco confirmações e 195 recusas previstas, sendo 193 por lotação e duas por contenção de autorização; não 195 respostas de lotação. A interface/HTTP e a experiência de tentativa posterior precisam de ensaio próprio.

As invariantes verificadas passaram: quantidade confirmada igual à ocupação; ocupação dentro da capacidade; alunos confirmados distintos e nenhuma duplicação; eventos de confirmação e atores distintos iguais aos cinco sucessos; conexões devolvidas sem identidade ou request ID residual e com papel original restaurado. O teste usa fixtures de conta, mas o gateway, os locks, as RPCs e as consultas de evidência são reais no PostgreSQL local.

## Alterações e observações

- Criado runner standalone com validação preventiva e relatório sanitizado; não modifica o runner completo, bootstrap ou migrações.
- Acrescentado p99 ao cálculo existente no módulo de carga, conforme autorização do coordenador. Preservadas as demais operações do ensaio.
- Conferido o esquema 008: `sgtca.eventos_auditoria` usa `metadados`. A referência existente estava correta e foi preservada; a tabela pública de auditoria é distinta.
- A primeira tentativa foi recusada antes de fixtures/carga pela comparação do endereço textual retornado como `127.0.0.1/32`. O runner passou a usar `host(inet_server_addr())`, preservando a exigência de localhost. O padrão de nomes dos arquivos também foi corrigido antes da execução bem-sucedida.
- O módulo revoga a associação ao papel API e desativa o login aleatório com `NOLOGIN PASSWORD NULL` no fechamento. Não exclui o papel; isso foi mantido e explicitamente aceito. Fixtures e base sintética são preservadas para inspeção, sem senha no relatório.

## Verificação e limitações

A execução da RPC real e as invariantes acima passaram; a sintaxe dos dois arquivos foi verificada com `node --check`. A revisão posterior do prefixo do ledger foi verificada sintaticamente, sem uma segunda carga. O JSON refere-se à execução com as 32 migrações então presentes, não a uma futura migração de vínculo campanha/projeto.

Não foram medidos CPU, memória, throughput HTTP, sessão real do Supabase Auth, Storage, TLS, rede externa, rate limiting HTTP nem recuperação após falha de infraestrutura. Não houve repetição estatística, aquecimento padronizado ou comparação de hardware. O ensaio não comprova o espaço de projeto pós-inscrição, não implementa o vínculo F03 e não substitui os testes negativos dos demais fluxos, a política institucional ou o checklist da seção 10 das diretrizes.

Uso reproduzível autorizado somente na base sintética local explicitamente escolhida:

```text
node database/tests/run-campaign-load.cjs --database sgtca_test_41bcffd971b019fd
```

Reexecutar preserva as fixtures anteriores e cria outro conjunto sintético; coordenar para não sobrepor suíte SQL, migração ou outro ensaio. Migrações novas precisam de homologação própria antes de incluí-las no baseline da carga.
