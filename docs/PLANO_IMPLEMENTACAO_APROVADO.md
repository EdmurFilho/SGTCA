# Execução do sistema completo — P1–P7

> **Atualização editorial em 02/11/2026.** **Enquadramento de proposta/plano:** requisitos, desenho e critérios aqui registrados continuam orientação, não evidência de entrega. A aprovação persistente P1–P7 cobre implementação e homologação local, sem publicação, infraestrutura remota, descarte de dados reais ou conformidade legal. Consulte o [estado atual](./ESTADO_ATUAL_SGTCA.md) para distinguir concluído, ativo e pendente.


Atualização: 27/09/2026. Aprovação local registrada em [PROPOSTA_CONCLUSAO_SISTEMA.md](./PROPOSTA_CONCLUSAO_SISTEMA.md). Preservar o monólito Express, Supabase Auth, armazenamento privado e migrações incrementais; não importar o sistema legado como aplicação principal.

O andamento corrente está exclusivamente em [QUADRO_DESENVOLVIMENTO.md](./QUADRO_DESENVOLVIMENTO.md), conforme workflow aprovado em 25/10/2026. A matriz abaixo é um roteiro técnico histórico e não representa novas frentes ativas.

## Fluxo de trabalho vigente

As instruções AGENTS.md mais recentes fornecidas pelo usuário preferem Astra para arquitetura, segurança, planejamento, coordenação e triagem complexa; Sol como implementador normal; Luna para tarefas mecânicas de baixo risco. Essa preferência substitui o registro anterior de Sol como padrão também para planejamento. A ferramenta permite solicitar o modelo, mas seus resultados de criação não confirmam o modelo efetivamente atribuído.

Cada tarefa recebe objetivo, propriedade de arquivos, dependências, riscos, casos negativos e critérios de teste. Evitar edição concorrente dos mesmos arquivos e duplicação de trabalho. A validação normal continua durante o desenvolvimento, com revisões focadas independentes de alto risco quando necessárias. A auditoria crítica completa, com notas e uso de ponta a ponta, ocorre somente após concluir o conjunto planejado. Críticos inicialmente não alteram código/configuração/banco; achados confirmados recebem correção e nova verificação.

## Dependências e tarefas verificáveis

