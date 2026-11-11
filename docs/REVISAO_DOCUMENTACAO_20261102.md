# Revisão da documentação — 02/11/2026

Foram atualizados os 51 Markdown existentes da aplicação principal e criados três documentos de retomada, totalizando 54 arquivos no inventário abaixo. O escopo inclui raiz, docs, database e infrastructure. Dependências de terceiros, .git, diretórios .local*, cache pnpm e a cópia legada TCAmanager-main/ ficam fora: não são a documentação vigente da aplicação principal.

## Resultado

- [Estado consolidado](./ESTADO_ATUAL_SGTCA.md): situação por jornada, evidências com limites, pendências e sequência de retomada.
- [Handoff de continuidade](./HANDOFF_CONTINUACAO.md): prompt reutilizável e referências operacionais.
- README e guias operacionais corrigidos: preparação PDF, bytes autenticados, migrações incrementais, PostgreSQL/Node, demonstração sintética e limites da implantação.
- Relatórios históricos preservam notas, datas e evidências originais, com enquadramento explícito; não se tornam auditoria final.
- Contratos e fontes principais distinguem implementação de homologação, inclusive 047 incompleta e DOCX real sem sucesso registrado.

## Verificação e limites

A revisão conferiu inventário Markdown, destinos de links relativos a arquivos e coerência do handoff com código/artefatos locais. A presença de uma data ou link é controle editorial de cobertura, não teste de segurança ou conformidade. URLs externas e âncoras internas não foram verificadas nesta tarefa. Não foram executados pnpm check, testes de aplicação, SQL, scanner, conversor ou servidores; não houve acesso a serviços/dados reais nem alteração de código/SQL/infraestrutura nesta revisão. O workspace já continha muitas alterações locais, preservadas.

A conferência factual independente foi parcial e somente leitura: confirmou hash da047, semântica de applied:false, cinco grupos concluídos com ok:false, último geral histórico570+1, ensaio DOCX transitório sem PDF e diferença entre ID de imagem e manifest list. A conferência editorial final ficou com o agente principal. Não houve crítico final do sistema ou nota global.

## Inventário da documentação principal

