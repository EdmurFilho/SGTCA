# Runtime de referência

> **Estado do sistema em 02/11/2026:** J01 foi entregue localmente; J01B está bloqueada por decisão histórica, com reinscrição acionada apenas pela equipe autorizada; J02 está ativa; J03–J06 estão pendentes; J07 será feita somente após o sistema completo. Os resultados específicos abaixo não alteram esse quadro nem constituem aceite geral. Veja o [estado atual](./ESTADO_ATUAL_SGTCA.md).


Verificação: 02/10/2026. A [tabela oficial de versões do Node.js](https://nodejs.org/en/about/previous-releases) identifica Node 24 como LTS e Node 20/25 como encerrados. Por isso, o manifesto deixa de aceitar indistintamente qualquer versão a partir de 20 e declara a série 24, usada na homologação local.

O runtime instalado é **24.19.0**. Isso comprova a série executada, não que o host esteja na última atualização de segurança: conferir e instalar a correção atual da série antes de homologação operacional. Nenhum runtime do computador ou servidor foi instalado ou atualizado nesta alteração.

README e guia de implantação foram alinhados ao manifesto. O campo `engines` orienta os gerenciadores de pacotes; não equivale a um bloqueio automático de implantação, CI ou garantia de que um processo executado manualmente usa a versão indicada. Runtime remoto, dependências, TLS e operação continuam sujeitos aos respectivos testes de liberação.
