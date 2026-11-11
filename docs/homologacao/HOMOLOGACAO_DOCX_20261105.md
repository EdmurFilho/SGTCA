# Homologação do caminho DOCX com imagens oficiais — 05/11/2026

**Resultado: verde (0 falhas em 17 passos).** Execução `windows-20261105-0701` no Windows 11 do usuário (Docker Desktop, PostgreSQL 17.11, Node 24.19). Relatório para o script de ativação: `docs/homologacao/HOMOLOGACAO_DOCX_20261105.json` (validado por `validateReport`).

| Item | Valor |
|---|---|
| Imagem do conversor | `sha256:1681903c06a5671bc7454e882dc83e776beef0605774438aef20cfae7b7fff95` |
| Imagem do inspetor | `sha256:8f179c85fb270281656ab0f6d4014e0e3e29f3c3b4ac9e11b5d3fec9e00f5b51` |
| Base ClamAV | daily 28174, publicada 2026-11-05 06:26 UTC (regra de 24 h respeitada; não foi afrouxada) |
| Versões | LibreOffice 25.2.3.2, qpdf 12.2.0, ClamAV 1.4.6 |

Passos verdes: build das duas imagens, testes Node, conversor Python, SQL 045–052 (incluindo 049/050 no PG17), HTTP DOCX, worker DOCX com Docker real (14 verificações), suíte SQL completa (run-local), 13 documentos DOCX realistas sintéticos (6 aceitos limpos, 7 recusados como esperado) mais os casos sintéticos (macro, relação externa, campo, entidade XML, não-ZIP, tempo limite, hash divergente), scanner PDF real e recuperação do scanner (EICAR, sleep/OOM).

## Correções feitas durante o reteste (sem mudar regra de segurança)
- `scripts/verificar-windows.ps1`: o PostgreSQL herdava os canais quando o script rodava em segundo plano e a partida travava; agora inicia em processo separado com espera limitada.
- `scripts/test-document-scanner-recovery-local.cjs`: tinha o hash de uma imagem antiga fixo; agora recebe o hash da imagem recém-construída (`SGTCA_EXPECTED_INSPECTOR_IMAGE`).
- Cinco arquivos do trabalho de documentos realistas (conversor Python, teste do conversor, inspeção DOCX em Node e testes) estavam só na cópia de trabalho e foram sincronizados antes do build; a comparação por hash de todos os arquivos não mostrou outras diferenças.
- `tests/document-conversion-container.test.js`: teste instável corrigido (usava dois relógios diferentes para o mesmo carimbo de tempo).

## Estado
- **DOCX continua desligado.** Ligar exige pedido explícito: `node scripts/set-docx-enabled.cjs --ligar --relatorio docs/homologacao/HOMOLOGACAO_DOCX_20261105.json --env-file <env da API> --aplicar`.
- A imagem vale enquanto a base de assinaturas tiver menos de 24 h; em produção o worker recusa base vencida (fecha o caminho DOCX até rebuild).
