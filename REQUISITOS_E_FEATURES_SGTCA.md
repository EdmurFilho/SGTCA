# Catálogo de Requisitos e Funcionalidades do SGTCA

> Documento vivo para consolidar as funcionalidades discutidas para o Sistema de Gestão de Trabalhos de Conclusão de Ano (SGTCA).
>
> Este arquivo descreve o produto desejado. A presença de uma funcionalidade neste catálogo não significa que ela já esteja implementada.

## 1. Legenda

- **Confirmada:** funcionalidade solicitada ou aprovada para o produto.
- **Herdada e adaptada:** conceito aproveitado do `TCAmanager-main`, sem incorporação direta do código antigo.
- **Etapa futura:** funcionalidade desejada, mas fora do núcleo inicial.
- **A definir:** depende de decisão posterior da escola.

## 2. Visão do produto

O SGTCA será uma plataforma web unificada para acompanhar todo o ciclo do Trabalho de Conclusão de Ano: formação da orientação, desenvolvimento, envio de documentos, comunicação entre aluno e professor, revisão, banca, avaliação e arquivamento.

O produto não deve ser apenas uma alternativa ao Google Docs ou uma coleção de formulários. Seu diferencial deverá ser um fluxo especializado para o TCA, com:

- escolha anual de orientadores com controle justo e seguro de vagas;
- espaço próprio de cada projeto;
- uso de arquivos produzidos no Microsoft Word;
- repositório privado e histórico de versões;
- visualizador de PDF integrado à revisão;
- canal de comunicação entre aluno e orientador;
- acompanhamento claro de pendências e estados;
- banca e avaliação dentro do mesmo fluxo;
- revisão inteligente como evolução posterior;
- preservação da memória acadêmica da escola.

O sistema deve ser dimensionado inicialmente para aproximadamente 200 alunos, considerando que o maior pico simultâneo ocorrerá durante a abertura anual das inscrições de orientadores.

## 3. Princípios gerais

### REQ-GER-001 — Identidade autenticada

Todas as operações devem ser vinculadas à conta autenticada. O sistema não deve solicitar CPF para identificar o aluno durante a inscrição.

### REQ-GER-002 — API como porta de acesso

O navegador poderá utilizar o Supabase Auth para autenticação, mas os dados acadêmicos e as mutações do domínio deverão passar pela API do SGTCA.

### REQ-GER-003 — Menor privilégio

Cada usuário poderá visualizar ou modificar somente os recursos necessários para suas funções e vínculos.

### REQ-GER-004 — Múltiplas funções

Uma pessoa poderá possuir mais de uma função. Por exemplo, um professor poderá também atuar como avaliador ou coordenador.

### REQ-GER-005 — Histórico em vez de sobrescrita

Alterações importantes deverão produzir histórico e auditoria. Versões confirmadas de documentos e avaliações concluídas não deverão ser sobrescritas silenciosamente.

### REQ-GER-006 — Economia de recursos

Conversões, análises e tarefas pesadas deverão usar filas e limites de concorrência. O sistema não deverá exigir infraestrutura distribuída para a escala inicial da escola.

## 4. Usuários, funções e permissões

### 4.1 Funcionalidades de gestão de usuários

- criar usuários individualmente;
- convidar usuários por e-mail;
- importar usuários em lote;
- associar o usuário ao ano, etapa, turma e unidade escolar aplicáveis;
- atribuir uma ou mais funções ao mesmo usuário;
- ativar, desativar e reativar contas;
- recuperar ou redefinir acesso de forma segura;
- registrar quem criou, importou, desativou ou alterou permissões;
- impedir que contas desativadas acessem recursos acadêmicos;
- permitir que dados acadêmicos históricos sobrevivam à desativação da conta;
- futuramente suportar MFA obrigatório para funções de maior risco.

### 4.2 Organização inicial das funções

Esta estrutura é uma proposta inicial e deverá ser complementada com as novas funções e permissões definidas pela escola.

