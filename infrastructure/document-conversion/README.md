# Conversor DOCX isolado — ensaio local J02/P3

Esta imagem é independente do scanner PDF. Não ativa DOCX na API, fila, banco ou interface. Não publica documentos nem homologa serviços reais. O contrato é [CONTRATO_CONVERSAO_DOCX.md](../../docs/CONTRATO_CONVERSAO_DOCX.md); a integração completa permanece pendente.

Consulte o [estado atual e handoff](../../docs/ESTADO_ATUAL_SGTCA.md). Esta revisão não reconstruiu imagens nem repetiu ensaios. As bases de 29–30/10 estão vencidas em 02/11/2026.

## Dependências e origem

Base oficial revisada: `clamav/clamav:1.4.6-debian13-slim@sha256:03a2f641117f0a8c908bac65a63c5e1e4695badc52a340c9d30397d7cebb9154`, a mesma origem documentada no scanner PDF, sem alterar sua imagem. Debian trixie; Writer sem GUI fixado em `4:25.2.3-2+deb13u8`, vindo de `trixie-security`, e `python3-defusedxml=0.7.1-3`, de `trixie/main`. A consulta e simulação locais de 30/10/2026 verificaram os índices InRelease pelo APT, sem desativar autenticação: 131 pacotes novos, zero atualizações/remoções e um pacote mantido. Evidência detalhada em `.local-test-output/docx-apt-policy-simulation.log`.

A revisão aceitou os importadores transitivos do Writer somente dentro desta fronteira: entrada OOXML previamente validada, filtro explícito `Office Open XML Text`, rede desligada e recursos limitados. A imagem inclui bibliotecas de importação, XML/XSLT, CMIS/curl, UNO, GnuPG, fontes DejaVu/Liberation e bibliotecas X11 transitivas; isso aumenta a superfície em relação ao scanner PDF. Nenhuma alegação de ausência de CVEs decorre desta revisão. Dependências transitivas e assinaturas são resolvidas no build; o digest da base não fixa o ID final. `/usr/local/share/sgtca/packages.tsv` registra pacote/versão/arquitetura, `programs.sha256` os programas e `converter-build.json` as ferramentas/base efetivas. Reconstruir e testar quando a base antimalware ultrapassar 24 horas.

## Build e contrato operacional

Executar somente com o daemon local autorizado, no contexto dedicado (a `.dockerignore` exclui o restante):

```powershell
$docker = 'C:/Users/marci/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe'
& $docker --host npipe:////./pipe/docker_engine build --no-cache --build-arg BASE_IMAGE=clamav/clamav:1.4.6-debian13-slim@sha256:03a2f641117f0a8c908bac65a63c5e1e4695badc52a340c9d30397d7cebb9154 --tag sgtca-converter:local infrastructure/document-conversion
& $docker --host npipe:////./pipe/docker_engine image inspect sgtca-converter:local --format '{{.Id}}'
```

O chamador deve fixar o **ID final** no manifesto e aplicar em cada execução: `--network none --read-only --user 65532:65532 --cap-drop ALL --security-opt no-new-privileges --cpus 1 --memory 1536m --memory-swap 1536m --pids-limit 64`, tmpfs `/work` de 256 MiB/0700 com uid/gid65532, entrada exata `/input/document.docx` montada somente leitura, sem credenciais/socket Docker/diretórios da aplicação. Concorrência um. Usar tmpfs `rw,noexec,nosuid,nodev,size=268435456,uid=65532,gid=65532,mode=0700`. O entrypoint deve ser PID1 do namespace dedicado, sem `--init` ou compartilhamento de PID namespace; isso é conferido antes de exportar. `/tmp` da imagem é um symlink para `/work`: o build exige que esteja vazio (`rmdir`, sem remoção recursiva), mantendo uma quota única. Isso permite os pipes locais do LibreOffice sem tornar a raiz gravável. O entrypoint não substitui a verificação dessas opções no host.

`/usr/local/bin/sgtca-document-convert <sha256-original>` aceita somente um hash canônico. `/usr/local/bin/sgtca-converter-info` retorna JSON flat com `schemaVersion:1`, versões de LibreOffice/qpdf/ClamAV e versão/timestamp UTC da base, obtidos das ferramentas; nenhum timestamp é fabricado com o horário atual. O relógio atual serve apenas para verificar frescor. Branches ClamAV reconhecidos: 1.4 patch>=6 ou 1.5 patch>=4; outros branches/pré-releases falham fechados. Esses pisos são critérios locais revisados, não promessa de segurança futura.

