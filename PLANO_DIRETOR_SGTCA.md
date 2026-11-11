# Plano Diretor do SGTCA

**Versão:** 1.0  
**Data:** 14 de agosto de 2026  
**Capacidade de referência:** 200 estudantes por ciclo  
**Status:** base de planejamento sujeita à validação da escola, do encarregado de dados e da assessoria jurídica

## Situação de execução em 02/11/2026

O plano define o produto-alvo, não o inventário implementado. A aplicação atual é um monólito Express com HTML/JavaScript, gateway PostgreSQL e Supabase Auth/Storage; React/TypeScript no diagrama é direção planejada, sem migração concluída ou exigência de reescrever o sistema antes de concluir J02. O acesso comum ao banco está parcialmente migrado; ainda há caminhos/privilégios legados de `service_role`, portanto não alegar P6 concluído.

J01 foi entregue localmente. J02 é a única jornada ativa: pareceres, comentários e preparação PDF verificados; entrega oficial047 em homologação incompleta e conversão DOCX ainda desabilitada. A conversão real registrada falhou sem PDF; build posterior não substitui novo ensaio. Infraestrutura de produção, carga, restauração e decisões institucionais continuam pendentes. Ver [estado consolidado](./docs/ESTADO_ATUAL_SGTCA.md) e [handoff](./docs/HANDOFF_CONTINUACAO.md).

Decisões posteriores do usuário: um projeto por aluno/etapa/ciclo; reinscrição do aluno apenas acionável pela equipe autorizada; início com Meu TCA/Acervo e Inscrições durante abertura; sem CPF nem escolha de segmento; acervo acadêmico autenticado de trabalhos anteriores por título/tema; bate-papo futuro dentro de Meu TCA. Somente a implementação completa do sistema deve receber o crítico final separado. P1–P7 permanecem aprovados para desenvolvimento/homologação locais, sem autorização de publicação ou dados reais.

## 1. Visão geral

O SGTCA será uma plataforma escolar para acompanhar todo o ciclo do Trabalho de Conclusão de Ano (TCA): inscrição, orientação, envio de documentos, revisão sobre PDF, correções, banca, avaliação e arquivamento.

O diferencial do sistema não deve ser apenas reunir funções já existentes em outras ferramentas. A proposta central é oferecer um fluxo especializado para TCA, com:

- envio de arquivos produzidos no Microsoft Word, em formato DOCX, ou diretamente em PDF;
- conversão segura de DOCX para PDF;
- visualizador de PDF próprio, integrado ao processo de revisão;
- comentários vinculados a páginas e regiões do documento;
- acompanhamento estruturado de correções;
- histórico imutável de versões;
- avaliação por rubricas e fluxo de banca;
- privacidade, rastreabilidade e governança adequadas ao ambiente escolar;
- revisão inteligente como etapa posterior, sempre supervisionada por pessoas.

Para aproximadamente 200 estudantes, o projeto é tecnicamente viável em infraestrutura modesta. A recomendação inicial é um monólito modular, simples de operar e econômico, executado em um único servidor e preparado para separar componentes somente quando métricas reais justificarem isso.

### Configuração recomendada para produção

- 4 vCPU;
- 16 GB de RAM;
- 200 GB de SSD;
- backup externo independente e criptografado;
- uma conversão DOCX simultânea por padrão;
- teste de carga para pelo menos 50 sessões simultâneas;
- sem Kubernetes, microsserviços, Elasticsearch ou Redis no início.

O Supabase informa requisitos menores para uma instalação básica, mas o SGTCA também precisará executar antivírus e conversão de documentos. Por isso, 16 GB de RAM oferecem margem operacional mais segura do que a configuração mínima.

> Este documento apresenta recomendações técnicas e organizacionais. As bases legais, os prazos de retenção e as obrigações específicas da escola devem ser confirmados pelo encarregado de dados e, quando necessário, pela assessoria jurídica.

## 2. Premissas de capacidade

O dimensionamento inicial considera:

- até 200 estudantes por ano ou ciclo;
- aproximadamente 20 a 40 professores, avaliadores e coordenadores;
- entre 10 e 30 usuários simultâneos em uso normal;
- pico planejado de 50 usuários simultâneos;
- até 20 uploads iniciados em curto intervalo;
- conversões processadas em fila, e não todas ao mesmo tempo;
- limite inicial de 10 versões confirmadas por projeto;
- limite inicial de 15 MB por arquivo;
- um projeto por estudante, etapa e ciclo, conforme decisão posterior do usuário em 01/10/2026; regra entregue localmente na J01 por migrações038–041, sem justificar reintrodução da unicidade global legada;
- um orientador responsável por projeto;
- dois ou mais avaliadores quando a regra da escola exigir.

