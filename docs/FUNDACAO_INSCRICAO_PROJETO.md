# Fundação do vínculo entre inscrição e projeto

> **Atualização editorial em 02/11/2026.** **Atualização de contexto:** a jornada J01 foi concluída localmente; J01B continua bloqueada pela definição de histórico e intervenção, com reinscrição acionada somente pela equipe autorizada. Evidências desta fundação não significam que J02–J07 estejam concluídas. Consulte o [estado atual](./ESTADO_ATUAL_SGTCA.md).


**Situação atual — 25/10/2026:** J01 concluída localmente com 040/041, 42 cenários focados PostgreSQL/HTTP e 410 testes da aplicação aprovados. Fluxo de inscrição, abertura por UUID e tema conferido no navegador da demonstração. O andamento e os limites estão no [quadro único](QUADRO_DESENVOLVIMENTO.md). As seções datadas abaixo registram a preparação histórica; as pendências de ativação nelas foram superadas no escopo J01, sem concluir intervenções, Auth/Storage reais ou produção.

Data: 06/10/2026. Escopo P1 aprovado para implementação e testes locais. 038 aplicada em banco sintético e aprovada no foco inicial; regressão integrada em execução. Não representa criação automática do projeto ou conclusão de F03.

A estrutura prepara vínculo explícito de projeto com inscrição, ciclo e etapa. A inscrição deriva professor, etapa e ciclo da oferta/campanha. FKs compostas devem impedir relações incompatíveis; a unicidade por aluno/ciclo/etapa é preparada mantendo a unicidade global atual até a ativação integrada seguinte.

Somente a fotografia inequívoca de id_projeto_legado das migrações009/015 autoriza backfill. IDs, autoria, datas, versões, pareceres, mensagens e contadores devem ser preservados. Projetos criados depois dessa fotografia, sem relação comprovada, conservam contexto NULL explícito; não se adivinha campanha. Inconsistência deve abortar a transação inteira.

A transição fecha novas inscrições e criações órfãs no banco, sem opção controlável pela API. O serviço informa indisponibilidade503 e a tela mantém escolha/chave para repetição manual, sem POST automático ou confirmação fictícia. Intervenção em inscrição já ligada a projeto fica indisponível409 após autorização, enquanto a política histórica está pendente. Perfil admin legado não recebe poder automaticamente.

A ativação futura precisa reconciliar confirmadas sem workspace sem consumir vaga novamente, normalizar locks de upload/tema, adaptar autorização contextual e consumidores, garantir inscrição+projeto+contador+auditoria atômicos e somente então retirar a unicidade global. Cancelamento, troca e reinscrição integrada exigem definição e testes próprios.

Aplicação: 395/395 testes passaram no agente principal em06/10, incluindo tratamento da transição em campanhas e inscrição legada. Validação independente da API/UI está em curso. Banco038: foco inicial aprovado; integração e casos adicionais pendentes. Não acessar dados reais, publicar, ou declarar liberação oficial a partir desta preparação.

## Dependências de ativação identificadas pelo Astra

Ainda com o gate fechado: introduzir helper de autorização derivando projeto/campanha/ciclo pelas FKs; manter participação obrigatória e bloqueios/vigência. A 008 não admite escopo etapa: não enviar esse tipo ao helper sem migração do contrato; o vínculo acadêmico de etapa não equivale a uma concessão. Não inferir turma atual como contexto histórico.

O painel docente getProfessorDashboard ainda usa service_role por id_professor e inclui e-mail. Substituir por consulta paginada autorizada no PostgreSQL, DTO mínimo e ausência do gateway negada. As leituras de versões/pareceres depois de resolução separada ainda têm janela de revogação e exigem migração própria.

Uniformizar locks de 021: atualmente linha do projeto antes do advisory, em oposição ao tema/banca. Revalidar identidade/permissão/estado depois das esperas; testar ambas as ordens, inclusive replay, mensagem e revogação. A ativação não pode preceder essa correção.

Reconciliação de confirmadas sem workspace não consome vaga novamente. Projetos sem associação explícita, relações contraditórias ou duplicidades acadêmicas abortam, sem escolher ou fundir registros. A inscrição integrada deve gravar inscrição, projeto NULL, contador e auditoria na mesma transação e retornar projeto explícito no replay. Só então remover unique global e abrir o gate efetivo. Intervenções/reinscrição seguem pendentes de regras próprias.


Ensaio inicial real em 09/10/2026: 11/11 cenários focados passaram em PostgreSQL17.11, banco preservado sgtca_test_38e2f6deaa16d92a. A038 foi aplicada e passa a ser imutável. Verificados backfill determinístico/carimbos/filhos, gates sem consumo, autorização antes de recusa de intervenção, legado bloqueado, adulteração inclusiveNULL, tema ausente e reaplicação. Cobertura ampliada posterior de inscrições sem workspace e outros papéis ainda será executada na regressão integrada; esse primeiro resultado não comprova todas as áreas nem ativação automática.
