# Worker de documentos em contêiner (opção B)

Imagem única para a implantação de teste: Node 24 + ClamAV 1.4.6 + qpdf, executando
`scripts/document-worker-loop.cjs` com `DOCUMENT_WORKER_MODE=container`.

- Sem socket do Docker. As ferramentas rodam como subprocessos via `prlimit` (CPU 60 s, 64 processos, sem core).
- Assinaturas: volume `sgtca-clamav-db`, mantido pelo contêiner `sgtca-freshclam` (imagem oficial, só freshclam)
  e montado **somente leitura** em `/var/lib/clamav`. Com assinaturas de mais de 24 h o worker recusa a varredura.
- Rootfs somente leitura, `cap_drop: ALL`, `no-new-privileges`, usuário 65532, `/work` em tmpfs (modo 0700).
- DOCX permanece desligado (sem conversor neste modo).
- Texto das versões (F4-B, migração 102): com `DOCUMENT_WORKER_VERSION_TEXT=1`, depois de todas as filas de inspeção
  vazias, o worker extrai o texto de UMA versão PDF já aprovada pela quarentena, conferindo antes o sha256 dos bytes.
  Extrator: `scripts/extract-pdf-text.mjs` (pdfjs-dist, já presente em `node_modules`) em subprocesso com `prlimit`
  (CPU, processos, sem core dump), sem geração de código e sem addons. Limites: `DOCUMENT_WORKER_TEXT_MAX_CHARS`
  (300000; 10000–400000), `DOCUMENT_WORKER_TEXT_MAX_PAGES` (500; 1–5000), `DOCUMENT_WORKER_TEXT_TIMEOUT_SECONDS`
  (45; 5–120) e `DOCUMENT_WORKER_TEXT_MEMORY_MB` (768; 256–1536). Ligue só depois de aplicar a 102.
- Memória do extrator (F4-R2): `DOCUMENT_WORKER_TEXT_MEMORY_MB` é o teto da memória **total** do subprocesso
  (RSS + swap, com os descendentes), não só do heap. O `--max-old-space-size` do Node limita apenas o heap do V8, e o
  pdf.js descomprime cada fluxo fora dele: sem vigia, um PDF de 1,4 MB (bomba de descompressão que passa pelo qpdf)
  chegava a 3,2 GB. O worker lê `/proc/<pid>/status` do subprocesso a cada 20 ms e o mata com SIGKILL ao chegar a 80%
  do teto (a folga cobre o que cresce entre duas leituras); o heap do V8 fica em 50% do teto. O corte, e também a
  falta de heap do próprio V8, viram `grande_demais`, resultado definitivo que não volta à fila. Medido com o padrão
  (768): as bombas de 600 MB e 1,4 GB terminam em cerca de 2 s com pico de ~615 MB. O padrão cabe com folga no
  `mem_limit: 2g` do contêiner (o worker usa ~100 MB e a fila de texto nunca roda junto com o ClamAV). Sem `/proc`, o
  extrator não roda.
- Ritmo da fila de texto (F4-R2): depois de cada extração o laço espera `DOCUMENT_WORKER_TEXT_PAUSE_SECONDS`
  (padrão 10; 1–3600) antes do próximo ciclo. Ao ligar a fila, as versões antigas são extraídas nesse ritmo, da mais
  recente para a mais antiga, sem ocupar a CPU do contêiner sem parar. Cada ciclo começa pelas filas de inspeção, que
  continuam na frente. A busca de versões ainda sem texto usa um índice parcial e só percorre o acervo inteiro de hora
  em hora depois que a fila esvazia (migração 109).
- `DOCUMENT_WORKER_IMAGE_ID` é o id (`sha256:…`) da imagem construída, gravado pelo wrapper de construção.

Construção (somente via wrapper, contexto = raiz da release):

```bash
sudo /usr/local/sbin/sgtca-build-worker <sha-da-release>
```
