# Revisão crítica independente — canal de mensagens

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


**Data:** 10/09/2026. **Revisor:** agente crítico separado do implementador (`critico_marco_mensagens`).
**Escopo:** marco de confiabilidade e interface de `mensagens.html`, confrontado com a seção 8 dos requisitos, o Plano Diretor e as diretrizes de segurança. Não é aprovação de produção do SGTCA inteiro.

## Parecer e notas

**Nota global: 6,5/10 — funcional, mas ainda não preparado para produção e uso oficial.**

A interface deste marco oferece um fluxo de conversa utilizável e recupera as falhas sintéticas examinadas. Entretanto, a segurança efetiva do sistema não atinge o nível de liberação: o serviço real ainda aceita perfil inativo em mensagens, e não há evidência de homologação das permissões e transações do banco. A nota global considera esses bloqueios; não é uma média que permita compensar segurança com aparência.

| Dimensão | Nota | Fundamentação |
| --- | --- | --- |
| Funcionalidade do canal | 8,0 | Aluno e professor enviam e leem; autoria, horário e linhas preservados; histórico restrito às últimas 100 mensagens. |
| Aparência e uso | 8,0 | Hierarquia clara, estados e rótulos compreensíveis, foco visível e layout sem cortes no desktop e em 390 × 844. Não houve auditoria completa de acessibilidade. |
| Eficiência | 8,0 | Leitura periódica espaçada; código evita pedidos sobrepostos e redesenho de histórico igual. Sem medição de carga multiusuário. |
| Segurança | 4,0 | Texto de teste permaneceu literal e a tela reagiu a 401/403. Contudo, o bloqueio de perfil inativo falhou no serviço real com banco simulado; riscos estruturais continuam abertos. |
| Confiabilidade | 7,0 | Reenvio, rascunho, erro de leitura e POST lento se comportaram corretamente no cenário local; persistência e concorrência PostgreSQL não foram verificadas. |

## Método e ambiente

- Revisão do código de mensagens, serviços, rotas e migração `202609080005_messages_notifications.sql`.
- Uso efetivo do navegador interno por `mcp__cua_repl` em `http://127.0.0.1:4318/messages`, com interface real e serviços sintéticos de `tests/helpers/messages-preview.cjs`.
- Inspeção visual em desktop e viewport móvel 390 × 844; o tamanho foi restaurado depois do teste.
- Requisições somente ao ambiente local para injetar falhas e conferir contagens/chaves sintéticas.
- Execução independente do serviço real com cliente de banco simulado para conferir casos de autorização.
- Nenhuma leitura de `.env` real, nenhum dado de aluno, nenhuma chamada a Auth, Storage ou banco reais. O ambiente sintético não comprova integração Supabase nem permissões reais.

## Resultados observados diretamente