| ID | Entrega | Depende de | Situação |
| --- | --- | --- | --- |
| N01 | Central de avisos, contador total, filtro, paginação, falhas e sessão | API existente | Implementada; 98 testes na base e verificação no navegador sintético; integração externa pendente |
| F01 | Funções, concessões por escopo/vigência, bloqueios e auditoria protegida | P1/P6 aprovados | Migração 008 e casos de permissão passaram no PostgreSQL sintético local em 25/09; serviço Auth/Supabase real ainda pendente |
| F02 | Adaptador PostgreSQL com transação/ator isolados, credencial comum e integração de contexto | Contrato F01 | Gateway/configuração/rota e casos de isolamento passaram no PostgreSQL sintético local; serviços legados ainda não migrados por completo |
| S01 | Rascunhos privados, publicação/retificação de parecer com histórico e concorrência | P2 aprovado | Migração 007, API e telas implementadas; ensaio SQL integrado em andamento; 117 testes Node passaram em 13/09 antes das últimas alterações F02 |
| S02 | Configuração estrita, URLs e limite coerente de 15 MiB | P7 aprovado | Implementada; 17 testes de configuração passaram em 11/09; configuração PostgreSQL adicionada depois sob F02 |
| F03 | Ciclos, etapas, turmas, elegibilidade e campanhas; inscrição sem tema na disputa | F01/F02 | SQL 009–015, API e tela implementados parcialmente. Ensaio local de 200 chamadas concorrentes ao gateway passou em 01/10: cinco vagas/cinco confirmações, 193 recusas por lotação, duas por contenção e zero erros inesperados; p95 513,84 ms, pool máximo dez conexões. Não é carga HTTP/Auth real. Usuário definiu um projeto por etapa do ciclo. Seleção contextual 033 integrada e revisada localmente em 02/10: 199 cenários SQL e 335 testes Node passaram. Criação atômica e vínculo das novas inscrições ao espaço acadêmico continuam pendentes; políticas de reinscrição e leitura após intervenção foram apresentadas ao usuário |
| F04 | Gestão de contas/concessões e painéis de coordenação/contexto de tela | F01/F02/F03 | Consulta de pessoas/funções/bloqueios implementada localmente em 03/10 na 036, API/tela e navegação autorizada no backend; 220 SQL integrados, 11 focados adicionais e 371 Node passaram. Sem mutações administrativas ou autoridade por unidade. Gestão completa, último gestor/autogestão e serviços reais pendentes. Admin legado não ganha novas concessões automaticamente |
| D01 | Quarentena, fila recuperável, validação, antimalware e worker isolado | F01/F02 | Migrações 019–023: quarentena, fila privada, conclusão por posse, reserva idempotente, autorização/auditoria da leitura e reconciliação manual de reservas expiradas; núcleo Node PDF, pré-validação DOCX sem aprovação, adaptadores injetáveis e entrega autenticada de bytes pela API. 140 cenários SQL sintéticos e 253 testes Node passaram. Login efetivo, qpdf/ClamAV reais, sandbox, conversão DOCX, operação da reconciliação e homologação Auth/Storage pendentes |
| D02 | Download autenticado, conversão, prévia PDF e comentários ancorados | D01/S01 | Download/prévia de PDF aprovado passam pela API com Bearer e sem URL assinada; conversão, comentários ancorados e homologação real pendentes |
| M01 | Histórico completo de mensagens, cursor de leitura, solicitações e modelo de tela | F02 | Histórico/recibos 034–035 homologados localmente. Modelo backend, endpoints unificados e envio contextual 037 implementados em 04/10; aplicação integrada passou 382 Node e revisão passou 30 focados. 037 ainda não homologada: psql bloqueado pelo Windows. Privilégios residuais, Auth/Storage, visual e solicitações pendentes |
| B01 | Versão congelada, três membros, liberações de leitura/avaliação | F03/D01/F04 | Migrações 024–030: composição, congelamento, liberações, entrega privada, catálogo contextual, rubrica publicada e área de leitura do membro. 176 cenários SQL e 299 testes Node passaram; revisão focada do Astra registrada em 30/09. Notas, resultado e homologação Auth/Storage real pendentes |
| B02 | Rubricas, rascunhos individuais, confirmação, consolidação e publicação | B01 | Critérios/pesos configuráveis e publicação imutável da rubrica implementados na migração 029 e tela de coordenação. Escala, regra de consolidação, notas individuais, confirmação e publicação de resultado continuam pendentes |
| C01 | Calendário, prazos, prorrogações, reagendamentos e notificações | F03/F04/B01 | Migrações 031–032: agenda/reagendamento com CAS, conflitos entre todos os participantes, desativação da avaliação, calendário contextual e avisos mínimos transacionais. Homologação integrada 001–032 passou 192 cenários SQL em 01/10. Prazos gerais, prorrogações e inspeção visual/operacional continuam pendentes |
| E01 | Exportações autorizadas, filtros, expiração e proteção de fórmulas | F04/B02/C01 | Pendente |
| A01 | Acervo histórico separado, importação/catalogação dos TCAs anteriores, decisão de publicação, pesquisa e retirada | D02/B02 | Migrações 016–018, busca/detalhe público, cadastro, lote CSV e busca filtrada de metadados privados implementados; 113 cenários SQL e navegador sintético passaram. Ingestão de arquivos, inspeção, download e governança real pendentes |
| S03 | Sessões no backend, CSRF, CSP, scripts externos e proxy seguro | F02 e contrato Auth | Scripts extraídos, CSP restrita compartilhada com demo e proxy de exemplo corrigido; 184 testes Node passaram em 25/09. Sessões no backend/CSRF e validação visual/externa pendentes |
| O01 | Runtime/dependências, limites, recuperação, carga e documentação operacional | Demais módulos | Pendente |
| Q01 | Auditoria independente de engenharia, segurança e produto; notas 0–10 | Conjunto implementado e testes normais passando | Não iniciar antes disso |

## Contrato de isolamento transacional previsto para F02

