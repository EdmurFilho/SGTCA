# Revisão focada da agenda da banca

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


Data: 30/09/2026. Escopo: migração 031, API de agenda e formulário da coordenação. Revisão independente solicitada ao agente Astra, inicialmente somente leitura; não corresponde à auditoria final do sistema nem atribui nota global.

## Achado e correção

**P2 — conflito entre papéis diferentes.** A primeira consulta comparava alunos com alunos e membros com membros. Uma pessoa habilitada para mais de uma função poderia apresentar um trabalho e avaliar outro no mesmo intervalo. A correção compara a interseção dos conjuntos completos de participantes de ambas as bancas. Os testes cobrem as duas ordens de gravação e permitem horários adjacentes, sem remover a unicidade do projeto do aluno.

O agente independente releu a correção e confirmou o tratamento do P2. Nos demais pontos inspecionados não identificou bypass confirmado: ator ativo e permissão contextual, motivo excluído do DTO, CAS e auditoria transacionais, lock global de agenda anterior ao lock do projeto, isolamento READ COMMITTED obrigatório e avaliação desabilitada no reagendamento.

## Evidências e limites

- O revisor executou 18 testes Node focados de API/interface, todos aprovados.
- O implementador executou 10 cenários focados no PostgreSQL real local, todos aprovados, incluindo conflitos concorrentes e aluno/membro. Banco sintético preservado: `sgtca_test_fcebc2a9a34d13f4`.
- O último refinamento do rollback com janela anterior existente passou no ensaio integrado de 01/10/2026: 192/192 cenários, migrações 001–032, banco sintético `sgtca_test_41bcffd971b019fd`.
- A migração 032 e o calendário dos participantes não fazem parte desta revisão.
- O navegador integrado falhou ao iniciar por `apply deny-read ACLs`; não houve confirmação visual. Auth/Storage, carga e infraestrutura reais não foram homologados.

Agendamento não libera documentos ou avaliação. O envio transporta a janela da agenda preparada e mantém avaliação desabilitada. A coordenação ainda precisa registrar a liberação explícita; critérios institucionais de cálculo das notas continuam pendentes.
