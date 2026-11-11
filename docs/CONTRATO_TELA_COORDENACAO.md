# Contrato da tela de coordenação de campanhas (F04/P1)

> **Atualização editorial em 02/11/2026.** **Estado atual:** a interface/contrato descritos não equivalem à conclusão da gestão administrativa nem à homologação de serviços reais. J05 permanece pendente; ações devem continuar decididas e filtradas no backend conforme o contrato. Veja o [estado atual](./ESTADO_ATUAL_SGTCA.md).


**Situação:** interface local implementada; integração PostgreSQL/Supabase, regras institucionais e homologação externa permanecem pendentes. Este registro não declara preparo para produção.

## Fronteira de confiança

`coordenacao_campanhas.html` obtém uma sessão atual antes de cada requisição e envia apenas o token à API. Identidade, funções, vínculos, escopo, estado, janela e capacidade são decididos novamente pelo backend. A interface usa `acoes.gerenciar` para apresentar campanhas administrativas e `acoes.intervir` para apresentar cancelamento e reatribuição; ocultar ou desabilitar um controle não constitui autorização.

A tela não compara datas para autorizar ações. Datas locais são apenas convertidas em instantes ISO para envio. O relógio, a janela efetiva e as transições válidas pertencem ao servidor. Respostas 401/403 removem os dados já renderizados; respostas de conflito provocam nova leitura antes de outra decisão.

## Operações consumidas

- `GET /api/campaigns` e `GET /api/campaigns/:id/administration` para a lista autorizada, configuração, elegibilidades, ofertas, ocupação e inscrições;
- `GET /api/campaigns/catalog/:cycleId` para nomes e opções do ciclo selecionado;
- `POST .../configure`, `.../eligibility`, `.../offers`, `.../cancel` e `.../reassign` com os campos definidos em `src/campaigns-validation.js`;
- `POST /api/campaigns/catalog/:kind` para ciclo, unidade, etapa, turma, vínculo de aluno e campanha. A coordenação deve informar estruturas previamente aprovadas pela escola; a interface não deduz normas acadêmicas.

## Limitações explícitas do DTO atual

O DTO administrativo identifica aluno, inscrição, oferta, professor, etapa e turma principalmente por UUID. A tela rotula esses identificadores e usa nomes quando o contrato os fornece, mas ainda não consegue apresentar o nome do aluno nem nomes completos de oferta/turma na tabela de inscrições. O backend deve fornecer rótulos já autorizados e minimizados para eliminar essa limitação; o navegador não deve consultar tabelas diretamente para enriquecê-los.

As ações atuais são amplas (`gerenciar` e `intervir`). Depois da abertura, o backend pode exigir `campanhas.intervir` e justificativa também para configurar campanha, elegibilidade ou oferta. A tela envia a solicitação e apresenta a recusa, sem inferir essa regra pelo estado. Um contrato futuro pode devolver ações granulares como `configurar`, `definir_elegibilidade` e `criar_oferta`; até isso existir, a API continua sendo a decisão efetiva.

## Verificação local

`tests/campaign-admin-ui.test.js` cobre apresentação autorizada, sessão por requisição, payload de configuração, remoção de dados em 401/403 e atualização após conflito. Esses testes usam respostas sintéticas e não comprovam permissões, transações ou concorrência no PostgreSQL real.