| Função | Finalidade | Permissões principais |
|---|---|---|
| Aluno | Desenvolver o próprio TCA | Participar da campanha quando elegível; acessar o próprio projeto; alterar campos permitidos; enviar documentos; conversar com o orientador; consultar revisões, prazos e resultados liberados |
| Professor orientador | Orientar os projetos vinculados | Consultar somente seus orientandos; acessar versões; comentar; responder mensagens; solicitar ajustes; aprovar etapas; congelar a versão que seguirá para banca |
| Avaliador | Avaliar projetos atribuídos | Acessar somente projetos e versões congeladas que lhe forem atribuídos; preencher rubrica, nota e parecer; não acessar conversas privadas da orientação por padrão |
| Coordenação | Administrar o processo acadêmico | Configurar anos, turmas, campanhas, prazos, orientadores, vagas, bancas e exceções; acompanhar o andamento; realizar intervenções justificadas e auditadas |
| Secretaria | Apoiar cadastros e relatórios | Importar e atualizar cadastros autorizados; consultar informações administrativas; não acessar o conteúdo integral dos trabalhos por padrão |
| Administrador técnico | Manter a plataforma | Configurar integrações e disponibilidade; gerenciar aspectos técnicos; não obter acesso acadêmico irrestrito apenas por ser administrador técnico |

### 4.3 Regras de autorização

- a função não deverá ser confiada quando enviada pelo frontend;
- a identidade será obtida do token autenticado;
- vínculos de aluno, orientador, avaliador, turma e campanha serão verificados no backend;
- permissões deverão considerar função, vínculo, estado do projeto e finalidade do acesso;
- intervenções excepcionais da coordenação deverão exigir justificativa e gerar auditoria;
- a matriz de permissões deverá possuir testes automatizados para acessos permitidos e proibidos;
- mudanças de função não deverão alterar retroativamente a autoria dos eventos históricos.

## 5. Inscrição anual de orientadores

Este módulo será inspirado funcionalmente no `TCAmanager-main`, mas adaptado às contas autenticadas, ao PostgreSQL, ao modelo anual e às permissões do SGTCA.

### 5.1 Campanhas anuais

- **Herdada e adaptada:** criar uma campanha de inscrição independente para cada ano ou ciclo;
- configurar data e horário de abertura;
- permitir abertura imediata pela coordenação;
- permitir encerramento manual ou automático;
- exibir os estados `rascunho`, `agendada`, `aberta`, `encerrada` e `cancelada`;
- utilizar exclusivamente o horário do servidor para decidir se a campanha está aberta;
- mostrar contagem regressiva sincronizada com o servidor;
- impedir inscrições antes da abertura ou depois do encerramento, mesmo por chamada direta à API;
- manter o histórico das campanhas anteriores sem misturar vagas e inscrições de anos diferentes.

### 5.2 Elegibilidade

- somente alunos previamente associados à campanha poderão participar;
- turma, etapa ou segmento serão derivados do cadastro escolar;
- o aluno não informará CPF, nome, função, turma ou identificador no formulário;
- o sistema verificará no servidor se o aluno pertence à etapa da oferta escolhida;
- contas inativas ou alunos não elegíveis deverão ser recusados;
- cada aluno poderá possuir no máximo uma inscrição válida por campanha.

### 5.3 Ofertas e vagas de orientação

- **Herdada e adaptada:** cadastrar professores participantes e quantidade de vagas;
- permitir que um professor possua ofertas diferentes por etapa ou segmento;
- exibir nome, foto institucional opcional, área de interesse e vagas restantes;
- permitir que a coordenação altere a quantidade de vagas antes da abertura;
- definir regras específicas para alterações depois da abertura;
- exibir vagas restantes em tempo quase real por polling ou mecanismo equivalente;
- tratar a contagem exibida como informativa: a confirmação definitiva ocorrerá no banco;
- impedir contadores negativos ou ocupação superior ao limite.

### 5.4 Experiência da “corrida” por orientador

