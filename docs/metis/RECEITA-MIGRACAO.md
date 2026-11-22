# Receita: colocar uma página dentro da moldura METIS

Para quem vai migrar uma página sozinho, sem ter visto o projeto. Siga na ordem. As duas páginas-modelo já
migradas são **`inicio.html` + `public/home.js`** (painel com cartões e avisos) e **`contas.html` + `public/accounts.js`**
(administração com formulários, tabela, ações e diálogos). Abra as duas lado a lado com a sua página antiga
(`git show metis~0:<arquivo>` ou o histórico do ramo) e copie o jeito delas.

**O que é a migração (fase 0):** a página entra em `<metis-shell>`, perde o tema antigo e passa a usar os componentes
e tokens de `public/metis.css`, **com o mesmo conteúdo, os mesmos ids e o mesmo comportamento**. Não é o redesenho
(isso vem depois, a partir dos protótipos). Mesma informação, mesmas ações, cara nova, dentro do menu.

Leituras de apoio: `docs/metis/COMPONENTES.md` (índice das classes), `/home/claude/proposta/DESIGN.md` (regras visuais),
`/home/claude/metis/CONTRATO-FASE0.md` (nomes obrigatórios), `public/metis-shell.js` (comentário do topo).

---

## 1. Passo a passo

1. **Levante o que não pode mudar antes de mexer.** Rode e guarde a saída:
   ```sh
   P=minha_pagina.html; JS=public/meu-script.js          # todos os scripts da página (veja os <script src>)
   grep -o 'getElementById([^)]*)\|\$([^)]*)\|querySelector[A-Za-z]*([^)]*)' $JS | sort -u
   grep -rn "minha_pagina\|meu-script\|/minha-rota" tests/ | cut -c1-160
   grep -o 'id="[^"]*"' $P | sort
   ```
   Todo id lido por script ou teste fica com o MESMO nome. Classes que o script consulta (`querySelector('.x')`,
   `classList.contains`) também. Se um teste confere texto do HTML (ex.: `/Página inicial/`), mantenha o texto ou
   ajuste o teste para o comportamento novo equivalente (nunca apague o caso).

2. **Troque a cabeça inteira** por esta (só muda o `<title>`; mantenha um `<meta name="description">` se havia):
   ```html
   <meta charset="utf-8">
   <meta name="viewport" content="width=device-width, initial-scale=1">
   <title>Nome da página · METIS</title>
   <link rel="icon" href="/assets/brand/favicon.svg">
   <script src="/assets/metis-theme.js"></script>
   <link rel="stylesheet" href="/assets/metis.css">
   <style>/* só arranjo interno, ver passo 5 */</style>
   ```
   Desde F0-I só existe UMA folha, `metis.css` (as antigas `campaign-admin.css`, `profile-menu.css`, `notifications.css`, `review-comments.css` etc. foram apagadas; se o seu ramo ainda tem um `<link>` para outra, tire-o); links de
   fonte externa (Google Fonts etc.: a CSP bloqueia e o console acusa); `color-scheme: dark`, `:root { --bg… }`.

3. **Envolva o conteúdo em `<metis-shell>`**, logo depois de `<body>`:
   ```html
   <body>
   <metis-shell atual="contas" trilha="Administração / Contas">
       <div class="page__head"><div><h1 class="h-page" id="page-title">Contas</h1><p>Frase de apoio.</p></div>
           <div class="page__actions"><!-- no máximo UMA ação principal, se a página tem --></div></div>
       …conteúdo, com os ids de hoje…
   </metis-shell>
   ```
   `atual` e `trilha` de cada página estão na seção 4. Use `largura="total"` só nas páginas de leitura de documento
   (seção 4 diz quais).

4. **Apague da página antiga** (a moldura já faz):
   - o `<header>`/topo com marca "SGTCA", "← Voltar ao início", nome do usuário, botão Sair, `<div id="profile-menu">`;
   - o `<main>` (troque por nada ou por `<div>`; ver armadilha 3), `.page-shell`, `.hero`, `.eyebrow` (sobretítulo
     não existe no METIS: vira só o `h1`);
   - qualquer menu lateral ou lista de atalhos que repete o menu;
   - `<script src="/assets/profile-menu.js">` e a chamada `SgtcaProfileMenu.mount(...)` no script (o arquivo foi apagado em F0-I).

