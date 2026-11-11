# Instruções de trabalho no SGTCA

## Retomada e documentação — 02/11/2026

Leia também o [estado consolidado](./docs/ESTADO_ATUAL_SGTCA.md) e o [handoff de continuidade](./docs/HANDOFF_CONTINUACAO.md). Eles registram o checkpoint, evidências e próximas ações; não substituem as regras abaixo nem transformam propostas em implementação. A única jornada ativa é J02. A 047 está aplicada em homologação sintética e congelada, assim como 045/046; seu ensaio SQL está incompleto. Não interpretar `applied:false` no último relatório como ausência ou rollback: o harness usa esse valor quando a RPC já existe e não reaplica a migração. Conferir inventário antes de criar 048 ou posterior.

Relatórios antigos permanecem registros de seu recorte/data, inclusive suas notas; não são a análise crítica final do sistema. Não presumir testes atuais, serviços ligados ou bases antimalware válidas com base na leitura de documentação. A revisão documental de 02/11 não executou testes ou servidores.

## Segurança e privacidade obrigatórias

Antes de alterar código, SQL, infraestrutura ou fluxos de dados, leia [DIRETRIZES_SEGURANCA_E_LGPD.md](./DIRETRIZES_SEGURANCA_E_LGPD.md). A seção 4 contém riscos conhecidos; as seções 5–10 definem controles e evidências exigidas. Não apresente uma diretriz como proteção já implementada.

O usuário pediu que estruturas inseguras e propostas de alteração sejam apresentadas para sua opinião antes da implementação. Para mudanças estruturais ainda não autorizadas, prepare diagnóstico, proposta concreta, impacto e critérios de teste; aguarde essa opinião. Autorização já dada em conversa continua válida e não deve ser pedida novamente. Revisões, documentação e verificações locais com dados sintéticos podem prosseguir.

## Fontes de decisão

- Consulte [REQUISITOS_E_FEATURES_SGTCA.md](./REQUISITOS_E_FEATURES_SGTCA.md), o arquivo de funcionalidades deste projeto, antes de planejar, implementar ou revisar funcionalidades. Use-o para identificar requisitos, fluxos, permissões, regras de negócio e funcionalidades previstas; não trate uma funcionalidade descrita como já implementada sem conferir o código.
- Use também o [Plano Diretor](./PLANO_DIRETOR_SGTCA.md) e identifique divergências entre os documentos e o comportamento real. Ao implementar uma funcionalidade autorizada, mantenha sua descrição e situação atualizadas no arquivo de funcionalidades.
- `SGTCA_SPEC.md` é histórica. Não reintroduza cadastro de senha próprio, CPF sem necessidade aprovada, acesso do navegador a tabelas ou links públicos permanentes por causa de referências antigas.
- Preserve alterações locais existentes. Não substitua arquivos inteiros para fazer uma correção pontual.
- Não use `TCAmanager-main/` como código de produção da aplicação principal sem revisão e decisão específica.

## Regras para implementação

1. Derive a identidade do token validado e confira perfil ativo, função, vínculo, recurso e estado no backend. Negue ausências e valores desconhecidos, inclusive `NULL` em SQL.
2. Não transforme navegação, botão oculto ou UUID em autorização. Filtre registros e campos privados antes da resposta HTTP.
3. Preserve o modelo API-only. Não conceda acesso público a PostgREST/Storage para fazer um teste passar. Lembre que `service_role` ultrapassa RLS; reduza privilégios somente com projeto e testes adequados.
4. Segredos pertencem à infraestrutura, nunca ao frontend, Git, logs, fixtures ou documentação. Não abra nem imprima `.env` real para revisão que possa ser feita com `.env.example` e dados sintéticos.
5. Não disponibilize documentos sem validação e autorização; hash e assinatura de arquivo não equivalem a inspeção antimalware. Estados de quarentena/rejeição devem bloquear links e prévias quando implementados.
6. Garanta atomicidade de vagas, estados, versões e avaliações, com vínculos revalidados na transação. Não remova constraints, locks, auditoria ou verificações para contornar erros.
7. Use migrações incrementais; não execute bootstrap destrutivo ou descarte de dados reais sem autorização específica e recuperação validada. Não reescreva migrações já aplicadas.
8. Não publique a raiz do repositório. O exemplo de Nginx em `INSTRUCOES_DEPLOY_UBUNTU.md` tem risco documentado em A01 e não deve ser copiado como configuração aprovada.
9. Use runtime suportado, lockfile e dependências revisadas. Não acrescente serviços externos para processar dados de alunos sem avaliar finalidade, fornecedor e transferência.
10. Não afirme conformidade legal total. Documente o controle técnico entregue e as decisões/evidências institucionais ainda pendentes.

