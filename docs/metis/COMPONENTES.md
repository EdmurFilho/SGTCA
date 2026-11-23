# Componentes do METIS — índice rápido

Fonte única: `public/metis.css` (servido em `/assets/metis.css`). Regras de uso: `DESIGN.md` da proposta.
Página nova usa só estas classes; CSS próprio da página fica para o arranjo interno (grades, larguras de coluna).
Cor, espaço, raio e tipo sempre por token (`var(--…)`); o tema escuro (`data-theme="dark"`) e a densidade
compacta (`data-density="compact"`) já estão cobertos pelos componentes.

## Ícones

```html
<svg class="i" aria-hidden="true"><use href="/assets/metis-icons.svg#check"/></svg>
```

Tamanhos: `.i` 18 px, `.i--sm` 16, `.i--lg` 22. Ícone sempre com texto; sozinho só em botão com `aria-label`.
Nomes disponíveis (98):

`activity` `archive` `arrow-left` `arrow-right` `arrow-up-right` `award` `badge-check` `bell` `book-open` `calendar`
`calendar-clock` `calendar-days` `camera` `chart-column` `check` `chevron-down` `chevron-left` `chevron-right`
`chevrons-up-down` `circle` `circle-check` `circle-dot` `circle-help` `clipboard-check` `clock` `columns-2` `command`
`copy` `corner-down-left` `crop` `database` `download` `ellipsis` `external-link` `eye` `file-check-2` `file-text`
`file-up` `files` `flag` `folder-open` `funnel` `graduation-cap` `grip-vertical` `history` `hourglass` `house` `image`
`image-up` `inbox` `info` `key-round` `layout-dashboard` `library` `link` `list-checks` `list-filter` `lock` `log-out`
`mail` `maximize` `megaphone` `menu` `message-circle` `message-square` `monitor` `moon` `notebook-pen` `panel-left`
`paperclip` `pencil` `play` `plus` `quote` `refresh-cw` `rotate-ccw` `rotate-cw` `scale` `search` `send` `server`
`settings` `shield-check` `sliders-horizontal` `smartphone` `square-pen` `star` `sun` `timer` `trash-2` `triangle-alert`
`upload` `user` `user-plus` `users` `x` `zoom-in` `zoom-out`

Não há `home`: o ícone de Início é `house`.

## Base e tipo

| Classe | Para que serve | Exemplo |
|---|---|---|
| `.h-display` / `.h-page` / `.h-sec` / `.h-sub` | manchete de estado (1 por tela) / título de página / título de seção / subtítulo | `<h1 class="h-page">Contas</h1>` |
| `.lead` / `.muted` / `.ink-2` / `.label` | texto de leitura (62 ch) / metadado / apoio / rótulo | `<p class="muted">há 2 dias</p>` |
| `.num` | algarismos tabulares (notas, datas, contagens) | `<span class="num">8,5</span>` |
| `.sr-only` | só para leitor de tela | `<span class="sr-only">Ações</span>` |
| `.skip-link` | "Pular para o conteúdo": aparece só com foco | `<a class="skip-link" href="#conteudo">Pular para o conteúdo</a>` |

## Moldura e arranjo

| Classe | Para que serve | Exemplo |
|---|---|---|
| `.app` > `.rail` + `.main` | moldura (a `<metis-shell>` monta) | — |
| `.rail__item[aria-current="page"]` | item atual da barra lateral (barra inclinada) | `<a class="rail__item" aria-current="page">` |
| `.rail__note` | aviso de várias linhas na barra lateral, com botão compacto | `<div class="rail__note">Menu indisponível.<button class="btn">Tentar de novo</button></div>` |
| `.menu-perfil` (+ `.pop`) | menu da conta; fixo, abre do pé da barra lateral | `<div class="pop menu-perfil">…</div>` |
| `.page` > `.page__head` + `.page__actions` | conteúdo com título e **uma** ação principal (no celular, largura total) | `<div class="page__head"><h1 class="h-page">Contas</h1><div class="page__actions"><button class="btn btn--primary">Criar conta</button></div></div>` |
| `.grid--2/--3/--main`, `.stack(--sm/--lg)`, `.row(--between/--wrap)` | grades e pilhas simples | `<div class="grid grid--main">` |