- o aluno poderá entrar na página antes da abertura e aguardar a contagem regressiva;
- quando a campanha abrir, poderá escolher um professor disponível;
- a inscrição deverá exigir apenas escolha e confirmação, sem digitação de CPF ou nome;
- o tema do TCA não deverá ser obrigatório durante a corrida, para não desfavorecer quem demora digitando;
- cliques repetidos, múltiplas abas e reenvios não poderão gerar inscrições duplicadas;
- em caso de sucesso, o aluno receberá confirmação inequívoca e verá o orientador escolhido;
- se a vaga acabar durante a tentativa, o sistema deverá informar isso e permitir nova escolha;
- mensagens de erro deverão diferenciar campanha fechada, aluno não elegível, inscrição existente, oferta inválida e vaga esgotada;
- o resultado confirmado não dependerá de estado mantido apenas no navegador.

### 5.5 Integridade concorrente

- **Herdada e adaptada:** executar a reserva da vaga e a criação da inscrição na mesma transação PostgreSQL;
- bloquear ou atualizar atomicamente a oferta disputada;
- possuir restrição única por campanha e aluno;
- impedir overbooking mesmo com centenas de requisições concorrentes;
- suportar idempotência para reenvios acidentais;
- registrar horário de confirmação no servidor;
- registrar eventos de tentativa, sucesso, recusa e intervenção sem armazenar dados desnecessários.

### 5.6 Administração e relatórios da campanha

- acompanhar total de inscritos, vagas livres e vagas ocupadas;
- visualizar inscrições agrupadas por professor, etapa e turma;
- exportar resultados em XLSX ou CSV;
- permitir filtros e pesquisa;
- permitir reatribuição, cancelamento ou correção somente a usuários autorizados;
- exigir motivo para intervenções administrativas;
- atualizar os contadores de forma transacional ao cancelar ou reatribuir;
- manter o resultado histórico da campanha após seu encerramento.

### 5.7 Testes herdados do sistema anterior

- simular 200 alunos concorrendo simultaneamente por poucas vagas;
- simular vários cliques e abas da mesma conta;
- tentar inscrição antes da abertura;
- tentar inscrição em etapa diferente da permitida;
- tentar selecionar professor ou oferta inexistente;
- verificar que não existem vagas excedidas;
- verificar que um aluno não conquista duas vagas;
- garantir ausência de erros 5xx durante a disputa normal;
- medir latência da confirmação e estabelecer meta para o percentil 95.

## 6. Espaço do projeto e tema

- criar um espaço de projeto após a confirmação do orientador;
- separar a inscrição anual da criação e evolução do projeto acadêmico;
- permitir o cadastro do tema inicial depois da corrida de orientadores;
- permitir que o aluno proponha alterações no tema enquanto o estado permitir;
- permitir aprovação, rejeição ou solicitação de ajuste do tema pelo orientador;
- registrar histórico das alterações de tema;
- mostrar claramente tema atual, orientador, aluno, turma, prazos e estado do projeto;
- impedir alterações de tema depois do congelamento para banca, salvo intervenção administrativa justificada;
- suportar estados como `orientador_definido`, `em_producao`, `em_revisao`, `ajustes_solicitados`, `pronto_para_banca`, `enviado_banca`, `aprovado`, `ajustes_da_banca` e `concluido`;
- mostrar uma linha do tempo das principais etapas e eventos.

## 7. Repositório de documentos

### 7.1 Upload e formatos

- aceitar arquivos DOCX produzidos no Microsoft Word;
- aceitar PDFs enviados diretamente;
- não obrigar aluno ou professor a utilizar Google Docs;
- validar extensão, MIME type, assinatura binária e estrutura interna;
- aplicar limite inicial sugerido de 15 MB por arquivo;
- aplicar limite inicial sugerido de 10 versões confirmadas por projeto;
- impedir nomes de arquivo de controlar o caminho de armazenamento;
- armazenar os objetos usando identificadores aleatórios;
- manter os buckets privados;
- usar links temporários e autorizados para download;
- colocar novos uploads em quarentena até a validação;
- verificar arquivos com antivírus antes de disponibilizá-los;
- aplicar limites por usuário, projeto, IP e intervalo de tempo.