| Arquivo | Tratamento |
| --- | --- |
| [AGENTS.md](../AGENTS.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [DIRETRIZES_SEGURANCA_E_LGPD.md](../DIRETRIZES_SEGURANCA_E_LGPD.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [INSTRUCOES_DEPLOY_UBUNTU.md](../INSTRUCOES_DEPLOY_UBUNTU.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [PLANO_DIRETOR_SGTCA.md](../PLANO_DIRETOR_SGTCA.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [README.md](../README.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [REQUISITOS_E_FEATURES_SGTCA.md](../REQUISITOS_E_FEATURES_SGTCA.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [SGTCA_SPEC.md](../SGTCA_SPEC.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [database/POSTGRES_LOCAL.md](../database/POSTGRES_LOCAL.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [database/tests/README_A02.md](../database/tests/README_A02.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [database/tests/RESET_HOMOLOGACAO.md](../database/tests/RESET_HOMOLOGACAO.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/REVISAO_DOCUMENTACAO_20261102.md](REVISAO_DOCUMENTACAO_20261102.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/ACESSO_DEMONSTRACAO_LOCAL.md](ACESSO_DEMONSTRACAO_LOCAL.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/CARGA_CAMPANHAS_LOCAL.md](CARGA_CAMPANHAS_LOCAL.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/CENTRAL_NOTIFICACOES.md](CENTRAL_NOTIFICACOES.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/CONFIGURACAO_VALIDADA.md](CONFIGURACAO_VALIDADA.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/CONTRATO_CAMPANHAS.md](CONTRATO_CAMPANHAS.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/CONTRATO_COMENTARIOS_ORIENTACAO.md](CONTRATO_COMENTARIOS_ORIENTACAO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/CONTRATO_CONVERSAO_DOCX.md](CONTRATO_CONVERSAO_DOCX.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/CONTRATO_PREPARACAO_DOCUMENTO.md](CONTRATO_PREPARACAO_DOCUMENTO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/CONTRATO_PROCESSAMENTO_DOCUMENTOS.md](CONTRATO_PROCESSAMENTO_DOCUMENTOS.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/CONTRATO_TELA_COORDENACAO.md](CONTRATO_TELA_COORDENACAO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/DIAGNOSTICO_VINCULO_CAMPANHA_PROJETO.md](DIAGNOSTICO_VINCULO_CAMPANHA_PROJETO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/ESTADO_ATUAL_SGTCA.md](ESTADO_ATUAL_SGTCA.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/EXECUTOR_HOMOLOGACAO_PG.md](EXECUTOR_HOMOLOGACAO_PG.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/FUNDACAO_INSCRICAO_PROJETO.md](FUNDACAO_INSCRICAO_PROJETO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/HANDOFF_CONTINUACAO.md](HANDOFF_CONTINUACAO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/HOMOLOGACAO_CARGA_CAMPANHAS_LOCAL.md](HOMOLOGACAO_CARGA_CAMPANHAS_LOCAL.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/HOMOLOGACAO_SQL_LOCAL.md](HOMOLOGACAO_SQL_LOCAL.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/MARCO_BLOQUEIO_CONTAS_INATIVAS.md](MARCO_BLOQUEIO_CONTAS_INATIVAS.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/MARCO_CONFIABILIDADE_MENSAGENS.md](MARCO_CONFIABILIDADE_MENSAGENS.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/MODELO_CANAL_MENSAGENS.md](MODELO_CANAL_MENSAGENS.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/PAINEL_CONSULTA_ACESSOS.md](PAINEL_CONSULTA_ACESSOS.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/PLANO_HISTORICO_MENSAGENS.md](PLANO_HISTORICO_MENSAGENS.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/PLANO_IMPLEMENTACAO_APROVADO.md](PLANO_IMPLEMENTACAO_APROVADO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/PREPARACAO_CONTEXTO_INSCRICAO.md](PREPARACAO_CONTEXTO_INSCRICAO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/PROPOSTA_BLOQUEIO_CONTAS_INATIVAS.md](PROPOSTA_BLOQUEIO_CONTAS_INATIVAS.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/PROPOSTA_CONCLUSAO_SISTEMA.md](PROPOSTA_CONCLUSAO_SISTEMA.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/PROPOSTA_VINCULO_CAMPANHA_PROJETO.md](PROPOSTA_VINCULO_CAMPANHA_PROJETO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/QUADRO_DESENVOLVIMENTO.md](QUADRO_DESENVOLVIMENTO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [docs/RELATORIO_CRITICO_MARCO_A02.md](RELATORIO_CRITICO_MARCO_A02.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/RELATORIO_CRITICO_MARCO_MENSAGENS.md](RELATORIO_CRITICO_MARCO_MENSAGENS.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/RELATORIO_CRITICO_POSTGRES_LOCAL.md](RELATORIO_CRITICO_POSTGRES_LOCAL.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/RETOMADA_20261005.md](RETOMADA_20261005.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/REVISAO_FOCADA_ACESSO_MEMBRO_BANCA.md](REVISAO_FOCADA_ACESSO_MEMBRO_BANCA.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/REVISAO_FOCADA_AGENDA_BANCA.md](REVISAO_FOCADA_AGENDA_BANCA.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/REVISAO_FOCADA_CALENDARIO.md](REVISAO_FOCADA_CALENDARIO.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/REVISAO_FOCADA_CONSULTA_ACESSOS.md](REVISAO_FOCADA_CONSULTA_ACESSOS.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/REVISAO_FOCADA_CONTEXTO_PROJETO.md](REVISAO_FOCADA_CONTEXTO_PROJETO.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/REVISAO_FOCADA_FUNDACAO_INSCRICAO.md](REVISAO_FOCADA_FUNDACAO_INSCRICAO.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/REVISAO_FOCADA_HISTORICO_MENSAGENS.md](REVISAO_FOCADA_HISTORICO_MENSAGENS.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/REVISAO_FOCADA_MODELO_CANAL.md](REVISAO_FOCADA_MODELO_CANAL.md) | Registro histórico contextualizado; corpo/evidências preservados |
| [docs/RUNTIME_SUPORTADO.md](RUNTIME_SUPORTADO.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [infrastructure/document-conversion/README.md](../infrastructure/document-conversion/README.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
| [infrastructure/document-inspection/README.md](../infrastructure/document-inspection/README.md) | Orientação/estado atualizado; limites de implementação e evidência indicados |
