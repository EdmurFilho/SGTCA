# Revisão crítica independente — PostgreSQL local

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


**Data:** 10/09/2026. **Revisor:** agente crítico separado `critico_postgres_local`.

**Escopo:** instância portátil autorizada em `.local-postgres/`, operada por `database/local-postgres.ps1`, exclusivamente para dados sintéticos. Esta revisão não homologa as migrações SGTCA nem os serviços Supabase.

## Avaliação

| Dimensão | Nota | Evidência e limite |
| --- | ---: | --- |
| Funcionalidade | 9,0 | Inicialização existente protegida, consulta, parada, início e persistência funcionaram em PostgreSQL real. |
| Aparência e uso | 8,0 | Comandos curtos e mensagens operacionais claras; não há interface visual nova neste marco. A tela SGTCA não foi alterada nem reavaliada. |
| Eficiência | 8,5 | Seis processos somavam aproximadamente 91,4 MiB de working set em uso leve; 20 conexões e 128 MB de shared buffers configurados. Sem ensaio de carga. |
| Segurança | 8,5 | Escuta somente loopback, SCRAM, senha ausente/incorreta recusada, diretório e credencial restritos ao usuário local e SYSTEM, arquivos ignorados pelo Git. |
| Confiabilidade | 8,0 | Dado sintético sobreviveu a stop/start; parada repetida é tolerada e init recusa diretório existente. Backup/restauração e queda abrupta ainda não testados. |
| **Marco local** | **8,5** | **Atende ao objetivo de disponibilizar um banco local isolado para testes. Não autoriza uso oficial do SGTCA.** |

A nota global previamente registrada para o SGTCA permanece **6,5/10**, sem nova homologação do sistema neste marco. Uma instalação de banco bem-sucedida não resolve os riscos funcionais, SQL, de arquivos ou institucionais pendentes.

## Verificações executadas

- Consulta ao servidor confirmou PostgreSQL **17.11**, arquitetura x86_64 Windows.
- Configuração efetiva: `listen_addresses=127.0.0.1`, porta `55432`, `max_connections=20`, `password_encryption=scram-sha-256`.
- Catálogo `pg_hba_file_rules`: loopback IPv4 exige SCRAM; demais endereços IPv4/IPv6 são recusados; nenhum erro de configuração.
- Consulta ao Windows confirmou um listener somente em `127.0.0.1:55432`.
- Conexão com senha sintética incorreta falhou por autenticação (saída 2). Conexão sem senha e sem passfile disponível falhou sem solicitar entrada interativa (saída 2).
- ACL efetiva de `.local-postgres/` e do passfile contém somente o usuário local e SYSTEM. O conteúdo da credencial não foi lido nem impresso pelo revisor.
- `git check-ignore` confirmou exclusão de `pgpass.conf` e do diretório de dados.
- Nenhum serviço Windows apontando para esta instância foi encontrado.
- Uma tabela sentinela sintética foi criada no banco local, recebeu um registro e permaneceu íntegra após parada e reinício. A tabela foi removida após a conferência.
- Reinicialização com `init` foi recusada devido ao diretório de dados existente.
- Parada repetida informou que o servidor já estava parado. Estado final: `pg_ctl status` retornou 3 e não havia listener na porta 55432.

Os comandos de execução precisaram da permissão de ferramenta fora do sandbox, pois a ACL privada também impede o token restrito do sandbox de acessar os binários e dados. Isso não foi contornado nem usado para acessar outro banco.

## Consumo observado

- Soma de working sets dos seis processos: **95.834.112 bytes**, aproximadamente **91,4 MiB**. Essa soma não representa memória física exclusiva e pode contar páginas compartilhadas mais de uma vez; não equivale ao pico sob carga.
- CPU acumulada por processo entre 0,0156 e 0,0938 segundo na captura. Não foi medido percentual sustentado de CPU.
- Conteúdo total de `.local-postgres/`: **1.290.477.518 bytes**, aproximadamente **1,20 GiB**, incluindo pacote baixado, runtime e cluster inicial.
- Ao encerrar, o servidor ficou parado; não há consumo de CPU/RAM do servidor enquanto permanece nessa condição.

## Sugestões e pendências

1. **Próximo marco:** aplicar baseline e migrações em banco sintético separado, com adaptações de homologação explicitamente identificadas para dependências Supabase; testar grants, RLS, identidades inválidas e concorrência real. Nenhuma migração de domínio foi aplicada nesta revisão.
2. Testar backup e restauração antes de guardar qualquer conjunto de teste que precise ser preservado. A sentinela comprova persistência após parada normal, não recuperação após corrupção/perda de disco.
3. Manter esta credencial administrativa restrita à operação/testes. Não reaproveitá-la como identidade comum da API.
4. A sugestão de limpar variáveis herdadas foi incorporada: o código final limpa/restaura `PGOPTIONS` e `PGSERVICE`, além de controlar senha e passfile. A alteração foi conferida por leitura; os testes de execução acima antecederam esse ajuste pontual.
5. Atualizar o runtime mediante revisão da origem e da versão. A revisão conferiu versão executada e controles locais; não realizou auditoria integral dos binários ou dependências. A documentação registra download HTTPS oficial, checksum local sem comparação independente e ausência de assinatura Authenticode em `postgres.exe`; não tratar o checksum local como autenticação independente do fornecedor.

Não foram usados dados de alunos, credenciais de produção, Auth/Storage reais, exposição externa, serviço automático ou bootstrap destrutivo. Nenhum defeito impeditivo foi encontrado no escopo da instância local.