### 7.2 Conversão e pré-visualização

- converter DOCX para PDF em processo isolado;
- limitar inicialmente a uma conversão simultânea;
- impor tempo, CPU e memória máximos por conversão;
- validar o PDF gerado antes de disponibilizá-lo;
- informar estados como `enviado`, `em_validacao`, `em_conversao`, `pronto_para_previa`, `rejeitado` e `falha_na_conversao`;
- permitir que o aluno confira a prévia antes de confirmar a versão oficial;
- permitir descartar uma tentativa que falhou ou ficou incorreta;
- preservar o DOCX original e o PDF convertido conforme a política de retenção.

### 7.3 Versionamento

- numerar versões sequencialmente por projeto;
- registrar autor do envio, data, tamanho, hash, tipo e estado de processamento;
- tornar versões confirmadas imutáveis;
- criar uma nova versão para qualquer alteração posterior;
- permitir download conforme vínculo e permissão;
- mostrar histórico cronológico de versões;
- indicar qual versão está em revisão;
- indicar qual versão é a mais recente;
- congelar exatamente uma versão para cada rodada de banca;
- impedir exclusão silenciosa de versões oficiais;
- permitir descarte apenas conforme política e estado definidos;
- arquivar a versão final aprovada no repositório institucional.

## 8. Canal de mensagens e acompanhamento

- criar um canal de comunicação por projeto entre aluno e professor orientador;
- exibir mensagens em ordem cronológica;
- identificar autor e horário de cada mensagem;
- permitir respostas relacionadas ao desenvolvimento do projeto;
- restringir o canal aos participantes autorizados;
- não permitir que avaliadores vejam conversas privadas da orientação por padrão;
- preservar o histórico quando o orientador for substituído, aplicando as regras de acesso definidas pela escola;
- permitir que a coordenação acesse conversas somente quando houver permissão, finalidade e auditoria;
- permitir mensagens associadas a uma versão específica;
- permitir marcar solicitações como pendentes ou resolvidas;
- evitar envio duplicado quando houver reenvio de rede;
- sanitizar conteúdo para impedir XSS;
- definir posteriormente se o canal aceitará anexos além das versões oficiais;
- definir política de edição e exclusão de mensagens, preservando auditoria quando aplicável.

## 9. Notificações

- notificar o aluno quando o orientador enviar mensagem ou solicitar alteração;
- notificar o professor quando houver nova versão ou mensagem;
- notificar participantes sobre prazos próximos;
- notificar o aluno quando tema, versão ou etapa mudar de estado;
- notificar avaliadores quando uma banca for atribuída e liberada;
- apresentar notificações dentro do sistema;
- avaliar posteriormente notificações por e-mail;
- permitir preferências sem ocultar avisos obrigatórios;
- evitar notificações repetidas para o mesmo evento.

## 10. Visualizador e revisão de PDF

- utilizar um visualizador próprio baseado em PDF.js hospedado localmente;
- renderizar o PDF no navegador para economizar recursos do servidor;
- oferecer navegação por páginas, zoom, busca e ajuste à largura;
- permitir revisão sem depender do Google Docs;
- permitir comentários ancorados em página, região ou trecho selecionado;
- distinguir comentários gerais de comentários localizados;
- permitir respostas do aluno e do professor;
- permitir marcar comentários como abertos, respondidos, resolvidos ou reabertos;
- manter comentários vinculados à versão correta;
- impedir que comentários de uma versão alterem o conteúdo imutável da versão;
- permitir filtros por estado e autor;
- mostrar ao aluno quais ajustes ainda estão pendentes;
- oferecer comparação básica entre versões em uma fase posterior;
- preservar comentários privados da orientação fora da visão da banca por padrão.

## 11. Painel do aluno

