# J04 A1+A2+A3 — envio, inspeção e leitura dos arquivos do acervo (04/11/2026)

Autorizado pelo usuário em 04/11 ("siga desenvolvendo o que não depende dessas decisões"). **Somente ambiente sintético.** Nada aplicado fora de bancos locais; nenhum bucket criado.

## Decisões aplicadas
- Acesso de leitura (A3, ainda não implementado): qualquer usuário registrado; alunos só prévia, professores e coordenação baixam.
- Somente PDF no acervo.
- Limite inicial de **15 MB por arquivo, configurável** (`scripts/set-archive-file-limit.cjs`, simulação por padrão, auditado). Acima de 15 MB o script recusa (`LIMITE_ACIMA_DO_INSPETOR`) porque a API e o inspetor leem no máximo 15 MiB hoje.

## O que existe
- Migração `202611040054_archive_file_intake.sql` (aditiva; não altera a fila de projetos):
  - `configuracao_arquivo_acervo` (limite), `arquivos_acervo` (cada envio, com hash, estado e evidência), `tarefas_inspecao_acervo` (fila própria).
  - RPCs da catalogação (`repositorio.catalogo.gerenciar`): `reservar_arquivo_acervo`, `concluir_recebimento_arquivo_acervo`, `descartar_arquivo_acervo` (com motivo), `listar_arquivos_acervo` (sem chave do objeto).
  - RPCs do worker (`sgtca_document_worker`): `reivindicar_inspecao_acervo` (mesmo formato da fila de projetos), `concluir_inspecao_acervo`.
  - Só item em **rascunho** recebe arquivo. Aprovado vira o arquivo do item (`chave_arquivo_privado`, `sha256_arquivo`, `tipo_arquivo`, `arquivo_inspecionado_em`); um novo aprovado substitui o anterior; reprovado não altera o item. Gatilho impede mudar esses campos por fora da inspeção.
  - Reserva expira em 1 h; 3 falhas transitórias viram `falhou`; posse vencida é recuperada; nada é apagado.
- API: `GET/POST /api/archive/administration/:id/files`, `POST .../files/:fileId/discard`. Bucket privado separado (`ARCHIVE_BUCKET`, padrão `acervo-tca`), somente download/upload sem sobrescrever.
- Worker: depois da fila de projetos vazia, processa uma tarefa do acervo com o mesmo inspetor PDF e o bucket `DOCUMENT_WORKER_ARCHIVE_BUCKET` (padrão `acervo-tca`, nunca o dos projetos).
- Tela: botão "Arquivo PDF" em cada rascunho do catálogo (envio, estado da inspeção, motivo de reprovação, descarte com motivo).

## A3 — leitura (autorizada pelo usuário em 04/11, 22h03)
- Migração `202611040055_archive_file_delivery.sql`: permissão nova `repositorio.arquivo.baixar` para `professor_orientador`, `avaliador` e `coordenacao` (aluno e secretaria só veem). RPCs `consultar_acesso_arquivo_acervo`, `autorizar_arquivo_acervo` (auditada: `acervo.arquivo_acessado` com o uso) e `reconfirmar_arquivo_acervo` (sem auditoria).
- Só item **publicado** cujo arquivo foi aprovado pela fila da 054 é entregue; item retirado deixa de ser entregue na hora. Itens publicados antes da 054 sem arquivo inspecionado nesta fila ficam "sem arquivo disponível".
- API: `GET /api/archive/:id/file-access` e `GET /api/archive/:id/file?uso=previa|download` (30/min). A API autoriza, lê do bucket privado, confere tamanho, assinatura e hash, reconfirma e só então envia (`no-store`, `nosniff`; prévia `inline`, download `attachment`).
- Tela do acervo: "Ver trabalho" desenha o PDF em canvas (pdf.js, sem link direto); "Baixar PDF" só aparece para quem pode baixar. Sair da conta limpa a tela.
- Limite conhecido: a prévia não impede captura de tela nem cópia por quem souber usar as ferramentas do navegador; ela só dificulta.
- Avaliador recebeu o download por ser professor de banca; se a escola preferir excluir avaliadores externos, basta remover a permissão dessa função.

## Evidências (nuvem, sintético)
- `database/tests/archive-files-local.cjs`: 11 verificações verdes (9 de A1/A2 e 2 de A3).
- Navegador (Playwright, API simulada, pdf.js real): aluno vê a página 1 sem botão de download; professor baixa `Trabalho (2015).pdf`.
- `npm test`: 781 aprovados, 3 ignorados, 0 falhas (inclui `tests/archive-files.test.js`, `tests/set-archive-file-limit.test.js` e o bucket na configuração do worker). Um teste de temporização do conversor DOCX (309) falhou uma vez com a máquina sob carga e passou isolado e na rodada seguinte.
- Navegador (Playwright, API simulada): abrir o painel, enviar PDF com cabeçalhos corretos, ver "Em inspeção".

## Pendente
- A4 (lote de arquivos antigos) e publicação com arquivo pela tela (hoje não existe RPC de publicação).
- Criar o bucket privado `acervo-tca` no Supabase de homologação/produção (só com aprovação).
- Limpeza dos objetos de envios descartados, expirados, reprovados ou substituídos.
- Inspeção real com as imagens Docker oficiais (aguarda a base do ClamAV) e execução no PostgreSQL 17 do Windows.
- Respostas da coordenação sobre autorização de publicação e volume.
