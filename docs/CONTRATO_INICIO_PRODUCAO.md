# Contrato do início da produção (migração 048)

Situação: implementado localmente e testado em PostgreSQL sintético; sem implantação remota.

## Regras
- Os TCAs são anuais. Após o encerramento da campanha, a coordenação confirma **de uma só vez** o início da produção de todos os projetos da campanha (`inscrito` → `em_producao`), inclusive os sem tema.
- **Lote** (`sgtca.iniciar_producao_campanha`, permissão `projeto.producao.liberar`, escopo ciclo/campanha):
  - a campanha precisa estar com estado efetivo `encerrada`; o lote grava `estado='encerrada'` na campanha (uma campanha gravada como `aberta` com janela vencida não pode mais ser reaberta por `configurar_campanha`);
  - um único lote por campanha; a quantidade esperada precisa coincidir com a atual;
  - bloqueiam o lote: inscrição confirmada sem projeto, e aluno ou orientador inativo em projeto elegível;
  - só projetos `inscrito` da campanha mudam; os demais estados e outras campanhas permanecem intactos;
  - idempotente por (ator, requisição); auditoria `projeto.producao_lote_liberada` (somente campanha e quantidade) na mesma transação.
- **Exceção individual** (`sgtca.iniciar_producao_projeto_excecao`, permissão `projeto.producao.liberar_excecao`): somente para projeto `inscrito` cuja inscrição confirmada é **posterior** ao lote (`confirmada_em` maior que a do lote) e que não consta do lote; campanha encerrada; aluno informado igual ao do projeto; aluno e orientador ativos; justificativa de 10 a 500 caracteres; idempotente por (ator, requisição); auditoria `projeto.producao_excecao_liberada` (somente campanha).
- A prévia (`previa_inicio_producao_campanha`) devolve apenas contagens, sem dados pessoais.
- Os registros em `liberacoes_producao_campanha` e `liberacoes_producao_excecao` são append-only; a justificativa da exceção é permanente, portanto **não deve conter dados pessoais**.

## Erros (P0001) e status HTTP
| Marcador | HTTP |
|---|---|
| `SGTCA_ACESSO_NEGADO`, `SGTCA_ATOR_*` | 403 |
| `SGTCA_CAMPANHA_NAO_ENCONTRADA`, `SGTCA_PROJETO_NAO_ENCONTRADO` | 404 |
| `PRODUCAO_PARAMETROS_INVALIDOS`, `PRODUCAO_JUSTIFICATIVA_INVALIDA`, `PRODUCAO_ALUNO_DIVERGENTE` | 422 |
| `PRODUCAO_JA_LIBERADA`, `PRODUCAO_CONTAGEM_DIVERGENTE`, `PRODUCAO_INCONSISTENCIA`, `PRODUCAO_CAMPANHA_NAO_ENCERRADA`, `PRODUCAO_REQUISICAO_REUTILIZADA`, `PRODUCAO_LOTE_AUSENTE`, `PRODUCAO_EXCECAO_INVALIDA`, `PRODUCAO_PROJETO_ESTADO_INVALIDO`, `PRODUCAO_PESSOA_INATIVA` | 409 |

Rotas: `GET|POST /api/campaigns/:id/production` e `POST /api/campaigns/projects/:id/production-exception` (corpos estritos; identidade sempre do token).

## Limites conhecidos
- Não há segundo aprovador; pode ser adicionado como opção futura.
- Nenhuma RPC reabre campanha encerrada; a exceção existe justamente para inscrições tardias, que dependem de procedimento administrativo externo ao fluxo normal.
- Uma inscrição anterior ao lote que não tenha entrado nele (corrida rara) não é elegível à exceção; exige correção administrativa.

## Reversão (não implementada)
Desfazer `em_producao` não é uma operação de produto. Se for indispensável, deve ser uma intervenção administrativa controlada, fora da API: autorização formal da coordenação; execução por administrador do banco em transação única, com superusuário e gatilhos de identidade preservados; retorno do `status` ao valor anterior apenas dos projetos afetados (sem versão enviada à banca); registro de evento de auditoria manual com motivo; os registros append-only de lote/exceção permanecem (histórico), e um novo lote só seria possível com procedimento próprio que preserve a trilha. Qualquer reversão exige backup prévio e revisão posterior.