- Token validado antes de obter o ator; não ler identidade/função do corpo da requisição.
- Login PostgreSQL dedicado sem superusuário, criação de roles/bancos, replicação ou `BYPASSRLS`; membro apenas do papel de execução necessário. Nunca reutilizar `sgtca_local` como credencial da aplicação.
- Uma conexão por transação: `BEGIN`, `SET LOCAL ROLE sgtca_api`, contexto de ator/request ID com parâmetros, guarda de conta ativa/permissão, operação, `COMMIT`; erro provoca `ROLLBACK`. Contexto não pode persistir para a próxima requisição. Não fazer repetição automática de escrita com resultado ambíguo.
- Reutilizar a mesma conexão e devolvê-la em todos os caminhos; conexão com falha de rollback é descartada. Pool limitado e timeout de aquisição/consulta. Contrato alinhado à documentação de [transações](https://node-postgres.com/features/transactions) e [pool](https://node-postgres.com/features/pooling) do node-postgres, consultada em 11/09/2026.
- Credencial de domínio não substitui rotinas administrativas de Auth/Storage por simples troca de chave; inventariar esses privilégios residuais. A identidade no contexto continua dependendo da API confiável, não é defesa contra uma API totalmente comprometida.
- Integração gradual: funções novas disponíveis somente quando o banco estiver configurado e validado. Não dar fallback permissivo para funções administrativas novas. A retirada completa do cliente privilegiado do domínio só será marcada após migrar e testar todos os fluxos existentes.

## Homologação coordenada

Em 25/09, o usuário esclareceu que o acervo deve servir como catálogo pesquisável e armazenamento organizado de **todos os TCAs anteriores**, inclusive os anteriores à implantação do SGTCA. O registro interno de um trabalho histórico não depende de conta ou projeto legado. A visibilidade para alunos depende de liberação documentada e arquivo seguro. A busca inicial prioriza título e tema; a ingestão histórica, retirada e consulta de arquivos são entregas separadas a homologar. Não apresentar a versão privada do projeto como se fosse o acervo institucional.

Em 25/09/2026, **199 testes Node e 113 cenários SQL em PostgreSQL local sintético** passaram, com as migrações 001–018 aplicadas em banco novo e preservado. O teste SQL verificou papéis, permissões, concorrência, fotografia legada, busca do acervo, invisibilidade de rascunhos, catalogação com auditoria, reversão de lote, busca privada filtrada e retirada. Auth, PostgREST, Storage, Nginx/TLS e importação de arquivos reais não compõem essa evidência.

Em 26/09/2026, a quarentena parcial de D01 elevou a suíte a **203 testes Node e 116 cenários SQL**, com migrações 001–019. A fila registra versões pendentes e a API recusa prévia/download sem aprovação, mas nenhum worker inspeciona ou libera arquivos. Os ensaios continuam sintéticos; D01 e A03 não estão concluídos.

Em 27/09/2026, **215 testes Node e 121 cenários SQL** passaram com migrações 001–020. Os casos novos cobrem posse expirada/repetida, evidência insuficiente, rejeição, retentativa, DOCX não aprovado e negativa de atualização direta por `service_role`. Os verificadores externos foram simulados nos testes Node; nenhum documento real foi liberado.

P7/A01 recebeu modelo Nginx sem publicação da raiz do repositório (`deploy/nginx/sgtca.conf`) e testes HTTP reais da allowlist do Express. Nginx não está instalado no ambiente de teste: validação de configuração, TLS, proxy e origem externa continuam pendentes. Em 25/09, scripts externos e CSP `script-src 'self'` passaram a usar cabeçalhos compartilhados na aplicação e demonstração; 184 testes Node passaram. Cookies/CSRF e entrega de documentos pela API ainda não foram concluídos.

A demonstração local inclui campanhas e coordenação com dados em memória. Os testes no navegador de 22/09 encontraram um botão de detalhes desabilitado indevidamente; a correção está no código e requer nova confirmação visual. Em 23/09, o navegador integrado não estava disponível para automação. Não confundir esse ambiente com Auth, PostgreSQL ou Storage reais.

O agente principal coordena a instância PostgreSQL e os runners para impedir conflitos. Agentes entregam migrações novas e testes, sem ligar/desligar a instância ou reaplicar bootstrap. Bases de ensaio são novas e sintéticas; as anteriores permanecem preservadas. Registrar hashes de migrações, papel executor, testes negativos e concorrência. Auth/PostgREST/Storage/TLS reais continuam fora da evidência até homologação específica.

Não marcar o sistema como concluído pela aparência de uma tela ou pelo sucesso de testes simulados. Critérios institucionais ainda pendentes ficam configuráveis e bloqueiam a liberação afetada, sem inventar normas da escola.