## Controles

| Classe | Para que serve | Exemplo |
|---|---|---|
| `.btn` + `--primary` `--ghost` `--danger` `--danger-soft` `--sm` `--lg` `--block` | botão; um `--primary` por tela; `--danger-soft` = perigo secundário (contorno) | `<button class="btn btn--danger-soft">Desativar conta</button>` |
| `.iconbtn` | botão só de ícone (exige `aria-label`); `[disabled]` apagado | `<button class="iconbtn" aria-label="Fechar">…</button>` |
| `.field` + `.label` + `.input`/`.select`/`.textarea` + `.field__hint`/`.field__error` | campo com rótulo acima e erro embaixo | `<div class="field"><label class="label" for="e">E-mail</label><input class="input" id="e"></div>` |
| `.input-group` | campo com ícone à esquerda | `<div class="input-group"><svg class="i">…</svg><input class="input"></div>` |
| `.campo-senha` | senha com botão Mostrar dentro | `<div class="campo-senha"><input class="input" type="password"><button type="button">Mostrar</button></div>` |
| `.codigo` | seis caixas do código de verificação | `<div class="codigo"><input class="input" inputmode="numeric" maxlength="1">…×6</div>` |
| `.check` / `.switch` | caixa de seleção / interruptor | `<label class="check"><input type="checkbox">Lembrar</label>` |
| `.range` | controle deslizante (`--p` = % preenchido) | `<input class="range" type="range" style="--p:40%">` |
| `.picker` > `.picker__list` > `.picker__opt` (+ `.picker__more`) | seletor de pessoa/turma no lugar de identificador | `<div class="picker"><input class="input"><div class="picker__list" role="listbox"><div class="picker__opt" role="option">…</div><p class="picker__more">Mais 12: continue digitando</p></div></div>` |
| `.seg` (+ `.num` dentro do botão) | filtro curto segmentado | `<div class="seg"><button aria-pressed="true">Todos <span class="num">8</span></button></div>` |
| `.tabs` > `.tab[aria-selected]` | abas | `<div class="tabs" role="tablist"><button class="tab" aria-selected="true">Resumo</button></div>` |

## Conteúdo