5. **Estilo que sobra.** Primeiro troque cada coisa pela classe do `metis.css` (tabela da seção 3). O que ainda faltar
   vai num `<style>` curto na própria página, **só arranjo interno** (grade, largura de coluna, alinhamento), sempre com
   tokens (`var(--s-4)`, `var(--ink-3)`, `var(--advance)`…), nunca cor fixa. Regras que mudam no celular vão dentro de
   `@media (max-width: 860px) { … }` (armadilha 5). Se faltar um componente inteiro, NÃO edite `metis.css`: use o
   `<style>` e anote no relatório (nome da classe que faltou + onde usou). A consolidação de F0-I já juntou no
   `metis.css` o que as 32 páginas repetiam (grades de formulário, lista de cartões, linha de critério, leitor de PDF,
   avisos): confira a tabela da seção 3 e `COMPONENTES.md` antes de escrever CSS novo. Um `<style>` que repete uma regra
   de outra página é sinal de componente que falta.

6. **Scripts no fim do `<body>`, nesta ordem:**
   ```html
   </metis-shell>
   <script src="/vendor/supabase.js"></script>
   <script src="/assets/metis-shell.js"></script>
   <script src="/assets/notifications.js"></script>   <!-- só se a página MOSTRA o painel de avisos -->
   <script src="/assets/outro-auxiliar.js"></script>  <!-- os auxiliares que a página já usava (pdf-preview etc.) -->
   <script src="/assets/meu-script.js"></script>       <!-- o script da página, por último; mantenha type="module" se tinha -->
   </body>
   ```
   Nada de `<script>` embutido nem `on*=` (a CSP é `script-src 'self'`).

7. **Ajuste o script da página** pelo padrão da seção 2 (cliente da moldura, sem menu de perfil, sem Sair, sem
   `/api/config`). Mude o mínimo.

8. **Troque as classes que o script cria** (`el('button', { className: 'button secondary' })` → `'btn btn--sm'` etc.)
   pela tabela da seção 3. Só a string da classe; a lógica fica.

9. **Textos visíveis "SGTCA" → "METIS"** (títulos, cabeçalhos, mensagens de status). Nomes técnicos NÃO mudam
   (armadilha 7).

10. **Rode os testes e a verificação** (seção 6), ajuste testes que conferiam o HTML antigo e escreva o relatório
    (seção 7).

---

## 2. Como o script da página convive com a moldura

**Regra:** a moldura é dona da sessão, do cliente Supabase, do menu, do menu da conta (Configurações, Trocar senha,
Meus dados, **Sair**), do sino e do tema. A página é dona do seu conteúdo e das suas chamadas de API.

| Hoje a página… | Na moldura |
|---|---|
| busca `/api/config` e chama `supabase.createClient` | usa `window.metis.cliente` depois de `await window.metis.pronto` |
| confere a sessão e manda para `/` sem sessão | a moldura já faz; a página pode manter as checagens de sessão que já tem nas chamadas de API (`getSession` antes de cada `fetch`, 401 → `/`), que continuam valendo |
| redireciona para `/password` / `/mfa` | a moldura já faz ao abrir; mantenha o tratamento de `PASSWORD_CHANGE_REQUIRED` / `MFA_REQUIRED` nas respostas da API (o servidor pode exigir no meio do uso) |
| monta o menu de perfil (`SgtcaProfileMenu.mount`) e um botão Sair | **sai** (HTML, script e chamada). A moldura tem o menu da conta |
| mostra "Olá, fulano" / nome do usuário no topo | o nome no topo sai (a moldura mostra). Saudação no corpo da página pode ficar, com `perfil` de `window.metis.pronto` |
| tem o painel de avisos visível (`#notifications-panel`, `#notification-count`…) | continua da página: carregue `notifications.js` e chame `SgtcaNotifications.start(window.metis.cliente)`. A moldura só lê a contagem para o sino |
| não tem painel de avisos | não faça nada: a moldura cria um painel oculto e inicia os avisos sozinha |
| chama `/api/navigation` para montar a própria lista (só o Início) | a primeira lista sai de `(await window.metis.pronto).itens`; atualizações periódicas continuam como estavam |