Esse volume não exige arquitetura distribuída. Os principais consumidores de recursos serão o armazenamento de documentos, a conversão de DOCX para PDF, o antivírus e os backups — não o cadastro de usuários ou os registros textuais no banco de dados.

## 3. Arquitetura recomendada

```mermaid
flowchart LR
    U["Aluno, professor, avaliador ou coordenação"] --> N["Nginx + HTTPS"]
    N --> F["Frontend React/TypeScript estático"]
    N --> A["API Node.js/TypeScript"]
    A --> S["Supabase Auth"]
    A --> P["PostgreSQL com RLS"]
    A --> Q["Fila de processamento no PostgreSQL"]
    A --> O["Storage privado"]
    Q --> W["Worker isolado"]
    W --> V["Antivírus e validação"]
    W --> L["LibreOffice DOCX → PDF"]
    W --> O
    A -. "Somente versão final pseudonimizada" .-> C["Copyleaks opcional"]
    P --> B["Backup externo criptografado"]
    O --> B
```

### Decisões arquiteturais

1. **Um único domínio e um único ponto de entrada:** Nginx termina o HTTPS e encaminha chamadas para o frontend ou para a API.
2. **API intermediária obrigatória:** o navegador não recebe liberdade para acessar tabelas diretamente. A API Node.js atua como Backend for Frontend e aplica regras de negócio, autorização, validação e auditoria.
3. **RLS como defesa adicional:** as políticas de Row Level Security do PostgreSQL continuam ativas mesmo com a API intermediária.
4. **JWT do usuário nas operações normais:** a chave administrativa do Supabase deve existir apenas no backend e ser usada somente em rotinas realmente administrativas.
5. **Buckets privados:** arquivos originais, PDFs convertidos e relatórios nunca devem ser públicos por padrão. O acesso será temporário, autorizado e registrado.
6. **Worker separado logicamente:** o processamento de arquivos roda em processo ou contêiner próprio, ainda que no mesmo servidor.
7. **Fila no PostgreSQL:** uma tabela de jobs com bloqueio transacional é suficiente para a escala inicial e evita introduzir Redis prematuramente.
8. **PDF.js no cliente:** o PDF é renderizado no navegador, reduzindo o processamento no servidor.
9. **Supabase enxuto:** Realtime, Analytics, Edge Functions, imgproxy e outros serviços não utilizados devem permanecer desativados.