- mostrar identidade, orientador e estado do projeto;
- permitir acesso à campanha anual quando aplicável;
- cadastrar ou solicitar mudança de tema;
- acessar o repositório do próprio projeto;
- enviar DOCX ou PDF;
- acompanhar validação e conversão;
- confirmar ou descartar prévias;
- consultar histórico de versões;
- visualizar PDF e comentários;
- responder mensagens e solicitações;
- acompanhar pendências e prazos;
- consultar informações da banca quando liberadas;
- visualizar notas e pareceres somente após publicação autorizada;
- encerrar sessão com segurança.

## 12. Painel do professor orientador

- mostrar vagas ofertadas e ocupadas por campanha;
- listar somente alunos sob sua orientação;
- pesquisar e filtrar orientandos;
- visualizar tema, estado e pendências de cada projeto;
- abrir o espaço de cada projeto;
- acessar repositório e histórico de versões;
- visualizar e revisar PDFs;
- criar comentários e solicitações de alteração;
- conversar com o aluno no canal do projeto;
- aprovar tema ou solicitar ajuste;
- aprovar uma versão para avanço de etapa;
- declarar o trabalho pronto para banca;
- congelar a versão que seguirá para avaliação;
- acompanhar retorno da banca conforme permissão;
- não alterar versões antigas.

## 13. Coordenação e administração acadêmica

- gerenciar usuários, funções, turmas, etapas e anos letivos;
- configurar campanhas de inscrição e vagas;
- cadastrar áreas de interesse e informações de orientadores;
- acompanhar projetos por estado, turma, orientador e prazo;
- configurar calendário e prazos;
- atribuir ou substituir orientadores mediante justificativa;
- configurar bancas e avaliadores;
- acompanhar entregas atrasadas e pendências;
- reabrir etapas somente conforme regra e auditoria;
- consultar relatórios operacionais;
- exportar dados autorizados;
- consultar eventos de auditoria conforme permissão;
- gerenciar políticas de retenção e arquivamento aprovadas pela escola;
- não obter acesso irrestrito ao conteúdo dos trabalhos apenas por possuir função administrativa.

## 14. Banca e avaliação

- criar bancas e atribuir avaliadores;
- liberar somente a versão congelada do projeto;
- impedir acesso a versões em produção não liberadas;
- oferecer visualização dividida entre PDF e formulário de avaliação;
- utilizar rubricas configuráveis;
- permitir notas, critérios e parecer textual;
- salvar rascunho de avaliação;
- confirmar avaliação com ação explícita;
- tornar avaliações confirmadas imutáveis;
- permitir correção administrativa apenas como novo evento, nunca sobrescrita silenciosa;
- impedir que aluno ou professor atribuam nota sem a função e a banca correspondentes;
- consolidar o resultado da banca de forma transacional;
- permitir resultado `aprovado`, `ajustes_requeridos` ou outros definidos pela escola;
- publicar notas e pareceres ao aluno somente no momento autorizado.

## 15. Repositório institucional e memória acadêmica

- arquivar trabalhos finais aprovados;
- separar o repositório institucional do espaço de trabalho em andamento;
- definir quais usuários podem pesquisar trabalhos anteriores;
- permitir busca por ano, tema, área e outros metadados autorizados;
- não publicar automaticamente dados pessoais ou trabalhos;
- aplicar política de retenção e base legal aprovada pela escola;
- registrar autorização ou fundamento aplicável para disponibilização;
- permitir retirada, anonimização ou restrição quando exigido pela governança.

## 16. Revisão inteligente — etapa futura

A revisão inteligente deverá ser implementada somente depois que autenticação, documentos, mensagens, revisão humana, estados, banca, segurança e LGPD estiverem estáveis.

Funcionalidades desejadas:

