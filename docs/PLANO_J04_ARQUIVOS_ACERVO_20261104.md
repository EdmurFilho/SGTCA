# Plano J04 — arquivos do acervo histórico (04/11/2026)

Status: **A1, A2 e A3 implementados em ambiente sintético (04/11, ver `J04_A1_A2_ARQUIVOS_ACERVO_20261104.md`); A4 pendente; A5 parcial (envio no catálogo e leitura no acervo; publicação pela tela ainda não existe).** Só planejamento, a partir do que existe (migrações 016–018, catálogo, busca, serviço `archive-service`). Execução depende das decisões da seção 3.

## 1. Situação atual
- Existe o catálogo (`sgtca.itens_acervo`) com metadados, estado (`rascunho` → `publicado` → `retirado`), decisão de publicação com fundamento e busca por título/tema. Rascunhos ficam invisíveis para a busca pública.
- A tabela já prevê `chave_arquivo_privado`, `sha256_arquivo`, `tipo_arquivo` (somente PDF) e `arquivo_inspecionado_em`, e a publicação já **exige** arquivo inspecionado. Falta o caminho que realmente grava, inspeciona e entrega o arquivo: hoje não há como chegar a "publicado" com arquivo real.
- A J02 já tem peças reaproveitáveis: reserva/recebimento privado, inspetor PDF em contêiner isolado, hash integral, entrega autenticada por bytes com reautorização.

## 2. Proposta (fatias)
- **A1 — Envio privado do arquivo do item (coordenação/catalogação):** reservar → enviar ao Storage privado → registrar hash/tamanho → fila do inspetor existente. Sem URL pública, sem acesso direto.
- **A2 — Inspeção:** mesmo inspetor PDF da J02 (estrutura, ativo/JS/OpenAction, antimalware com base recente). Resultado grava `arquivo_inspecionado_em`; reprovado fica bloqueado e auditado.
- **A3 — Entrega autenticada:** download/prévia só para usuário autenticado e autorizado, somente de item `publicado`; bytes passam pela API, hash conferido, reautorização antes/depois do Storage, auditoria de acesso. Retirada revoga acessos futuros.
- **A4 — Importação em lote de arquivos antigos:** associar arquivos ao CSV de metadados já existente (por referência de origem), com relatório de itens sem arquivo, duplicados por hash e rejeitados; reversível por lote.
- **A5 — Tela:** botão de envio/estado da inspeção no catálogo da coordenação; prévia/baixar PDF no acervo para quem pode ver.

## 3. Decisões necessárias (suas)
1. **Quem pode ver o arquivo completo do acervo?** Qualquer usuário autenticado, ou apenas alunos/professores/coordenação? O texto anterior diz "acesso apenas autenticado" e que alunos dependem de liberação documentada.
2. **Download permitido ou só leitura na tela (prévia)?** Download facilita cópia; prévia não impede capturas, mas reduz.
3. **Trabalhos antigos em DOCX/Word ou digitalizados (imagem)?** O modelo atual aceita só PDF. Aceitamos só PDF no acervo (a coordenação converte antes) ou queremos passar DOCX pelo conversor da J02 (hoje desligado até a homologação)? Para PDF digitalizado, é preciso aceitar PDF sem texto.
4. **Tamanho máximo por arquivo no acervo** (hoje 15 MiB nas versões de projeto).
5. **Direitos de autoria/consentimento:** a publicação já exige fundamento registrado; é suficiente, ou precisa de termo de autorização anexado por item?
6. **Volume estimado** (quantos TCAs antigos, tamanho total) para dimensionar a importação em lote e o armazenamento.

## 3.1 Respostas do usuário (04/11/2026)
1. **Acesso:** qualquer pessoa registrada (autenticada) no sistema acessa o acervo publicado.
2. **Download:** alunos só veem a prévia; professores e coordenação podem baixar.
3. **Formato:** os trabalhos antigos recuperáveis estarão em PDF. DOCX não entra no acervo.
4. **Tamanho:** limite inicial de **15 MB por arquivo, configurável** (decidido em 04/11). Acima disso, recusa com orientação para comprimir; aumentar só após testar a inspeção com o novo tamanho.
5. **Autorização dos autores:** por ora, mantém-se o fundamento escrito obrigatório na publicação (já existente). Perguntas levadas à coordenação (arquivo `Perguntas_Coordenacao_SGTCA.docx`):
   - Os alunos assinam termo de autorização na entrega final? Desde quando?
   - O regulamento do curso/escola trata do acervo ou da divulgação dos TCAs?
   - Trabalhos antigos sem termo: publicar sem nome dos autores, pedir autorização ou não publicar?
   - Basta registrar onde está a autorização, ou é preciso anexar o termo digitalizado por item?
   - O nome do orientador pode aparecer? Precisa de autorização dele?
6. **Volume:** desconhecido; depende de conversa com a coordenação.

## 4. O que pode começar sem essas decisões
- A1 e A2 (envio privado e inspeção reaproveitando a J02), com tipo PDF e limite atual, porque independem de quem poderá ler.
- A3 depende das decisões 1 e 2. A4 depende de 3 e 6.

## 5. Evidência prevista
Harness SQL sintético próprio (como a 053), testes Node/UI, inspeção real só quando as imagens Docker oficiais estiverem homologadas (pendente do banco de assinaturas do ClamAV). Revisão independente apenas ao final da J04. Nenhuma aplicação fora de bancos sintéticos.

## Decisões 05/11/2026 (noite)
- **Autorização de publicação (TCA novos):** no primeiro envio de versão o aluno escolhe autorizar ou não a publicação no acervo; sem confirmação no final. No menu "Meu TCA" há um link "Revogar autorização de publicação no acervo". Registro por aluno e por versão do texto do termo.
- **Trabalhos antigos:** todos em PDF gerado por computador (não digitalizados); tamanhos desconhecidos; quantidade desconhecida. Metadados disponíveis: tema, ano, autores, orientador e área; sem resumo; palavras-chave podem ser geradas. O nome do orientador pode aparecer no acervo. Autorizações dos antigos: depois.