Referência: [Self-hosting do Supabase com Docker](https://supabase.com/docs/guides/self-hosting/docker).

## 4. Tecnologias propostas

### Frontend

- React com TypeScript;
- Vite para build;
- PDF.js hospedado localmente;
- CSS Modules ou um design system pequeno e próprio;
- sem dependência obrigatória de CDN;
- sem renderização direta de HTML não confiável;
- interface responsiva;
- meta de acessibilidade WCAG 2.2 nível AA.

### Backend

- Node.js em versão LTS;
- TypeScript;
- Express ou Fastify;
- Zod, ou equivalente, para validar entradas;
- logs estruturados;
- módulos compartilhados entre API e worker;
- migrações SQL incrementais, revisáveis e reversíveis.

### Dados e documentos

- Supabase Auth;
- PostgreSQL 15 ou superior;
- Supabase Storage com buckets privados;
- chaves de objeto baseadas em UUID, sem nomes fornecidos pelo usuário;
- arquivos binários fora do PostgreSQL;
- LibreOffice em ambiente isolado para conversão;
- ClamAV ou solução equivalente para inspeção antimalware.

## 5. Autenticação e sessões

### Cadastro

- não haverá cadastro público irrestrito;
- a coordenação poderá convidar usuários ou importá-los em lote;
- o perfil interno usará o mesmo identificador de `auth.users`;
- a aplicação não armazenará senhas nem hashes próprios;
- contas serão desativadas conforme a política de retenção, evitando exclusões que prejudiquem o histórico acadêmico.

### Sessões

- cookies `HttpOnly`, `Secure` e `SameSite=Lax`;
- token de acesso com duração aproximada de 15 a 30 minutos;
- refresh token protegido;
- encerramento de sessão no logout;
- possibilidade de revogar sessões;
- proteção CSRF nas operações mutáveis;
- MFA obrigatório para coordenação e administradores;
- MFA recomendado para professores e avaliadores;
- limites de tentativas de login, recuperação e envio de códigos;
- recuperação de conta preferencialmente por e-mail institucional.

## 6. Módulos funcionais

### 6.1 Coordenação e administração

- criar, importar, convidar, desativar e reativar usuários;
- configurar ano letivo, turmas, prazos e orientadores;
- definir vagas de orientação;
- associar avaliadores aos projetos;
- configurar rubricas e critérios;
- acompanhar o progresso sem abrir o conteúdo dos documentos por padrão;
- reabrir etapas mediante justificativa e registro de auditoria;
- emitir relatórios administrativos;
- atender solicitações relacionadas à LGPD;
- consultar eventos de auditoria conforme a permissão.

### 6.2 Estudante

- selecionar orientador, quando permitido;
- registrar tema e informações essenciais do projeto;
- enviar DOCX ou PDF;
- visualizar o PDF convertido;
- confirmar ou descartar o envio antes de torná-lo uma versão oficial;
- consultar histórico de versões;
- ler e responder a comentários;
- marcar uma correção como realizada;
- enviar nova versão;
- visualizar rubricas e resultados após a liberação;
- exportar seus próprios dados quando aplicável.

### 6.3 Professor orientador

- acessar somente estudantes sob sua orientação;
- revisar o documento em visualizador de PDF próprio;
- criar comentários por texto selecionado ou região da página;
- classificar comentários por categoria e prioridade;
- responder a interações do estudante;
- confirmar uma correção ou reabrir um comentário;
- solicitar ajustes;
- declarar o projeto pronto para banca;
- congelar a versão final que seguirá para avaliação;
- consultar todo o histórico sem alterar versões antigas.

### 6.4 Avaliador

- acessar apenas projetos atribuídos;
- visualizar somente a versão congelada para banca;
- preencher rubrica e observações;
- salvar rascunho;
- confirmar uma avaliação, tornando-a imutável;
- solicitar correção administrativa quando a política permitir;
- não acessar comentários privados da orientação por padrão.

### 6.5 Revisão inteligente — etapa posterior

Após a estabilização do núcleo do sistema, poderão ser adicionadas funções como:

- extração e segmentação do texto;
- identificação de seções esperadas;
- comparação entre versões;
- tentativa de reposicionamento de comentários quando o texto mudar;
- sugestões linguísticas e de padronização;
- resumo de alterações;
- apoio à verificação de referências;
- detecção de inconsistências formais.

A revisão inteligente não deverá:

- atribuir nota automaticamente;
- rejeitar um trabalho;
- encerrar uma etapa;
- substituir a decisão do professor ou da banca;
- tomar decisão exclusivamente automatizada com efeito relevante sobre o estudante.

O resultado deve ser apresentado como sugestão explicável e revisável por uma pessoa, em atenção, entre outros pontos, ao artigo 20 da LGPD.

## 7. Máquinas de estado

### 7.1 Estado do projeto

```text
inscrito
  → em_producao
  → revisao_orientador
  → ajustes_requeridos ↔ em_producao
  → pronto_para_banca
  → enviado_banca
  → ajustes_requeridos ou aprovado
  → arquivado
```

Regras principais:

- o primeiro upload confirmado inicia a produção;
- apenas o professor orientador pode declarar o projeto pronto para banca;
- deve existir exatamente uma versão congelada para cada rodada de avaliação;
- o avaliador não altera diretamente o estado geral do projeto;
- a conclusão da banca ocorre em transação única;
- um projeto aprovado somente pode ser reaberto pela coordenação, com motivo e auditoria.

### 7.2 Estado da versão do documento

```text
recebendo
  → quarentena
  → verificando
  → convertendo
  → aguardando_confirmacao
  → confirmada
  → em_revisao
  → congelada
```

Estados alternativos:

- `arquivo_rejeitado`;
- `virus_detectado`;
- `conversao_falhou`;
- `expirada_sem_confirmacao`.

Uma versão confirmada é imutável. Qualquer alteração do documento exige uma nova versão.

### 7.3 Estado do comentário

```text
aberto
  → aluno_marcou_corrigido
  → confirmado_pelo_professor
```

O professor pode reabrir o comentário. Toda mudança deve produzir um evento histórico, preservando autor, momento e motivo quando aplicável.

## 8. Modelo de dados

### 8.1 Identidade

- `usuarios`: perfil associado por chave estrangeira a `auth.users`;
- campos mínimos de identificação e papel institucional;
- nenhuma coluna de senha.

### 8.2 Estrutura acadêmica

- `periodos_letivos`;
- `vagas_orientacao`;
- `projetos_tca`;
- `atribuicoes_banca`.

### 8.3 Documentos

`versoes_projeto` deve registrar, no mínimo:

- projeto;
- número sequencial da versão;
- formato original;
- chave privada do arquivo original;
- chave privada do PDF convertido;
- hashes criptográficos;
- tamanhos;
- quantidade de páginas;
- estado de processamento;
- usuário que enviou;
- datas de envio e confirmação;
- informação de congelamento para banca.

`jobs_processamento` deve registrar:

- tipo de trabalho;
- estado;
- número de tentativas;
- erro sanitizado;
- horários de criação, início e conclusão;
- instante da próxima tentativa.

`analises_documento` deve registrar:

- versão analisada;
- provedor;
- identificador pseudônimo;
- estado;
- percentual ou indicadores fornecidos;
- relatório privado;
- informação de solicitação de exclusão no provedor.

### 8.4 Revisão

`comentarios_revisao` deve registrar:

- versão;
- autor;
- comentário pai, se for resposta;
- página;
- coordenadas normalizadas;
- texto selecionado, quando necessário;
- hash do contexto;
- categoria;
- prioridade;
- estado;
- datas de criação e atualização.

### 8.5 Avaliação

- `rubricas`;
- `criterios_rubrica`;
- `avaliacoes_banca`;
- `notas_criterio`.

Avaliações confirmadas devem ser imutáveis. Correções posteriores serão registradas como novos eventos ou versões administrativas, nunca como sobrescrita silenciosa.

### 8.6 Privacidade e auditoria

- `eventos_auditoria`;
- `solicitacoes_titular`;
- `registros_consentimento`, apenas para situações em que consentimento seja realmente a base apropriada.

Logs e eventos não devem armazenar tokens, conteúdo integral de arquivos, senhas, comentários completos ou outros dados desnecessários.

## 9. Matriz de acesso

| Recurso | Estudante | Professor | Avaliador | Coordenação |
|---|---|---|---|---|
| Perfil próprio | Leitura | Leitura | Leitura | Administração autorizada |
| Projeto | Próprio | Orientados | Atribuídos | Todos |
| Versões em produção | Próprias | Orientados | Sem acesso | Acesso justificado |
| Versão final congelada | Própria | Orientados | Atribuídos | Todos |
| Comentários de orientação | Próprios | Orientados | Sem acesso por padrão | Acesso justificado |
| Avaliações | Após liberação | Orientados, conforme regra | Próprias | Todas |
| Relatório de similaridade | Conforme política | Orientados | Opcional | Todos |
| Auditoria | Sem acesso | Sem acesso | Sem acesso | Acesso restrito |

### Regras técnicas de autorização

- políticas RLS com permissões explícitas;
- operações de múltiplas tabelas feitas por RPC ou transações no backend;
- nenhum identificador ou papel enviado pelo cliente deve ser considerado confiável;
- funções `SECURITY DEFINER` devem fixar o `search_path` e revogar execução pública indevida;
- cada combinação de papel, estado e propriedade deve ter teste automatizado;
- a coordenação não deve abrir documentos apenas por possuir papel administrativo: acessos excepcionais precisam de finalidade, justificativa e auditoria.

## 10. LGPD e governança

### 10.1 Papéis

- a escola tende a ser a controladora dos dados;
- o operador de infraestrutura trata dados conforme instruções documentadas;
- provedores externos podem atuar como operadores ou suboperadores;
- o encarregado de dados deve participar da validação do processo.

Se a escola for pública, as regras aplicáveis ao poder público devem ser analisadas separadamente. O sistema não deve presumir que toda escola pode usar as mesmas bases legais.

### 10.2 Base legal por finalidade

Cada tratamento deve ter finalidade e base legal registradas, por exemplo:

- administração acadêmica;
- orientação e avaliação;
- segurança e auditoria;
- arquivamento institucional;
- publicação voluntária;
- análise por fornecedor externo.

Não se deve usar um consentimento genérico para legitimar toda a plataforma. Consentimento pode fazer sentido em atividades opcionais, como publicação pública ou determinado processamento externo, mas isso deve ser validado juridicamente.

### 10.3 Crianças e adolescentes

Como o sistema pode tratar dados de menores de idade, o desenho deve priorizar:

- melhor interesse do estudante;
- transparência em linguagem compreensível;
- coleta mínima;
- proteção reforçada;
- consentimento específico quando ele for juridicamente aplicável;
- ausência de dados como CPF, endereço, telefone, data de nascimento e informações familiares, salvo necessidade comprovada.

O artigo 14 da LGPD deve orientar essa análise.

### 10.4 Relatório de Impacto à Proteção de Dados

Antes do piloto, recomenda-se elaborar um RIPD contendo:

- categorias de dados;
- finalidades e bases legais;
- fluxo de informações;
- tratamento de dados de menores;
- uso de serviços de similaridade ou IA;
- riscos e controles;
- retenção;
- fornecedores;
- transferências internacionais;
- plano de resposta a incidentes.

Os artigos 37, 38 e 46 da LGPD são referências importantes para registro, relatório de impacto e segurança.

### 10.5 Direitos dos titulares

O sistema e os procedimentos da escola devem permitir:

- confirmação de tratamento;
- acesso;
- correção;
- informação sobre compartilhamentos;
- exportação quando aplicável;
- anonimização, bloqueio ou eliminação quando juridicamente cabível;
- registro do pedido e da resposta.

A resposta completa deve observar o prazo legal aplicável, incluindo a referência de até 15 dias prevista no artigo 19 da LGPD.

### 10.6 Transferência internacional e fornecedores

Antes de usar Copyleaks ou outro provedor externo, a escola deve registrar:

- quais dados são enviados;
- para quais países;
- base e mecanismo de transferência;
- contrato e cláusulas de privacidade;
- prazo de retenção;
- exclusão e treinamento de modelos;
- medidas de segurança;
- responsáveis pelo atendimento de incidentes.

Para reduzir exposição, o envio externo deve usar somente a versão final necessária, identificada por UUID e sem nome, e-mail, turma ou nome da escola dentro dos metadados sempre que possível.

### 10.7 Política inicial de retenção

| Categoria | Retenção técnica inicial proposta |
|---|---:|
| Upload temporário não confirmado | 24 horas |
| Arquivo rejeitado ou em quarentena | 7 dias, salvo investigação |
| Versões e comentários de trabalho | Ano letivo + 12 meses |
| Perfil de usuário inativo | Período ativo + 12 meses, salvo obrigação diversa |
| Versão final aprovada | Conforme política de arquivo escolar |
| Publicação pública | Somente com autorização separada e revogável quando aplicável |
| Notas e registros acadêmicos | Conforme obrigação legal e política acadêmica |
| Logs de segurança | 6 a 12 meses |
| Backups rotativos | 30 dias |
| Cópia no provedor de similaridade | Excluir após a emissão do relatório, quando tecnicamente possível |

Esses prazos são propostas técnicas. A política definitiva depende da natureza pública ou privada da escola, de normas educacionais e de análise jurídica.

## 11. Segurança do upload

### 11.1 Regras de entrada

- aceitar somente DOCX e PDF;
- limitar cada arquivo a 15 MB inicialmente;
- limitar a 10 versões confirmadas por projeto, com exceções autorizadas;
- validar extensão, MIME, assinatura binária e estrutura interna;
- não confiar no tipo informado pelo navegador;
- rejeitar documentos com macros, criptografia, estrutura inválida ou conteúdo ativo não permitido;
- controlar proporção de descompressão de DOCX para evitar ataques de expansão;
- substituir o nome por UUID;
- ignorar caminhos e nomes fornecidos pelo cliente;
- calcular SHA-256;
- detectar duplicidades;
- executar antivírus;
- impor limites por usuário, IP, projeto e período.

Referência: [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html).

### 11.2 Conversão DOCX para PDF

O LibreOffice deve executar:

- em contêiner ou sandbox sem privilégios;
- como usuário não root;
- sem acesso à rede;
- com diretório temporário isolado;
- com sistema de arquivos somente leitura, exceto no diretório temporário;
- com limites de CPU, memória, processos e tempo;
- com perfil novo para cada conversão ou conjunto controlado;
- sem credenciais de banco de dados;
- com concorrência inicial igual a 1.

Depois da conversão, o sistema deve:

- validar o PDF gerado;
- limitar número de páginas e tamanho de saída;
- remover temporários;
- disponibilizar uma prévia;
- mover o documento para armazenamento definitivo somente após a confirmação do estudante.

## 12. Principais ameaças e controles

| Risco | Controle principal |
|---|---|
| IDOR e acesso a projeto alheio | RLS, verificação de vínculo e testes por papel |
| Excesso de vagas de orientação | Restrição e transação no banco |
| Manipulação de estado | Máquina de estados validada no servidor |
| Aprovação indevida pelo professor | Vínculo de orientação, versão congelada e auditoria |
| Acesso indevido pelo avaliador | Atribuição explícita e janela de avaliação |
| XSS em comentários | Escape por padrão, sanitização e CSP |
| SQL injection | Consultas parametrizadas e validação de entrada |
| Arquivo malicioso | Lista permitida, antivírus, quarentena e sandbox |
| ZIP bomb em DOCX | Limites de tamanho, entradas e taxa de expansão |
| Negação de serviço | Rate limit, quotas, fila e limites de recursos |
| Roubo de sessão | Cookies seguros, expiração curta, MFA e revogação |
| CSRF | SameSite, token CSRF e validação de origem |
| Vazamento de segredos | Cofre ou arquivo restrito, rotação e scanner de segredos |
| Webhook falso | Assinatura, timestamp, nonce e origem validada |
| Nota duplicada | Idempotência, chave única e transação |
| Replay de operação | Chave de idempotência e validade temporal |
| Ransomware ou perda do servidor | Backup externo, cópia imutável e teste de restauração |
| Dependência vulnerável | Lockfile, scanner, atualização e imagens fixadas por versão |
| SSRF | Lista de destinos permitidos e bloqueio de rede no worker |
| Vazamento por mensagem de erro | Erros sanitizados para usuário e detalhes restritos em log |

O modelo de ameaças e os testes devem acompanhar as categorias atuais do [OWASP Top 10](https://owasp.org/Top10/).

## 13. Dimensionamento de armazenamento

### Cenário realista

```text
200 estudantes × 10 versões × 7 MB médios = 14 GB
```

### Cenário conservador

Considerando original e PDF convertidos, com até 15 MB cada:

```text
200 estudantes × 10 versões × 30 MB = 60 GB
```

Somando banco de dados, miniaturas, relatórios, temporários, logs e margem operacional:

- cerca de 100 GB úteis podem atender um uso normal;
- 120 GB são aceitáveis para piloto;
- 200 GB são recomendados para produção e crescimento;
- backups devem ficar fora desse mesmo disco.

Os metadados no PostgreSQL ocuparão pouco espaço em comparação aos documentos.

## 14. Perfis de infraestrutura

| Perfil | CPU | RAM | SSD | Uso indicado |
|---|---:|---:|---:|---|
| Piloto | 4 vCPU | 8 GB | 120 GB | Turma limitada e monitorada |
| Produção recomendada | 4 vCPU | 16 GB | 200 GB | Até 200 estudantes com margem |
| Expansão | 8 vCPU | 16–32 GB | 300 GB ou mais | Mais turmas, escolas ou conversões |

Não é recomendado iniciar abaixo de 8 GB de RAM, pois banco de dados, serviços Supabase, antivírus e LibreOffice competirão por memória.

### Estratégias de economia

- um servidor para aplicação e worker no início;
- fila no PostgreSQL;
- serviços Supabase não utilizados desativados;
- renderização de PDF no navegador;
- carregamento preguiçoso de páginas;
- geração apenas da primeira miniatura quando suficiente;
- hash para evitar cópias duplicadas;
- limpeza automática de temporários;
- limite rígido de conversões simultâneas;
- revisão inteligente apenas em versões confirmadas ou finais;
- serviços pagos e IA adiados até existir benefício comprovado;
- busca textual simples no PostgreSQL antes de adotar mecanismo externo;
- rotação e compressão de logs;
- política de retenção aplicada automaticamente.

## 15. Metas de desempenho e disponibilidade

### Metas iniciais

- dashboard com p95 inferior a 1 segundo em carga normal;
- criação e atualização de comentários com p95 inferior a 500 ms;
- 95% das conversões DOCX concluídas em até 2 minutos quando não houver fila significativa;
- disponibilidade mensal alvo de 99,5%, excluindo manutenção programada;
- alerta quando um job permanecer na fila por mais de 10 minutos;
- alerta preventivo com disco em 70% e crítico em 85%;
- alerta com RAM acima de 80% de forma sustentada;
- alerta com CPU acima de 75% por 15 minutos.

### Continuidade

- RPO normal de até 24 horas;
- em períodos críticos, RPO desejável de até 1 hora com arquivamento de WAL;
- RTO inicial de até 4 horas;
- janela de manutenção comunicada;
- possibilidade administrativa de ampliar prazos se houver indisponibilidade comprovada.

## 16. Backup e recuperação

Em instalação própria, a escola ou o operador assume responsabilidades de manutenção, segurança, backup e recuperação que não são fornecidas automaticamente pelo serviço gerenciado. Consulte a [documentação de self-hosting do Supabase](https://supabase.com/docs/guides/self-hosting).

Plano mínimo:

- backup diário do PostgreSQL;
- arquivamento de WAL nos períodos críticos, se o orçamento permitir;
- replicação ou cópia diária dos objetos do Storage;
- backups criptografados e armazenados fora do servidor principal;
- credenciais separadas para o destino de backup;
- retenção rotativa inicial de 30 dias;
- ao menos uma cópia imutável ou protegida contra exclusão;
- teste trimestral de restauração;
- backup verificado antes do período de banca.

O backup do banco não substitui o backup do Storage. Ambos devem ser restauráveis e consistentes.

## 17. Monitoramento e logs

### Monitorar

- disponibilidade da API e do frontend;
- CPU, RAM e disco;
- banco e conexões;
- fila e duração dos jobs;
- falhas de conversão;
- detecções do antivírus;
- falhas de autenticação e recuperação;
- ações administrativas sensíveis;
- validade e resultado dos backups.

### Estratégia enxuta

- logs JSON estruturados;
- `journald` ou rotação local controlada;
- métricas básicas de sistema e contêineres;
- endpoints de saúde;
- alertas para backup, disco, fila, autenticação anormal e ações administrativas;
- revisão semanal de erros durante o piloto.

Nunca registrar:

- tokens;
- cookies;
- senhas;
- chaves privadas;
- conteúdo completo de arquivos;
- comentários completos sem necessidade;
- payload integral de fornecedores externos.

## 18. Estratégia de testes

### Banco de dados e RLS

- testes pgTAP ou equivalentes;
- combinações de papéis, propriedade e estado;
- tentativa de falsificar identificadores;
- inscrição concorrente em vaga de orientação;
- envio duplicado;
- avaliação duplicada;
- interrupção no meio de uma transação;
- migrações executadas sobre dados já existentes.

### Backend

- testes unitários das regras de negócio;
- validação de entrada;
- autenticação e autorização;
- CSRF;
- idempotência;
- timeouts e retentativas;
- falhas de Storage;
- falhas do LibreOffice;
- webhook externo duplicado ou fora de ordem.

### Upload

- extensão falsa;
- MIME falso;
- PDF corrompido;
- DOCX com macro;
- DOCX criptografado;
- arquivo excessivamente grande;
- ZIP bomb;
- nomes maliciosos;
- arquivo duplicado;
- malware de teste apropriado ao ambiente;
- conversão que excede tempo ou memória.

### Frontend

- jornadas completas com Playwright;
- todos os papéis;
- navegadores suportados;
- telas móveis;
- navegação por teclado;
- leitor de tela nas jornadas principais;
- perda de conexão;
- expiração de sessão;
- múltiplas abas.

### Carga

O ensaio anterior ao piloto deve incluir:

- 50 sessões concorrentes;
- 20 uploads em curto intervalo;
- 200 inscrições concorrendo por orientadores;
- base com 2.000 versões;
- base com 20.000 comentários;
- pelo menos 5 jobs na fila;
- downloads concentrados no período de banca.

## 19. Resposta a incidentes

O procedimento deve prever:

1. detectar e registrar o incidente;
2. conter o acesso ou processamento afetado;
3. preservar evidências;
4. identificar dados e titulares envolvidos;
5. rotacionar credenciais quando necessário;
6. corrigir a causa;
7. restaurar e validar o serviço;
8. avaliar risco ou dano relevante;
9. comunicar a escola, o encarregado, a ANPD e os titulares quando aplicável;
10. documentar as decisões e melhorias posteriores.

A ANPD informa prazo de três dias úteis para a comunicação aplicável pelo controlador. O contrato do operador deve exigir que ele comunique a escola em poucas horas, permitindo avaliação e cumprimento do prazo. Referência: [Comunicação de incidente de segurança à ANPD](https://www.gov.br/anpd/pt-br/canais_atendimento/agente-de-tratamento/comunicado-de-incidente-de-seguranca-cis).

## 20. Processo de desenvolvimento e operação

- ambientes separados de desenvolvimento, homologação e produção;
- somente dados sintéticos em desenvolvimento e homologação, salvo exceção formal;
- branches protegidas;
- revisão de código;
- lockfile de dependências;
- scanner de segredos e dependências;
- imagens de contêiner fixadas por versão;
- integração contínua com testes;
- backup antes de deploys críticos;
- migrações sem exclusões destrutivas imediatas;
- plano de rollback;
- correções críticas de segurança em até 72 horas, quando possível;
- janela mensal de manutenção preventiva.

## 21. Roadmap

### Fase 0 — Produto, governança e LGPD (1–2 semanas)

- validar papéis e fluxos com a escola;
- definir bases legais;
- elaborar RIPD inicial;
- aprovar retenção;
- escolher hospedagem;
- avaliar fornecedores;
- transformar este plano em especificação funcional e critérios de aceite.

### Fase 1 — Fundação técnica (3–4 semanas)

- infraestrutura;
- autenticação;
- convites;
- papéis;
- RLS;
- auditoria;
- turmas e períodos;
- CI, backup e observabilidade básica.

### Fase 2 — Projetos e uploads (4–5 semanas)

- escolha de orientação;
- cadastro do projeto;
- upload seguro;
- quarentena;
- antivírus;
- conversão DOCX para PDF;
- confirmação e histórico de versões.

### Fase 3 — Revisão em PDF (5–7 semanas)

- visualizador PDF.js;
- seleção e comentários por região;
- categorias e prioridades;
- respostas;
- marcação e confirmação de correções;
- comparação básica entre versões.

### Fase 4 — Coordenação e banca (4–6 semanas)

- painéis;
- prazos;
- versão congelada;
- atribuição de avaliadores;
- rubricas;
- confirmação de avaliação;
- relatórios.

### Fase 5 — Endurecimento e piloto (3–4 semanas)

- testes de carga;
- testes de restauração;
- acessibilidade;
- revisão de segurança;
- treinamento;
- piloto controlado;
- correções antes da adoção geral.

### Fase 6 — Revisão inteligente (6–10 semanas)

- extração estruturada;
- comparação semântica;
- reposicionamento assistido de comentários;
- sugestões formais;
- explicabilidade;
- controles de privacidade;
- avaliação de qualidade e vieses;
- supervisão humana obrigatória.

Para uma pessoa desenvolvedora principal, o núcleo pode exigir aproximadamente 20 a 28 semanas, dependendo do grau de acabamento, integrações e disponibilidade da escola para validar regras. A revisão inteligente deve permanecer fora do caminho crítico da primeira versão.

## 22. Gatilhos para expansão da arquitetura

O sistema deve ser expandido por evidência, não por antecipação. Considere separar componentes quando ocorrer um ou mais destes sinais:

- RAM acima de 80% de forma recorrente;
- CPU acima de 75% em períodos prolongados;
- fila de conversão ultrapassando 10 minutos com frequência;
- disco acima de 70%;
- backup interferindo no uso normal;
- indisponibilidade do worker afetando a API;
- adoção por outras escolas ou crescimento muito além de 200 estudantes.

Ordem preferencial de expansão:

1. mover o worker para outra máquina;
2. separar ou ampliar o armazenamento;
3. separar banco e aplicação;
4. somente depois considerar tecnologias adicionais de fila, cache ou orquestração.

## 23. Decisões que a escola precisa aprovar

- natureza pública ou privada da instituição;
- quem é o controlador e quem é o encarregado;
- hospedagem local ou VPS;
- prazos definitivos de retenção;
- política de publicação dos trabalhos;
- quantidade de versões permitidas;
- número de avaliadores;
- procedimento de correção de notas;
- quem pode visualizar relatórios de similaridade;
- uso ou não de Copyleaks;
- banca identificada ou cega;
- obrigatoriedade de MFA por papel;
- limite inicial de 15 MB;
- orçamento para backup externo;
- RPO e RTO aceitos pela instituição.

## 24. Recomendação consolidada

Para o primeiro ano, recomenda-se:

- servidor com 4 vCPU, 16 GB de RAM e SSD de 200 GB;
- Supabase self-hosted com apenas os serviços necessários;
- API Node.js/TypeScript como camada central de autorização e regras;
- frontend React/TypeScript;
- Storage inteiramente privado;
- worker de conversão isolado e com concorrência inicial igual a 1;
- uploads DOCX e PDF de até 15 MB;
- limite inicial de 10 versões confirmadas por estudante;
- backup diário externo e teste periódico de restauração;
- MFA obrigatório para coordenação;
- verificação externa de similaridade apenas na versão final, pseudonimizada e após validação contratual;
- revisão inteligente implementada somente depois que upload, PDF, comentários, estados, banca, segurança e LGPD estiverem estáveis.

Essa solução entrega o elemento especial do SGTCA — um processo de orientação e avaliação próprio, integrado ao documento — sem criar uma infraestrutura cara ou complexa demais para uma escola com cerca de 200 estudantes.

## 25. Referências principais

- [Lei Geral de Proteção de Dados Pessoais — Lei nº 13.709/2018](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm)
- [ANPD — Comunicação de incidente de segurança](https://www.gov.br/anpd/pt-br/canais_atendimento/agente-de-tratamento/comunicado-de-incidente-de-seguranca-cis)
- [ANPD — Transferência internacional de dados](https://www.gov.br/anpd/pt-br/assuntos/assuntos-internacionais/transferencia-internacional-de-dados)
- [ANPD — Guia de segurança para agentes de tratamento de pequeno porte](https://www.gov.br/anpd/pt-br/assuntos/noticias/anpd-publica-guia-de-seguranca-para-agentes-de-tratamento-de-pequeno-porte)
- [Supabase — Self-hosting com Docker](https://supabase.com/docs/guides/self-hosting/docker)
- [Supabase — Self-hosting](https://supabase.com/docs/guides/self-hosting)
- [OWASP — File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- [OWASP Top 10](https://owasp.org/Top10/)