**Antes** (o que quase toda página tem hoje):
```js
const response = await fetch('/api/config', { cache: 'no-store' });
if (!response.ok) throw new Error('Não foi possível iniciar a página.');
const config = await response.json();
client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnon, { auth: { persistSession: true, autoRefreshToken: true } });
// …
window.SgtcaProfileMenu?.mount(document.getElementById('profile-menu'), { nome, email, onLogout: async () => client.auth.signOut() });
await carregar();
```

**Depois** (`public/accounts.js`, final do arquivo):
```js
// Dentro da <metis-shell>: cliente, sessão, menu da conta e Sair são da moldura (window.metis).
// A página não busca /api/config nem cria outro cliente Supabase. Quem decide o acesso é o servidor.
if (!window.metis) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
let ready = null;
try { ready = await window.metis.pronto; } catch { /* menu indisponível: a página segue e o servidor responde */ }
if (ready?.semAcesso) { status.textContent = ''; return; } // a moldura mostra "sem acesso": não chama a API à toa
client = window.metis.cliente;
if (!client) throw new Error('Não foi possível iniciar a página. Atualize para tentar de novo.');
await carregar();
```

Detalhes que importam:
- `window.metis` existe assim que `metis-shell.js` roda (por isso ele vem antes do script da página).
- `window.metis.pronto` resolve com `{ perfil, menu, itens, semAcesso }` depois de `/api/navigation`. Ele **rejeita**
  quando o menu não carregou (rede, 5xx): a página segue mesmo assim, se `window.metis.cliente` existir. Ele **nunca
  resolve** quando a moldura está levando a pessoa para `/`, `/password` ou `/mfa` (a página fica parada, de propósito).
- `semAcesso: true` quer dizer que a moldura escondeu a página ("Esta página não está disponível para o seu perfil").
  É cortesia, não segurança: pare de chamar a API para não gerar 403 no console. O servidor continua decidindo.
- Se a página guardava o nome do cliente numa variável (`supabase`, `client`, `sb`), mantenha a variável e só mude a
  origem. Não renomeie.
