# Inspeção isolada de PDF — execução manual

Implementação local dentro de P3/P6. **Ensaios locais sintéticos com Docker, ClamAV, qpdf, PostgreSQL e integração do runtime executados; Auth/Storage reais, detecção antimalware e liberação operacional continuam pendentes.** Em 28/10/2026, após autorização específica do usuário, foram instalados WSL 3.0.3 e Docker Desktop 4.97.0 no PC de desenvolvimento. Após reinício e falha inicial do lançador por ausência de chave de registro, a reinstalação por usuário autorizada em 28/10/2026 terminou com código 0 e a abertura subsequente funcionou. Consulta ao endpoint local confirmou o engine 29.9.2, linux/amd64, API 1.56. Nenhum aceite automático de licença foi usado. Não se afirma estabilidade entre reinícios nem correção da causa raiz; a imagem corrigida e os scanners passaram os ensaios sintéticos descritos abaixo.

O coordenador Node acessa fila e armazenamento com identidades exclusivas. Somente o PDF temporário é montado, somente leitura, no contêiner. O scanner não recebe credenciais. A execução usa imagem por ID, daemon local, rede desabilitada, usuário 65532, filesystem somente leitura, capacidades removidas, limites de recursos e limpeza explícita. Nenhuma falha operacional aprova arquivo.

Consulte o [estado atual e handoff](../../docs/ESTADO_ATUAL_SGTCA.md). Em 02/11/2026, todas as bases das imagens registradas em 29–30/10 estão vencidas pelo TTL. Não reutilizar aceite histórico como autorização atual de processamento. Esta revisão não iniciou Docker, não reconstruiu imagens nem executou ensaios.

## Preparação e imagem

1. Em ambiente de homologação autorizado, preparar Docker com contêineres Linux. A instalação pode exigir administrador, virtualização e reinício. No Windows, validar as ACLs do diretório temporário; no Linux, usar dono exclusivo e modo 0700. Não considerar testes simulados prova de isolamento.