| Classe | Para que serve | Exemplo |
|---|---|---|
| `.card` (+ `__head` `__body` `__foot`) | cartão único; `a.card` levanta no hover | `<section class="card"><div class="card__head"><h2 class="h-sec">Prazos</h2></div>…</section>` |
| `.sec__head` | cabeçalho de seção (título + contagem/ação) em cartão ou gaveta | `<div class="sec__head"><h3 class="h-sub">Foto</h3><span class="conta">1 de 1</span></div>` |
| `.conta` | contador discreto | `<span class="conta">30 de 60</span>` |
| `.chip` + `--ok` `--warn` `--danger` `--action` `--advance` `--plain` | estado: ponto + palavra | `<span class="chip chip--ok">Ativa</span>` |
| `.ok-text` | confirmação em texto (ícone verde + palavra) em coluna de tabela | `<span class="ok-text"><svg class="i i--sm">…#shield-check</svg>Ativa</span>` |
| `.trilha` / `.trilha--mini` / `.etapa` | Trilha das 6 etapas / miniatura / miniatura + nome em lista | `<span class="etapa"><span class="trilha--mini"><i class="d"></i><i class="c"></i><i></i>…</span>Produção</span>` |
| Trilha acessível (F1-A) | `<ol class="trilha" aria-label="Etapas do seu trabalho">`; cada `li.trilha__step` (`.is-done`/`.is-current` + `aria-current="step"`) traz `span.trilha__bar[aria-hidden]`, nome, `.trilha__meta` e `<span class="sr-only">, etapa atual</span>` (ou concluída / a fazer): o estado é dito em texto. Atraso da animação vem do `nth-child`, sem `style`. Miniatura: `.trilha--mini[aria-hidden]` sempre ao lado do nome da etapa em texto. Montagem em `public/home.js` (`desenharTrilha`, `trilhaMini`) | — |
| `.meter` (`--ok` `--warn`) / `.progresso` | barra de progresso / progresso com rótulo | `<div class="meter"><i style="--v:40%"></i></div>` |
| `.stat` (`__value` `__label`) | número em destaque | `<div class="stat"><span class="stat__value">86</span><span class="stat__label">trabalhos</span></div>` |
| `.bars` > `.bars__col` (`.is-here` `.is-zero`) | gráfico por etapa; `--max` no `.bars`, `--n` em cada coluna | `<ol class="bars" style="--max:61"><li class="bars__col" style="--n:4"><div class="bars__plot"><span class="bars__value">4</span><span class="bars__bar"></span></div><p class="bars__name">Tema</p></li></ol>` |
| `.callout` (+ `--warn` `--danger` `--ok` `--advance`) | aviso em linha (máx. 1 por tela) | `<div class="callout callout--warn"><svg class="i">…</svg><p>…</p></div>` |
| `.empty` (+ `__mark`) | estado vazio com próximo passo | `<div class="empty"><div class="empty__mark"><i></i><i></i><i></i></div><h3>Nenhuma conta</h3><p>…</p><button class="btn btn--primary">…</button></div>` |
| `.skel` | esqueleto de carregamento | `<div class="skel" style="height:16px;width:40%"></div>` |
| `.feed` > `.feed__item` (`__icon` `__time`) | atividade em frase | `<div class="feed__item"><span class="feed__icon">…</span><p>…</p><time class="feed__time">9h</time></div>` |
| `.list` > `.list__item` (`__main`) | lista clicável dentro de cartão | `<a class="list__item" href="…"><span class="list__main">…</span></a>` |
| `.todo` (`__box`) | pendência ("o que fazer agora") | `<div class="todo"><span class="todo__box"></span><p>Enviar a versão 3<small>até 21 nov</small></p><a class="btn btn--sm">Enviar</a></div>` |
| `.prazo` (`__dia`) | prazo com o dia em destaque | `<div class="prazo"><p class="prazo__dia num">21<small>nov</small></p><p>Entrega da versão 3</p></div>` |
| `.fila` (`__top` `__foot` `__w`) | revisão na fila do orientador | `<div class="fila"><span class="avatar">LA</span><div><div class="fila__top">…</div><p class="fila__w">…</p></div></div>` |
| `.msgitem` (`__top` `__t` `__txt`) | mensagem recente, prévia de 2 linhas | `<a class="msgitem" href="…"><span class="avatar avatar--sm">RV</span><div><div class="msgitem__top"><strong>Renato</strong><span class="msgitem__t muted">9h</span></div><p class="msgitem__txt">…</p></div></a>` |
| `.attn` (`__n`) | ponto de atenção: número, texto, estado, ação | `<div class="attn"><span class="attn__n">4</span><p>Sem orientador<small>…</small></p><span class="chip chip--warn">Atrasado</span><a class="btn btn--sm">Ver</a></div>` |
| `.dl` | termo e valor lado a lado (gavetas) | `<dl class="dl"><dt>Vagas</dt><dd>12</dd></dl>` |
| `.deflist` | uma linha por item, com divisória (resumos) | `<dl class="deflist"><div><dt>Nome</dt><dd>TCA 2026</dd></div></dl>` |
| `.ficha` | dados curtos em 4 colunas (2 no celular) | `<dl class="ficha"><div><dt>Ano</dt><dd>2025</dd></div>…</dl>` |
| `.citar` | referência ABNT para copiar | `<div class="citar"><span class="label">Formato ABNT</span><p>…</p><button class="btn btn--sm">Copiar</button></div>` |
| `.filtro` (`__op` `__n`) | grupo de filtros em lista lateral | `<fieldset class="filtro"><legend>Área</legend><label class="check filtro__op"><input type="checkbox"><span>Humanas</span><span class="filtro__n muted">12</span></label></fieldset>` |
| `.work` (`__spine` `__main` `__title` `__meta` `__dot` `__abs` `__acts`) | trabalho do acervo como cartão-linha | `<article class="card work"><div class="work__spine"><i></i><span>2025</span></div><div class="work__main">…</div><div class="work__acts">…</div></article>` |
| `.avatar` (`--sm` `--lg` `--b..--e`) | iniciais em círculo | `<span class="avatar">JP</span>` |
| `.retrato` (`--sm` 44, `--md` 56, `--xl` 120, `--redondo`) | foto do orientador; sem tamanho ocupa a largura (cartão). Iniciais em `<span aria-hidden="true">`, escondidas quando há `<img>` | `<div class="retrato retrato--sm"><img src="…" alt=""><span aria-hidden="true">RV</span></div>` |
| `.ori` (`__id` `__nome` `__disc` `__interesse` `__rodape` `__vagas` `__chip` `__star` `__go`, `--link`, `.is-esgotado`) | cartão de orientador na inscrição; `.ori__go` torna o cartão todo clicável | `<article class="ori"><div class="retrato">…</div><div class="ori__id"><h3 class="ori__nome">…</h3></div><div class="ori__rodape"><a class="btn ori__go">Ver</a></div></article>` |
| `.mini` (`__txt` `__star` `__go`) | o mesmo orientador em linha ("Minha lista") | `<div class="mini"><div class="retrato retrato--sm">…</div><div class="mini__txt">…</div></div>` |
| `.star` | estrela de guardar (cheia com `aria-pressed="true"` no botão) | `<button class="ori__star" aria-pressed="false" aria-label="Guardar"><svg class="i star">…#star</svg></button>` |
| `.fotobox` (`.tem-foto` `.is-sobre`, `__txt` `__acoes`) | envio de foto: mesma caixa com e sem foto | `<div class="fotobox"><div class="retrato retrato--xl">…</div><div class="fotobox__txt"><p>…</p><div class="fotobox__acoes">…</div></div></div>` |
| `.membros` > `.membro` | composição da banca | `<div class="membros"><div class="membro"><span class="avatar">RV</span><span>Renato<small>Orientador</small></span></div></div>` |

