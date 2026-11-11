# Histórico completo e confirmação de leitura — M01

> **Atualização editorial em 02/11/2026.** **Enquadramento de proposta/plano:** requisitos, desenho e critérios aqui registrados continuam orientação, não evidência de entrega. A aprovação persistente P1–P7 cobre implementação e homologação local, sem publicação, infraestrutura remota, descarte de dados reais ou conformidade legal. Consulte o [estado atual](./ESTADO_ATUAL_SGTCA.md) para distinguir concluído, ativo e pendente.


Data: 02/10/2026. Situação: **implementação integrada em homologação local**. A proposta P1–P7 aprovada, seção 3, item 3, inclui “mensagens completas”, paginação e leitura com cursor de mensagens efetivamente vistas. A revisão automática aceitou a reapresentação dos serviços e SQL com essa evidência; as migrações 034–035 passaram no foco PostgreSQL. Não amplia leitores do canal nem define regras de intervenções F03.

## Problemas observados

A listagem atual limita o canal às últimas 100 mensagens e ordena somente pela data. A interface substitui o histórico durante atualização automática. A confirmação usa horário posterior à listagem e pode marcar uma mensagem que chegou sem ter sido apresentada.

Além dos empates de data, `NOW()` representa o início da transação: uma inserção que aguardou um lock pode confirmar depois com data anterior. Usar apenas data/UUID como boundary de novidades pode perder essa mensagem.

## Contrato proposto

- Ordem monotônica por projeto, atribuída dentro do lock transacional na inserção, preservando UUIDs e datas históricos; backfill determinístico, contador transacional e integridade no banco.
- Páginas de 1–50 mensagens; cursores `antes` e `apos` exclusivos, mutuamente exclusivos e pertencentes ao mesmo projeto. Sem cursor, mostrar recentes; páginas anteriores e novidades preservam a ordem crescente de apresentação.
- Resposta mínima com mensagens, ordem decimal em texto, cursores separados, limite superior do snapshot e contagem não lida. O limite superior não atesta que a mensagem foi retornada ou renderizada.
- Recibos internos deduplicados de IDs retornados a cada ator autorizado, sem copiar conteúdo. Confirmação aceita lote explícito de 1–50 IDs previamente listados para aquela identidade/projeto e marca somente esses IDs; não confirma implicitamente todos os anteriores.
- Watermark máximo informativo, monotônico; leitura temporal legada permanece histórica e não é convertida em prova para novos recibos. Nenhum controle comprova leitura humana.
- Interface conserva histórico paginado, estado de digitação e idempotência; atualização automática drena todas as páginas novas sem saltar. Página perdida, recusada ou não renderizada não deve gerar confirmação.
- Novas operações passam pelo gateway com ator validado, vínculo e permissão revalidados, sem fallback para horário do navegador ou consulta privilegiada legada. Troca de sessão limpa dados e invalida respostas atrasadas; renovação da mesma identidade permanece válida.

## Revisão de desenho e critérios

Uma revisão independente somente leitura considerou o desenho adequado sob condições ainda a verificar: ordem dentro da serialização em todos os caminhos de inserção, imutabilidade de campos do cursor, recibos com integridade composta, grants mínimos e proteção contra contorno pelos caminhos legados. Recomendou comparação completa de conteúdo/versão no replay e medição da contagem com histórico representativo.

Testar mais de 100 mensagens, mais de uma página de novidades, empate de data, transação iniciada antes e confirmada depois, rollback, replay, paginação concorrente, cursor estrangeiro, ator ausente/inativo/revogado, permissão bloqueada, lote nulo/duplicado/estrangeiro, mensagem existente mas não listada, página perdida, renovação de token e troca de conta. Verificar diretamente API, owner e `service_role`; simulações Node não comprovam grants ou concorrência do PostgreSQL.

## Limites

A revisão automática inicialmente rejeitou a criação da migração 034 e dos serviços por ausência de autorização específica. Após conferir o item explícito de mensagens na proposta aprovada, foi feita uma reapresentação pela mesma ferramenta, com a evidência da autorização humana persistente. Os arquivos foram aceitos, sem usar outro meio para contornar a revisão. Depois de um achado de autoria mutável, a correção foi adicionada na migração 035, preservando a 034 já ensaiada.

O foco PostgreSQL passou **14/14 cenários**, incluindo backfill com preservação de UUID/data, paginação, commit tardio, recibos exatos, autoria imutável, rollback e revogação. A suíte integrada 001–035 passou **212/212 cenários** e `pnpm check` passou **352/352 testes**. A revisão independente final desta fase passou **29/29 focados**, com achados tratados. Ver [registro focado](./REVISAO_FOCADA_HISTORICO_MENSAGENS.md); não atribuir esses resultados a Auth/Storage reais ou à aparência no navegador.

Auth/Storage reais e navegador continuam fora da evidência. Privilégios legados remanescentes precisam ser descritos precisamente; não marcar F02 ou M01 como concluídos apenas pela existência de RPCs novas. A retenção operacional dos recibos requer política futura sem apagar histórico por inferência. A auditoria crítica completa permanece reservada ao sistema implementado.