| Caso | Resultado |
| --- | --- |
| Abertura como aluno | Histórico, autor, horário, campo rotulado e controle de atualização disponíveis; envio vazio desabilitado. |
| Conteúdo multilinha e `<img src=x onerror=alert(1)>` | Texto exibido literalmente, sem imagem/alerta; quebra de linha preservada. Evidência deste caso, não prova geral de ausência de XSS. |
| Envio confirmado | Mensagem aparece uma vez e campo fica vazio. |
| Falha ambígua após armazenamento simulado | Campo conservou o conteúdo; tentativa seguinte reutilizou a chave. Foram três POSTs para duas mensagens novas, duas chaves distintas e uma única mensagem do reenvio. |
| Falha de GET depois de histórico carregado | Histórico e rascunho preservados; erro claro. Atualizar recuperou o canal e retirou o erro anterior. |
| Falha na confirmação de leitura | Mensagens permaneceram visíveis e o estado informou que não foi possível confirmar a leitura. |
| POST com atraso de 2,5 segundos | Campo ficou desabilitado durante o envio; tentativa de alterar o texto foi recusada; o envio terminou normalmente. |
| 403 na abertura | Sem mensagens e sem envio; canal indisponível indicado. |
| 403 após histórico carregado | Histórico removido e ações bloqueadas; rascunho permaneceu em campo somente leitura para cópia. |
| 401 na abertura | Sem histórico ou envio; estado de sessão encerrada e link Entrar novamente. Renovação real de token não foi testada. |
| Professor com projeto informado | Canal carregado, retorno apontando para `/teacher`, resposta enviada. O vínculo real foi examinado separadamente no serviço, pois o simulador não o comprova. |
| Teclado | Enter inseriu nova linha; Ctrl + Enter enviou, conforme instrução visível. |
| Celular 390 × 844 | Histórico rolável, texto quebrado, compositor e botões visíveis, sem transbordamento horizontal aparente. Teclado virtual de dispositivo real não testado. |
| Serviço: avaliador/perfil ausente | Negados com 403 antes de consultar mensagens. |
| Serviço: professor de outro projeto | Negado com 404; filtro de professor conferido e nenhuma consulta a mensagens executada. |
| Serviço: aluno com `ativo=false` | **Falhou:** `listStudentMessages` aceitou o perfil e retornou uma mensagem sintética. Reproduz risco A02. |

## Erros e sugestões que permanecem

1. **P1 — Bloquear contas inativas na API e RPC (A02).** `getProfile` não seleciona nem verifica `ativo`; a RPC usa expressão de autorização sujeita a `NULL`. A reprodução independente utilizou `funcao='aluno'`, `ativo=false`, projeto correspondente e uma mensagem simulada; a leitura foi aceita. A correção estrutural depende da decisão prevista no AGENTS.md. Aceite: negação de leitura, envio e marcação de leitura por perfil inativo/ausente, inclusive RPC, em homologação isolada.
2. **P1 — Homologar segurança e integridade antes de dados reais.** Permanecem os riscos documentados de credencial privilegiada, sessão/CSP, auditoria e operação. Este marco não corrige A01–A12 nem autoriza exposição pública. Exigir as evidências pertinentes da seção 10 das diretrizes.
3. **P2 — Paginar o histórico.** O aviso de até 100 mensagens é honesto, mas conversas anteriores continuam inacessíveis pela interface/API atual. Ordenação deve incluir desempate estável por ID; testar empates de horário e troca de páginas.
4. **P2 — Precisar a confirmação de leitura.** `markProjectMessagesRead` grava o horário atual; mensagem chegada depois do GET e antes da marcação pode ficar abrangida sem ter sido exibida. Preferir marcador da última mensagem efetivamente entregue, definido pelo backend. Não alterado neste marco.
5. **P2 — Fortalecer transações e privacidade das notificações.** A RPC consulta vínculo sem bloqueio compartilhado com sua alteração; notificações copiam até 500 caracteres da conversa. Rever revalidação transacional, minimização e destinatários após mudança de orientação, com critérios institucionais.
6. **Evolução funcional —** Associação de mensagem a versão ainda não aparece no compositor; pendências/resolução e regras de acesso após substituição de orientador continuam sem fluxo completo. Não tratar a seção 8 inteira como concluída.

Nenhum novo defeito bloqueante foi encontrado na interface deste marco nos cenários executados. Os itens acima impedem conceder nota global 8 ou superior para uso oficial.

## Limites e liberação

Os testes de browser exercitam o HTML e as rotas locais, com dependências simuladas. A deduplicação observada valida que o frontend reutiliza a chave; a unicidade/confiabilidade real da RPC ainda exige PostgreSQL. Não houve teste de carga, banco concorrente, restauração, proxy/TLS, scanner de dependências, navegador móvel físico, leitor de tela ou governança institucional.

Este relatório é evidência de revisão técnica local, não certificação de conformidade legal nem decisão institucional de liberação. Recomenda-se continuar a validação com dados sintéticos e submeter as propostas estruturais aplicáveis à opinião do usuário conforme as instruções do projeto.
