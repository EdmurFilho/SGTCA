# Proposta concreta para concluir o SGTCA

> **Atualização editorial em 02/11/2026.** **Enquadramento de proposta/plano:** requisitos, desenho e critérios aqui registrados continuam orientação, não evidência de entrega. A aprovação persistente P1–P7 cobre implementação e homologação local, sem publicação, infraestrutura remota, descarte de dados reais ou conformidade legal. Consulte o [estado atual](./ESTADO_ATUAL_SGTCA.md) para distinguir concluído, ativo e pendente.


Data: 11/09/2026. **Situação: P1–P7 aprovados pelo usuário para desenvolvimento local.**

Esta proposta reúne as decisões técnicas necessárias para implementar o conjunto principal dos requisitos sem pedir aprovação a cada marco. Em 11/09/2026, o usuário respondeu: “Aprovo P1–P7 para desenvolvimento local”. A aprovação cobre os padrões e o alcance da seção 4; não significa implementação, implantação nem liberação para dados reais. O bloqueio A02, a instância PostgreSQL e os testes locais com dados sintéticos já haviam sido autorizados.

## 1. Diagnóstico e escopo

O sistema atual possui login, projetos, inscrição básica, orientação, versões, mensagens e notificações. Ainda não oferece o ciclo completo de campanhas anuais, coordenação, bancas, publicação de resultados e acervo. O modelo de função única e as tabelas atuais não bastam para acrescentar esses módulos com suas regras de sigilo.

Além dessas ausências, as diretrizes registram propostas ainda não aprovadas: isolamento de arquivos, proteção de pareceres, auditoria, congelamento da versão da banca, redução de privilégios e proteção de sessões. Os riscos e evidências permanecem em `DIRETRIZES_SEGURANCA_E_LGPD.md`, seção 4. A autorização genérica para continuar o desenvolvimento não foi tratada como aprovação específica dessas decisões.

Escopo proposto: concluir os módulos principais das seções 4–15 e os controles técnicos das seções 17–21 dos requisitos. IA e pesquisa no texto integral ficam como etapas futuras, conforme o próprio documento; não haverá envio de trabalhos a fornecedores externos. Regras institucionais ainda indefinidas serão configuráveis, sem publicação automática de dados nem enquadramento legal presumido.

## 2. Pacote estrutural para aprovação

### P1 — Funções, contexto e campanhas

**Mudança:** manter a mesma conta autenticada, acrescentar atribuições de várias funções, permissões atômicas, escopos e vigência. Conta inativa e bloqueio explícito prevalecem sobre concessões. A API calcula navegação e ações; cada chamada revalida o acesso. Coordenação e administração de contas são permissões diferentes; nenhuma concede leitura irrestrita de conversas, rascunhos ou notas individuais.

**Modelo incremental:** catálogos de funções/permissões, atribuições com início/fim/escopo, bloqueios explícitos; ciclos, etapas, turmas, campanhas, elegibilidade, ofertas e inscrições. Unicidade por aluno/campanha e capacidade da oferta protegidas no banco. O tema deixa de ser obrigatório durante a disputa de vagas e é preenchido depois, no projeto.

**Transição:** os vínculos atuais de aluno e orientador serão preservados. A antiga função `admin` não ganhará novos poderes automaticamente; será necessário mapear concessões explicitamente. Dados anteriores ficarão associados a um ciclo legado identificado, sem misturar vagas com novas campanhas. Migração ensaiada com fotografia dos registros antes/depois.

**Padrões propostos:** coordenação pode preparar/abrir/encerrar campanhas e cadastrar elegíveis. Alterações depois da abertura, cancelamento e reatribuição exigem permissão específica e justificativa; ficam registradas, sem exclusão do histórico. Redução de capacidade abaixo da ocupação é recusada. Sem critérios de elegibilidade cadastrados, a campanha não abre.

**Testes de aceite:** 200 alunos sintéticos concorrendo por poucas vagas, mesma conta em várias abas, campanha fora do horário, aluno inelegível, etapa errada, reatribuição concorrente e preservação de histórico. Medir latência e erros; ausência de overbooking não substitui a medida de desempenho.

### P2 — Pareceres e correções privadas (A08)

**Decisão pedagógica proposta:** rascunhos de parecer ficam privados do orientador responsável. O aluno recebe o conteúdo apenas depois de uma conclusão explícita. Parecer publicado não volta silenciosamente a rascunho: correção posterior cria nova revisão com autoria, data, justificativa e conteúdo anterior preservado.

**Impacto:** um aluno que hoje recebe rascunhos deixará de recebê-los. O filtro será feito antes da resposta HTTP, incluindo listagem de versões e detalhes. Comentários por página/região terão estado pendente/resolvido e referência à versão imutável; resolver não apaga o comentário.

