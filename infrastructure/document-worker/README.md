# Worker de documentos em contêiner (opção B)

Imagem única para a implantação de teste: Node 24 + ClamAV 1.4.6 + qpdf, executando
`scripts/document-worker-loop.cjs` com `DOCUMENT_WORKER_MODE=container`.

- Sem socket do Docker. As ferramentas rodam como subprocessos via `prlimit` (CPU 60 s, 64 processos, sem core).
- Assinaturas: volume `sgtca-clamav-db`, mantido pelo contêiner `sgtca-freshclam` (imagem oficial, só freshclam)
  e montado **somente leitura** em `/var/lib/clamav`. Com assinaturas de mais de 24 h o worker recusa a varredura.
- Rootfs somente leitura, `cap_drop: ALL`, `no-new-privileges`, usuário 65532, `/work` em tmpfs (modo 0700).
- DOCX permanece desligado (sem conversor neste modo).
- `DOCUMENT_WORKER_IMAGE_ID` é o id (`sha256:…`) da imagem construída, gravado pelo wrapper de construção.

Construção (somente via wrapper, contexto = raiz da release):

```bash
sudo /usr/local/sbin/sgtca-build-worker <sha-da-release>
```
