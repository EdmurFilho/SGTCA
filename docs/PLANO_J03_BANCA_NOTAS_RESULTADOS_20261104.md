# Plano da J03 — Banca, notas e resultados (proposta para aprovação, 04/11/2026)

Status: **S1 e S2 implementados em ambiente sintético (04/11, ver `J03_S1_S2_AVALIACAO_20261104.md`); S3–S6 não iniciados.** J02 segue ativa até a homologação do DOCX (reteste de imagens agendado). Este plano só começa a ser executado com a aprovação do usuário e as respostas da seção 4.

## 1. O que já existe (migrações 024–032)
Banca de 3 pessoas distintas com orientador obrigatório; versão congelada; 1ª liberação (leitura) e flag de liberação de avaliação; rubrica por banca com critérios e **pesos** (sem escala/nota máxima); catálogo de membros; agenda (data, horário, local, formato) e calendário; entrega oficial do PDF da versão congelada (047, v2).
**Não existe:** tabela de avaliações novas (a `public.avaliacoes_banca` é legada, sem escrita para anon/authenticated), rascunho/confirmação, janela de avaliação, isolamento entre avaliadores, consolidação, publicação ao aluno, correção administrativa.

## 2. Fatias propostas (cada uma entregável e testável isoladamente)
| Fatia | Entrega | Principais invariantes (testados no banco) |
|---|---|---|
| **S1 — Modelo e janela de avaliação** | Tabelas append-only de avaliações (critério, nota, parecer), estados `rascunho`/`confirmada`; janela de avaliação (2ª liberação) com relógio do servidor; abertura/suspensão/encerramento excepcional com justificativa e auditoria | Sem janela aberta não há escrita; só membro ativo da banca daquele projeto; reagendar move a janela; tudo via RPC com `SET LOCAL ROLE` |
| **S2 — Rascunho e confirmação** | Salvar rascunho (idempotente, controle de versão), validação de todos os critérios, confirmação explícita; confirmada é imutável | Um membro **não vê** rascunho/nota de outro; confirmada nunca é UPDATE (correção = novo evento administrativo); replay idempotente |
| **S3 — Consolidação** | Cálculo transacional do resultado quando as 3 avaliações estão confirmadas, conforme regra da escola (seção 4); registro do resultado como evento imutável | Consolidação única por rodada; reexecução idempotente; falha não deixa estado parcial |
| **S4 — Publicação ao aluno** | Publicar notas/pareceres no momento autorizado; aluno e orientador enxergam só o publicado | Antes da publicação nenhuma rota retorna nota; DTO sem identificadores internos; auditoria de quem publicou |
| **S5 — Telas** | `minhas_bancas` com PDF ao lado do formulário de avaliação; painel da coordenação (janela, estado das 3 avaliações, consolidar, publicar); visão do aluno | Zero lógica de permissão no navegador; testes de UI com dados sintéticos |
| **S6 — Correção administrativa e fechamento** | Correção como novo evento com justificativa; substituição de membro preservando histórico; exportação básica (CSV) restrita à permissão e ao momento de publicação | Nada sobrescrito; membro removido perde acesso futuro, não histórico |

Cada fatia segue o padrão já usado: migração aditiva numerada (053+), RPCs `SECURITY DEFINER` com `search_path` fixo, privilégios mínimos (sem `service_role`), harness SQL sintético, testes Node, documentação e atualização de ESTADO/HANDOFF/QUADRO.

## 3. Revisão de risco
Conforme decisão de 03/11: **uma revisão independente de alto risco ao final da J03** (não por fatia), com foco em isolamento entre avaliadores, imutabilidade, janela por relógio do servidor, consolidação transacional e vazamento de nota antes da publicação. Testes de regressão rodam a cada fatia; testes no Windows (PG 17) ao fechar a J03.