## Formulários, listas e utilitários (consolidação F0-I)

| Classe | Para que serve | Exemplo |
|---|---|---|
| `.form-grid` (`--3`, `--end`, filho `.wide`) | grade de campos: 2 colunas (3 com `--3`); `.wide` ocupa a linha; `--end` alinha pelo pé; 1 coluna no celular | `<form class="form-grid"><div class="field">…</div><div class="field wide">…</div></form>` |
| `.form-narrow` (`--md`) | formulário que não estica: 30 rem (`--md` 36 rem); sem limite no celular | `<form class="card__body stack form-narrow">` |
| `.actions` (`--form`) | fileira de botões com quebra; `--form` é o rodapé de um formulário (mais respiro) | `<div class="actions"><button class="btn btn--primary">Salvar</button><button class="btn">Cancelar</button></div>` |
| `.chips` (`--tight`) | fileira de `.chip` | `<div class="chips"><span class="chip">A</span></div>` |
| `.search-row` (`--narrow`) | campo + botão de busca na linha; o botão ocupa a largura no celular | `<form class="search-row"><div class="field">…</div><button class="btn">Buscar</button></form>` |
| `.field__ok` | confirmação em verde, irmã de `.field__error` (ícone + frase) | `<p class="field__ok" role="status"><svg class="i i--sm">…#circle-check</svg>Salvo</p>` |
| `.mono` (`--lg`, `--sm`) | texto monoespaçado (senha temporária, chave manual, variável de fórmula); quebra em qualquer ponto | `<code class="mono mono--lg">k3m9-…</code>` |
| `.link-button` | botão com aspecto de link, dentro de frase | `<button class="link-button" type="button">Cancelar</button>` |
| `.btn-spinner` | giro dentro do `.btn` quando o botão tem a classe `loading` (o rótulo vai em `.btn-label`) | `<button class="btn loading"><span class="btn-spinner" aria-hidden="true"></span><span class="btn-label">Enviar</span></button>` |
| `.carregando` | bloco de esqueletos para o carregamento da página | `<div class="carregando" aria-live="polite"><div class="skel"></div><div class="skel"></div></div>` |
| `.toast-stack` | pilha de `.toast` no canto (acima da barra de abas no celular); `.toast--error` para falha | `<div class="toast-stack" aria-live="assertive"></div>` |
| `.card-grid` (`--wide`) + `.card--item` | lista de cartões de campanha/projeto (260 px; `--wide` 280) e o cartão de item, com `h3` já no tamanho certo | `<div class="card-grid"><article class="card card--item"><h3>Campanha</h3>…</article></div>` |
| `.crit-row` (`--var`, `__var`) | linha de critério: nome, descrição, peso, remover; `--var` acrescenta variável e ordem | `<div class="crit-row">…</div>` |
| `.offer-list` > `.offer-card` (`.offer-heading`) | oferta escolhível com radio; fica roxa quando marcada | `<label class="card offer-card"><input type="radio"><span>…</span></label>` |
| `.file-row` | linha de arquivo (nome, tamanho, ações) | `<li class="file-row">…</li>` |
| `.pdf-toolbar`, `.pdf-canvas-scroll`, `.pdf-search` | leitor de PDF: barra, folha com rolagem (papel branco nos dois temas) e busca na página; dentro de `.leitor`, a folha é `.leitor__mesa.pdf-canvas-scroll` | `<div class="pdf-toolbar">…</div><div class="pdf-canvas-scroll"><canvas></canvas></div>` |
| `.n-unread`, `.n-card`, `.n-empty`, `.n-filter` | painel de avisos criado por `notifications.js` | — |
| `.review-comments` (+ `.comment-*`) | comentários de orientação da revisão (criados por `review-comments.js`) | — |
| `.document-preparations` | envios em preparação do painel do aluno (criados por `document-preparations.js`) | — |
| `.table--flow`, `.table-wrap--scroll` | tabela com linhas de conteúdo longo ou várias ações: alinha no topo e quebra palavra; rolagem lateral | `<table class="table table--flow">` |
| `.stepper--inline` | passos na horizontal e compactos ("1 Senha · 2 Código") | `<ol class="stepper stepper--inline">…</ol>` |
| `.entrar` > `.noite` + `main.acesso` (`__box`, `__logo`, `__lead`, `__nota`, `__topo`, `__ativar`, `__qr`, `__acoes`, `--compacto`) | tela de entrada e de verificação em duas etapas (sem moldura) | veja `index.html` e `mfa.html` |

