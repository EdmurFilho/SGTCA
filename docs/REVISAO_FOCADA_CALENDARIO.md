# Revisão focada do calendário dos participantes

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


Data: 01/10/2026. Escopo: migração 032, leitura das agendas, avisos, API, navegação e página `/calendar`. Agente independente solicitado como Astra; inicialmente somente leitura. Não é auditoria final nem nota global.

**P2 encontrado e corrigido:** ao sair da página, `pagehide` limpava dados e bloqueava controles; a restauração por BFCache não tinha recuperação. O defeito foi reproduzido em VM. Outro agente implementou `pageshow.persisted`, revalidando a identidade anterior e consultando novamente a agenda. Sessão ausente/trocada ou logout mantêm bloqueio; abort e geração descartam respostas anteriores. Token renovado da mesma identidade continua válido.

O revisor releu a correção e executou **21 testes focados, todos aprovados**, incluindo dez do calendário. Não identificou novo achado impeditivo no recorte. Leitura SQL/API verificou ator ativo, vínculo/contexto, DTO mínimo e avisos sem motivo/tema/documento, com INSERT em sete colunas e política restrita. O revisor não executou SQL; a homologação principal integrada passou **192/192 cenários** com migrações 001–032 em PostgreSQL local real e dados sintéticos, banco `sgtca_test_41bcffd971b019fd`.

Limitações: BFCache foi exercitado em VM, sem confirmação visual em navegador real. Supabase Auth/Storage, infraestrutura, carga HTTP e liberação institucional permanecem pendentes. Agendamento não habilita leitura ou avaliação automaticamente.
