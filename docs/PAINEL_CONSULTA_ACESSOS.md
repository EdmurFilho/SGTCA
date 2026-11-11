# Painel de consulta de acessos — F04

> **Estado do sistema em 02/11/2026:** J01 foi entregue localmente; J01B está bloqueada por decisão histórica, com reinscrição acionada apenas pela equipe autorizada; J02 está ativa; J03–J06 estão pendentes; J07 será feita somente após o sistema completo. Os resultados específicos abaixo não alteram esse quadro nem constituem aceite geral. Veja o [estado atual](./ESTADO_ATUAL_SGTCA.md).


Data: 03/10/2026. Situação: consulta implementada e homologada localmente. Escopo local P1/P5/P6 aprovado: consultar pessoas, funções concedidas e bloqueios. Não concede funções, cria bloqueios ou provisiona contas nesta fase.

## Autoridade e privacidade

O painel exige `permissoes.gerenciar` global explícita, com ator ativo, vigência e bloqueios revalidados no backend. Perfil legado `admin`, função de coordenador ou botão de navegação não substituem a permissão. Gestor apenas escopado não ganha consulta global por inferência.

Busca nominal paginada, até 50 pessoas por página, retorna somente ID interno, nome e situação ativa. A consulta individual pagina concessões e bloqueios separadamente e retorna tipo, função/permissão, escopo, vigência, revogação e situação. Motivos administrativos, autores, CPF, e-mail, temas, mensagens, documentos e notas não compõem a resposta.

Rótulos de escopo usam somente metadados necessários e comprováveis. Não inventar vínculo institucional ou unidade para desambiguar homônimos. UUIDs são referências internas, sem campo manual como fluxo principal. Uma concessão temporalmente vigente não implica acesso efetivo se houver bloqueios ou vínculos ausentes.

## Contratos implementados

- Modelo do painel calculado no backend, com ações somente de pesquisa/consulta, catálogo de funções/permissões e tipos de escopo suportados.
- Busca por nome com limite 1–50, texto até 120 caracteres e cursor estável; caracteres de busca como `%` e `_` são literais.
- Consulta da pessoa com cursores separados por tipo/alvo e DTO mínimo. Datas preservam o instante, com representação UTC e tratamento explícito de valores infinitos históricos.
- Gateway com ator/request ID da autenticação, sem PostgREST direto ou fallback privilegiado. Novas RPCs executáveis somente pela API, helpers privados e grants de colunas mínimos.
- Interface limpa dados e invalida respostas atrasadas quando a sessão muda; renovação da mesma identidade permanece válida. Erro de uma pesquisa não deve misturar os registros de pessoas diferentes.

## Verificação necessária

Testes reais de grants e negativas no PostgreSQL: perfil ausente/inativo/NULL, admin sem concessão, gestor escopado, concessão revogada/bloqueada/expirada, cursor de outro alvo/tipo, limites, campos privados e revogação concorrente. API/DOM devem verificar contratos, datas, paginação, isolamento de sessão, contexto de navegação e ausência de botões de mutação nesta fase.

Integração Auth/Storage reais, navegador e implantação permanecem fora da evidência até testes específicos. Simulações de serviço não comprovam segurança do banco.

## Evidência local de 03/10

A suíte integrada 001–036 passou 220/220 cenários SQL, banco preservado `sgtca_test_2adc80387fe131e4`, incluindo reaplicação do migrador com hashes e registros preservados. Os casos adicionais de catálogo inativo e estados dos bloqueios passaram na execução focada 11/11, banco `sgtca_test_06c6e023f5ac2505`.

A migração 036 passou inicialmente 9/9 cenários focados em PostgreSQL 17.11, banco sintético preservado `sgtca_test_5eddaac59229e24a`. A aplicação integrada passou `pnpm check` com 371/371 testes. A validação independente passou 21/21 focados e, após corrigir o retorno pelo histórico do navegador, 11/11 de interface. O retorno revalida sessão/autorização e recomeça sem dados privados anteriores; funções e bloqueios mantêm cursores separados.

O servidor de demonstração respondeu por HTTP ao gestor sintético e negou o modelo para aluno e coordenação sem permissão global. São fixtures em memória, separadas da evidência SQL. Automação do navegador falhou antes do acesso por erro de ACL do ambiente; aparência e BFCache no navegador real continuam sem verificação. Não é auditoria final do sistema.

## Etapas seguintes e decisões

O diagnóstico arquitetural identificou que a 008 não valida existência de todos os recursos de escopo ao conceder função e não oferece operação controlada de bloqueio. Essas lacunas devem ser tratadas antes de expor mutações no painel.

Proteção do último gestor global, autogestão e recuperação institucional precisam de regra explícita. Gestão por unidade requer pertencimento institucional e escopos descendentes reais; adicionar um dropdown não implementa essa autoridade. Não ampliar esses poderes nem apresentar o painel de consulta como gestão completa de contas/concessões.