- verificar uso das fontes padronizadas Times New Roman ou Arial;
- apontar possíveis inconsistências de formatação;
- identificar seções possivelmente ausentes;
- comparar versões e destacar mudanças;
- sugerir pontos que merecem revisão;
- auxiliar na conferência de referências e estrutura;
- integrar eventual análise de similaridade ou plágio;
- avaliar uso de detecção de escrita por IA somente após análise técnica, pedagógica, contratual e de proteção de dados;
- apresentar resultados como apoio, nunca como decisão automática;
- permitir revisão e confirmação humana;
- registrar qual versão foi analisada e qual ferramenta produziu o resultado;
- enviar a serviços externos apenas o mínimo de dados necessário e, quando possível, de forma pseudonimizada.

A revisão inteligente não deverá:

- substituir o professor ou a banca;
- alterar automaticamente o documento do aluno;
- reprovar ou acusar o aluno automaticamente;
- tratar detectores de IA como prova conclusiva;
- enviar documentos a terceiros sem base legal, transparência e contrato adequados.

## 17. Segurança, privacidade e LGPD

### 17.1 Privacidade

- coletar somente dados necessários para as finalidades escolares;
- eliminar o CPF do fluxo de inscrição;
- considerar o tratamento de dados de crianças e adolescentes;
- documentar finalidade, base legal, retenção, compartilhamentos e responsáveis;
- permitir atendimento aos direitos dos titulares;
- avaliar a necessidade de Relatório de Impacto à Proteção de Dados;
- controlar transferências internacionais e fornecedores externos;
- evitar dados pessoais em nomes de objetos, URLs, logs e metadados desnecessários;
- definir prazos de retenção para contas, versões, mensagens, avaliações e auditoria;
- aplicar descarte seguro ao final da retenção.

### 17.2 Segurança da aplicação

- senhas serão gerenciadas pelo provedor de autenticação, nunca armazenadas pela aplicação;
- chaves administrativas permanecerão somente no backend;
- tabelas acadêmicas não serão acessadas diretamente pelo navegador;
- aplicar RLS como defesa adicional, sem depender dela como única camada;
- prevenir IDOR verificando identidade e vínculo em todas as operações;
- usar validação de entrada e respostas de erro sanitizadas;
- aplicar proteção contra XSS, CSRF quando aplicável, injeção e abuso de API;
- aplicar rate limiting por endpoint e identidade;
- utilizar HTTPS em produção;
- utilizar cookies ou tokens conforme arquitetura aprovada, com proteção adequada;
- não registrar senhas, tokens ou conteúdo integral de documentos nos logs;
- auditar mudanças de função, vagas, orientador, projeto, banca e avaliação;
- manter dependências fixadas e atualizadas;
- executar backups criptografados e testes de restauração;
- possuir processo de resposta a incidentes.

## 18. Desempenho e uso responsável de recursos

- suportar cerca de 200 alunos no universo inicial;
- suportar pico de aproximadamente 200 tentativas simultâneas durante a inscrição;
- considerar entre 10 e 30 usuários simultâneos no uso cotidiano;
- processar uploads e conversões em fila;
- iniciar com uma conversão DOCX simultânea;
- evitar processamento de PDF no servidor quando puder ocorrer no navegador;
- não executar revisão inteligente em cada digitação ou tentativa de upload;
- executar análises pesadas apenas sobre versões confirmadas ou finais;
- deduplicar arquivos por hash quando tecnicamente e juridicamente adequado;
- monitorar tamanho da fila, falhas, espaço em disco, latência e erros;
- expandir infraestrutura apenas quando métricas demonstrarem necessidade.

## 19. Compatibilidade e acessibilidade

- funcionar em navegadores modernos utilizados pela escola;
- possuir layout responsivo para computadores e celulares;
- oferecer navegação por teclado;
- utilizar rótulos, foco visível e mensagens acessíveis;
- não depender somente de cor para informar estados;
- exibir feedback claro em erros e ações demoradas;
- aceitar documentos produzidos em versões comuns do Microsoft Word;
- gerar PDFs visualmente estáveis;
- permitir uso das fontes padronizadas Times New Roman e Arial.

## 20. Auditoria, relatórios e monitoramento

