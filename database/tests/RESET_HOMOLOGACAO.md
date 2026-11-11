# Reset destrutivo de homologação

**Revisão documental: 02/11/2026.** Registro histórico; nenhum reset foi executado ou autorizado por esta atualização.

Este é um procedimento destrutivo histórico, não uma autorização vigente de execução. A autorização persistente P1–P7 é para implementação/homologação locais e não autoriza reset de banco, produção, Storage real ou backups. Consulte o [estado atual e handoff](../../docs/ESTADO_ATUAL_SGTCA.md).

Um reset futuro exige alvo explicitamente identificado, autorização específica, backup recuperável e responsável registrado. Não executar os exemplos abaixo enquanto isso não existir.

O reset deverá ser feito numa sessão SQL que exija uma marca explícita de ambiente, por exemplo:

```sql
BEGIN;
SELECT set_config('sgtca.environment', 'homologacao', false);
SELECT set_config('sgtca.allow_destructive_bootstrap', 'yes', false);
```

Em seguida, executar o bootstrap legado somente porque ele exige a segunda marca e recria a estrutura base; depois aplicar, em ordem, as migrações incrementais de `database/migrations/`, conforme o inventário completo revisado (47 fontes atualmente; 045–047 já aplicadas estão congeladas). Não executar essas instruções enquanto o alvo não estiver confirmado como homologação. O bootstrap contém `DROP TABLE ... CASCADE` e perde todos os dados do banco escolhido.

Após a recriação, executar o [roteiro A02](./README_A02.md), registrar grants/owners/search path e somente então testar concorrência e revogação. O reset do banco não apaga automaticamente objetos do Storage; objetos sintéticos devem ser limpos separadamente pelo procedimento do ambiente, sem usar essa etapa para tornar buckets públicos.

Nenhum reset foi executado nesta revisão. A existência deste roteiro e das marcas SQL não constitui autorização nem recuperação validada.
