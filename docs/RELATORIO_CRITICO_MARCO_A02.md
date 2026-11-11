# Relatório crítico do marco A02 — contas ativas

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


**Data da revisão:** 10/09/2026  
**Escopo:** bloqueio de contas inativas e funções desconhecidas na API, migração `database/migrations/202609100006_active_accounts.sql`, testes sintéticos e prévia local de mensagens.  
**Ambiente:** Node.js v24.19.0, dados sintéticos, sem `.env` real, sem Supabase/PostgreSQL de produção e sem serviços externos.

## Nota

| Dimensão | Nota | Evidência e limite |
| --- | ---: | --- |
| Funcionalidade | **7,0** | Os 16 testes de A02 passam e cobrem os 22 métodos de domínio, perfis inválidos, mudança após desativação, vínculos cruzados e rotas HTTP. A suíte completa voltou a 87/87 após corrigir o retorno do upload. A migração/RPC não foi executada em PostgreSQL. |
| Aparência e uso | **8,0** | A tela sintética de mensagens apresenta boa hierarquia, foco visível, contador, rótulo, estado de envio e confirmação. A checagem foi em viewport desktop; não houve avaliação completa de mobile, leitor de tela ou navegador externo. |
| Eficiência | **7,0** | A consulta de perfil em cada chamada evita cache de estado de conta, o limite de 100 mensagens evita consultas ilimitadas e as mutações críticas agora passam por RPCs transacionais. Não houve ensaio de carga. |
| Segurança | **5,5** | A API nega `ativo=false`, `NULL`, ausência, tipos errados e funções desconhecidas antes de acessar o domínio, filtra vínculos e agora encaminha as mutações críticas para RPCs com locks descritos. Grants, RLS, `SECURITY DEFINER`, locks e RPCs reais ainda não foram comprovados. |
| Confiabilidade | **6,5** | Os fluxos A02 sintéticos passam, a suíte completa voltou a passar, as rotas duplicadas foram removidas e o upload remove o objeto após falha de registro. A operação SQL real, concorrência e reaplicação da migração permanecem sem evidência. |
| **Global** | **6,5** | **Funcional em ambiente sintético, sem preparo para produção ou uso oficial.** As RPCs novas reduzem a lacuna de concorrência e as regressões locais foram corrigidas, mas a falta de homologação PostgreSQL impede uma nota maior. |

Pela escala definida no projeto, a faixa de 4–7 indica funcionalidade sem preparo para produção. A nota não deve ser interpretada como aprovação de liberação com dados reais.

## Verificações executadas

- `node --test "tests/*.test.js"`: **87 passaram, 0 falharam**.
- `node --test tests/active-accounts.test.js`: **16 passaram, 0 falharam**.
- `node --test tests/sgtca-service.test.js tests/messages-ui.test.js`: **20 passaram, 0 falharam**.
- `node --check` em `src/services/sgtca-service.js`, `src/routes/session.js`, `tests/active-accounts.test.js` e `tests/helpers/active-accounts-admin.cjs`: passou.
- A prévia `http://127.0.0.1:4318/messages` foi aberta com o navegador local. O histórico sintético, o contador, o foco do campo, o botão desabilitado/válido e o aviso `Mensagem enviada · Canal atualizado` foram conferidos. Uma mensagem sem dados pessoais foi enviada somente para a memória da prévia.
- `pnpm check` não executou os scripts: o wrapper tentou recriar `node_modules` e falhou com `EPERM` ao remover `node_modules/array-flatten/array-flatten.js`. A execução direta com `node` foi usada para verificar o código, sem alegar que o comando de projeto passou.
- `psql`, Docker e Supabase de homologação não estão disponíveis neste ambiente. Não foi possível aplicar a migração, iniciar transações concorrentes ou consultar catálogo, grants, RLS, owner, `prosecdef` e `search_path` efetivos.

O helper `tests/helpers/active-accounts-admin.cjs` é explicitamente sintético e não implementa autorização. Os testes avaliam o serviço Express real contra esse adaptador; eles não provam o comportamento do PostgreSQL, do Storage ou do Auth real.

## Achados

### P1 — Homologação SQL ainda é obrigatória

`202609100006_active_accounts.sql` contém a proteção esperada para as RPCs de inscrição, versão, revisão e mensagens: validações positivas de identidade ativa, `IS DISTINCT FROM` na reutilização de chave e locks de identidade/vínculo. Porém, o arquivo não foi executado em PostgreSQL. Portanto, não há evidência de que a migração compile no baseline alvo, que as assinaturas tenham sido substituídas, que o `search_path` seja seguro, que o papel executor possua somente os grants previstos ou que a concorrência produza a ordem descrita em `database/tests/README_A02.md`.

O roteiro de homologação está adequado como especificação, mas continua sendo roteiro. A situação correta é **pendente**, e o fluxo com dados reais deve permanecer bloqueado até a execução isolada com resultados registrados.

### P1 — RPCs transacionais ainda exigem homologação

As quatro mutações antes diretas (`alterar_tema_projeto`, `enviar_projeto_banca`, `marcar_leitura_canal` e `marcar_notificacao_lida`) agora são encaminhadas para RPCs que bloqueiam a identidade e revalidam estado/vínculo no mesmo commit. A regressão intermediária do retorno do upload foi corrigida e a suíte voltou a 87/87. Essa melhoria corrige a lacuna de janela de autorização em nível de desenho; a execução PostgreSQL ainda precisa comprovar que as funções compilam, que o papel executor é o esperado e que os locks produzem a ordem correta.

### P2 — Revogação de sessão não faz parte deste marco

O serviço passa a negar a conta inativa na próxima chamada mesmo que o token do Auth ainda seja válido, o que atende o bloqueio de domínio observado. A revogação de sessões no provedor, a expiração imediata de links assinados já emitidos e a operação de desligamento institucional continuam pendentes. Links já assinados podem permanecer utilizáveis até o prazo de expiração, conforme a proposta; não há revogação instantânea demonstrada.

### P2 — Escopo funcional ainda é de função única

`getProfile` aceita exatamente uma função textual (`aluno`, `professor`, `admin` ou `avaliador`) e os métodos com escopo exigem igualdade exata. Isso é coerente com o recorte A02 e com a situação documentada, mas ainda diverge do requisito futuro de funções acumuláveis e tela calculada pelo backend. Não tratar A02 como implementação dessa matriz definitiva.

## Recomendações de aceite

1. Aplicar a migração em uma cópia PostgreSQL isolada, registrar owner, `prosecdef`, `search_path`, grants e políticas, e executar todos os casos de `database/tests/README_A02.md`.
2. Adicionar testes concorrentes para desativação durante as quatro RPCs novas, inscrição, upload, revisão e mensagens; exigir decisão transacional documentada.
3. Repetir `pnpm check` em ambiente com `node_modules` reparado ou instalação limpa autorizada; não usar a falha de instalação como evidência de falha funcional.
4. Manter A02 como parcialmente verificado até a homologação; não declarar conformidade legal, RLS efetiva ou segurança do banco com base somente nos mocks.

## Conclusão crítica

O marco corrige de forma verificável o defeito da API que aceitava perfis inativos, melhora a filtragem de orientadores e encaminha as mutações críticas para RPCs transacionais. A regressão intermediária do upload e as rotas duplicadas foram corrigidas, a suíte local está verde e a prévia apresenta uso claro. A nota global fica em **6,5/10** porque, sem PostgreSQL de homologação, a migração, os grants, RLS e os locks não estão aprovados. O marco pode continuar restrito a dados sintéticos enquanto essas pendências permanecem abertas.