**Teste:** aluno e avaliador não conseguem obter rascunhos por URL/ID/API; orientador substituído perde acesso; duas conclusões concorrentes não sobrescrevem histórico. Reabertura exige a ação e a justificativa autorizadas.

### P3 — Arquivos, prévia e processamento (A03, A09, A10)

**Mudança:** todo upload entra em quarentena privada, com tarefa persistida no PostgreSQL. Validação estrutural, antimalware e conversão ficam fora do processo HTTP, em worker com uma tarefa simultânea. Sem verificador disponível, o documento continua bloqueado. PDF e DOCX seguem o limite atual de 15 MiB e até 10 versões confirmadas.

**Estados e dados:** registrar resultado de inspeção, versão da ferramenta, hash, tentativas e transições; fila com posse temporária da tarefa e recuperação após falha. Original e PDF derivado ficam separados. Sem sobrescrever arquivo confirmado. Objetos anteriores recebem estado de inspeção pendente e precisam de reprocessamento antes de serem novamente disponibilizados.

**Impacto operacional:** o envio deixa de equivaler a disponibilidade imediata. A tela mostra processamento, erro recuperável ou rejeição. Antimalware/conversão aumentam consumo de disco/CPU/memória; o worker será manual no desenvolvimento e isolado na implantação, com limites medidos antes de habilitar carga real. Nenhum serviço externo processará os documentos.

**Entrega proposta:** visualização e download através da API autenticada, com revalidação de acesso e inspeção; não liberar listagem ou escrita do Storage ao navegador. Criar prévia PDF com navegação por páginas e comentários ancorados. Manter temporários e exportações privados, com expiração e reconciliação de objetos órfãos comprovados.

**Testes:** arquivos inválidos, expansão excessiva, conteúdo ativo proibido, falha/timeout do verificador, falha de armazenamento, reinício, recuperação de tarefa e tentativas de obter original/derivado em cada estado. Medir picos de upload e manter a API responsiva. Documentar o que a análise de arquivo não consegue garantir.

### P4 — Banca e publicação dos resultados (A07)

**Mudança:** envio à banca escolhe e congela uma versão confirmada e inspecionada na mesma transação, compartilhando locks com uploads e mudanças de vínculo. A banca tem três pessoas distintas, incluindo orientador, especialista e membro adicional. Uma atribuição global de avaliador não permite acesso sem vínculo com aquela banca.

**Padrão proposto para as duas liberações:** coordenação libera a leitura explicitamente; a avaliação exige habilitação explícita da coordenação e horário dentro da janela configurada pelo servidor. Assim, agendar uma apresentação não publica automaticamente a prova nem abre notas. Mudanças de janela ou composição exigem justificativa e preservam a autoria anterior.

**Rubricas:** configuráveis por ciclo, com critérios, escala e pesos; congeladas antes do início das avaliações. Cada membro vê apenas sua avaliação ainda não publicada. Campos começam vazios. Confirmação final é imutável; retificação cria evento. Sem rubrica, regra de consolidação e janela definidas, a banca não entra em avaliação.

**Publicação:** resultado só é consolidado com as avaliações exigidas e publicado por ação explícita autorizada. Nota mínima, regra de arredondamento, resultado acadêmico e pesos não serão inventados como normas escolares: são parâmetros obrigatórios antes de utilizar o ciclo oficialmente.

**Testes:** corridas entre envio/upload/troca de orientador; tentativa antes da primeira/segunda liberação; leitura de avaliação alheia; membro removido; mesma pessoa em duas posições; alterações concorrentes da rubrica; confirmação repetida; reabertura e publicação concorrentes.

### P5 — Coordenação, prazos, relatórios e acervo

**Mudança:** painéis de coordenação e avaliador, gestão das concessões explicitamente autorizadas, calendário, prorrogações, relatórios e acervo separado do projeto privado. Prazos efetivos são calculados no backend; alterações guardam data anterior/nova e motivo.

**Padrões propostos:** concessão de prorrogações fica em permissão específica da coordenação; estudante/orientador podem consultar a data aplicável, mas não conceder prazo a si mesmos. Motivo detalhado fica restrito; avisos comuns mostram apenas a alteração necessária. Reagendamento verifica conflitos dos membros e atualiza a janela da banca.

**Relatórios:** filtros e colunas autorizadas são aplicados no servidor; CSV/XLSX neutralizam fórmulas fornecidas pelo usuário. Exportações com dados pessoais têm finalidade, auditoria, expiração e limites. Download em lote permanece dependente de permissão específica.

**Acervo:** só recebe a versão final aprovada, concluída e explicitamente publicável. Pesquisa inicial nos metadados. Acesso apenas autenticado; não inclui mensagens, pareceres privados, versões intermediárias nem avaliações individuais. A publicação exige registrar a decisão/fundamento institucional pertinente; um campo preenchido não será apresentado como validação jurídica. Autoria e metadados públicos serão escolhidos pela instituição antes de ativar publicação real.