Regras globais que valem sem classe: `.callout`, `.field__error`, `.field__ok`, `.muted` e `[role="status"]`/`[role="alert"]`
vazios ficam `display: none`; no celular (até 860 px) `.btn`, `.input`, `.select`, `.tab` e `.check` têm 44 px mínimos
(dentro de `.toolbar` e de diálogos já eram 44); `.tabs` rola de lado quando não cabe; `.table td` cresce com o conteúdo.

## Tabelas e assistentes

| Classe | Para que serve | Exemplo |
|---|---|---|
| `.table-wrap` > `.toolbar` + `.table` + `.pager` | tabela de dados | `<section class="table-wrap"><div class="toolbar">…</div><table class="table">…</table><div class="pager">…<div class="pager__nav">…</div></div></section>` |
| `.toolbar__end` | grupo à direita da barra (exportar, densidade) | `<div class="toolbar__end"><button class="btn">Exportar</button></div>` |
| `.bulkbar` (+ `.bulkbar__end`) | barra de seleção em massa (troca a `.toolbar`) | `<div class="bulkbar"><span>3 selecionadas</span><div class="bulkbar__end"><button class="btn">Desativar</button></div></div>` |
| `.table .c-check`, `.table__person` + `.person__txt`, `.t-right`, `.t-min` | coluna de seleção, pessoa com avatar, alinhamentos | `<td class="table__person"><span class="avatar">RV</span><span class="person__txt"><a>Renato</a><small>…</small></span></td>` |
| `.table--stack` (+ `td[data-label]`) | no celular cada linha vira bloco, rótulo acima do valor | `<table class="table table--stack"><td data-label="Sala">12</td>` |
| `.stepper` > `.stepper__step` (`.is-done` `.is-current`, `__n`, `small` = subtítulo) | passo a passo | `<a class="stepper__step is-current"><span class="stepper__n">2</span><span>Prazos<small>datas e horários</small></span></a>` |
| `.wizard` (`__steps` `__aside` `__count`, `.is-review`) | assistente: passos, formulário, resumo | `<div class="wizard"><nav class="wizard__steps"><ol class="stepper">…</ol><p class="wizard__count">Passo 2 de 5</p></nav><form class="card">…</form><aside class="wizard__aside">…</aside></div>` |
| `.formbar` (`__spacer`) | rodapé preso ao pé do formulário longo | `<div class="formbar"><button class="btn btn--ghost">Voltar</button><span class="formbar__spacer"></span><button class="btn btn--primary">Continuar</button></div>` |
| `.orients` > `.orients__head` + `.orient` (`__who` `__f`) | lista editável de orientadores com vagas | `<div class="orients"><div class="orients__head">…</div><div class="orient"><div class="orient__who">…</div><div class="orient__f">…</div><button class="iconbtn">…</button></div></div>` |