- Página que registra `client.auth.onAuthStateChange` para limpar dados na saída pode manter: é o mesmo cliente.
- Não use `window.supabase.createClient` em lugar nenhum de página migrada (dois clientes = aviso "Multiple
  GoTrueClient instances" e sessões que se desencontram).

### Testes de interface do script

Os testes rodam o script num DOM falso. Onde o teste montava `window.supabase.createClient`, acrescente
`window.metis` com o mesmo cliente e acrescente casos novos (veja `tests/accounts-ui.test.js` e `tests/home-ui.test.js`):
```js
window.metis = { pronto: Promise.resolve({ perfil: { nome: 'Fulano' }, menu: [], itens: [] }), cliente: client };
```
Casos mínimos a acrescentar: (1) não chama `createClient` nem `/api/config`; (2) sem `window.metis.cliente` mostra erro
em frase; (3) com `semAcesso: true` não chama a API; (4) cada fluxo que mudou de forma (ex.: `confirm` → diálogo).

---

## 3. O que havia → o que usar

Detalhes e exemplos de marcação em `docs/metis/COMPONENTES.md`. Um `.btn--primary` por tela.

| Havia | Usar | Observação |
|---|---|---|
| `.button`, `button.primary`, botão de enviar principal | `.btn.btn--primary` | só a ação principal da tela |
| `.button.secondary`, botões comuns | `.btn` (em lista/linha: `.btn.btn--sm`) | |
| botão destrutivo (Excluir, Desativar, Revogar) | `.btn.btn--danger-soft`; na confirmação final `.btn--danger` | |
| link com cara de botão ("Voltar", "Ver todas") | `.btn.btn--ghost` ou link simples | "← Voltar ao início" sai: o menu resolve |
| `label` + `input` soltos, `.acc-form`, `.form-group` | `.field` > `label.label` + `.input`/`.select`/`.textarea` (+ `.field__hint`, `.field__error`) | rótulo sempre visível acima; mantenha `for`/`id` |
| campo de busca | `.input-group` com ícone `search` dentro de `.toolbar` | rótulo em `.sr-only` se o placeholder já diz |
| `<table>` com estilo próprio | `.table-wrap` > `.toolbar` + `table.table` + `.pager` | `table--stack` + `td[data-label]` para virar blocos no celular |
| lista de registros em cartões/`article` com ações | linhas de `.table` (modelo: `contas.html`) ou `.list` > `.list__item` dentro de `.card` | |
| `.panel`, `.box`, `section` com borda | `.card` (+ `.card__head` com `h2.h-sec`, `.card__body`, `.card__foot`) | nunca cartão dentro de cartão |
| grade de atalhos/cartões-link | `a.card` dentro de `.grid.grid--2`/`--3` | |
| `.alert`, `.error`, `p` vermelho de erro geral | `.callout.callout--danger` (com `role="alert"`) ou `.field__error` perto do campo; confirmação em verde: `.field__ok` | vazio some sozinho: `.callout`, `.field__error`, `.field__ok`, `.muted` e `[role=status|alert]` com `:empty` já têm `display: none` no `metis.css` (não repita no `<style>`) |
| aviso informativo, "atenção", dica fixa | `.callout` / `.callout--warn` / `.callout--ok` | no máximo 1 por tela |
| `.badge`, `.tag`, `.acc-badge`, texto de situação | `.chip` + `--ok` (concluído/ativo) `--warn` (pendente) `--danger` (bloqueado) `--action` (em andamento) `--advance` (novo/atual) `--plain` (rótulo neutro) | estado é ponto + palavra; sem emoji (🔒 sai) |
| "Nenhum item", `.state`, `.empty` antigo | `.empty` (`.empty__mark` com 3 `<i>`, `h3`, `p`, um botão se houver próximo passo) | numa linha de tabela vazia basta `td.muted` com a frase |
| "Carregando…" solto | `.skel` no formato do conteúdo + `p.sr-only[role=status]` com o texto | o texto do `role="status"` que o script atualiza pode ficar como `p.muted` |
| `window.confirm(...)` | diálogo `.scrim` > `.dialog[role=alertdialog]` com Cancelar e um botão que diz a ação ("Gerar nova senha") | modelo: `acc-confirm` em `contas.html` + `confirmAction` em `accounts.js` |
| painel/seção de formulário que aparece com `hidden` para editar ou justificar | `.scrim` (com o MESMO id) > `.dialog[role=dialog][aria-modal=true]` > `.dialog__head/__body/__foot` | modelo: `acc-edit`, `acc-reason`; Esc, clique no fundo, Tab preso, foco volta |
| modal antigo (`.modal`, `.modal-backdrop`) | `.scrim` > `.dialog` (confirmar) ou `.drawer` (ver/editar item) | mantenha os ids e a lógica de abrir/fechar que já existem |
| abas (`.tab-button`, `.tabs` antigas) | `.tabs[role=tablist]` > `button.tab[aria-selected]` | filtro curto de 2–4 opções: `.seg` |
| notas, datas, contagens | `.num` | |
| grade de campos em 2 (ou 3) colunas: `.form-grid`, `.fields`, `.grid3`, `.acc-grid` | `.form-grid` (`--3` para três colunas, `--end` para alinhar pelo pé); `.wide` no filho que ocupa a linha | uma coluna no celular, sozinho |
| formulário que não deve esticar (`.pw-form`, `.dl-form`…) | `.form-narrow` (30 rem) ou `.form-narrow.form-narrow--md` (36 rem) | |
| fileira de botões (`.actions`, `.form-actions`, `.acc-actions`, `.presets`) | `.actions` (rodapé de formulário: `.actions.actions--form`); chips em fila: `.chips` / `.chips--tight` | |
| campo de busca + botão na linha | `.search-row` (`--narrow` limita o campo) | |
| lista de cartões de campanha/projeto (`.campaign-list`, `.project-list`) | `.card-grid` (`--wide` com 280 px) com `.card.card--item` dentro | |
| linha de critério (`.crit-row`, `.criterion-row`) | `.crit-row` (4 colunas); com variável e ordem: `.crit-row.crit-row--var` e `.crit-row__var` na variável | |
| cartão de oferta com radio dentro | `label.card.offer-card` em `.offer-list`, título em `.offer-heading` | |
| linha de arquivo (nome, tamanho, ações) | `.file-row` | |
| barra e área do leitor de PDF, busca na página | `.pdf-toolbar`, `.pdf-canvas-scroll` (+ `.leitor__mesa` dentro de `.leitor`), `.pdf-search` | |
| senha temporária, chave manual, variável de fórmula | `.mono` (`--lg` destaque, `--sm` miúdo) | |
| linhas de tabela com texto comprido ou várias ações | `table.table.table--flow` (topo, quebra de palavra); `.table-wrap--scroll` se precisar de rolagem lateral | |
| botão com giro ao enviar | `.btn` com `<span class="btn-spinner">` e a classe `loading` no botão | |
| estado de carregamento da página | `.carregando` com `.skel` dentro | |
| avisos passageiros empilhados | `.toast-stack` com `.toast` (`--error`) dentro | |
| botão que parece link dentro de frase | `.link-button` | |
| passos do assistente em linha | `.stepper.stepper--inline` | |
| tela de entrada / código (sem moldura) | `.entrar` > `.noite` + `main.acesso` (`--compacto` encurta o texto de apoio) | veja `index.html` e `mfa.html` |
| `h1` grande com sobretítulo | `h1.h-page` dentro de `.page__head` | um `h1` por página |
| `h2`/`h3` de seção | `.h-sec` / `.h-sub` | |
| texto secundário / metadado | `.ink-2` / `.muted` | |
| ícone de texto (→, ✓, emoji) | `<svg class="i" aria-hidden="true"><use href="/assets/metis-icons.svg#nome"/></svg>` | nomes em `COMPONENTES.md`; seta "→" em texto pode ficar |

Classes que **o script** cria seguem a mesma tabela. Se o script decide pela classe (`classList.contains('x')`),
acrescente a classe nova sem tirar a antiga.

`public/notifications.js` (usado pelo Início e pelo Histórico) já cria cada aviso com as classes `n-*` **e** as do
METIS (`n-card card card__body`, `n-state chip`, `n-button btn btn--sm`…). Desde F0-I as regras de `.n-unread`, `.n-card p`,
`.n-empty` e `.n-filter` estão no `metis.css`: a página que mostra o painel não precisa de `<style>` para isso.

---

## 4. As 32 páginas: `atual` e `trilha`

`atual` marca o item do menu e, **se for um id do contrato que não está no menu da pessoa, a moldura esconde a página
e mostra "sem acesso"**. Por isso: página que é item de menu usa o id do item; página fora do menu que mais de um
perfil abre usa `atual=""` (nenhum item marcado). Na dúvida, `atual=""`: nunca esconde nada de quem tem acesso.

| Arquivo | Endereço | `atual` | `trilha` | Observação |
|---|---|---|---|---|
| `index.html` | `/` | — | — | entrada; **não** vai para a moldura (F0-G) |
| `mfa.html` | `/mfa` | — | — | F0-G decide; a moldura só leva a ela |
| `inicio.html` | `/home` | `inicio` | `Início` | migrada (modelo) |
| `contas.html` | `/accounts` | `contas` | `Administração / Contas` | migrada (modelo) |
| `dashboard_aluno.html` | `/project` | `meu-tca` | `Meu TCA` | |
| `campanhas.html` | `/campaigns` | `inscricoes` | `Inscrições` | |
| `dashboard_professor.html` | `/teacher` | `orientandos` | `Orientandos` | |
| `mensagens.html` | `/messages` | `mensagens` | `Mensagens` | |
| `calendario.html` | `/calendar` | `agenda` | `Agenda` | |
| `meus_prazos.html` | `/my-deadlines` | `agenda` | `Agenda` | a moldura já trata `agenda` nos dois endereços |
| `minhas_bancas.html` | `/my-boards` | `minhas-bancas` | `Minhas bancas` | |
| `coordenacao_campanhas.html` | `/campaign-admin` | `campanhas` | `Coordenação / Campanhas` | |
| `prazos.html` | `/deadline-admin` | `prazos` | `Coordenação / Prazos` | |
| `coordenacao_bancas.html` | `/board-admin` | `bancas` | `Coordenação / Bancas` | |
| `acervo.html` | `/archive` | `acervo` | `Acervo` | |
| `acervo.html` (aba Catalogar) | `/archive-admin` | `acervo` | `Acervo` | F3-E: o antigo `catalogo_acervo.html` virou a aba Catalogar do Acervo; o endereço continua e abre a aba |
| `relatorios.html` | `/reports` | `relatorios` | `Acompanhar / Relatórios` | |
| `gestao_acessos.html` | `/access-admin` | `acessos` | `Administração / Acessos` | |
| `auditoria.html` | `/audit` | `auditoria` | `Administração / Auditoria` | |
| `configuracoes.html` | `/settings` | `""` | `Conta / Configurações` | páginas da conta não marcam item do menu |
| `trocar_senha.html` | `/password` | `""` | `Conta / Trocar senha` | com troca pendente, a moldura mostra só este destino |
| `meus_dados.html` | `/my-data` | `""` | `Conta / Meus dados e privacidade` | |
| `notificacoes.html` | `/notifications` | `""` | `Notificações` | tem painel visível: segue a regra do painel (seção 2) |
| `revisao_versao.html` | `/review` | (vazio) | `Meu TCA / Revisão da versão` | só o aluno chega (de `/project`); `largura="total"` (leitor de PDF) |
| `revisao_orientador.html` | `/advisor-review` | (vazio) | `Orientandos / Revisão da versão` | só o orientador chega (de `/teacher`); `largura="total"` |
| `avaliacao_banca.html` | `/board-evaluation` | (vazio) | `Minhas bancas / Avaliação` | só o avaliador chega (de `/my-boards`); `largura="total"` se mostra o documento |
| `resultado_banca.html` | `/board-result` | `""` | `Bancas / Resultado` | coordenação (de `/board-admin`) **e** avaliador (de `/my-boards`) chegam |
| `modelos_avaliacao.html` | `/evaluation-models` | `""` | `Coordenação / Bancas / Modelos de avaliação` | chega de `/board-admin`, mas a permissão de modelos pode não coincidir com a de bancas: nenhum, por segurança |
| `mensagens_arquivadas.html` | `/archived-messages` | `""` | `Coordenação / Mensagens arquivadas` | chega de `/campaign-admin` e de `/archived-project`; na dúvida, nenhum |
| `projeto_arquivado.html` | `/archived-project` | `""` | `Coordenação / Projeto arquivado` | idem |
| `meus_tcas_publicados.html` | `/my-published` | `""` | `Meus TCAs no acervo` | ex-aluno pode não ter `meu-tca` no menu |
| `painel.html` | `/painel` | `""` | `Administração / Servidor` | `servidor` está FORA do menu (o painel é liberado pelo terminal): nunca use `atual="servidor"` |

`erro.html` não entra na conta (é a página de erro, já pronta).

**Decisão de quem integra (16/11):** as três páginas de revisão e avaliação usam `atual=""` (nenhum item marcado), porque coordenação e outros perfis também podem abri-las e um `atual` que a pessoa não tem esconderia a página.

Antes de usar um `atual` de item "dono" (ex.: `revisao_versao` → `meu-tca`), confirme no servidor que todo perfil que
chega à página tem esse item no menu (`src/routes/session.js`, sondas de `itens`). Se não tiver certeza, use `""`.

---

## 5. Armadilhas

1. **Ids que não podem mudar.** Todo id lido por script (`getElementById`, `$('…')`, `querySelector('#…')`) ou por
   teste. Descubra com os `grep` do passo 1. Os testes de interface montam um DOM falso por `getElementById`: um id
   trocado quebra em silêncio na tela e alto no teste. Ao trocar uma seção por diálogo, o id vai para o `.scrim`
   (quem o script mostra/esconde com `hidden`), como em `acc-edit`.
2. **Ids que a moldura cria** e a página não pode ter nem criar depois: tudo com prefixo `metis-` (`metis-conteudo`,
   `metis-menu-conta`, `metis-paleta`, `metis-paleta-lista`, `metis-mais`, `metis-mais-titulo`,
   `metis-sem-acesso-titulo`, `metis-opcao-N`). Em página **sem** painel de avisos a moldura cria também
   `notifications-panel`, `notification-count`, `notification-list`, `notification-status`, `notification-error`,
   `notification-refresh`, `notification-more`: a página não pode ter esses ids "soltos" (ou tem o painel inteiro, ou
   nenhum). Também não repita `profile-menu`, `user-name`, `logout`.
3. **`<main>`.** A moldura põe o conteúdo num `main#metis-conteudo`. Se a página trouxer um `<main>`, a moldura usa
   `div` e fica um `main` dentro de `div` (aceitável, mas evite): tire o `<main>` da página. Se o script consulta
   `document.querySelector('main')`, troque para o id da seção certa e diga no relatório.
4. **Nada na página fora da `<metis-shell>`** além dos `<script>` do fim. Diálogos e gavetas da página ficam dentro
   dela (a moldura move o conteúdo para a área principal; `.scrim` é `position: fixed`, então funciona).
5. **Regra de página fora de `@media` vence o celular do `metis.css`.** O `<style>` da página vem depois do
   `metis.css`; uma regra sem `@media` (ex.: `.toolbar .select { width: 190px }`) anula a regra de celular do arquivo
   central. Escreva a exceção também dentro de `@media (max-width: 860px)`. Mesma coisa com seletor mais forte que o
   do `metis.css` (ex.: `#lista td { height: auto }` vence `.table td`): confira no celular. Desde F0-I o `metis.css`
   já cuida do que mais gerava essa briga: `.btn`, `.input`, `.select`, `.tab` e `.check` têm 44 px mínimos no celular
   em qualquer lugar (não repita `min-height: 44px` na página), `.table td` cresce com o conteúdo (use `table--flow`
   para linhas longas) e avisos vazios somem sozinhos.
6. **Leitura de documento precisa de `largura="total"`** (`revisao_versao`, `revisao_orientador`, e o que mais tiver
   leitor de PDF ou `.leitor`). Sem isso o conteúdo fica preso em 1180 px.
7. **"SGTCA" visível vira "METIS"**: `<title>`, `h1`, textos de ajuda, mensagens (`"…desativada no METIS…"`).
   **Não mudam:** `window.Sgtca*` (`SgtcaNotifications`, `sgtcaAccountsReady`…), eventos `sgtca:*`, chaves de
   armazenamento (`sgtca-demo-session-v1`), esquema `sgtca` do banco, nomes de arquivo, cabeçalhos HTTP, códigos de
   erro do servidor. Se um teste procura um texto com "SGTCA", ajuste o teste para "METIS".
8. **CSP:** nenhum `<script>` embutido, nenhum `onclick=` etc., nenhuma fonte/ícone/imagem de fora. `style="…"`
   embutido é permitido mas evite (o objetivo é tirar). O console acusa violação: confira (seção 6).
9. **Sem emoji e sem ícone-letra.** 🔒, ✅, "S" de logotipo saem; estado vira `.chip`, ícone vem do sprite.
10. **`window.confirm`/`prompt`/`alert`** funcionam, mas a página-modelo troca `confirm` por diálogo. Se trocar,
    o fluxo vira assíncrono (`if (!await confirmar(…)) return;`) e o teste que fazia `confirm: () => true` precisa
    clicar no botão do diálogo. Se não der tempo, deixe o nativo e anote.
11. **Fins de linha.** Muitos arquivos do repositório são CRLF (`git ls-files --eol arquivo`). Edite preservando
    (ferramentas que regravam o arquivo inteiro podem converter tudo e gerar um diff de 100 %).
12. **Dois `.btn--primary`.** Só um por tela; os outros viram `.btn`. Em diálogo, o botão de confirmar é o primário
    do diálogo (vale).
13. **Erro atrás do diálogo.** Com diálogo aberto, a mensagem de erro geral da página fica atrás do fundo escuro.
    Ponha um `p.field__error[role=alert]` dentro do diálogo (modelo: `acc-edit-error` e `showError` em `accounts.js`).

---

## 6. Como verificar

1. **Testes da página** enquanto trabalha: `node --test tests/<pagina>-ui.test.js tests/<outros que citam a página>.test.js`
   (descubra com `grep -rln "<arquivo.html>\|<script.js>\|/<rota>" tests/`). Lembre de `tests/app.test.js`,
   `tests/frontend-api-only.test.js`, `tests/frontend-assets.test.js` e `tests/static-boundary.test.js`, que leem
   HTML e scripts.
2. **Suíte inteira** antes de entregar: `node --test "tests/*.test.js"` → 0 falhas.
3. **Varredura rápida do HTML:**
   ```sh
   grep -nE '<script>|<script type="module">|\son[a-z]+=|fonts\.googleapis|https?://' minha_pagina.html   # deve sair vazio
   grep -n 'SGTCA' minha_pagina.html                                                               # deve sair vazio
   grep -c '<metis-shell' minha_pagina.html                                                        # 1
   ```
4. **Demonstração local** na sua porta:
   ```sh
   node -e "require('./tests/helpers/site-preview.cjs').startDemoServer({ port: PORTA, reviewDemo: true })" &
   ```
   Use `http://127.0.0.1:PORTA` (não `localhost`: a CSP libera `connect-src` só para `127.0.0.1`). Senha de todas as
   contas fictícias: veja `PASSWORD` em `tests/helpers/site-preview.cjs`. Contas: `aluno@`, `campanha@`, `outro@`,
   `orientadora@`, `coordenacao@`, `acessos@` (todas `@example.test`). Entre pelo formulário de `/`
   (`#email-input`, `#password-input`, `#submit-btn`). Para trocar de conta, apague `localStorage` e `sessionStorage`
   e entre de novo.
   - Abra a página com **um perfil que tem o item** e **um que não tem** (deve aparecer o "sem acesso" da moldura,
     e a página não deve chamar a própria API).
   - Se a demonstração não tem o serviço da página (a de contas, por exemplo, responde 503), simule as respostas no
     navegador (`playwright-cli … run-code` com `page.route('**/api/…')`) e diga no relatório que simulou. Para o item
     aparecer no menu, a simulação de `/api/navigation` precisa acrescentá-lo em `menu`; apague antes as chaves
     `metis.navegacao.*` do `sessionStorage` (a moldura guarda o menu por 60 s).
5. **Capturas:** tema claro e escuro (`localStorage['metis.tema'] = 'light' | 'dark'` e recarregar) e celular
   390 × 844 (`playwright-cli resize 390 844`). Abra cada diálogo/estado vazio pelo menos uma vez. Guarde as capturas
   FORA do repositório (`/home/claude/metis/relatorios/<TAREFA>/`).
6. **Teclado:** Tab a partir do topo mostra "Pular para o conteúdo"; diálogos prendem o Tab, fecham com Esc e devolvem
   o foco para o botão que abriu.
7. **Console:** `playwright-cli … console` sem erros e sem "violates the following Content Security Policy".
   Erro de rede de serviço que a demonstração não tem (503) não é da página: anote.

---

## 7. Lista de conferência final (copie no relatório)

```
[ ] Cabeça padrão (charset, viewport, "· METIS" no title, favicon, metis-theme.js, metis.css); folhas antigas fora
[ ] <metis-shell atual="…" trilha="…"> conforme a tabela da seção 4 (largura="total" se leitor de documento)
[ ] Topo antigo, marca SGTCA, "Voltar ao início", nome do usuário, Sair, #profile-menu, <main> próprio: fora
[ ] Scripts no fim: supabase.js → metis-shell.js → (notifications.js) → auxiliares → script da página
[ ] Script usa window.metis.cliente / window.metis.pronto; sem /api/config, sem createClient, sem SgtcaProfileMenu
[ ] semAcesso respeitado (não chama a API quando a moldura esconde a página)
[ ] Todos os ids lidos por scripts e testes preservados (lista do passo 1 conferida)
[ ] Nenhum id metis-* nem do painel de avisos repetido
[ ] Classes trocadas pela tabela da seção 3; um só .btn--primary; estado em .chip; vazio em .empty; carregando em .skel
[ ] <style> da página só com arranjo e tokens; exceções de celular dentro de @media (max-width: 860px)
[ ] Nenhum <script> embutido, on*=, recurso externo; "SGTCA" visível trocado por "METIS"; nomes técnicos intactos
[ ] Fins de linha preservados (git diff sem reescrever o arquivo inteiro)
[ ] Testes da página passando; casos novos para window.metis; nenhum caso apagado
[ ] Suíte inteira: 0 falhas
[ ] Vista na demonstração com perfil com acesso e sem acesso; claro, escuro, 390 × 844; diálogos abertos
[ ] Console sem erro e sem violação de CSP
```

**O que escrever no relatório** (formato do BRIEF-COMUM): as páginas migradas com `atual`/`trilha` usados; os ids que
você conferiu e algum que precisou mudar (não deveria); o que mudou em cada script (antes/depois em uma linha); testes
ajustados e casos novos; contagem exata da suíte; o que conferiu no navegador e o caminho das capturas; o que simulou;
classes que faltaram no `metis.css` (nome + uso) e o `<style>` provisório que usou; qualquer `atual` escolhido por
dúvida; erros de console que não são da página.