- registrar eventos importantes com ator, data, ação, recurso e identificador de requisição;
- evitar conteúdo integral e dados sensíveis nos eventos;
- permitir consulta de auditoria somente a funções autorizadas;
- produzir relatórios de campanhas, vagas, projetos, prazos, entregas e bancas;
- exportar relatórios sem expor dados além do necessário;
- monitorar disponibilidade da API, banco, armazenamento e worker;
- monitorar falhas de login sem revelar se determinado e-mail existe;
- monitorar tentativas excessivas de inscrição e upload;
- alertar sobre espaço de armazenamento, fila parada e falhas repetidas.

## 21. Estados e fluxos principais

### 21.1 Campanha de inscrição

```text
rascunho → agendada → aberta → encerrada
                     ↘ cancelada
```

### 21.2 Inscrição do aluno

```text
elegível → aguardando_abertura → confirmada
                              ↘ vaga_esgotada
                              ↘ recusada
confirmada → cancelada/reatribuída somente por fluxo autorizado
```

### 21.3 Projeto

```text
orientador_definido
  → em_producao
  → em_revisao
  → ajustes_solicitados
  → pronto_para_banca
  → enviado_banca
  → aprovado | ajustes_da_banca
  → concluido
```

### 21.4 Documento

```text
enviado
  → em_validacao
  → em_conversao (quando DOCX)
  → pronto_para_previa
  → confirmado
  → em_revisao
  → superado_por_nova_versao | congelado_para_banca
```

Estados alternativos incluem `arquivo_rejeitado`, `conversao_falhou` e `descartado_antes_da_confirmacao`.

### 21.5 Comentário ou solicitação

```text
aberto → respondido → resolvido
                    ↘ reaberto
```

## 22. Situação atual da implementação

### Implementado ou parcialmente implementado

- servidor Node.js e API;
- Supabase Auth;
- modelo API-only inicial;
- login de aluno e professor;
- perfis básicos com uma função por usuário;
- dashboard básico do aluno;
- dashboard básico do professor;
- vínculo inicial entre aluno, orientador e projeto;
- vagas básicas por professor;
- inscrição atômica inicial;
- mudança básica de projeto para `enviado_banca`;
- testes automatizados iniciais.

### Ainda não implementado

- campanhas anuais completas de inscrição;
- múltiplas funções e matriz de permissões definitiva;
- gestão administrativa de usuários;
- repositório funcional de documentos;
- upload, quarentena, antivírus e conversão;
- histórico funcional de versões;
- canal de mensagens;
- notificações;
- alteração e aprovação de tema;
- visualizador e revisão de PDF;
- comentários ancorados;
- painel completo de coordenação;
- painel completo de avaliador;
- bancas, rubricas e publicação de notas;
- repositório institucional;
- revisão inteligente.

## 23. Decisões ainda necessárias

- lista final de funções institucionais;
- permissões detalhadas de cada função;
- possibilidade e regras para um usuário acumular funções;
- dados que a escola importará para alunos e funcionários;
- etapas, turmas e segmentos atendidos;
- critérios de elegibilidade para campanhas;
- regras de cancelamento e reatribuição de orientador;
- informações públicas exibidas sobre professores;
- prazos e quantidade máxima de versões;
- tamanho máximo definitivo dos arquivos;
- regras para anexos no canal de mensagens;
- política de edição e exclusão de mensagens;
- rubricas e cálculo da banca;
- momento de publicação de notas e pareceres;
- política de arquivo institucional;
- política de retenção e descarte;
- necessidade de MFA por função;
- uso ou não de serviços externos de similaridade, plágio ou IA;
- regras para escolas, unidades ou turmas adicionais no futuro.

## 24. Espaço para novas funcionalidades

Adicione novas ideias abaixo. Ao detalhá-las, recomenda-se informar:

- nome da funcionalidade;
- usuário ou função beneficiada;
- problema que resolve;
- fluxo esperado;
- dados utilizados;
- quem pode visualizar e alterar;
- riscos ou exceções conhecidos;
- prioridade desejada.

### Novas ideias

- [ ] A definir.

