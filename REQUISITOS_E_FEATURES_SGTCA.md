# Catálogo de Requisitos e Funcionalidades do SGTCA

> Documento vivo para consolidar as funcionalidades discutidas para o Sistema de Gestão de Trabalhos de Conclusão de Ano (SGTCA).
>
> Este arquivo descreve o produto desejado. A presença de uma funcionalidade neste catálogo não significa que ela já esteja implementada.

> **Situação consolidada em 02/11/2026:** consulte [estado atual](./docs/ESTADO_ATUAL_SGTCA.md) e [quadro](./docs/QUADRO_DESENVOLVIMENTO.md). J01 entregue localmente, J02 ativa. Preparação PDF possui evidências locais; entrega oficial047 está implementada com homologação incompleta. Componentes DOCX existem, mas o último ensaio real falhou e a entrada DOCX segue desabilitada. Banca, acervo e gestão têm fundamentos parciais; jornadas seguintes e crítico final não concluídos. Registros datados abaixo são históricos, não testes repetidos nesta revisão documental.

## 1. Legenda

**Meu TCA do aluno — 27/11/2026.** A tela carrega a prévia autorizada da versão oficial atual e dá acesso ao parecer publicado. Enquanto o parecer está pendente, o botão informa essa situação. O histórico identifica cada versão pelo número e pela situação do parecer, com ações para abrir e baixar. Abaixo do histórico, o aluno escolhe o documento e confirma o envio uma vez. A página acompanha a inspeção, a conversão quando habilitada e o registro da versão oficial. Ao sair antes da conclusão, o aluno pode retomar a preparação existente. [Fluxo de preparação](docs/CONTRATO_PREPARACAO_DOCUMENTO.md)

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
- prorrogações e reagendamentos excepcionais sem desorganizar o calendário geral;
- relatórios e exportações que reduzam o trabalho manual da escola;
- acervo pesquisável de trabalhos finais para toda a comunidade autenticada;
- revisão inteligente como evolução posterior;
- preservação da memória acadêmica da escola.

O sistema deve ser dimensionado inicialmente para aproximadamente 200 alunos, considerando que o maior pico simultâneo ocorrerá durante a abertura anual das inscrições de orientadores.

## 3. Princípios gerais

### REQ-GER-001 — Identidade autenticada

Todas as operações devem ser vinculadas à conta autenticada. O sistema não deve solicitar CPF para identificar o aluno durante a inscrição.