Saída binária exclusiva: `SGTCADOCX1\n`, comprimento JSON uint32 big-endian (máximo4096), JSON estrito e, somente em sucesso, bytes PDF declarados até EOF. O header clean tem exatamente `schema,outcome,inputSha256,outputSha256,outputSize,pages,libreOfficeVersion,qpdfVersion,clamavVersion,databaseVersion,databaseTimestamp`; não contém `imageVersion`. Falha contém somente `schema,outcome,reason`, sem bytes PDF. Erros documentais usam `rejected`; infraestrutura/timeout usa `transient`. O host precisa validar framing/hash/tamanho/EOF/exit0 e confirmar remoção do contêiner antes de aceitar qualquer resultado. Mensagens das ferramentas nunca herdam stdout do protocolo.

## Controles do entrypoint e limites

ZIP limitado a 1000 entradas, expansão total60MiB, entrada15MiB, razão100, CRC verificado, sem nomes duplicados/traversal, criptografia, symlink, macro, OLE ou relacionamento externo. XML usa defusedxml com DTD, entidades e resolução externa proibidos, namespaces permitidos, limite de profundidade128/100000 elementos e validação de Content Types/relacionamentos. A lista é conservadora: namespaces de extensões Word desconhecidos (mesmo declarados sem uso), campos calculados, modelos externos, objetos incorporados e estruturas não suportadas são recusados. Os testes cobrem texto português, tabelas, partes styles/settings/header e referência interna de imagem; isso **não** comprova compatibilidade geral com documentos do Microsoft Word nem equivalência visual de conversão.

Fluxo: hash/estrutura → ClamAV original → LibreOffice headless, perfil privado novo, macros no nível3 e atualização de vínculos desativada → qpdf check/JSON/contagem1–300 → recusa ações/conteúdo ativo → ClamAV PDF → revalidação do original e derivado. Saída limitada15MiB. O arquivo exportado deve ser o único `document.pdf` esperado. Abre-se com `O_NOFOLLOW`, exige arquivo regular e nlink1; o descritor permanece aberto para hash e emissão, verificando identidade/tamanho/tempos e caminho após uso. Troca de arquivo falha fechada.

Um orçamento monotônico240s cobre parsing/ferramentas/emissão; cada ferramenta recebe só o restante, reservando dois segundos de limpeza. stdout/stderr são drenados simultaneamente e limitados. Cada ferramenta inicia grupo de processos próprio; o entrypoint Linux assume subreaper, mata o grupo e colhe descendentes inclusive quando o pai já encerrou. Antes de converter, abrir o PDF e emitir o resultado, enumera `/proc` no namespace dedicado, recusa outros UIDs e mata/colhe processos65532 remanescentes mesmo se escaparam com `setsid`; se não comprovar ausência, falha fechado. Há teste real específico desse escape de sessão. Isso não é prova contra exploração do kernel/conversor. O host ainda deve encerrar/remover o contêiner em timeout/OOM/pipe bloqueado e impedir nova execução se não confirmar ausência. A inspeção PDF independente no host continua obrigatória antes de qualquer upload; a imagem não comprova todo o orçamento download/conversão/segunda inspeção/upload.

## Testes

`test_converter.py` usa somente documentos sintéticos. Executar no Linux da imagem, montando exclusivamente esta pasta de testes como leitura e substituindo o entrypoint por `/usr/bin/python3`, mantendo os mesmos limites e tmpfs; comando `/tests/test_converter.py`. Testa XML/ZIP negativos, campos ativos, namespace desconhecido, CRC, duplicatas/expansão, descriptor/link/troca de arquivo, framing e descendentes. O arquivo `test_converter.py` não é copiado para a imagem de produção.

Há 15 testes de componentes registrados, incluindo gerenciamento de descendentes; isso não comprova conversão ponta a ponta. O ensaio .local-test-output/docx-converter-real.json da imagem sha256:500150f17804664543927b9b1cda380f0866d4c323e813ca5d114587f51707a2 retornou somente transient/conversor_indisponivel no caso portuguese, com pdfBytes:0. Sua base 28169 é de 30/10/2026 06:26:48 UTC e já venceu. Um build posterior gerou outra imagem, mas não há aceite de conversão real posterior: build concluído não demonstra que a falha foi corrigida. A integração produtiva DOCX e homologação real continuam pendentes.