Neste PC, a instalação é por usuário: `%LOCALAPPDATA%\Programs\DockerDesktop`; o cliente fica em `resources\bin\docker.exe`. Depois de reiniciar e concluir a primeira abertura, confirmar `docker version` (cliente **e servidor**) antes de construir a imagem. Um `docker --version` bem-sucedido não prova que o engine está ativo. Não reiniciar o PC nem aceitar contratos automaticamente.
2. Obter a imagem oficial `clamav/clamav:1.4.6-debian13-slim` e revisar sua procedência e digest. A versão 1.4.6 corrige a falha no parser PDF CVE-2026-20346, conforme o [aviso oficial do ClamAV](https://blog.clamav.net/2026/08/clamav-154-and-146-security-patch.html). A base Debian anterior instalava ClamAV 1.4.3; não reinstalar `clamav` ou `clamav-freshclam` pelo apt, pois isso substituiria o scanner corrigido do fornecedor. O apt acrescenta somente qpdf, Python mínimo e certificados. Não há digest fictício ou tag padrão no Dockerfile; ele aceita somente essa versão do fornecedor com digest completo de 64 caracteres hexadecimais minúsculos.

```powershell
docker pull clamav/clamav:1.4.6-debian13-slim
docker image inspect clamav/clamav:1.4.6-debian13-slim --format '{{range .RepoDigests}}{{println .}}{{end}}'
```

Copiar o SHA-256 retornado para a referência versionada abaixo e registrar o digest revisado junto ao manifesto. A tag pode mudar; o build usa a referência imutável, não somente a tag.
3. Construir usando **somente esta pasta como contexto**, nunca a raiz do repositório:

```text
docker build --no-cache --build-arg BASE_IMAGE=clamav/clamav:1.4.6-debian13-slim@sha256:DIGEST_VERIFICADO --tag sgtca-inspector:local infrastructure/document-inspection
docker image inspect sgtca-inspector:local --format '{{.Id}}'
```

Esses comandos são modelos: substituir o digest e revisar antes de executar. O build verifica ClamAV 1.4.6, baixa pacotes e assinaturas, mas não recebe documentos nem segredos. Falha no FreshClam impede concluir a imagem. A base de assinaturas recebe leitura para o usuário final 65532; o healthcheck herdado do daemon é desabilitado, e o entrypoint é o utilitário de metadados existente. Não publicar portas. O manifesto registra versões efetivas e a data da base informada por `clamscan --version`, não o horário da construção. Os pacotes do build devem ser revisados no ambiente real; a imagem final é fixada por seu ID. Construção e ensaios sintéticos locais executados em 28/10/2026; isso não equivale a aceite operacional completo.

Use `--no-cache` ao renovar assinaturas: reutilizar a camada de build anterior também reutilizaria a base antiga do FreshClam. O preflight recusa base vencida mesmo que a construção reutilizada termine com sucesso. A base é imutável durante a análise. Reconstruir para atualizar assinaturas, testar a nova imagem e trocar o ID configurado. A validade padrão é **24 horas**, configurável de 1 a 48 horas; esse é um limite técnico interno, não uma exigência legal. Base ausente, futura, vencida ou em formato desconhecido bloqueia o processamento. Não há download durante inspeção. A versão gravada no banco identifica a imagem completa; guardar o manifesto junto ao registro operacional do build.

## Configuração e chamada

Use o [modelo de ambiente](../../docs/document-worker.env.example), com um login PostgreSQL exclusivo membro somente de `sgtca_document_worker`, sem superusuário/BYPASSRLS/DDL nem associação a API/owner/service_role. A conexão de banco aceita apenas loopback canônico (`localhost`, `127.x` ou `::1`); banco remoto fica fora desta implementação e exige projeto de TLS com validação de certificado. O adaptador verifica privilégios antes da aquisição. O acesso ao Storage fica no coordenador; sua credencial não é uma identidade de aluno e não deve entrar no frontend, Git ou logs. Provisionamento efetivo e privilégio mínimo do Storage continuam sujeitos a homologação.

Não usar `.env` da API. O programa não carrega dotenv nem a configuração HTTP. O operador pode fornecer `.env.worker` explicitamente pelo Node:

```text
node --env-file=.env.worker scripts/process-document.cjs
```

Uma chamada trata no máximo uma tarefa. O preflight é anterior à criação de Pool/Storage e à aquisição. Saída JSON contém apenas estado operacional; mensagens brutas das dependências não são impressas. O lock exclusivo `.sgtca-document-worker.lock` exige que as chamadas usem o mesmo diretório temporário. Não oferece exclusão global entre hosts/diretórios diferentes. Após encerramento abrupto, não remover o lock automaticamente: verificar processos e contêineres ativos antes da recuperação manual.

O download pelo SDK de Storage tem timeout padrão de 15 segundos com `AbortSignal` propagado à chamada real; o cancelamento antecipado interrompe o download/stream e erros são sanitizados. O wrapper de transporte, aplicado também à fábrica do worker, limita os originais privados exatos a 15 MiB por contagem de chunks antes de materializar o Blob. O SDK ainda pode manter um Blob desse tamanho e cópias; não há garantia de memória total constante. Cada chamada de scanner tem prazo de 30 segundos, seguido de até 5 segundos para remoção e 5 segundos para confirmar ausência; os dois scanners somam até 80 segundos. O lease PDF é de 120 segundos, mas ainda falta orçamento monotônico único incluindo rede, banco, filesystem e limpeza: não configurar loops/agendamento como se houvesse essa garantia. Timeout, morte por sinal/OOM e falha de limpeza mantêm o documento bloqueado. Após encerramento abrupto, a recuperação do lock continua manual. O modo DOCX permanece no preflight conservador e não realiza conversão nem aprovação.

No Windows, o runtime valida a ACL do diretório temporário antes de qualquer claim: proprietário atual, DACL canônica e concessões restritas ao proprietário, SYSTEM e Administradores; permissões amplas e herança de controle total são recusadas. A validação foi exercitada com diretório privado e ACL alargada. Isso não comprova segurança de diretórios ou instalações fora do ensaio local.

## Verificações necessárias

- Construir imagem e validar versões, assinaturas, validade e permissões com ferramentas reais.
- Verificar ausência de rede, limites, ambiente sem segredos, montagem exclusiva do arquivo e remoção após timeout/interrupção.
- PDF sintético válido, PDF estruturalmente inválido/ativo, hash divergente e arquivo de teste oficial do antivírus em ambiente isolado.
- Login real do worker com permissões efetivas, fila/Storage privados, recuperação de posse e falhas parciais.
- Linux e Docker Desktop/ACLs separadamente; o teste Linux não executado no Windows permanece pendente.

Referências primárias: [limites e opções de execução Docker](https://docs.docker.com/reference/cli/docker/container/run) e [opções oficiais do ClamAV](https://github.com/Cisco-Talos/clamav/blob/main/docs/man/clamscan.1.in). Flags solicitadas não comprovam que o isolamento foi efetivado pelo host; a homologação deve produzir essa evidência.

## Evidência local de 28/10/2026

Base oficial `clamav/clamav:1.4.6-debian13-slim@sha256:03a2f641117f0a8c908bac65a63c5e1e4695badc52a340c9d30397d7cebb9154`; imagem construída `sha256:72fc3da7cfa2dde929ccfde6c38b839c1bbe902e0d471038a3ccbb87cb76a15f`. Metadados efetivos: ClamAV 1.4.6, qpdf 12.2.0, assinaturas 28167 de `2026-10-28T06:24:17Z`. Assinaturas vencem segundo o TTL; reconstruir antes de reutilizar a imagem após vencimento. O digest da base não fixa o resultado das atualizações de pacotes e assinaturas; registrar sempre o ID final e metadados.

Executar `node scripts/test-document-container-local.cjs` neste Windows para repetir o teste manual: diretório sintético com ACL privada conferida, PDF válido limpo, PDF malformado recusado, ação automática inerte recusada e hash divergente recusado antes dos scanners. Remove arquivos e confere ausência de novos contêineres. O script usa o caminho local explícito do Docker e não lê configuração da API. Evidência em `.local-test-output/j02-scanner-real.json`.

Sonda separada da mesma imagem/limites confirmou UID 65532, capacidades efetivas zero, `NoNewPrivs=1`, tabela de rotas vazia, escrita recusada na raiz e permitida em `/tmp`. A configuração efetiva registra rede `none`, raiz somente leitura, sem portas publicadas/volumes automáticos, limite de 1536 MiB sem swap adicional, 1 CPU e 64 processos. Isso não comprova ausência de escape do contêiner nem recuperação de interrupções/OOM. Não houve ensaio com assinatura de detecção antimalware, integração real de fila/Storage ou dados de alunos.

O preflight exige branches estáveis revisados 1.4.x a partir de 1.4.6 ou 1.5.x a partir de 1.5.4; rejeita versões anteriores, prévias e branches desconhecidos. É um piso técnico revisado, não garantia de versão mais recente ou ausência de vulnerabilidades futuras. Mudanças de versão/base exigem nova revisão e ensaio.

## Evidência adicional de 29/10/2026

Imagem renovada sem cache: `sha256:456930f2d6486c594af04398e98af90c8bbc8ecff86c8e1b1856326fd844ed19`; ClamAV 1.4.6/qpdf 12.2.0, base 28168 de `2026-10-29T06:24:16Z`. Com TTL de 24h, essa base vence em `2026-10-30T06:24:16Z` (03:24:16 em Brasília). Não reutilizar o aceite após expiração; reconstruir e testar. Os PDFs sintéticos e o hash divergente foram novamente conferidos em `.local-test-output/j02-scanner-real-20261029.json`.

`node scripts/test-document-scanner-recovery-local.cjs` confirmou detecção do [padrão oficial EICAR](https://www.eicar.org/download-anti-malware-testfile/) gerado exclusivamente em tmpfs, sem gravar a amostra no Windows. É teste do scanner isolado, não detecção dentro do pipeline PDF. Também foram induzidos timeout real e OOM real com os limites atuais: no primeiro caso o contêiner continuava ativo após abortar a CLI e foi removido pelo adaptador; no segundo, Docker registrou `OOMKilled=true`/137 e o adaptador tratou como falha operacional. Inspeções benignas posteriores retornaram zero, e a ausência dos contêineres desta execução foi confirmada.

Evidência em `.local-document-worker/scanner-recovery/last-run.json`. Revisão normal independente conferiu código e registro, sem repetir OOM. A injeção usa um executor de teste na fronteira do adaptador: não comprova o prazo do subprocesso produtivo, reinício/recuperação de lease, inventário global de contêineres nem resistência a escapes. Nenhuma proteção do host foi desabilitada.

A integração HTTP/gateway PostgreSQL/login dedicado/worker v2/scanner real passou cinco grupos em `.local-test-output/document-preparation-http-runtime.json`, banco sintético `sgtca_test_e600e444b33e66af`: recebimento fica em quarentena, inspeção habilita só prévia, bytes conferem e confirmação/replay criam uma versão e uma tarefa. Auth e Storage nessa integração são adaptadores sintéticos locais; não representa homologação de serviços reais.

## Registro mais recente — 30/10/2026

O relatório .local-test-output/j02-scanner-real-20261030.json registra passed:true para imagem sha256:c2fe72e4a053ac096b77d12c5827cdfefc2ec96e76f78d09c9df0451197e0af7, ClamAV 1.4.6/qpdf 12.2.0, base 28169 de 2026-10-30T06:26:48Z. PDF válido, inválido, ativo, hash divergente e limpeza foram conferidos. A base já venceu, inclusive no teto configurável de 48h, em 02/11. O resultado é histórico, sintético e não homologa Auth/Storage reais. Preparação tem 18 grupos SQL e cinco HTTP locais com adaptadores Auth/Storage falsos.