No ambiente de teste, o administrador do servidor pode recuperar uma conta fictícia ativa usando `sudo sgtca-recuperar-senha`. O comando registra o operador e o motivo, gera uma senha temporária, invalida sessões anteriores e exige troca no próximo acesso. A operação preserva os fatores de autenticação e as funções da conta. [Procedimento e limites](deploy/RUNBOOK.md#sgtca-recuperar-senha--recuperação-de-conta-de-teste)

### REQ-GER-002 — API como porta de acesso

O navegador poderá utilizar o Supabase Auth para autenticação, mas os dados acadêmicos e as mutações do domínio deverão passar pela API do SGTCA.

### REQ-GER-003 — Menor privilégio

Cada usuário poderá visualizar ou modificar somente os recursos necessários para suas funções e vínculos.

### REQ-GER-004 — Múltiplas funções

Uma pessoa poderá possuir mais de uma função simultaneamente. As funções e permissões serão **acumuláveis (stackable)**. Por exemplo, um professor poderá também atuar como avaliador, especialista de banca ou coordenador usando a mesma conta.

No servidor de teste, `sudo sgtca-acessos` consulta as permissões por escopo e permite conceder, encerrar ou substituir funções institucionais de contas fictícias com justificativa e auditoria. A gestão pelo terminal usa o mesmo catálogo de funções do METIS. [Procedimento de operação](deploy/RUNBOOK.md#sgtca-acessos--funções-institucionais)

### REQ-GER-005 — Histórico em vez de sobrescrita

Alterações importantes deverão produzir histórico e auditoria. Versões confirmadas de documentos e avaliações concluídas não deverão ser sobrescritas silenciosamente.

### REQ-GER-006 — Economia de recursos

Conversões, análises e tarefas pesadas deverão usar filas e limites de concorrência. O sistema não deverá exigir infraestrutura distribuída para a escala inicial da escola.

### REQ-GER-007 — Zero lógica de autorização no frontend

O frontend será apenas uma camada de apresentação e interação. Toda decisão sobre o que o usuário pode visualizar, quais dados receberá, quais ações estão disponíveis, quando uma ação pode ocorrer e quais campos devem ser exibidos será calculada pelo backend.

Não será permitido implementar regras como `if (usuario.role === 'admin')`, comparar datas de liberação no navegador ou deduzir permissões a partir do estado recebido. Esconder um botão nunca será considerado uma proteção. Cada endpoint deverá recalcular e validar a autorização no servidor antes de ler ou alterar qualquer dado.

## 4. Usuários, funções e permissões

### 4.1 Funcionalidades de gestão de usuários

- criar usuários individualmente;
- convidar usuários por e-mail;
- importar usuários em lote;
- Regra aprovada em 28/11/2026. A secretaria mantém uma turma permanente por série, na ordem configurada. A virada do ano preserva a matrícula. O cadastro e a importação de alunos usam as turmas disponíveis. A seta de Contas permite alterar a matrícula.
- Na passagem de turma, a secretaria revisa o resumo antes de confirmar o lote. Cada aluno avança no máximo uma posição a partir da turma de origem. Repetentes permanecem nela. Saídas e conclusão da última série desativam o acesso, com o motivo correspondente.
- Cada campanha mantém seu ano e suas turmas participantes. Quem entra em uma dessas turmas durante as inscrições pode se inscrever enquanto o prazo estiver aberto, respeitadas as demais regras. A turma registrada na inscrição acompanha o histórico do trabalho mesmo após transferência. A secretaria pode arquivar turmas que saíram de uso.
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
| Avaliador | Ler e avaliar projetos atribuídos | Após a primeira liberação, acessar somente os trabalhos e versões congeladas atribuídos; após a segunda liberação, preencher critérios, notas e comentários; não acessar conversas privadas da orientação por padrão |
| Coordenação | Administrar o processo acadêmico | Selecionar as turmas cadastradas pela secretaria e configurar anos, campanhas, prazos, orientadores, vagas, bancas e exceções; acompanhar o andamento; realizar intervenções justificadas e auditadas |
| Secretaria | Apoiar cadastros e relatórios | Importar e atualizar cadastros autorizados; consultar informações administrativas; não acessar o conteúdo integral dos trabalhos por padrão |
| Administrador técnico | Manter a plataforma | Configurar integrações e disponibilidade; gerenciar aspectos técnicos; não obter acesso acadêmico irrestrito apenas por ser administrador técnico |

Independentemente da função acadêmica, toda conta ativa poderá pesquisar, visualizar e baixar os trabalhos finais que tenham sido aprovados e publicados no repositório institucional. Esse acesso geral não se estende ao espaço privado dos projetos em andamento.

### 4.3 Regras de autorização

> **Regra não negociável — zero lógica de permissão no frontend:** o navegador nunca decidirá acesso. Não poderá haver autorização baseada em função, vínculo, data, estado, ID recebido ou botão oculto no HTML/JavaScript. O backend decidirá o conteúdo da resposta e validará novamente cada ação solicitada.

- nenhuma função, permissão, data, vínculo ou estado enviado pelo frontend será confiável;
- a identidade será obtida do token autenticado;
- vínculos de aluno, orientador, avaliador, turma e campanha serão verificados no backend;
- permissões deverão considerar função, vínculo, estado do projeto e finalidade do acesso;
- as permissões efetivas resultarão da combinação das funções globais com os vínculos e concessões contextuais do usuário;
- permissões acumuladas continuarão limitadas ao recurso correspondente: ser avaliador de um projeto não concede acesso aos demais projetos;
- restrições explícitas de segurança, privacidade, estado e prazo prevalecerão sobre permissões acumuladas;
- intervenções excepcionais da coordenação deverão exigir justificativa e gerar auditoria;
- a matriz de permissões deverá possuir testes automatizados para acessos permitidos e proibidos;
- mudanças de função não deverão alterar retroativamente a autoria dos eventos históricos;
- o backend deverá filtrar tanto registros quanto campos sensíveis antes de produzir a resposta;
- todos os horários e janelas de acesso serão avaliados com o relógio do servidor;
- uma ação recusada continuará recusada pela API mesmo que alguém crie manualmente o botão ou a requisição no navegador.

### 4.4 Empilhamento de funções e permissões

O modelo não terá uma única coluna de função como fonte definitiva de acesso. A estrutura deverá permitir, no mínimo:

- catálogo de funções institucionais;
- catálogo de permissões atômicas;
- associação entre funções e permissões;
- associação de várias funções à mesma conta;
- escopos por unidade, ano, turma, campanha, projeto ou banca;
- vínculos contextuais, como aluno do projeto, orientador responsável ou membro de uma banca;
- datas de início e término de funções ou concessões temporárias;
- bloqueios explícitos aplicáveis a uma ação ou recurso;
- auditoria de atribuição e remoção de funções e permissões.

O cálculo de acesso seguirá esta ordem conceitual:

1. autenticar a conta e verificar se está ativa;
2. carregar todas as funções ativas do usuário;
3. unir as permissões concedidas por essas funções;
4. adicionar permissões contextuais decorrentes de vínculos reais;
5. limitar o resultado ao recurso, estado e período aplicáveis;
6. aplicar bloqueios e regras de separação de responsabilidade;
7. devolver somente os dados, navegação e ações resultantes.

Exemplo: uma pessoa pode ser `professor_orientador`, `avaliador` e `coordenacao`. Ela verá seus orientandos, os trabalhos de bancas para as quais foi designada e as funções administrativas autorizadas. Isso não cria três contas e não concede acesso indiscriminado a todos os projetos.

### 4.5 Modelo de tela processado pelo backend

O backend deverá fornecer um contexto de sessão e modelos de resposta já autorizados, contendo somente o necessário, por exemplo:

```json
{
  "navigation": ["meus_orientandos", "minhas_bancas", "repositorio"],
  "available_actions": ["project.read", "board.document.read"],
  "unavailable_actions": {
    "board.evaluation.submit": {
      "reason": "EVALUATION_NOT_RELEASED",
      "available_at": "2026-11-18T13:00:00-03:00"
    }
  }
}
```

Esse formato é ilustrativo. O frontend poderá mapear identificadores de apresentação para componentes visuais, mas não decidirá quem recebe cada identificador. O backend também repetirá a autorização no endpoint de cada ação; o contexto de tela não será usado como credencial.

O frontend poderá realizar validações de qualidade de experiência, como avisar que um campo está vazio, mas toda validação de negócio e segurança será repetida no backend. Não haverá regras de permissão duplicadas no JavaScript do navegador.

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

**Correção local 113 — primeira campanha:** o menu de Campanhas usa também a capacidade de criação, mesmo sem campanha existente. O início do assistente aceita criação global ou no ciclo existente que a resolução do ano seleciona e autoriza; uma origem copiável não concede criação. Rascunhos autorizados continuam acessíveis sem permitir criar, e a inscrição do aluno mantém sua sonda anterior. A criação revalida destino e bloqueios no banco. Migração incremental e regressões de aplicação preparadas; homologação SQL sintética e implantação são evidências separadas, ainda não declaradas por esta alteração.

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

**Ajuste de experiência — 25/10/2026:** o início do aluno tem os acessos padrão “Meu TCA” e “Acervo”. Sem projeto autorizado, “Meu TCA” continua visível, sem link, com cadeado e explicação; a API revalida o acesso ao projeto independentemente do cartão. “Inscrições” aparece enquanto houver campanha aberta consultável, conforme o servidor. A inscrição usa a conta autenticada, sem CPF e sem seleção de anos finais/ensino médio: a etapa vem do cadastro. O fluxo segue escolha do orientador → revisão → confirmação → “Abrir Meu TCA”, com espera/contador para campanhas agendadas acessadas diretamente. Dentro de “Meu TCA”, o botão de bate-papo com orientador está reservado e desabilitado, identificado como “Em breve”; o canal será desenvolvido futuramente. Verificação e limites no [quadro de desenvolvimento](docs/QUADRO_DESENVOLVIMENTO.md).

**Entrega local J01 — 25/10/2026:** a confirmação da oferta cria inscrição e projeto sem tema na mesma transação, com ocupação e auditoria. Resposta, consulta e replay retornam o UUID do projeto; a tela oferece “Abrir meu projeto”. O aluno salva o tema nesse contexto e o reencontra ao recarregar. A regra de um projeto por aluno/ciclo/etapa está ativa no ensaio, inclusive entre campanhas; contextos distintos são separados. A reconciliação preserva vínculos explícitos, recusa ambiguidades e não consome nova vaga. Passaram 410 testes da aplicação e 42 cenários focados PostgreSQL/HTTP; a jornada também foi conferida no navegador da demonstração. Ver [quadro único e limites](docs/QUADRO_DESENVOLVIMENTO.md). Intervenções com workspace permanecem recusadas até definir acesso histórico; Auth/Storage reais, regressão SQL geral e produção continuam pendentes.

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

**Preparação do processamento — 28/10/2026:** o worker manual foi composto com fila/Storage privados e verificação prévia obrigatória de imagem e base de assinaturas. O runner exige Docker local, imagem imutável, rede desabilitada e limites de recursos; falhas não aprovam documentos. Configuração e operação estão em [inspeção isolada](infrastructure/document-inspection/README.md). Passaram 484 testes Node, com um caso Linux ignorado no Windows, e três testes Python do manifesto. Testes de execução usam ferramentas simuladas; Docker, antivírus, isolamento efetivo e Storage reais ainda não foram homologados. DOCX continua bloqueado sem conversão. Não considerar esta preparação como inspeção operacional entregue.

**Integração local sintética — 29/10/2026:** o runtime valida ACL Windows do temporário antes do claim, e Storage usa timeout de 15 segundos com cancelamento real propagado ao SDK. `pnpm check`: 500 testes, 499 aprovados, 1 Linux ignorado, zero falhas. Ensaios independentes passaram 19/19 ACL/config/runtime e 25/25 Storage/worker/runtime (antes de um teste negativo unitário adicional). Harness PostgreSQL efêmero aplicou 43 migrações e verificou papel exclusivo do worker, negativas de privilégios, leases, claim concorrente e PDFs sintéticos; Auth/Storage foram simulados, sem upload HTTP ou serviço real. O lease de 120 segundos ainda pode ser excedido por scanner e limpeza de até 180 segundos; o Blob pode permanecer inteiro em memória. Detecção antimalware, recuperação de interrupção/lock, conversão DOCX, homologação institucional e liberação real continuam pendentes. J02 permanece em andamento; detalhes em [quadro de desenvolvimento](docs/QUADRO_DESENVOLVIMENTO.md).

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
- exibir as versões em uma barra lateral rolável no espaço do projeto;
- abrir uma página de revisão própria ao selecionar uma versão;
- destacar com contorno verde somente versões cuja correção tenha sido concluída pelo orientador;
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
- notificar aluno, orientador e responsáveis quando uma entrega ou apresentação for adiada;
- informar a data original, a nova data e, quando permitido, o motivo da prorrogação;
- notificar o aluno quando tema, versão ou etapa mudar de estado;
- notificar avaliadores quando uma banca for atribuída e liberada;
- apresentar notificações dentro do sistema;
- avaliar posteriormente notificações por e-mail;
- permitir preferências sem ocultar avisos obrigatórios;
- evitar notificações repetidas para o mesmo evento.

## 10. Visualizador e revisão de PDF

**J02 em desenvolvimento — atualização de 28/10/2026:** a revisão do orientador possui página própria em `/advisor-review`, com documento e parecer lado a lado. A migração incremental 042 fornece modelo de leitura contextual com ações calculadas no servidor e filtra rascunhos de orientador anterior. A escrita foi integrada ao gateway contextual pela migração 043, reaproveitando publicação explícita, controle de versão, chave idempotente, correção justificada, histórico e auditoria da 007. A 043 recusa vínculo/contexto revogado, versão congelada ou não inspecionada e alteração de rascunho alheio; as entradas legadas foram fechadas ao runtime. Passaram 462 testes da aplicação e 63 cenários PostgreSQL sintéticos, incluindo 12 desta ampliação; isso não implica liberação para produção. PDF.js 6.4.299 está hospedado localmente, com páginas, zoom, ajuste à largura e busca textual na página atual. Naquela data, comentários ancorados, busca em todas as páginas, processamento operacional e conversão DOCX continuavam pendentes. Auth/Storage e inspeção/conversão reais não foram homologados. Evidências e limites no [quadro único](docs/QUADRO_DESENVOLVIMENTO.md).

**Comentários de orientação — implementação em homologação final (29/10/2026):** a migração incremental 044 e a aplicação implementam comentários gerais/localizados, rascunho privado, publicação, respostas, estados, histórico append-only, autorização contextual e idempotência. O ensaio PostgreSQL local sintético passou 15/15 grupos; backend HTTP/composição passou 22 casos. A suíte geral mais recente anterior aos aprimoramentos de navegação passou 524 testes e ignorou 1 Linux, e não cobre esses aprimoramentos posteriores. O ensaio real de identidade foi bloqueado pelas proteções das migrações 038/041; Auth/Storage reais não foram testados. A demonstração de browser usa dados em memória. Persistem duas corridas de UI sob correção (navegação para página com marcador antigo e troca do compositor durante seleção), e a recuperação mais recente da sobreposição aguarda correção. Assim, comentários estão implementados, em homologação final; J02 continua em andamento. Ver [evidências e limites](docs/QUADRO_DESENVOLVIMENTO.md) e [contrato](docs/CONTRATO_COMENTARIOS_ORIENTACAO.md).

- utilizar um visualizador próprio baseado em PDF.js hospedado localmente;
- renderizar o PDF no navegador para economizar recursos do servidor;
- oferecer navegação por páginas, zoom, busca e ajuste à largura;
- permitir revisão sem depender do Google Docs;
- apresentar o documento e o parecer do orientador lado a lado em uma página ligada à API;
- permitir ao orientador salvar um parecer como rascunho ou marcar a correção como concluída;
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

Situação em 17/11/2026 (F1-G, migração 076, implementado e ensaiado em PostgreSQL local sintético; homologação no servidor pendente):

- leitor do aluno em `/review`: documento à esquerda, parecer e correções à direita; no celular, abas Documento / Correções;
- cada correção publicada vira um cartão com trecho citado, texto, respostas recentes e a marca pessoal do aluno "A fazer" / "Feita"
  (`sgtca.marcas_correcao_aluno`), com filtro e contador. A marca é só do aluno dono do projeto; não altera o estado da conversa
  nem substitui a resolução do orientador. A resposta curta usa a resposta já existente (044), limitada a 500 caracteres na tela;
- "visto pelo aluno": carimbo da primeira abertura de cada parecer publicado pelo aluno dono (`sgtca.pareceres_vistos_aluno`, imutável).
  O campo `visto_pelo_aluno` (`null` sem parecer publicado; `{ numero_revisao, visto_em }`, com `visto_em: null` enquanto o aluno não abriu)
  vem em `GET /api/professor/projetos/:id/versoes/:id/revisao`; `GET /api/review-followup/projects/:id/versions/:id` serve aluno, orientador
  do projeto e coordenação (`campanhas.gerenciar` no ciclo/campanha; leitura da coordenação auditada). O aluno é avisado na tela.

Situação em 18/11/2026 (F1-I, migração 080, implementado e ensaiado em PostgreSQL local sintético; homologação no servidor pendente):

- revisão do orientador em `/advisor-review` no mesmo leitor: documento à esquerda (abre sozinho), à direita o parecer recolhível
  (rascunho/publicação/correção como antes) com "Visto pelo aluno em …" ou "Ainda não visto pelo aluno", e os comentários em cartões
  com número (ordem de publicação, a mesma do aluno), página, trecho, a marca do aluno ("Feita pelo aluno"/"A fazer pelo aluno") e as
  respostas recentes; a conversa e a resposta abrem dentro do cartão. No celular, abas Documento / Parecer e comentários;
- comentários salvos do orientador (`sgtca.comentarios_salvos_professor`): até 30 frases de 1 a 300 caracteres por professor, privadas
  (só o próprio lê e escreve; `GET/POST /api/saved-comments`, `PUT/DELETE /api/saved-comments/:id`), inseridas com um clique na posição
  do cursor da caixa de comentário; menu com busca, teclado, criar, editar, remover e "Salvar este comentário". Sem auditoria de
  conteúdo; entram em "Meus dados" (`comentarios_salvos`) e são apagadas na exclusão da conta pelo painel.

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
- acompanhar pendências, prazos gerais e eventuais prorrogações individuais;
- visualizar claramente quando uma data individual substitui o prazo geral da turma;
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
- visualizar prorrogações concedidas aos seus orientandos e os respectivos novos prazos;
- quando também for membro de banca, receber na mesma conta a área de `minhas bancas`, sem misturar os dados privados da orientação com os dados liberados para avaliação;
- não alterar versões antigas.

## 13. Coordenação e administração acadêmica

- gerenciar usuários, funções, turmas, etapas e anos letivos;
- configurar campanhas de inscrição e vagas;
- cadastrar áreas de interesse e informações de orientadores;
- acompanhar projetos por estado, turma, orientador e prazo;
- configurar calendário e prazos;
- conceder prorrogações individuais ou coletivas de entrega conforme permissão;
- adiar apresentações para alunos específicos sem alterar a agenda dos demais;
- atribuir ou substituir orientadores mediante justificativa;
- configurar bancas e avaliadores;
- acompanhar entregas atrasadas e pendências;
- reabrir etapas somente conforme regra e auditoria;
- consultar relatórios operacionais;
- exportar dados autorizados;
- consultar eventos de auditoria conforme permissão;
- gerenciar políticas de retenção e arquivamento aprovadas pela escola;
- não obter acesso irrestrito ao conteúdo dos trabalhos apenas por possuir função administrativa.

### 13.1 Exceções de prazo e apresentação

- manter prazos gerais para turma, etapa, campanha, entrega e banca;
- permitir uma exceção individual para um aluno ou projeto quando necessário;
- permitir exceções coletivas para grupos, turmas ou bancas afetadas pelo mesmo motivo;
- registrar separadamente data original, nova data, tipo de prazo, justificativa, responsável e momento da alteração;
- exigir função autorizada para criar, alterar, revogar ou estender uma exceção;
- impedir que o próprio aluno altere sua data;
- preservar o histórico quando uma prorrogação for modificada mais de uma vez;
- utilizar sempre o prazo efetivo aplicável ao aluno nas validações do backend;
- mostrar o prazo geral e o prazo individual de forma inequívoca nos painéis;
- sinalizar atrasos somente depois do vencimento do prazo efetivo;
- atualizar lembretes e notificações após a concessão da prorrogação;
- permitir reagendamento de apresentação com nova data, horário, local ou formato;
- verificar conflito de horário dos avaliadores e participantes antes de confirmar o reagendamento;
- registrar a alteração na auditoria sem expor justificativas sensíveis a usuários sem permissão;
- definir posteriormente quais funções podem aprovar cada tipo e duração de prorrogação.

### 13.2 Exportações e rotinas administrativas

- exportar listas de usuários autorizadas em CSV ou XLSX;
- exportar inscrições agrupadas por campanha, professor, etapa e turma;
- exportar vagas disponíveis, ocupadas e remanejadas;
- exportar projetos por estado, orientador, turma, prazo e pendência;
- exportar calendário de entregas e apresentações;
- exportar uma relação específica de prorrogações e reagendamentos para usuários autorizados;
- exportar composição das bancas, horários, salas e participantes;
- exportar notas e resultados somente conforme a permissão e o momento de publicação;
- permitir que filtros aplicados na tela sejam mantidos no arquivo exportado;
- incluir data de geração e critérios utilizados no relatório;
- oferecer CSV e XLSX para dados tabulares e PDF para relatórios formatados quando necessário;
- permitir download em lote dos trabalhos finais arquivados somente quando a função possuir essa permissão específica;
- gerar exportações grandes de forma assíncrona, evitando travar o servidor;
- disponibilizar arquivos exportados por tempo limitado e removê-los automaticamente;
- registrar auditoria de exportações que contenham dados pessoais ou acadêmicos;
- aplicar minimização de dados: cada exportação conterá somente as colunas necessárias à sua finalidade.

## 14. Banca e avaliação

- criar bancas compostas por três pessoas distintas;
- incluir obrigatoriamente o professor orientador como membro da banca;
- atribuir um especialista no assunto como segundo membro;
- atribuir uma terceira pessoa como membro adicional;
- permitir que qualquer membro acumule outras funções no sistema;
- permitir que uma pessoa sem outra função institucional possua apenas a função de avaliador;
- tratar a participação na banca como um vínculo contextual com aquele projeto, e não como acesso geral a todos os trabalhos;
- liberar somente a versão congelada do projeto;
- impedir acesso a versões em produção não liberadas;
- oferecer visualização dividida entre PDF e formulário de avaliação;
- utilizar rubricas configuráveis;
- permitir notas, critérios e parecer textual;
- permitir agendar data, horário, local e formato da apresentação;
- permitir reagendar a apresentação de um projeto específico sem alterar as demais bancas;
- impedir que a mesma pessoa esteja em duas apresentações ao mesmo tempo e que duas apresentações ocupem o mesmo local no mesmo horário; pessoas diferentes em locais diferentes podem apresentar em paralelo;
- salvar rascunho de avaliação;
- confirmar avaliação com ação explícita;
- tornar avaliações confirmadas imutáveis;
- permitir correção administrativa apenas como novo evento, nunca sobrescrita silenciosa;
- impedir que aluno ou professor atribuam nota sem a função e a banca correspondentes;
- consolidar o resultado da banca de forma transacional;
- permitir resultado `aprovado`, `ajustes_requeridos` ou outros definidos pela escola;
- publicar notas e pareceres ao aluno somente no momento autorizado.

### 14.1 Primeira liberação — leitura antecipada

- a coordenação escolherá quando liberar o material da banca para leitura;
- somente depois dessa liberação os três membros poderão acessar o trabalho atribuído;
- essa etapa exibirá a versão congelada, os metadados autorizados e os dados da apresentação;
- os membros poderão ler e baixar o documento conforme a política da banca;
- os campos de nota, critérios e comentários de avaliação permanecerão indisponíveis;
- não será possível enviar avaliação, mesmo por requisição criada manualmente;
- o backend verificará a liberação e o vínculo da banca em cada acesso;
- a coordenação poderá revogar a leitura antes da apresentação mediante justificativa e auditoria;
- o material liberado permanecerá isolado de mensagens e comentários privados da orientação.

### 14.2 Segunda liberação — avaliação no dia

- no dia e horário definidos, o backend liberará o modo de avaliação;
- a segunda liberação poderá ser programada para ocorrer automaticamente pelo relógio do servidor ou confirmada pela coordenação, conforme regra final da escola;
- somente membros ativos da banca daquele projeto receberão os critérios de avaliação;
- cada critério será exibido inicialmente com seu campo de nota em branco;
- haverá espaço próprio para comentários e parecer do avaliador;
- cada membro preencherá sua avaliação individualmente;
- um avaliador não verá notas ou comentários ainda não publicados dos outros membros, evitando influência indevida;
- será possível salvar rascunho sem concluir a avaliação;
- a confirmação final exigirá ação explícita e validação de todos os campos obrigatórios;
- o backend impedirá avaliação antes da segunda liberação, depois do fechamento ou por pessoa não atribuída;
- reagendar a apresentação atualizará também a janela de avaliação e as notificações;
- a coordenação poderá abrir, suspender ou encerrar excepcionalmente a janela, sempre com justificativa e auditoria.

### 14.3 Composição e permissões empilhadas na banca

- o orientador receberá permissões de banca por sua atribuição como membro, além das permissões de orientação que já possui;
- o especialista e o terceiro membro receberão somente as permissões contextuais dos trabalhos para os quais foram designados;
- se um membro também for coordenador, professor ou administrador, suas funções serão acumuladas sem remover as restrições específicas da avaliação;
- a função global de avaliador não será suficiente para abrir qualquer trabalho: deverá existir uma atribuição de banca ativa;
- a remoção de um membro revogará imediatamente o acesso futuro, preservando avaliações e eventos já registrados;
- substituições de membros manterão histórico completo e não transferirão autoria de rascunhos ou avaliações anteriores.

## 15. Repositório institucional e memória acadêmica

**Finalidade esclarecida em 25/09/2026:** este módulo é o acervo histórico de todos os TCAs anteriores da instituição, semelhante a um catálogo acadêmico. Ele registra, organiza e preserva cada trabalho e permite aos alunos e demais contas ativas encontrar os trabalhos liberados por **título e tema**, com filtros de ano e área. A consulta deve ser uma área principal do sistema, não uma subseção das versões de um projeto em andamento. Os trabalhos históricos podem ser importados sem que seu autor tenha conta ou projeto prévio no SGTCA. Registro interno e disponibilização para consulta são etapas diferentes: um trabalho não liberado continua inventariado para a gestão, mas não aparece na busca dos alunos nem entrega seu arquivo.

**Situação em 25/09/2026:** tabela de catálogo separada, busca/detalhe autenticados por metadados, tela acessível no menu e retirada invisível à busca foram implementados e testados em PostgreSQL local com dados sintéticos (105 cenários SQL no total) e no navegador da demonstração (190 testes Node no total). Os dois trabalhos vistos na demonstração são fictícios e não têm arquivo. A ingestão histórica, inspeção de documentos, armazenamento real, visualização/download, decisões institucionais de autoria e publicação e métricas ainda estão pendentes. Não considerar o acervo completo nem apto a uso oficial.

**Avanço da catalogação no mesmo dia:** coordenação com concessão institucional explícita pode cadastrar, editar e listar metadados de trabalhos históricos como rascunhos internos, inclusive autoria privada, sem conta/projeto antigo. Referência de origem impede duplicatas; cada escrita tem auditoria. A interface não oferece publicação nem arquivo. A API recusa estado de publicação enviado pelo navegador, e aluno comum não acessa o inventário. Migração 017 e casos negativos passaram em PostgreSQL sintético local (111 cenários SQL no total); 194 testes Node passaram. A prévia no navegador confirmou que um trabalho catalogado não aparece na busca do acervo. Importação em lote de arquivos, inspeção, decisão governada e download continuam pendentes.

**Importação de metadados por CSV:** coordenação pode conferir até 20 registros UTF-8 por envio na tela de catalogação. O navegador mostra erros por linha, rejeita referências repetidas no arquivo e só envia JSON dos metadados após confirmação; o CSV bruto não é transmitido. A API valida todos os itens antes de escrever e executa o lote em uma única transação, com auditoria individual. Uma duplicata no segundo item reverte o primeiro registro e sua auditoria. A demonstração no navegador criou dois rascunhos fictícios a partir de [modelo de CSV](./docs/MODELO_IMPORTACAO_ACERVO.csv), sem torná-los pesquisáveis. Verificação: 197 testes Node e 112 cenários SQL locais passaram. O recurso ainda não importa nem guarda os arquivos PDF/DOCX, e não publica trabalhos.

**Busca do inventário privado:** a coordenação com permissão específica pode pesquisar rascunhos históricos por título, tema ou referência de origem e filtrar por ano e área, com paginação de 20 registros. A migração incremental 018 restringe a consulta à API e revalida a permissão no banco. Alunos e contas inativas não acessam essa busca; rascunhos seguem ausentes da pesquisa pública. Verificação em 25/09/2026: 199 testes Node, 113 cenários SQL locais e fluxo sintético no navegador. Não há ingestão nem disponibilização de documentos nesta etapa.

**Quarentena do repositório de versões (26/09/2026):** a migração 019 introduziu estado de inspeção pendente, fila privada persistente e bloqueio de decisões acadêmicas sobre documentos não aprovados. A API não gera link de prévia/download para versões sem aprovação explícita; telas de aluno e orientador exibem quarentena. Versões anteriores são marcadas pendentes para reprocessamento. Passaram 203 testes Node e 116 cenários SQL sintéticos. O worker, a inspeção estrutural/antimalware, a conversão segura e a entrega por API ainda não existem; portanto nenhum arquivo é automaticamente liberado e o fluxo documental completo permanece pendente.

**Núcleo de inspeção (27/09/2026):** a migração 020 implementou conclusão por posse temporária, resultado imutável, rejeição e retentativa, com execução restrita ao papel do worker. O núcleo Node de PDF exige verificação estrutural qpdf, antimalware ClamAV e hash conferido; o orquestrador limita a tarefa a 15 MiB e limpa temporários. DOCX não recebe aprovação sem conversão. Verificação: 215 testes Node com ferramentas simuladas e 121 cenários SQL locais. Ainda faltam integração real de PostgreSQL/Storage ao worker, ferramentas instaladas/homologadas, sandbox do subprocesso, conversão, entrega pela API e testes externos; não considerar documentos liberados para uso real.

**Adaptadores do worker (28/09/2026):** foram adicionados adaptadores injetáveis para PostgreSQL e Storage privado. O primeiro exige login exclusivo sem associação à API ou a papéis privilegiados, verifica `SET LOCAL ROLE sgtca_document_worker` e chama somente as funções de fila; o segundo restringe a chave ao original do bucket `documentos-tca` e recusa objetos vazios ou acima de 15 MiB. Passaram 223 testes Node no total, incluindo casos negativos de privilégio, chave e conclusão, com clientes simulados. O worker real permanece desabilitado: não há login específico provisionado, ferramentas qpdf/ClamAV homologadas, isolamento operacional, conversão DOCX nem entrega autenticada pela API. O SDK de Storage pode carregar o Blob inteiro na memória antes do stream; medir o consumo na homologação. Nenhum documento deve ser liberado para uso real com essa evidência.

**Resposta ambígua no envio (28/09/2026):** quando a RPC de registro falha sem prova de rollback, a API preserva o objeto privado para reconciliação; não o remove apenas porque houve erro de rede ou resposta incompleta. Remoção imediata só ocorre para recusa SQL de negócio identificada pelo código e mensagem esperados. Os 19 testes específicos passaram com falhas simuladas. A reserva idempotente e a reconciliação ainda não estão implementadas; o envio completo continua pendente.

**Reserva antes do Storage (28/09/2026):** a migração 021 cria reserva idempotente com chave interna gerada no banco, contagem de vagas incluindo reservas ativas e confirmação transacional que revalida aluno, projeto e estado e cria versão em quarentena, tarefa e auditoria. A API passou a exigir `Idempotency-Key` UUID, reservar antes do upload privado e confirmar depois; repetição da mesma operação não sobrescreve o objeto. A função antiga de registro e `INSERT` direto foram revogados de `service_role`. Passaram 125 cenários PostgreSQL sintéticos e 234 testes Node antes da alteração de entrega de arquivos. A prova da existência do objeto continua responsabilidade da API/Storage, e faltam cancelamento, reconciliação de órfãos e homologação Auth/Storage reais.

**Pré-validação DOCX (28/09/2026):** um módulo independente analisa a estrutura ZIP de amostras sintéticas e recusa traversal, duplicatas, criptografia, expansão excessiva, componentes ativos, DTD e relações externas. Cinco testes passaram. O módulo não aprova nem libera DOCX e ainda não integra o worker; parser XML/OOXML completo, antimalware, conversão isolada e inspeção do PDF derivado permanecem pendentes.

**Integração conservadora do DOCX (29/09/2026):** o worker agora lê o arquivo DOCX privado com limite de 15 MiB e aplica a pré-validação estrutural. Arquivo malformado é rejeitado; mesmo resultado estrutural seguro permanece em falha transitória e bloqueado, sem aprovação ou prévia. O temporário é removido. A suíte Node completa passou com 263 testes. Parser OOXML completo, antimalware, conversão isolada e inspeção do PDF derivado ainda são necessários antes de liberar DOCX real.

**Entrega autenticada (28/09/2026):** prévia PDF e download de aluno/orientador usam GET binário pela API, com token, perfil, vínculo, versão aprovada e chave exata revalidados a cada leitura. A API não devolve URL assinada de Storage; o navegador consome bytes com limite de 15 MiB e revoga a URL local de Blob. A revisão retorna somente o caminho relativo da prévia. Após essa mudança, passaram 241 testes Node e a suíte PostgreSQL completa passou em 127 cenários sintéticos, incluindo duas corridas de reserva. Ainda faltam auditoria transacional da entrega, homologação Auth/Storage real, medição de memória do SDK e inspeção/conversão operacionais; nenhum arquivo real foi liberado por esses testes.

**Autorização transacional da leitura (28/09/2026):** a migração 022 confere perfil ativo, vínculo de aluno ou orientador, versão aprovada, chave coerente e finalidade (prévia PDF ou download) sob locks e grava o evento de autorização na mesma transação. A API só consulta o Storage depois de uma linha válida retornada por essa RPC; sem gateway PostgreSQL a entrega falha fechada. Passaram 246 testes Node e 133 cenários PostgreSQL sintéticos, incluindo rollback da auditoria e negações por perfil/vínculo/estado. O evento atesta autorização, não a entrega completa dos bytes; Auth/Storage reais, memória e falhas de stream ainda exigem homologação.

**Reconciliação local de reservas (28/09/2026):** a migração 023 permite que papel exclusivo reivindique uma reserva expirada e não confirmada com posse temporária, bloqueando corrida com confirmação. Um módulo manual remove apenas a chave privada retornada pelo banco, confirma a ausência no Storage e atesta a conclusão; respostas ambíguas deixam a posse expirar para nova tentativa. O banco agenda novas verificações, inclusive para objeto que apareça tardiamente. Passaram 253 testes Node simulados e 140 cenários PostgreSQL sintéticos, incluindo posse antiga, privilégio indevido e corrida com confirmação. O processo não foi executado contra Storage real nem automatizado; a eliminação de dados reais continua fora do escopo autorizado.

**Fundação da banca (29/09/2026):** as migrações 024/025 exigem composição explícita de orientador, especialista e terceiro membro distintos, com contas ativas e permissões aplicáveis; `banca.gerenciar` não é concedida automaticamente. O orientador envia um identificador de versão aprovado/pronto e a operação congela essa versão, altera o estado e audita na mesma transação, compartilhando o lock de upload. A API usa apenas a nova RPC pelo papel `sgtca_api`, exige a versão no pedido e o modal mostra qual arquivo será congelado; a RPC legada de envio foi revogada de `service_role`. Passaram 259 testes Node e 149 cenários PostgreSQL sintéticos, incluindo concorrência com upload e troca de orientador. A demonstração no navegador confirmou o bloqueio sem versão. Ainda faltam liberação separada de leitura/avaliação, rubricas, notas, agenda, painel de coordenação/avaliador e homologação Auth/Storage real; a banca não está pronta para uso oficial.

**Preparação pela API (29/09/2026):** `POST /api/board/projects/:projectId/prepare` envia os dois membros indicados à RPC transacional sob identidade do token, sem aceitar ator ou função do corpo. O SQL revalida `banca.gerenciar`, projeto e os três membros; a API responde apenas com identificador, projeto e estado da composição, recusando parâmetros inválidos, ausência de gateway e retorno incoerente. A suíte Node completa passou com 262 testes. Ainda falta uma interface de coordenação com seleção autorizada de projetos e candidatos; não há concessão automática da permissão de gestão.

**Liberações da banca (29/09/2026):** a migração 026 acrescenta decisões explícitas de leitura e avaliação, janela finita com horário do servidor e motivo auditado. A avaliação não pode ser ativada na mesma operação da primeira liberação de leitura. A RPC de acesso revalida membro atribuído àquela banca, função vigente, projeto, versão congelada aprovada e as duas condições temporais; um avaliador global sem atribuição não entra. A API permite configurar/revogar as decisões pela coordenação sob `banca.gerenciar`. Passaram 158/158 cenários PostgreSQL sintéticos, inclusive revogação concorrente e rollback de auditoria, e 265 testes Node. O gate ainda não entrega bytes nem grava notas; rubrica, interface de avaliador e autorização da entrega privada da banca seguem pendentes.

**Entrega privada da versão da banca (29/09/2026):** a migração 027 autoriza, audita e devolve à API somente metadados da versão exata congelada após revalidar o gate de leitura na transação. As rotas autenticadas de download e prévia PDF entregam bytes sem revelar a chave interna de Storage e recusam resposta SQL divergente. A suíte completa passou com 160/160 cenários PostgreSQL sintéticos e `pnpm check` com 268/268 testes Node. O teste HTTP usa Storage simulado; a integração Auth/Storage real e a entrega de bytes efetivos em homologação continuam pendentes. Rubrica, notas e interface da banca ainda não estão implementadas.

**Coordenação da banca (29/09/2026):** a migração 028 lista, em páginas de até 50, somente projetos no escopo de `banca.gerenciar` e candidatos ativos com `banca.atribuida.acessar` para o projeto, sem e-mail nem campos privados. A API usa o ator do token e reduz o retorno; a tela `/board-admin` permite escolher dois membros por nome, preparar a composição e registrar decisões explícitas de leitura e avaliação. A liberação permanece oculta até a banca estar `enviada`. A suíte SQL completa passou em 164/164 cenários sintéticos; após acrescentar uma negativa de candidato habilitado apenas em outro projeto, a suíte focada passou em 5/5. `pnpm check` passou em 279/279 testes Node. A demonstração HTTP local testou a composição com dados fictícios e recusou liberação sem versão enviada. A aparência ainda não foi inspecionada no navegador devido a falha da ferramenta de controle; Auth/Storage reais, rubrica, notas e painel do avaliador continuam pendentes.

**Rubrica configurável da banca (29/09/2026):** a migração 029 guarda de um a vinte critérios definidos pela coordenação, sem valores padrão nem fórmula de nota imposta. Rascunho usa controle otimista de versão; publicação explícita congela os critérios e a segunda liberação da banca é recusada enquanto não houver rubrica publicada. A API oferece consulta contextual, configuração e publicação, e a tela preserva o formulário em conflito. Passaram 170/170 cenários SQL sintéticos em PostgreSQL local e 287/287 testes Node em `pnpm check`. Ainda não existem lançamento individual de notas, rascunho de avaliação, consolidação de resultado nem homologação Auth/Storage real; a rubrica não autoriza uso oficial da banca.

**Área do membro da banca (30/09/2026):** a migração 030 lista somente bancas atribuídas ao ator ativo e habilitado, com paginação e revalidação de vínculo, projeto, versão e janela. Antes da leitura, tema e versão permanecem ausentes da resposta. A tela `/my-boards` oferece prévia PDF e download autenticados após liberação; os bytes continuam sujeitos ao gate auditado a cada pedido. Prévia simultânea é bloqueada, fechamento ignora resposta tardia e logout revoga URLs temporárias. Passaram 176/176 cenários SQL sintéticos e 297/297 testes Node. A revisão independente focada está em andamento; notas, resultados, homologação Auth/Storage real e inspeção visual no navegador continuam pendentes.

**Revisão focada concluída (30/09/2026):** o Astra revisou o acesso do membro e confirmou a correção de cancelamento de transferência inválida e renovação de token da mesma conta. `pnpm check` passou com 299/299 testes. A revogação bloqueia novos pedidos, mas não interrompe uma entrega já autorizada em andamento; o SDK ainda exige medição de memória. Ver [relatório focado](./docs/REVISAO_FOCADA_ACESSO_MEMBRO_BANCA.md). Essa revisão não substitui a auditoria final do sistema nem a homologação real.

- arquivar trabalhos finais aprovados;
- permitir catalogação e importação em lote controlada dos TCAs de turmas anteriores, com conferência de metadados, arquivo, integridade, duplicidade, proveniência e resultado por item;
- manter título, tema, ano, área, autoria conforme política institucional, resumo e palavras-chave como dados de catálogo, com identificador persistente e trilha de correções;
- separar o repositório institucional do espaço de trabalho em andamento;
- permitir que qualquer usuário com uma conta ativa e autenticada acesse o repositório institucional;
- permitir que qualquer usuário autenticado visualize e baixe os documentos arquivados e publicados;
- não permitir que esse acesso alcance rascunhos, versões intermediárias, comentários, mensagens, avaliações privadas ou documentos ainda não publicados;
- permitir busca por título, tema, resumo, palavras-chave, ano, área e outros metadados autorizados;
- priorizar título e tema na experiência inicial de pesquisa e mostrar ao aluno os detalhes catalográficos antes de abrir o trabalho;
- permitir filtros, ordenação e paginação dos resultados;
- permitir pesquisa textual nos metadados e, em etapa posterior, no conteúdo indexado dos documentos;
- exibir uma página de detalhes antes do download, com metadados acadêmicos autorizados;
- registrar visualizações e downloads apenas no nível necessário para segurança, métricas e auditoria;
- impedir indexação pública por mecanismos de busca e acesso sem autenticação;
- não arquivar nem publicar automaticamente dados pessoais ou trabalhos;
- exigir que o trabalho esteja aprovado, concluído e marcado como publicável antes de aparecer no repositório;
- aplicar política de retenção e base legal aprovada pela escola;
- registrar autorização ou fundamento aplicável para disponibilização;
- permitir retirada, anonimização ou restrição quando exigido pela governança;
- manter os arquivos em armazenamento privado, mesmo quando acessíveis a toda a comunidade autenticada;
- emitir links de visualização e download temporários, sem transformar o objeto em arquivo público permanente;
- proteger a pesquisa contra enumeração abusiva, raspagem em massa e downloads automatizados excessivos;
- apresentar ao usuário as regras de uso do acervo e, se necessário, informações de autoria e licenciamento.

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
- nenhuma autorização será decidida no frontend;
- o frontend não conterá matrizes de acesso, comparações de funções, regras de estado ou cálculos de janela de liberação;
- respostas de listagem já chegarão filtradas pelo backend, sem enviar registros proibidos para depois ocultá-los com CSS ou JavaScript;
- respostas de detalhe omitirão no backend campos que o usuário não puder consultar;
- menus, abas, botões e formulários disponíveis serão derivados de um modelo de tela produzido pelo backend;
- cada endpoint de ação validará novamente a permissão, independentemente do que foi renderizado;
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
- listar as apresentações separadas por local, com aluno, data e horário, em CSV e Excel;
- registrar concessão, alteração e revogação de prorrogações;
- registrar reagendamentos de apresentação;
- auditar exportações sensíveis e downloads em lote;
- acompanhar métricas agregadas de pesquisa, visualização e download do repositório;
- monitorar disponibilidade da API, banco, armazenamento e worker;
- monitorar falhas de login sem revelar se determinado e-mail existe;
- monitorar tentativas excessivas de inscrição e upload;
- alertar sobre espaço de armazenamento, fila parada e falhas repetidas.

Os testes de autorização deverão incluir combinações de funções empilhadas, vínculos diferentes, mudança de data, liberação e revogação. Também deverão chamar diretamente as APIs sem passar pela interface, comprovando que o backend recusa qualquer ação que o frontend não deveria oferecer.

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

Na jornada contextual, o projeto nasce em `inscrito` com a inscrição confirmada na campanha. A transição `inscrito → em_producao` não é automática por tema, versão ou aceite: após o encerramento da campanha e a conferência de inconsistências, a coordenação confirma o início da produção de **todos** os projetos da campanha de uma só vez (lote, permissão `projeto.producao.liberar`), inclusive os sem tema, que será combinado depois com o orientador. Inscrições posteriores ao lote são exceções e exigem confirmação individual, com identidade do aluno e justificativa (`projeto.producao.liberar_excecao`). Ambas as operações são auditadas e idempotentes (migração 048, implementada localmente).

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

### 21.6 Banca e suas duas liberações

```text
configuracao
  → material_congelado
  → leitura_liberada
  → avaliacao_liberada
  → avaliacao_encerrada
  → resultado_publicado
```

- `leitura_liberada` permite consultar o trabalho, mas não exibe nem aceita campos de avaliação;
- `avaliacao_liberada` ocorre no dia ou horário autorizado e disponibiliza critérios, notas e comentários;
- suspensões, revogações e reagendamentos são transições controladas e auditadas;
- o backend é a única fonte dos estados e horários efetivos.

## 22. Situação atual da implementação

### Implementado ou parcialmente implementado

- painel de consulta de acessos em `/access-admin`, implementado em 03/10: busca nominal e paginação independente de funções/bloqueios, sem motivos privados nem conteúdo acadêmico. Requer permissão global explícita calculada no backend; não concede/revoga funções nem bloqueia contas nesta etapa. Migração 036 integrada: 220 cenários SQL e 371 testes Node passaram, além de 11 SQL focados adicionais. Retorno pelo histórico revalida sessão e autorização, mantendo dados anteriores apagados. Ver [escopo/evidências](docs/PAINEL_CONSULTA_ACESSOS.md); navegador real e gestão completa ainda pendentes;

- servidor Node.js e API;
- Supabase Auth;
- modelo API-only inicial;
- autorização básica de aluno e professor processada no backend;
- login de aluno e professor;
- perfis básicos com uma função por usuário;
- dashboard básico do aluno;
- dashboard básico do professor;
- vínculo inicial entre aluno, orientador e projeto;
- vagas básicas por professor;
- inscrição atômica inicial;
- mudança básica de projeto para `enviado_banca`;
- alteração básica de tema pela API enquanto o estado permite (sem aprovação/histórico de tema completos);
- repositório inicial com upload PDF/DOCX, numeração, hash, limite de versões e links assinados; **sem quarentena, antimalware ou conversão**;
- histórico de versões e página de revisão com prévia PDF por URL assinada e parecer geral; **sem PDF.js, comentários ancorados ou proteção completa de rascunhos**;
- canal de mensagens entre aluno e orientador, idempotência de envio e histórico paginado; em 02/10, migrações 034–035 acrescentaram ordem estável e confirmação explícita de IDs previamente listados, sem limitar o histórico a 100 mensagens. Homologação local: 212 cenários SQL integrados e 352 testes Node passaram; revisão independente desta fase passou 29 focados. Serviços reais e inspeção visual ainda pendentes;
- notificações internas e registro básico de leitura;
- central de notificações em `/notifications`, resumo na página inicial, filtro de não lidas, paginação por data/ID e contagem total por conta; leitura confirmada pela API, falhas recuperáveis e limpeza da lista quando a sessão muda. Verificação automatizada e no navegador com dados sintéticos em 11/09/2026; integração PostgREST ainda requer homologação;
- redução do `service_role` (P6, 02/11/2026, ensaio local sintético): a API não usa mais o cliente administrativo para dados — perfil, projeto orientado, versões e revisões (aluno vê só revisões concluídas; professor, concluídas e as próprias) e notificações (lista com cursor e contagem, leitura idempotente) vêm de RPCs filtradas pelo ator, as inscrições legadas respondem 410 `LEGACY_ENROLLMENT_REMOVED` (inscrição é pela página Inscrições) e o painel do aluno sem projeto não lista orientadores; as migrações 049/050 criam as RPCs e retiram os privilégios de dados do `service_role`. Professor sem atribuição `projeto.orientado.acessar` não acessa versões nem mensagens. Provado em PostgreSQL local e em testes Node; Storage/Auth reais, Studio e ACL padrão da plataforma hospedada não foram provados e a aplicação fora do ambiente local depende de nova aprovação (ver A04 nas diretrizes);
- bloqueio de conta inativa ou função desconhecida na API para os métodos de domínio; a próxima requisição após desativação é recusada;
- migração SQL incremental endurecendo as RPCs de inscrição, versão, revisão, mensagens, tema, banca e leitura; 41 cenários em PostgreSQL local confirmaram permissões e concorrência em 11/09/2026. Integração Supabase ainda pendente; ver [evidências](./docs/HOMOLOGACAO_SQL_LOCAL.md);
- marco de confiabilidade do canal (10/09/2026): preservação do texto em falhas, reenvio com a mesma chave, bloqueio de envio simultâneo, consulta da sessão atual em cada requisição, tratamento de 401/403/404, recuperação manual, avisos de conexão/leitura, atualização sem chamadas de leitura sobrepostas e sem reconstruir histórico inalterado;
- acessibilidade do canal: rótulo visível, contador, foco, Enter para nova linha, Ctrl/Cmd + Enter para envio e layout adaptável;
- testes automatizados iniciais.
- instância PostgreSQL local isolada para testes sintéticos, com início manual; ver [operação local](./database/POSTGRES_LOCAL.md). Sua instalação não comprova homologação das migrações ou integração Supabase.

As migrações e testes locais não comprovam implantação em Supabase real. Em 04/10, o canal passou a consumir modelo de tela do backend e endpoints unificados, retirando a escolha por função no navegador; API e interface passaram na verificação sintética, mas a migração 037 continua pendente de homologação PostgreSQL. Isso trata essa parte de REQ-GER-007, sem concluir todos os modelos de tela ou funções acumuladas. A API bloqueia perfil inativo, ausente ou função desconhecida; ver [modelo do canal](docs/MODELO_CANAL_MENSAGENS.md), [registro A02](./docs/PROPOSTA_BLOQUEIO_CONTAS_INATIVAS.md) e [roteiro de homologação](./database/tests/README_A02.md).

### Implementação em andamento — atualização de 15/09/2026

- Pareceres: a API filtra os rascunhos antes da resposta ao aluno; publicação e retificação usam controle de versão e histórico na migração 007. As telas foram adaptadas. A homologação SQL conjunta ainda está em andamento; não equivale à entrega dos comentários ancorados ou das avaliações de banca.
- Permissões: a migração 008 acrescenta funções acumuláveis, concessões com escopo/vigência, bloqueios explícitos e auditoria protegida. A rota `/api/access-context` e o gateway transacional PostgreSQL foram implementados, com configuração explícita, pool limitado e recusa de credencial privilegiada. O ensaio com login comum real está em preparação; os serviços legados ainda não foram migrados integralmente e o modelo de tela completo permanece pendente.
- Verificação da aplicação: 147 testes Node passaram em 15/09, incluindo aquisição de conexão, privacidade dos logs e demonstração local. O gerenciador não iniciou `pnpm check` por solicitar reconstrução interativa de dependências; a suíte foi executada diretamente com Node.
- Demonstração local: `node scripts/demo-local.cjs` inicia em loopback na porta 4317, com contas sintéticas de aluno e orientadora, sessão de teste e dados em memória. Login, projeto, mensagens e logout verificados no navegador. Não representa Supabase Auth real, persistência PostgreSQL ou armazenamento de documentos; ver [acesso e limitações](./docs/ACESSO_DEMONSTRACAO_LOCAL.md).
- Logs HTTP: erros internos deixam de registrar mensagem bruta e stack de dependências; requisições registram o padrão conhecido da rota ou um marcador, omitindo caminho livre e consulta. Isso não conclui a revisão de todos os logs, a retenção ou a configuração operacional.
- Campanhas: a fundação SQL está em desenvolvimento. Ainda não há aceite nem fluxo anual completo entregue ao usuário.

### Retomada de implementação — 23/09/2026

- Campanhas possuem API, tela de escolha/confirmação de oferta e migrações incrementais 009/011/012. A coordenação possui tela para configuração, elegibilidade, ofertas e intervenções. A implementação ainda recebe correções; novas inscrições não criam automaticamente o espaço de projeto, e o fluxo anual completo não está concluído.
- O servidor de demonstração na porta 4317 ganhou contas sintéticas de participante de campanha e coordenação. Seus dados são mantidos apenas em memória; ações não suportadas devem responder indisponibilidade, sem simular confirmação bem-sucedida. Isso não comprova integração com o PostgreSQL.
- Após as correções desta retomada, **179 testes Node passaram**, além da sintaxe de `server.js`. Os casos incluem os controles da interface, troca de sessão durante resposta em voo, cancelamento/reatribuição na demonstração e a fronteira HTTP de arquivos públicos. O ensaio SQL integrado continua em correção; não há homologação geral nem nova nota crítica.
- O exemplo Nginx foi substituído por encaminhamento integral ao Express, sem servir a raiz do repositório. Testes HTTP reais do Express recusam caminhos internos e tentativas de travessia. O exemplo ainda requer `nginx -t`, TLS e verificação na implantação; não houve alteração de servidor externo.
- O navegador integrado estava indisponível para automação nesta sessão. A confirmação visual das últimas correções permanece pendente, separada da verificação automatizada da API e da interface simulada.

### Segurança das páginas — 25/09/2026

- Oito blocos de scripts das sete páginas principais foram extraídos para arquivos locais servidos por lista explícita. A aplicação e a demonstração compartilham a mesma fábrica de cabeçalhos: `script-src 'self'`, sem scripts inline; estilos inline permanecem permitidos temporariamente.
- O formulário de login usa `POST` para um destino interno indisponível como proteção caso os scripts falhem; o botão começa desabilitado e só é habilitado após instalar os manipuladores. Isso evita o envio nativo de credenciais pela URL. A sessão ainda é acessível ao JavaScript; a migração para cookies e proteção CSRF permanece pendente.
- **184 testes Node passaram**, além da verificação de sintaxe. O servidor em `127.0.0.1:4317` respondeu com a política restrita, e login/logout do aluno foram conferidos por HTTP. A verificação visual das últimas alterações continua pendente; testes simulados não a substituem.
- O ensaio de 200 alunos está implementado em `database/tests/campaign-load.cjs`, mas ainda não foi executado com sucesso. O runner SQL está em correção na sincronização dos testes concorrentes. Não há novo aceite SQL ou nota crítica final.

### Ainda não implementado ou incompleto

Atualização de 05/10: [preparação contextual F03](docs/PREPARACAO_CONTEXTO_INSCRICAO.md) integrada com 386 testes Node e 64 focados independentes aprovados. Getter, dashboard e tema usam resolução única/contextual sem fallback por aluno; somente ausência 404 permite mostrar ofertas. Em 06/10, a gestão de banca também aceita tema NULL sem fabricar conteúdo; limpeza de formulários após logout/troca foi corrigida e validada em 26 casos independentes. Em09/10, fundação038 aplicou vínculo explícito da fotografia legada e passou11 cenáriosSQLfocados, mantendo bloqueadas novas inscrições órfãs e unicidadeglobal; regressão integrada emexecução. Criação automática, reconciliação de novas inscrições, cancelamento/reatribuição integrados, reinscrição governada e ativação da unicidade aluno/ciclo/etapa continuam pendentes.

- campanhas anuais completas de inscrição;
- múltiplas funções e matriz de permissões definitiva;
- empilhamento de funções, permissões contextuais e modelo de tela calculado no backend;
- gestão administrativa de usuários;
- conclusão e homologação do repositório de documentos;
- quarentena, antivírus, validação estrutural completa e conversão;
- confirmação/imutabilidade completas e congelamento transacional de versões;
- inspeção visual e integração externa do histórico/recibos de mensagens; solicitações e modelo de tela do canal implementado localmente na 037; solicitações e homologação integrada/visual permanecem pendentes;
- notificações completas de prazos, banca e demais eventos, com minimização revisada;
- aprovação e histórico das alterações de tema;
- PDF.js e recursos completos de navegação/revisão de PDF;
- comentários ancorados;
- painel completo de coordenação;
- painel completo de avaliador;
- bancas, rubricas e publicação de notas;
- composição de banca com três membros e fluxo de duas liberações;
- repositório institucional;
- pesquisa, visualização e download de trabalhos arquivados por usuários autenticados;
- prorrogações individuais de entrega e reagendamentos de apresentação;
- exportações administrativas completas;
- revisão inteligente.

## 23. Decisões ainda necessárias

- **02/11/2026 — transição de projeto J01 para produção (decidida e implementada localmente):** os TCAs são anuais; encerrada a campanha e verificadas as inconsistências, a coordenação confirma o início da produção de todos os projetos da campanha de uma vez (inclusive sem tema), e inscrições posteriores ao lote exigem confirmação individual, com justificativa e auditoria. Implementada localmente em `202611020048_coordinated_production_start.sql` (prévia, lote e exceção), rotas `/api/campaigns/:id/production` e `/api/campaigns/projects/:id/production-exception` e seção "Início da produção" da coordenação de campanhas; sem implantação remota.
- **02/11/2026 — PDF exportado pelo LibreOffice (decidido, opção B):** `/OpenAction` passa a ser aceito somente como destino explícito no catálogo (página + modo de visualização, sem ação); qualquer outra forma e demais chaves ativas continuam rejeitadas. Implementado no inspetor e no conversor em 02/11.
- **02/11/2026 — alcance do bloqueio durável (decidido):** marcadores duráveis estendidos ao inspetor PDF (implementado localmente em 02/11). Registro auditado no PostgreSQL com botão de liberação aprovado para J05/J06; ver `docs/REAVALIACAO_ARQUITETURA_20261102.md`.

**Decisões técnicas aprovadas em 11/09/2026:** os pacotes P1–P7 da [proposta de conclusão](./docs/PROPOSTA_CONCLUSAO_SISTEMA.md) estão autorizados para implementação/testes locais, incluindo privacidade de rascunhos, quarentena, múltiplas funções, auditoria e liberações explícitas da banca. Isso não marca os módulos abaixo como implementados e não substitui as definições institucionais para uso oficial.

- lista final de funções institucionais;
- permissões detalhadas de cada função;
- regras de precedência para bloqueios explícitos sobre permissões acumuladas;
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
- mecanismo final da segunda liberação: automático no horário agendado, manual pela coordenação ou combinação dos dois;
- duração da janela de avaliação e regras de reabertura;
- possibilidade de o orientador receber critérios diferentes dos demais membros;
- momento de publicação de notas e pareceres;
- critérios exatos para um trabalho ser marcado como publicável no repositório institucional;
- metadados de autoria que aparecerão para todos os usuários autenticados;
- possibilidade de pesquisa no texto integral dos documentos ou apenas em seus metadados;
- regras de download em lote do repositório;
- funções autorizadas a conceder, alterar e revogar prorrogações;
- limites máximos e fluxo de aprovação para prorrogações;
- categorias de justificativa e quem poderá visualizá-las;
- formatos e modelos definitivos de cada exportação;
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

Decisão confirmada em 03/10/2026: **reinscrição de aluno** é uma intervenção que só pode ser acionada por organizadores, administradores e coordenação com permissão específica. O aluno não pode acioná-la sozinho, e os operadores não são os inscritos. A implementação deve preservar o mesmo projeto por aluno/ciclo/etapa, histórico, justificativa, idempotência e capacidade transacional. O perfil legado `admin` não recebe autorização automática. Recurso ainda pendente de implementação.

Atualização local de 02/10/2026 — seleção de projeto: a migração 033 e a API listam/resolvem projetos próprios com permissão contextual; painel, tema, versões, mensagens e revisão propagam o ID selecionado. Tema contextual é normalizado, validado e auditado na transação. Homologação integrada 001–033: **199/199 cenários PostgreSQL locais passaram**. As telas receberam invalidação de dados e respostas após troca de identidade; revisão independente focada e testes adicionais estão registrados em [REVISAO_FOCADA_CONTEXTO_PROJETO.md](docs/REVISAO_FOCADA_CONTEXTO_PROJETO.md). Esta fase mantém a unicidade global legada. A criação atômica do projeto sem tema na inscrição e a regra escolhida pelo usuário de **um projeto por aluno/ciclo/etapa** continuam pendentes; não considerar F03 concluído. Auth/Storage reais e aparência no navegador não foram homologados.

Atualização local em 01/10/2026: migrações 031–032 implementam agenda versionada, conflitos entre todos os participantes, reagendamento auditado que desabilita avaliação, calendário autenticado restrito às próprias participações e avisos com datas anterior/nova sem justificativa privada. API/telas passaram 317 testes Node; ensaios SQL focados passaram 10 cenários da agenda e 8 do calendário, com PostgreSQL real e dados sintéticos. Ensaio integrado em execução após timeout do runner anterior. Prazos gerais, prorrogações, cálculo/notas e homologação operacional continuam pendentes; a aparência das novas telas ainda não foi confirmada no navegador.

Homologação integrada de 01/10/2026: 192/192 cenários PostgreSQL reais locais passaram com migrações 001–032, banco sintético preservado sgtca_test_41bcffd971b019fd. Agenda e calendário têm revisões focadas independentes registradas em docs/REVISAO_FOCADA_AGENDA_BANCA.md e docs/REVISAO_FOCADA_CALENDARIO.md. A suíte da aplicação passou 321 testes após corrigir retorno BFCache. Navegador real, Auth/Storage e critérios institucionais permanecem pendentes.

**Ensaio real local do scanner PDF (28/10/2026, J02):** Docker/WSL foram instalados e o scanner foi construído em contexto dedicado, com base oficial ClamAV 1.4.6 fixada por digest, substituindo o pacote Debian 1.4.3 que não contém correções de segurança do parser PDF. O preflight bloqueia versões anteriores ao piso revisado e branches desconhecidos. qpdf 12.2.0/ClamAV 1.4.6 executaram com PDFs sintéticos: válido limpo; malformado, ativo e hash divergente recusados, com limpeza conferida. Sonda separada confirmou usuário sem privilégios, capacidades zero, `no-new-privileges`, raiz somente leitura e rede sem rotas; não constitui prova contra escapes. A suíte geral passou 485 testes e ignorou 1 de Linux; ajuste canônico posterior passou 16 testes focados e ignorou 1. Não foram homologados detecção com amostra antimalware, recuperação real de timeout/OOM, integração completa da fila/Storage, login operacional, conversão DOCX ou liberação com dados reais. J02 permanece em andamento. Evidências, IDs e instruções em `infrastructure/document-inspection/README.md` e no quadro de desenvolvimento.

**Integração de fila e runtime (29/10/2026, J02):** ver registro acima e evidência consolidada no [quadro de desenvolvimento](docs/QUADRO_DESENVOLVIMENTO.md). Esta etapa acrescenta validação operacional da ACL temporária, cancelamento de download e ensaio PostgreSQL local efêmero; não homologa serviços Auth/Storage nem conclui a inspeção documental.

**Comentários de orientação — verificação local concluída em 29/10/2026:** a migração 044 e o gateway fornecem comentários gerais ou ligados a página/região, rascunho privado, publicação explícita, respostas, estados aberto/respondido/resolvido/reaberto, filtros e paginação, com histórico protegido contra alteração. Banco real sintético: 15 grupos passaram, incluindo contexto de campanha, expiração durante espera, controle otimista, replay, falha obrigatória de auditoria e negativas de privilégios/imutabilidade. Mouse/toque selecionam região do PDF; teclado pode informar porcentagens. Não há seleção textual automática nem OCR. Corridas de navegação e troca de compositor foram corrigidas e passaram 55 testes focados independentes. A suíte geral passou 532 casos, ignorou 1 de Linux e não apresentou falhas. Navegador sintético confirmou privacidade, publicação, resposta, resolução/reabertura e destaque da região. Isso não homologa Auth/Storage reais, troca efetiva de orientador (ainda bloqueada pelas regras atuais de identidade) nem produção. J02 segue em andamento, agora com preparação privada/prévia/confirmação como próxima fatia.

**Preparação privada de PDF — implementação em homologação em 29/10/2026:** migrações 045/046, API, worker v2, reconciliação e interface separam tentativa privada de versão oficial. O aluno prepara, acompanha o processamento, confere a prévia e confirma ou descarta explicitamente. DOCX continua indisponível até conversão segura. No navegador da demonstração sintética foram conferidos confirmação da versão 2, abertura de revisão, descarte sem criar versão, seleção correta do projeto e prévia em tela estreita sem overflow da página. O processamento dessa demonstração é simulado e aceita somente o PDF fixo de exemplo. A homologação PostgreSQL integrada e a regressão geral ainda estão em andamento; não considerar esta fatia, J02 ou produção concluídas. Contrato e limites em [preparação privada](docs/CONTRATO_PREPARACAO_DOCUMENTO.md).

**Entrega oficial PDF v2, DOCX isolado e bloqueio durável — 02/11/2026 (J02):** a homologação local da 047 concluiu 6/6 grupos SQL e 5 verificações HTTP em PostgreSQL 16.15 sintético, após corrigir o *harness* do grupo de banca (escolhia versão que não era a mais recente); repetição no PostgreSQL 17.11 do Windows pendente. A conversão DOCX isolada teve a primeira conversão real em contêiner com inspeção independente do PDF, usando imagem **sintética** com base ClamAV não assinada — não é evidência antimalware; a exportação passou a omitir `/OpenAction` do LibreOffice, que tornava toda saída rejeitada. Bloqueio durável após limpeza incerta implementado no temporário privado com reconciliação explícita. **DOCX continua desabilitado** até reconstruir as imagens oficiais com assinaturas atuais e integrar conforme `docs/CONTRATO_CONVERSAO_DOCX.md`. Detalhes: `docs/SESSAO_J02_20261102.md`.

**Atualização geral de dezembro (26/12/2026) — construída e ensaiada em ambiente sintético, ainda não publicada.** Migração 126 e telas:

- Agenda das bancas: o servidor recusa duas apresentações no mesmo local em horários sobrepostos (`BANCA_AGENDA_LOCAL_OCUPADO`), sem diferenciar maiúsculas, acentos e espaços; horários encostados valem. Bancas remotas ficam fora dessa regra, porque ali o "local" é a ferramenta ou o link. A comparação é pelo texto digitado: "Sala 2" e "Sala 02" são locais diferentes. A regra por pessoa (031) não mudou.
- Minhas bancas: mostra quando o prazo de avaliação foi encerrado ou pausado e avisa a própria pessoa quando a coordenação registrou sua ausência ou impedimento. A coluna `avaliacao_fechada_em` só vale para encerramentos feitos depois da 126; bancas fechadas antes, por "Encerrar avaliação e manter leitura", continuam com a frase "ainda não está disponível".
- Relatórios: aba "Bancas por local" (aluno, data e horário por local, em CSV e Excel) e linha "Com vaga garantida" no Resumo do Excel de Inscrições e vagas.
- Acervo: com menos de duas avaliações confirmadas, a opção de exibir nota e pareceres fica desativada e explica o motivo. A regra da 064 não mudou.
- Bancas: trocar de banca limpa todas as confirmações, e a banca só aceita edição depois de carregar inteira. Modelos de avaliação: as tabelas cabem na largura da página.
- Menu do orientador com Mensagens (desde a 124 a página lista as conversas dele) e logotipo do colégio no canto superior esquerdo do comprovante de inscrição.
- Montar várias bancas seguidas: as ações da coordenação têm contador próprio, 60 por minuto por conta (decisão de 26/12/2026). Agenda e Minhas bancas seguem com 15, e o limite geral por conta não mudou.
