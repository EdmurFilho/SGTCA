# Central de notificações — implementação local

> **Atualização editorial em 02/11/2026.** **Estado atual:** esta evidência local de notificações não demonstra que todos os módulos ou alertas institucionais estejam concluídos. J02 continua em andamento e J03–J06 permanecem pendentes; não usar os testes sintéticos descritos como prova de Auth/Storage reais ou liberação oficial. Veja o [estado atual](./ESTADO_ATUAL_SGTCA.md).


11/09/2026. A central em `/notifications` mostra 20 avisos por consulta, filtro de não lidas e carregamento de avisos mais antigos. A página inicial compartilha o mesmo componente e mostra os dez mais recentes com acesso à central.

## Comportamento verificado

- Listagem, contagem e leitura derivam a conta do token e verificam perfil ativo. A contagem abrange todos os avisos não lidos daquela conta, sem limitar à página.
- Paginação ordena data e UUID e preserva microssegundos no cursor. Novas notificações não deslocam páginas anteriores. O cursor não é credencial e não substitui o filtro pelo destinatário.
- Limite entre 1 e 50, filtro booleano textual e cursor têm validação integral. Falha na contagem não retorna zero como se a caixa estivesse vazia.
- Leitura usa a RPC existente, com isolamento e idempotência; a resposta expõe apenas ID e horário. O navegador confirma o resultado antes de alterar o estado.
- Atualização com erro mantém a lista anterior. Erro de leitura aparece junto do aviso; nova tentativa usa a sessão atual. Troca de conta ou 401/403 limpa dados e bloqueia novas ações. Logout durante uma consulta impede a resposta de repovoar a lista.
- Textos são criados com `textContent`; destinos usam uma lista de páginas permitidas. Abrir detalhes e marcar leitura são ações distintas. A página de destino continua responsável por revalidar acesso.
- Novos assets possuem rotas explícitas, sem publicar diretórios do projeto.

## Evidências

98 testes Node passaram após a implementação inicial, incluindo 11 novos testes de API, serviço e comportamento do componente. Os testes pertinentes passaram novamente após o ajuste de foco e feedback. `pnpm check` encontrou falha de acesso ao registro npm; o mesmo conjunto de verificação foi executado diretamente com Node, sem instalar dependências novas.

Navegador do painel lateral com `tests/helpers/notifications-preview.cjs`, porta 4319, usando serviço real e adaptador exclusivamente sintético: carregamento de 20 para 40 avisos; filtro de não lidas; leitura reduzindo total de 35 para 34; falha de escrita preservando total/lista; nova tentativa; foco conservado no aviso; apresentação a 390 × 844 e na largura normal do painel. O tamanho temporário de tela foi restaurado.

## Limitações

Sem nova migração SQL. Os testes não comprovam o filtro PostgREST contra uma implantação Supabase real. Página e contador usam duas consultas e não são uma fotografia transacional; eventos concorrentes são refletidos na próxima atualização. Não há consulta automática periódica nem envio de e-mail. Notificações dos módulos ainda ausentes e minimização do conteúdo produzido pelos gatilhos continuam pendentes. Este registro não atribui nota global ao sistema; o crítico só será acionado na conclusão completa, conforme o fluxo aprovado.