## Documento e avaliação

| Classe | Para que serve | Exemplo |
|---|---|---|
| `.leitor` (`__bar` `__grupo` `__pag` `__zoom` `__div` `__busca` `__mesa`, `.is-v1`) | leitor de documento: barra + mesa | `<section class="card leitor"><div class="leitor__bar">…</div><div class="leitor__mesa"><article class="folha">…</article></div></section>` |
| `.folha` (+ `--compacta`, `__cabeca`, `__pe`) | página de papel, branca nos dois temas | `<article class="folha" lang="pt-BR"><div class="folha__cabeca"><span>Título</span><span>Versão 2</span></div><h2>1 Introdução</h2><p>…</p><p class="folha__pe">3</p></article>` |
| `.trecho` (`__n`, `.is-sel`) | trecho marcado com o número da correção | `<mark class="trecho is-sel"><span class="trecho__n">1</span>…</mark>` |
| `.diff` (`__cols` `__col`, `del`/`ins`) | comparação entre versões | `<section class="card leitor diff"><div class="diff__cols"><div class="diff__col">…<del>…</del></div><div class="diff__col">…<ins>…</ins></div></div></section>` |
| `.painel` (`__head` `__alca` `__lista`) | painel de correções; no celular, folha inferior com alça | `<aside class="painel"><button class="painel__alca" aria-label="Expandir"></button><div class="painel__head">…</div><div class="painel__lista">…</div></aside>` |
| `.parecer` (`__texto`) | parecer geral recolhível | `<details class="card parecer" open><summary>…</summary><p class="parecer__texto">…</p></details>` |
| `.corr` (`__head` `__n` `__trecho` `__msg` `__quem` `__acoes` `__resp`, `.is-sel` `.is-done`) | cartão de correção como conversa | `<article class="card corr"><div class="corr__head"><span class="corr__n">1</span>…</div><blockquote class="corr__trecho">…</blockquote>…</article>` |
| `.crit` (`__head` `__n` `__peso` `__desc` `__nota`) + `.regua` | critério de rubrica com régua de nota (`button.is-int/.is-on/.is-val`) | `<fieldset class="crit"><div class="crit__nota"><input class="input"><div class="regua"><button class="is-int"><span>0</span></button>…</div></div></fieldset>` |

## Camadas flutuantes

