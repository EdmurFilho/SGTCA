# Marco — confiabilidade e experiência do canal de mensagens

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


Data: 10/09/2026. Escopo: seções 8, 18 e 19 do catálogo de requisitos. Responsável pela implementação: agente principal; revisão independente: agente `critico_marco_mensagens`.

## Entrega

- `mensagens.html`: controla carga e envio em andamento, mantém rascunho após falha/timeout, conserva chave idempotente para reenvio do mesmo texto e consulta a sessão atual antes de cada requisição.
- Histórico não é reconstruído quando o conteúdo não muda; leituras concorrentes são agrupadas; polling pausa em aba oculta. Ao ler mensagens antigas, a tela conserva a posição de rolagem e oferece acesso às mais recentes.
- Falha inicial permite tentar novamente. Recusa 401/403/404 interrompe o canal, retira o histórico e conserva o rascunho somente em memória, selecionável para cópia. Isso trata a resposta do backend; não substitui autorização no servidor.
- Envio confirmado com falha posterior de atualização é distinguido de envio não confirmado. A falha ao registrar leitura possui aviso próprio.
- Layout móvel, foco visível, rótulo, contador e atalhos de teclado. A tela informa o limite existente de até 100 mensagens recentes.
- Catálogo corrigido para reconhecer funcionalidades que já existiam parcialmente. Na data deste marco, a instrução de usar agente crítico em cada marco foi registrada no `AGENTS.md`. Em 11/09/2026, o usuário substituiu esse fluxo por uma revisão crítica consolidada somente após concluir o sistema completo; este relatório permanece como registro histórico.

Arquivos de implementação novos/alterados neste marco: `mensagens.html`, `tests/messages-ui.test.js`, `tests/helpers/messages-preview.cjs`. Documentação: `AGENTS.md`, `README.md`, `REQUISITOS_E_FEATURES_SGTCA.md`, nota de evidência em `DIRETRIZES_SEGURANCA_E_LGPD.md` e os relatórios/proposta nesta pasta. As demais alterações locais já existentes foram preservadas.

## Como reproduzir sem serviços reais

Com as dependências locais já instaladas, executar:

```text
node tests/helpers/messages-preview.cjs
```

Abrir `http://127.0.0.1:4318/messages` no navegador do painel lateral. O servidor escuta somente `127.0.0.1`; não lê `.env`, não importa infraestrutura Supabase e usa contas/mensagens sintéticas em memória. O adaptador de autenticação e os serviços são simulados. É uma prévia restrita do canal, não uma instalação completa nem um teste de autenticação real. Encerrar com Ctrl+C no processo que o iniciou.

O helper possui controles exclusivamente locais em `POST /__test/control` (JSON) e resumo em `GET /__test/state`. Exemplo: `{"reset":true,"ambiguousFailures":1}` grava a próxima mensagem simulada e retorna uma falha, permitindo verificar reenvio com a mesma chave. Outros controles: `readFailures`, `sendFailures`, `markFailures`, `delayMs`, `sendDelayMs`, `expired`, `denied`, `role` e `seedCount`. Usar uma sessão de crítica por vez porque o estado sintético é compartilhado.

O helper não é importado pela aplicação, não fornece modo de autenticação alternativa em produção e não deve ser publicado. Nenhum serviço real foi acessado para os testes.

## Verificação automatizada

`pnpm check` foi tentado, mas o wrapper local tentou instalar dependências e abortou por ausência de TTY (`ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`). Não foi autorizada remoção/reinstalação de dependências. As verificações equivalentes foram executadas diretamente com Node v24.19.0:

```text
node --check server.js
node --test "tests/*.test.js"
```

`tests/messages-ui.test.js` executa o script entregue no HTML com DOM/HTTP sintéticos. Inclui duplicação em voo, chave de reenvio, rascunho, troca/renovação de sessão, recusa HTTP, recuperação, agrupamento de leituras, conteúdo literal, aba oculta, abort por timeout, confirmação de envio e rolagem. Não comprova layout real, funcionamento do provedor Auth ou segurança do banco; o navegador foi usado separadamente pelo crítico.

Resultado final e nota independente: [relatório crítico](./RELATORIO_CRITICO_MARCO_MENSAGENS.md).

Execução final pelo implementador: **71 testes passaram, 0 falharam**, incluindo 10 casos comportamentais novos do canal. A checagem de sintaxe do servidor e do helper sintético também passou.

## Critérios de liberação — seção 10 das diretrizes

| Controle | Situação neste marco |
| --- | --- |
| Escopo, data e responsável | Registrados acima |
| Testes locais e crítica independente | Evidências na suíte e relatório crítico |
| Autorização/conta inativa | A02 permanece aberto; proposta preparada para opinião do usuário |
| Banco, RPCs, concorrência real | Não alterados; homologação pendente |
| Arquivos, quarentena e conversão | Não alterados; riscos existentes continuam abertos |
| Sessão e HTTP | Comportamento da tela testado com respostas sintéticas; renovação real e proxy público não homologados |
| Dependências e segredos | Nenhuma dependência adicionada, nenhum `.env` real lido; auditoria completa não realizada |
| Auditoria, backup, recuperação, implantação | Sem novas evidências operacionais; pendentes |
| Privacidade e decisões institucionais | Pendentes conforme diretrizes; somente dados sintéticos utilizados |
| Decisão de liberação | **Não liberado para produção ou uso oficial** |

## Divergências e próximas decisões

O Plano Diretor propõe React/TypeScript, PDF.js, cookies protegidos e privilégios comuns reduzidos; o código atual ainda usa HTML/JavaScript, prévia em iframe, sessão acessível ao JavaScript e serviço administrativo. O catálogo exige funções acumuláveis e tela calculada no backend, enquanto o canal ainda seleciona endpoint pela função simples. O limite de 100 mensagens não atende histórico completo. Esses pontos não foram declarados resolvidos pelo acabamento deste marco.

O próximo marco A02 foi aprovado e implementado em [PROPOSTA_BLOQUEIO_CONTAS_INATIVAS.md](./PROPOSTA_BLOQUEIO_CONTAS_INATIVAS.md). Também seguem pendentes cursor de leitura para evitar marcar mensagens não exibidas, minimização das notificações e os demais riscos das diretrizes.
