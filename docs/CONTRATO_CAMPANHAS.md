# Contrato backend de campanhas acadêmicas (F03/P1)

> **Atualização editorial em 02/11/2026.** **Estado atual:** este contrato técnico descreve regras e permissões; não prova cobertura integral do fluxo de campanhas. J01 foi entregue localmente, enquanto a reinscrição/intervenção J01B segue bloqueada pela decisão sobre histórico, e a conclusão sistêmica permanece pendente. Use o [estado atual](./ESTADO_ATUAL_SGTCA.md) para os limites homologados.


**Situação:** fundação local implementada na migração `202609150009_academic_campaigns.sql`; aplicação e homologação PostgreSQL ainda pendentes. Este documento descreve o contrato técnico e não declara liberação para produção.

## Fronteira de confiança

A API inicia uma transação, assume o papel `sgtca_api` e define `sgtca.actor_id` com a identidade do token já validado. UUID recebido do navegador nunca representa o ator. Cada RPC revalida conta ativa, concessões acumuláveis vigentes, bloqueios explícitos, escopo, recurso e estado. A coluna legada `usuarios.funcao` continua sendo apenas a ponte de identidade aceita pela fundação 008; ela não é a autoridade única para campanhas.

`sgtca_api` não possui acesso bruto às tabelas. `anon`, `authenticated` e `service_role` não recebem `USAGE` no schema nem `EXECUTE` nas RPCs. A migração preserva as cinco RPCs públicas concedidas pela 008 (`exigir_ator`, `exigir_permissao`, `contexto_sessao`, `conceder_funcao` e `revogar_funcao`) e concede somente as RPCs abaixo. As funções internas permanecem sem execução direta pelo runtime.

## RPCs e DTOs

### Leitura

- `listar_campanhas() -> jsonb`: devolve `{agora_servidor, campanhas[]}` somente para campanhas que o ator administra ou às quais está ligado por turma elegível. Cada item contém estado efetivo e `acoes` calculadas no backend.
- `consultar_campanha(uuid) -> jsonb`: DTO do participante com janela, horário do servidor, elegibilidade, inscrição própria, ofertas e ações. Não expõe inscrições de outros alunos.
- `consultar_administracao_campanha(uuid) -> jsonb`: exige `campanhas.gerenciar` no ciclo ou campanha e devolve elegibilidades, ofertas, ocupação e inscrições necessárias aos filtros administrativos por professor, etapa e turma. A exportação CSV/XLSX pertence à camada de aplicação posterior.

### Catálogo e configuração

Na implementação local das migrações 114–116, a secretaria cria as turmas e mantém as matrículas em **Turmas** e **Contas**. A coordenação seleciona as turmas existentes no ciclo da campanha. A cópia de outro ano inclui apenas séries correspondentes já cadastradas na mesma etapa no destino. Inscrições confirmadas mantêm a turma histórica; a administração sinaliza quando o vínculo atual exige revisão durante a campanha.

- `criar_ciclo_academico(text,text,date,date) -> uuid`
- `criar_unidade_academica(text,text) -> uuid`
- `criar_etapa_academica(uuid,text,text) -> uuid`
- `criar_campanha(uuid,text,text) -> uuid`
- `configurar_campanha(uuid,text,timestamptz,timestamptz,text) -> jsonb`
- `definir_elegibilidade_turma(uuid,uuid,text) -> uuid`
- `criar_oferta_orientacao(uuid,uuid,uuid,text,integer,text,text) -> uuid`

As mutações de catálogo exigem `campanhas.gerenciar`; depois da abertura, mudanças de campanha, elegibilidade ou oferta exigem `campanhas.intervir` e justificativa. Abertura sem elegibilidade é recusada. Redução de capacidade abaixo da ocupação também é recusada.

### Inscrição e intervenção

- `inscrever_em_campanha(id_campanha,id_oferta,requisicao_id) -> jsonb`: o aluno é sempre o ator. A RPC usa horário do servidor, confere vínculo escolar vigente e etapa da oferta, serializa tentativas do mesmo aluno/campanha, bloqueia a oferta e incrementa ocupação na mesma transação. Não recebe tema, nome, CPF, função ou turma. O mesmo `requisicao_id` com a mesma oferta retorna `replay:true`; qualquer outra segunda inscrição é recusada.
- `cancelar_inscricao_campanha(id_inscricao,justificativa) -> uuid`: exige `campanhas.intervir`, justificativa de 8 a 1000 caracteres e reduz a ocupação sob lock.
- `reatribuir_inscricao_campanha(id_inscricao,id_nova_oferta,justificativa) -> jsonb`: exige a mesma intervenção, bloqueia as duas ofertas em ordem determinística, revalida campanha, etapa/elegibilidade e capacidade, e atualiza os dois contadores e a inscrição atomicamente.

Erros de domínio possuem códigos distinguíveis, entre eles `SGTCA_CAMPANHA_FECHADA`, `SGTCA_ALUNO_NAO_ELEGIVEL`, `SGTCA_INSCRICAO_EXISTENTE`, `SGTCA_OFERTA_INVALIDA` e `SGTCA_VAGAS_ESGOTADAS`. Exceções abortam a transação inteira; por isso tentativas recusadas devem ser registradas pela camada de gateway em auditoria operacional sem dados desnecessários. Sucesso e intervenções ficam registrados na auditoria transacional do schema.

## Histórico legado

Na primeira aplicação, projetos e vagas anteriores recebem uma fotografia em ciclo, campanha e turma marcados como legado e encerrados. Um evento único `campanha.legado_identificado` fecha a fotografia. Reaplicar a migração não consulta nem importa novamente projetos criados depois desse marco. Registros legados não podem ser usados nas RPCs de campanhas novas e não são misturados às vagas anuais.

## Verificação pendente

`database/tests/academic-campaigns.cjs` exporta casos para o runner PostgreSQL: privilégios, perfis acumuláveis, escopo e bloqueio, catálogos, horário do servidor, elegibilidade derivada, idempotência, capacidade, cancelamento, reatribuição e replay da fotografia. A migração 009 ainda precisa ser integrada ao runner pelo coordenador e executada em PostgreSQL real. Os testes de 200 concorrentes, percentil 95 e integração do gateway continuam necessários antes de qualquer uso oficial.
