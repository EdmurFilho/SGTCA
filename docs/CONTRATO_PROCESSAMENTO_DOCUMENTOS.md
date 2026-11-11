# Contrato de implementação — documentos privados (P3)

Iniciado em 15/09/2026; consolidado em **02/11/2026**. P3/P6 permanecem aprovados para desenvolvimento/homologação locais. O fluxo atual de PDF é tentativa privada045/046 → inspeção → prévia → confirmação explícita ou descarte, conforme [contrato de preparação](./CONTRATO_PREPARACAO_DOCUMENTO.md). Entrega oficial v2 pela047 está implementada, com homologação incompleta; DOCX tem componentes isolados, mas o último ensaio real falhou e a entrada permanece desabilitada. O [estado consolidado](./ESTADO_ATUAL_SGTCA.md) separa fonte, evidência e pendência. A03 continua aberto para liberação com dados reais; atualização documental não é homologação.

## Identidade e limites de confiança

Configuração exclusiva do worker, execução manual de uma tarefa, preflight de imagem/base e Docker isolado estão implementados. Docker/WSL foram instalados e houve ensaios reais locais com PDFs sintéticos em 29/30 de outubro, além de login PostgreSQL dedicado; isso não homologa Auth/Storage reais ou operação institucional. O preflight antecede Pool/Storage/claim; ausência de infraestrutura impede aprovação. Banco do worker é limitado a loopback, e o contêiner usa ID imutável, daemon local e nenhum segredo do coordenador. Bases registradas estão vencidas em02/11: reconstruir e verificar antes de novo ensaio. Ver [operação e limites](../infrastructure/document-inspection/README.md).

A API autentica a conta e usa a transação de F02. Operações de documento derivam aluno, orientador, projeto e estado no banco. O worker utiliza login próprio, sem associação a `sgtca_api` ou ao dono, e apenas funções de fila. A credencial de Storage fica no adaptador de armazenamento; o subprocesso de análise/conversão não recebe essa credencial nem credenciais de banco. Não acrescentar serviços externos.

O banco mantém chave interna, tamanho, tipo declarado, hash e resultado de cada inspeção. O navegador recebe identificador, nome apresentado e estado, nunca caminho interno ou credencial de armazenamento. O tipo declarado e a assinatura inicial servem para recusa antecipada, não para aprovar o arquivo.

Os adaptadores verificam o login exclusivo do worker antes de `SET LOCAL ROLE`, usam RPCs de fila versionadas e recusam privilégios amplos. O wrapper do SDK limita originais privados a15MiB por chunks antes do Blob, com prazo/cancelamento efetivos. O worker v2 distingue tentativa de versão legada; XOR de alvos e chave exata são validados. Há ensaio PostgreSQL/Docker real sintético; Auth/Storage desse pipeline continuam simulados. Blob de até15MiB, cópias e concorrência ainda exigem medição de memória agregada.

## Recepção e confirmação

1. Reservar um envio com chave idempotente, dentro do lock do projeto. Validar vínculo, estado e limite, incluindo reservas em andamento. Gerar identificadores internos; não usar o nome enviado em caminhos ou comandos.
2. Gravar o objeto privado sem sobrescrita, com limite de 15 MiB. A reserva ainda não permite leitura. Registrar somente a chave produzida pelo servidor para aquela reserva.
3. Confirmar tecnicamente o recebimento da tentativa e criar sua tarefa, revalidando projeto/vínculo sob lock. **Não criar versão oficial nessa etapa.** Inspeção limpa habilita somente a prévia privada; confirmação pedagógica explícita promove a versão em transação e preserva a evidência/proveniência. Esse fluxo compartilha as proteções de concorrência do projeto.
4. Em falha de comunicação depois da confirmação, consultar a operação idempotente. Não apagar o objeto com base em erro de rede: a transação pode ter confirmado. O reconciliador só remove objetos de reservas expiradas comprovadamente não confirmadas, depois de repetir a verificação transacional. Falha de consulta mantém o objeto.

O protocolo021/040 de criar versão diretamente após upload é histórico; suas entradas de escrita foram fechadas ao runtime pela045, e o POST antigo devolve409 antes de interpretar o arquivo. Preparações usam reserva UUID, recebimento e ações idempotentes com revisão esperada; tentativas incertas conservam chave/payload para replay. Estado da tentativa é recarregado do servidor; isso não garante persistência local da chave ambígua após fechamento do navegador. Há descarte explícito e expiração, sem apagar versões oficiais. O banco depende do coordenador para atestar o Storage e não observa os bytes por si. A023 continua atendendo reservas antigas, e045/046 adicionam reconciliação exata de tentativas, ambas sem homologação de Storage real.