| Classe | Para que serve | Exemplo |
|---|---|---|
| `.scrim` | fundo escurecido de diálogo/gaveta/folha | `<div class="scrim" hidden>…</div>` |
| `.dialog` (`__head` `__body` `__foot`) | confirmar; no celular, botões em largura total | `<div class="dialog" role="dialog" aria-modal="true" tabindex="-1">…</div>` |
| `.drawer` (`--wide`) + `__head` `__body` (`--leitura`) `__foot` (`--nota`) | gaveta para ver/editar sem sair da lista. `__body` separa seções por 24; `--leitura` para texto corrido; `__foot--nota` para rodapé informativo | `<aside class="drawer" role="dialog"><div class="drawer__head"><div>…</div><button class="iconbtn" aria-label="Fechar">…</button></div><div class="drawer__body"><section>…</section></div><div class="drawer__foot"><button class="btn btn--primary">Salvar</button></div></aside>` |
| `.sheet` (`__head` `__body`) | folha inferior do celular ("Mais"); itens `.menu__item` com 44 px | `<div class="sheet" role="dialog"><div class="sheet__head"><strong>Mais</strong><button class="iconbtn" aria-label="Fechar">…</button></div><div class="sheet__body"><a class="menu__item">Agenda</a></div></div>` |
| `.pop` > `.menu__item` (`--danger`, `[aria-current="page"]`/`.is-current`) + `.menu__sep` | menu suspenso; item atual em roxo | `<div class="pop" role="menu"><a class="menu__item" aria-current="page">Meus dados</a></div>` |
| `.palette` (`__input` `__list` `__group` `__opt` `__foot`) | paleta de comandos (Ctrl K); `__list` rola em 50vh | `<div class="palette"><div class="palette__input">…</div><div class="palette__list"><div class="palette__opt" aria-selected="true">…</div></div></div>` |
| `.toast` | aviso passageiro (no celular, acima da barra de abas) | `<div class="toast" role="status">Versão 3 enviada <button>Desfazer</button></div>` |
| `.dialog--recorte` em `.scrim--top` + `.recorte` (`__palco` `__zoom` `__previa`), `.previa-cartao`, `.previa-linha` | recorte de foto por cima da gaveta; palco sempre escuro | `<div class="scrim scrim--top"><div class="dialog dialog--recorte"><div class="dialog__body"><div class="recorte"><div class="recorte__palco" tabindex="0"><canvas></canvas></div><div class="recorte__zoom"><input class="range" type="range"></div><div class="recorte__previa">…</div></div></div></div></div>` |
| `.dialog--guia` em `.scrim--top` (`.guia__passo`, `.guia__pontos`, `.guia__pular`) | primeiro acesso guiado (`public/metis-guia.js`): diálogo de poucos passos, foco preso, Esc fecha, movimento só em `no-preference`; "Pular guia" à esquerda | `<div class="scrim scrim--top"><div class="dialog dialog--guia" role="dialog" aria-modal="true" aria-labelledby="guia-titulo" tabindex="-1"><div class="dialog__head"><p class="guia__passo">Passo 1 de 4</p><h2 id="guia-titulo">…</h2></div><div class="dialog__body"><p>…</p><ol class="guia__pontos"><li aria-current="step"></li></ol></div><div class="dialog__foot"><button class="btn btn--ghost guia__pular">Pular guia</button><button class="btn btn--primary">Próximo</button></div></div></div>` |

## Fase 1 — aluno e orientador (consolidação F1-L)

Seção 5c do `metis.css`. Só tokens; claro, escuro e compacto já valem. As regras de celular (≤ 860 px) ficam no fim da seção.

