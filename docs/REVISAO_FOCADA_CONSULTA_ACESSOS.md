# Revisão focada — consulta de acessos F04

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


Data: 03/10/2026. Validação normal de engenharia, independente e somente leitura pelo agente `/root/project_context_review`, com preferência de roteamento Astra. Não é a auditoria crítica final, não atribui nota nem libera produção.

## Escopo e resultados

Revisão da migração 036, casos SQL, serviço/validação/rotas, navegação, HTML/JS e testes. Sem ampliação de grants ou mutações administrativas. As três RPCs exigem autorização global explícita antes/depois da consulta; rótulos privados permanecem internos, cursores são vinculados a alvo/tabela e o DTO exclui motivos, e-mail, CPF e conteúdo acadêmico.

Nenhum bloqueador encontrado na SQL por leitura. Testes independentes da aplicação passaram 21/21. Foi encontrado P2 no retorno pelo histórico do navegador: `pagehide` limpava a tela sem permitir retomada por `pageshow persisted`. Correção delegada ao implementador, seguida de 11/11 testes de interface independentes: revalida identidade/modelo e reabre vazio; logout/troca/403 impedem retomada, renovação legítima é aceita e respostas antigas são descartadas. Paginação intercalada de funções/bloqueios preserva cursores e histórico separados.

O principal confirmou `pnpm check` com 371/371 e testes HTTP da demonstração com acesso do gestor sintético e recusa para aluno/coordenação sem concessão global. Evidências PostgreSQL são registradas separadamente em [homologação SQL](HOMOLOGACAO_SQL_LOCAL.md).

## Recomendações e limites

As negativas de catálogo desativado e estados de bloqueios receberam casos adicionais, executados pelo principal: 11/11 SQL focados passaram, além de 220/220 integrados. Expiração durante espera e ordem concorrente inversa (consulta primeiro, revogação depois) não foram exercitadas especificamente nesta revisão. Não afirmar interrupção de resposta já autorizada em voo.

O crítico não executou SQL nem corrigiu arquivos. HTTP/DOM usaram gateway/Auth sintéticos. O navegador integrado falhou antes do acesso por ACL, portanto aparência e BFCache reais não foram observados. Auth/Storage, gestão por unidade, concessão/revogação/bloqueio pelo painel, último gestor e autogestão permanecem fora desta entrega. `vigente` indica validade temporal de um registro, não acesso efetivo garantido.