**Testes:** prorrogação individual não altera terceiros; conflito de agenda é recusado; justificativa privada não aparece no aviso/exportação comum; filtros de relatório não ampliam escopo; acervo não retorna projeto privado; retirada revoga acessos futuros.

### P6 — Auditoria e privilégios (A04, A06)

**Mudança proposta:** separar credencial de migração, acesso comum e processamento de arquivos. O acesso comum ao banco usará papel dedicado sem superusuário, sem `BYPASSRLS` e sem DDL. Identidade validada será aplicada somente dentro da transação; políticas e operações controladas verificarão função, recurso e estado. Não conceder acesso de domínio a `anon`/`authenticated` para tornar a integração conveniente.

**Auditoria:** eventos mínimos na transação de mutações críticas, com ator, ação, recurso, horário e resultado. A credencial comum não atualiza nem remove eventos. Downloads e exportações registram autorização/entrega sem copiar texto privado, tokens ou URLs de arquivo. Credenciais residuais necessárias a Auth/Storage serão inventariadas e isoladas; esta separação não elimina a confiança no backend para identificar o ator.

**Impacto:** alteração de integração, permissões e migrações será ensaiada antes de substituir o cliente privilegiado existente. O processo HTTP deixará de usar uma única chave administrativa para todo o domínio. Backups e cópia protegida de auditoria exigem configuração operacional antes do uso oficial.

**Testes:** executar com o papel real da aplicação, testar privilégios efetivos, vazamento de contexto entre conexões, leitura indevida, DDL, alteração de função, exclusão de auditoria e rollback quando falha um evento obrigatório. O teste sintético não substitui homologação de Auth/Storage e rede.

### P7 — Sessões, publicação e operação (A01, A05, A09–A11)

**Mudança:** migrar os scripts para arquivos próprios e retirar `unsafe-inline` de scripts. Sessões passam a cookies `HttpOnly`, `Secure` em produção e `SameSite`, com proteção CSRF, validação de origem, renovação concorrente e logout no backend. Preservar Supabase Auth, sem cadastro de senha próprio no banco de domínio.

**Implantação proposta:** proxy encaminha ao Express; apenas páginas/assets da lista explícita são públicos. Nunca usar a raiz do repositório como diretório servido. Validar configuração integral, HTTPS público, limites alinhados, runtime suportado e dependências revisadas. Limitação por identidade/ação complementará limites por IP sem tratar uma escola inteira como uma única pessoa.

**Impacto:** nova sessão pode exigir que usuários entrem novamente; a mudança deve ser coordenada na futura implantação. Alteração de proxy, sessão ou credenciais em um servidor real não é executada apenas pela aprovação deste plano local.

**Testes:** login/renovação/logout, CSRF, origem indevida, cookies/cabeçalhos e cargas de texto malicioso; arquivos sentinela internos inacessíveis; recuperação de falhas, 50 sessões simultâneas, consumo do worker e plano de backup/restauração. Ambiente externo e TLS precisam de homologação própria.

## 3. Ordem e evidências

1. P1 e P6: fundação incremental de permissões, ciclos e eventos; preservar dados e testar os papéis reais.
2. P2 e P3: sigilo dos pareceres, repositório seguro, processamento, prévia e correções.
3. Campanhas, mensagens completas e painéis, incluindo paginação e leitura com cursor de mensagens efetivamente vistas.
4. P4 e P5: banca, coordenação, prazos, exportações, publicação e acervo.
5. P7, recuperação, integração completa e ensaio de carga; atualizar situação de cada requisito e risco conforme a evidência.
6. Somente quando a implementação completa estiver pronta: acionar o agente crítico separado para uso de ponta a ponta, relatório por dimensão, nota global 0–10, prioridades, reprodução e limitações. Tratar os achados e verificar as correções antes da entrega final.

Não se reaplicará bootstrap destrutivo sobre as bases existentes. Cada alteração de banco será uma migração nova, acompanhada de teste de preservação e autorização. Novas bases sintéticas podem ser criadas para os ensaios já autorizados. Restauração e ambiente externo serão registrados como pendências quando ainda não houver evidência.

## 4. Alcance da aprovação solicitada

Aprovar P1–P7 autoriza a implementação e homologação **locais**, com os padrões explícitos acima, preservando alterações e dados existentes. Uma alteração futura que amplie acesso, envie dados a fornecedores ou mude estes padrões deverá ser apresentada separadamente. Não é aprovação para publicar o sistema, alterar infraestrutura remota, apagar dados reais ou declarar conformidade legal.

Permanecem decisões institucionais antes do uso oficial: responsáveis, bases legais, retenção, dados e etapas importados, concessões nominais, rubricas, critérios de aprovação, metadados publicáveis, política de downloads e evidências de recuperação. A aplicação oferecerá configuração e verificações; não inventará essas decisões em nome da escola.
