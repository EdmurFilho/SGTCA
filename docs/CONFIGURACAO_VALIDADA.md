# Configuração validada

> **Atualização editorial em 02/11/2026.** **Atualização de escopo:** valores de auditoria de dependências e testes registrados acima são da data da execução e não devem ser apresentados como resultado atual. Configuração local validada não comprova runtime/infraestrutura de produção, TLS ou demais itens de liberação. Consulte o [estado atual](./ESTADO_ATUAL_SGTCA.md).


Data da evidência: 11/09/2026. Este registro documenta a validação local da configuração P7/A09 autorizada no escopo de desenvolvimento local. Não é certificação legal, homologação externa nem declaração de que os riscos da diretriz estejam resolvidos.

## Alterações efetivas

`src/config.js` passou a validar a string inteira de `PORT`, `TRUST_PROXY` e `MAX_UPLOAD_BYTES`, rejeitando prefixos, sufixos, NaN, tipos não textuais e valores fora dos limites. O limite de upload agora é de 1 MiB a 15 MiB, inclusive. Defaults são usados somente quando a variável está ausente ou vazia conforme o contrato local.

`SERVE_STATIC` aceita somente `true` ou `false`; valores desconhecidos não são convertidos silenciosamente em `false`. `HOST` aceita topologias usuais, incluindo loopback, `0.0.0.0`, IPv6 e nomes internos razoáveis.

URLs rejeitam credenciais, consulta e fragmento. Em produção, `SUPABASE_URL` e cada `CORS_ORIGIN` exigem HTTPS; CORS exige origem explícita sem caminho. `SUPABASE_URL` e a URL interna preservam caminho-base suportado pelo cliente Supabase. URL interna HTTP aceita somente `localhost`, loopback literal (incluindo `[::1]`) ou IPv4 RFC1918 literal; HTTPS aceita host válido.

Mensagens de erro não ecoam credenciais nem tokens. `.env.example` foi alinhado ao limite de 15 MiB e à exigência de HTTPS público.

## Evidências executadas

- `node --test tests/config.test.js`: 17 testes passaram, 0 falharam. Inclui defaults ausente/vazio, limites de 1 MiB e 15 MiB, 15 MiB + 1, tipos inválidos, URLs, CORS, HTTP interno permitido/negado, IPv6 `[::1]`, HOST e não vazamento de segredo.
- `pnpm audit --prod --json`: 0 vulnerabilidades info/low/moderate/high/critical; 95 dependências de produção e 3 opcionais reportadas pelo auditor.
- Teste sintético de query malformada, executado com Express: `node -e "const express=require('express'); const app=express(); app.get('/',(req,res)=>res.json(req.query)); const server=app.listen(0,'127.0.0.1',async()=>{try{const port=server.address().port; const response=await fetch('http://127.0.0.1:'+port+'/?a=%ZZ&b%5Bfoo%5D=x'); console.log(response.status, await response.text());} finally{server.close();}});"` retornou `200 {"a":"%ZZ","b":{"foo":"x"}}`. Isso verifica tolerância do parser sintético e não comprova segurança de serviço real.

O comando `node --test "tests/*.test.js"` foi executado durante trabalho paralelo e retornou 102 passagens e 4 falhas. As falhas observadas, fora do escopo desta alteração de configuração/dependência, foram:

- `tests/active-accounts.test.js:56`, “contas ativas conservam os 22 métodos e a API pública do perfil”: `supabaseAdmin.from(...).select(...).in is not a function`.
- `tests/active-accounts.test.js:134`, “HTTP real + serviço real recusam token válido de conta inativa em todas as rotas de domínio”: rota `PUT .../versoes/.../revisao` retornou 400 em vez de 403.
- `tests/app.test.js:376`, “parecer do professor usa identidade do token e parâmetros validados”: retornou 400 em vez de 200.
- `tests/validation.test.js:103`, “validação de parecer exige texto e estado booleano”: rejeitou a versão de controle com `A versão de controle do parecer é inválida`.

Essas falhas ocorreram com alterações concorrentes de pareceres/contas ativas; não há evidência nesta execução para atribuí-las ao endurecimento de configuração. Atribuição de baseline deve ser feita em uma revisão isolada.

## Dependência e compatibilidade

O `package.json` já continha alterações locais de `pg@8.23.0` e dos scripts de teste antes desta etapa; elas foram preservadas. O lockfile foi regenerado para resolver `qs@6.16.0`, correção aplicada por `pnpm-workspace.yaml`, formato efetivo para pnpm 11.19.0; a chave `pnpm.overrides` em `package.json` foi descartada porque o pnpm informou que não a lê nessa versão.

As incompatibilidades deliberadas são: produção sem CORS HTTPS explícito falha ao iniciar; URLs públicas HTTP deixam de ser aceitas em produção; origens CORS com caminho, consulta, fragmento ou credenciais falham; uploads acima de 15 MiB falham; entradas numéricas e booleanas malformadas falham. Desenvolvimento/teste continua aceitando localhost HTTP e defaults locais.

## Limitações e pendências

Nenhum `.env` real, banco real, Supabase, Storage, proxy externo ou serviço de produção foi acessado. A auditoria de dependências confirma o estado do registry no momento da consulta, mas não demonstra ausência de exploração no fluxo da aplicação. O teste de query usa um app Express sintético. HTTPS externo, rede Docker, menor privilégio, restauração, inspeção antimalware e demais controles da diretriz continuam dependentes de homologação própria.