| Classe | Para que serve | Exemplo |
|---|---|---|
| `.painel--aba` | o `.painel` como aba no celular (sem folha inferior, sem alça). Use junto de `.rev-tabs` e `[data-aba-oculta]` | `<aside class="painel painel--aba" role="tabpanel">` |
| `.rev` > `.rev-head` (`__meta`), `.rev-tabs`, `.ws` (`--largo` = painel de 440 px), `.leitor__vazio`, `.leitor__corpo` | mesa de revisão do aluno e do orientador: cabeçalho, abas do celular, leitor + painel | `<div class="ws ws--largo"><section class="card leitor">…</section><aside class="painel painel--aba">…</aside></div>` |
| `.painel__filtro` + `.seg--cheio` | filtro do painel; no celular o `.seg` ocupa a linha | `<div class="seg seg--cheio" role="group">…</div>` |
| `.seg` (celular) | rola de lado dentro dele e tem botões de 44 px | — |
| `.tab[aria-current="page"]` | aba que é link: mesmo sublinhado do `aria-selected` | `<nav class="tabs tabs--solta"><a class="tab" aria-current="page" href="/calendar">Agenda</a></nav>` |
| `.tabs--solta` | espaço de 20 px abaixo das abas | — |
| `.agenda` > `.prazo` (chip à direita; no celular, abaixo do texto), `.agenda-mes` (`.card__head` com mês e contagem), `.agenda-barra`, `.agenda-esq` | agenda e Meus prazos | `<section class="agenda-mes card"><div class="card__head"><h2>Novembro</h2><span class="conta">3 prazos</span></div>…</section>` |
| `.msg-day`, `.message` (`.mine`, `.seq`) + `.author` `.content` `.time` | separador de dia e bolhas de conversa | `<p class="msg-day">Hoje</p><div class="message mine"><p class="content">Oi</p></div>` |
| `.envio__zona` (`.is-sobre`, `.tem-arquivo`) `__icone` `__txt` `__titulo` `__arquivo` `__input` `__progresso` `__acoes` `__sub` | zona de envio de PDF (aceita arrastar); o input real fica focável fora da vista | veja `dashboard_aluno.html` |
| `.meter--indef` | barra de progresso sem fim conhecido (animada; parada com movimento reduzido) | `<div class="meter meter--indef" aria-hidden="true"><i></i></div>` |
| `.conferencia` (`__estado`) | lista de conferência antes de confirmar a versão | — |
| `.grade`, `.secao` (`__head`), `.filtros` (`__busca` `__so`), `.minis` (`__vazio`), `.escolhido`, `.aviso-lista` | inscrição: grade de cartões de orientador (4, 3 e 2 colunas), filtros, "sua lista" | veja `campanhas.html` |
| `.espera` (`__rel` `__g` `__sep` `__data`), `.como` (`__n`) | tela de espera com relógio e "como funciona" | — |
| `.feito` (`__linha` `__prox` `__acoes`), `.comprovante` (`__acoes`) | comprovante da inscrição; a impressão sai em preto sobre branco, sem menu | — |
| `.parecer__texto` `__motivo` `__hist` `__corpo` `__nota`, `.history-entry`, `.visto-aviso` (`.is-pendente`) | parecer geral e aviso de visto pelo aluno | — |
| `.corr__erro`, `.corr__resp`, `.corr-nova` (`.is-inline`), `.rc` `.rc-*` | cartão de correção e editor de comentários do orientador (`review-comments.js`) | — |
| `.salvos` `__pop` `__lista` `__linha` `__usar` `__pe` … | menu de comentários salvos (`saved-comments.js`) | — |
| `.menu__item--multi` | item de menu de várias linhas: cresce com o texto (34 px no mínimo, 44 no celular) | `<button class="menu__item menu__item--multi">Frase longa…</button>` |
| `.table--bloco` | no celular a tabela vira blocos: sem cabeçalho, linha com borda, célula sem padding. A página decide o arranjo da linha (`grid`, `flex`) | `<table class="table table--bloco">` |
| `.orient-hero`, `.orient-grade` | Início do orientador: abertura sem cartão e fila + prazos lado a lado | — |
| `.retrato` | as iniciais somem quando há `<img>`, `<canvas>` ou `.tem-foto` | — |
| `h1/h2/h3[tabindex="-1"]` | título que recebe o foco ao mudar de estado: sem anel (controles mantêm o foco visível) | — |

Celular: o topo (`.searchbtn`, `.iconbtn`, avatar) tem alvos de 44 px; `.card__head > a`, `.sec__head > a` e `.link-button` também; os rótulos da barra de abas têm 12 px.
Removido: `.review-comments` (a classe não era aplicada em nenhum lugar). Os `.comment-*` continuam: o `review-comments.js` os usa.