## Verificação e entrega

- Fluxo atualizado pelo usuário em 11/09/2026: acionar o agente crítico separado somente após concluir a implementação do sistema completo, antes da entrega final. Não acioná-lo a cada interação ou marco. Durante o desenvolvimento, o agente principal continua executando os testes pertinentes e corrigindo os problemas encontrados.
- Na revisão final, o agente crítico deve utilizar/testar o sistema de ponta a ponta, confrontar a implementação com os requisitos e o Plano Diretor e avaliar funcionalidade, aparência, eficiência, segurança e confiabilidade. Deve entregar ao agente principal um relatório consolidado de todas as mudanças necessárias identificadas, incluindo funcionalidades ausentes, erros e sugestões, com prioridade, impacto, evidência/passos de reprodução e critérios de verificação. Registrar também o que não pôde ser testado.
- O relatório final deve incluir notas de 0 a 10 por dimensão e uma nota global. Pela escala solicitada pelo usuário, 4–7 significa funcional, mas sem preparo para produção/uso oficial; 8 ou mais exige evidências de que o sistema atingiu o nível desejado. Não elevar a nota global apenas pelo acabamento visual de uma tela. O agente principal deve tratar os achados dentro do escopo autorizado e verificar as correções antes de concluir a entrega; pendências e decisões do usuário devem permanecer explícitas.
- O usuário autorizou executar servidor local e testar pelo navegador do painel lateral. Usar dados sintéticos; essa autorização não equivale a acesso a serviços reais, publicação ou aprovação das mudanças estruturais ainda pendentes.
- Execute `pnpm check` ou os testes pertinentes à alteração. Mudanças de autorização, upload, SQL e concorrência exigem casos negativos significativos; teste de serviço simulado não comprova segurança real do banco.
- Para mudanças SQL/infraestrutura, registrar homologação e os testes externos necessários. Se o ambiente não estiver disponível, deixe a limitação explícita; não marque o controle como aprovado.
- Não crie testes que apenas procuram palavras no documento para alegar conformidade. Verifique comportamento e permissões efetivas.
- Use o checklist da seção 10 das diretrizes para liberação. CI e proteção de implantação ainda não foram configurados por este documento; não alegue que existam bloqueios automáticos.
- Atualize risco/situação e documentação quando houver evidência nova, sem marcar proposta como correção.
- Ao concluir, informe arquivos alterados, comportamento afetado, verificação realizada e pendências relevantes. Não publique nem acesse serviços reais para testar segurança sem autorização correspondente.

## Workflow multiagente e autorização persistente

- Use o Astra para arquitetura, segurança, planejamento, delegação, coordenação, problemas complexos e triagem crítica; use o Sol como implementador normal e a Luna para tarefas simples, mecânicas, repetitivas ou de baixo risco. Essa é uma preferência de roteamento, não uma afirmação sobre o modelo efetivamente executado: a criação de um agente pode não informar o modelo atribuído.
- Delegação só existe quando um subagente real é criado pela ferramenta disponível. Toda tarefa delegada deve delimitar objetivo, arquivos/sistemas, comportamento esperado, critérios de aceitação, restrições, riscos específicos, regressões, casos-limite e testes. Não simule delegação em texto nem duplique trabalho.
- Após a implementação, faça validação normal com o agente apropriado ao risco. Agentes críticos devem ser independentes e inicialmente somente leitura: podem inspecionar, testar e produzir evidências, mas não corrigir. O Astra faz a triagem; a correção deve ser delegada a outro agente quando possível, seguida de testes e validação independente.
- O crítico final separado só deve ser acionado depois da implementação completa, antes da entrega. Se houver alteração significativa após a auditoria, faça revisão crítica focada nas áreas afetadas. Registre limitações e riscos residuais; documentação não transforma proposta ou risco em proteção implementada.
- A aprovação persistente do usuário para P1–P7 vale para implementação e homologação locais conforme [docs/PROPOSTA_CONCLUSAO_SISTEMA.md](docs/PROPOSTA_CONCLUSAO_SISTEMA.md). Ela não autoriza publicação, alteração de infraestrutura remota, eliminação de dados reais ou declaração de conformidade, e não deve ser solicitada novamente para o mesmo escopo.