Preservar o limite de dez versões e a deduplicação apenas dentro do projeto autorizado. Expiração de reserva não apaga versões confirmadas nem histórico. Cancelamento libera a reserva e registra o resultado; não reutiliza seu identificador para outro conteúdo.

## Fila e inspeção

Tarefa persistida com tentativas, disponibilidade, posse temporária, token da posse e prazo. Aquisição usa `FOR UPDATE SKIP LOCKED`; uma tarefa simultânea no worker inicialmente. Renovação e conclusão exigem o mesmo token e posse ainda válida. Uma execução antiga não pode concluir a tarefa retomada por outro processo.

Fluxo esperado: `quarentena` → `inspecionando` → `aprovado` ou `rejeitado`. Falha operacional transitória mantém bloqueado e agenda tentativa limitada; esgotamento fica explícito para intervenção. Separar recusa de conteúdo de indisponibilidade da ferramenta. Toda alteração relevante produz evento na transação.

Para DOCX: validar estrutura ZIP/XML, limites de entradas/expansão, nomes internos, criptografia, DTD/entidades, macros, componentes ativos e relacionamentos externos proibidos. Analisar antes de converter. Para PDF: ferramenta estrutural mantida e política explícita para JavaScript, anexos e recursos externos. Ambos exigem antimalware disponível e conclusão válida; saída malformada, timeout ou processo interrompido não aprovam nada.

Conversão produz objeto derivado diferente do original. O PDF derivado também passa pela inspeção aplicável. Guardar hash, ferramenta/versão e instante, sem guardar conteúdo em logs. Um mock do scanner serve para testes de estados, nunca para liberar conteúdo como inspecionado no modo normal.

## Entrega e migração

Download e prévia passam pela API autenticada. Cada chamada verifica conta, vínculo, estado de inspeção e o objeto exato aprovado. Cabeçalhos privados, tipo validado, nome seguro e streaming limitado. O cliente não recebe URL assinada utilizável fora desse controle. Suporte a intervalos do PDF só depois de validar limites, respostas e autorização para cada requisição.

Endpoints binários autenticados recusam quarentena/rejeição e metadados incoerentes. Prévia de preparação já confere hash e reautoriza após Storage. A047 e `official-document-delivery.js` acrescentam DTOv2, hash integral e reautorização à entrega oficial PDF para aluno/orientador/banca; o último ensaio SQL tem cinco grupos concluídos e falha no sexto, portanto falta homologação completa. Cada decisão auditada é **autorização**, não prova de bytes efetivamente entregues. O cliente recebe Blob local, sem URL de Storage. O limite de objeto não garante memória total constante; medir concorrência e testar Storage real continua pendente.

Objetos legados entram como pendentes de inspeção, com tarefa de reprocessamento. Preservar registros e objetos; o campo legado `estado='pronto'` não comprova inspeção. Versão congelada ou publicada não ganha exceção a essa regra. A migração e a aplicação precisam ser compatíveis durante a transição, negando ausência de evidência.

## Evidências exigidas

Os ensaios já disponíveis (18 grupos de preparação, cinco integrados e scanner sintético) e os incompletos (047/DOCX) estão discriminados no [estado atual](./ESTADO_ATUAL_SGTCA.md). A lista a seguir permanece critério de liberação, não resultado aprovado. Para DOCX, aplicar também o [contrato específico](./CONTRATO_CONVERSAO_DOCX.md), incluindo bloqueio durável após limpeza inconclusiva e inspeção independente do derivado.

- Banco real: aquisição concorrente, recuperação de posse, worker antigo recusado, confirmação idempotente, rollback da auditoria, congelamento contra upload e preservação de legado.
- API: vínculo indevido, conta inativa, estado ausente/NULL, quarentena/rejeição/falha, original versus derivado, erro parcial de Storage e confirmação de resultado ambíguo.
- Arquivos sintéticos: ZIP inválido, expansão excessiva, traversal, XML com DTD, conteúdo ativo proibido, ferramenta ausente, timeout e saída inválida. Nenhum caso deve produzir aprovação implícita.
- Operação: execução real das ferramentas instaladas, isolamento de subprocessos, recuperação após interrupção e medição de CPU/memória/disco, com a API responsiva. Ausência da ferramenta ou de isolamento deixa a homologação correspondente pendente.