## 4. Decisões pedagógicas necessárias (não serão inventadas)
Status 04/11: aprovadas S1 e S2; escala da nota (1) e cálculo (2) serão informados pelo usuário após consulta a um professor de banca e a quem conhece o processo. S1/S2 são neutros: a nota máxima é um campo configurável por banca e nenhuma conta é feita ainda.

1. **Escala da nota:** 0–10, 0–100 ou outra? Nota por critério com limite máximo igual para todos?
2. **Cálculo do resultado:** média ponderada pelos pesos da rubrica, depois média simples dos 3 avaliadores? Algum membro (ex.: orientador) tem peso diferente?
3. **Resultados possíveis e nota mínima:** `aprovado` / `ajustes_requeridos` / `reprovado`? Qual a nota mínima de aprovação e o que acontece com `ajustes_requeridos` (nova rodada de banca? nova versão congelada?)
4. **Divergência:** se as notas dos avaliadores diferirem muito, a coordenação precisa decidir/intervir? Há limite de diferença?
5. ~~**2ª liberação**~~ **Decidido (04/11):** a coordenação define o horário de abertura e de fim da janela de avaliação de cada banca (já existe em `configurar_liberacao_banca`); dentro dessa janela a avaliação abre e fecha sozinha pelo relógio do servidor; a coordenação pode suspender ou encerrar excepcionalmente, com justificativa e auditoria.
6. **Publicação:** quem publica (coordenação), quando (após todas as bancas ou por banca) e o que o aluno vê (notas por critério, pareceres de cada avaliador identificados ou anônimos, só o resultado final)?
7. **Ausência de um membro:** a banca pode avaliar com 2 membros? Como substituir no dia?

Sem essas respostas, S1 e S2 (estrutura, janela, rascunho, confirmação) podem começar; S3–S4 dependem das respostas 1–4 e 6.

## Decisão 05/11/2026 — modelo de avaliação configurável pela coordenação
- Critérios cadastrados à parte (nome, descrição, nota máxima por critério, peso opcional).
- Nota do avaliador por **equação digitada** com variáveis c1…cN (ordem dos critérios); presets (soma, média simples, média ponderada) apenas preenchem a equação editável.
- Nota final por **segunda equação** com variáveis por posição (orientador, especialista, terceiro); preset média simples (opção 1 do usuário).
- Casas decimais e arredondamento definidos separadamente.
- Botão "Testar": avaliações de exemplo calculadas pelo mesmo código do servidor que calcula a nota real.
- Proteções: gramática fechada (números, variáveis, + − × ÷, parênteses, mín/máx/média), validação ao salvar (variáveis existentes, sem divisão por zero, resultado entre 0 e o máximo, teste nos extremos), cópia por banca travada ao abrir a avaliação, auditoria de toda alteração.
- Consequência: a 053 deixa de ter nota máxima única por banca e passa a usar a nota máxima de cada critério (ajuste antes de qualquer aplicação real).

## Decisões 05/11/2026 (noite) — processo de avaliação
- Peso por critério continua existindo, **opcional** (hoje não é usado).
- Nota de critério: mínimo 0, **uma casa decimal**; resultado de 0 a 10 com uma casa (10.0, 6.7, 8.6), **sem arredondamento** (casas extras são cortadas).
- Avaliador **não reprova**. Reprovação/revogação de trabalho é processo externo; o sistema só oferece à coordenação a **interface para registrar** reprovação/revogação, com motivo e auditoria.
- Sem regra de divergência entre notas.
- Avaliador ausente/impedido **não é substituído**: a banca segue com os presentes (a nota final usa só quem avaliou).
- Nota confirmada fica fechada; só a **coordenação** pode alterá-la (com motivo, histórico e auditoria).
- Parecer escrito opcional (caixa de texto mantida; comentários no visualizador também valem).
- Visibilidade: **orientador e coordenação** veem as notas assim que entregues; **aluno** só depois de liberação da coordenação.
- Prazo de recurso/revisão fora do sistema.
