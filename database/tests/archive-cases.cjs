'use strict';

const assert = require('node:assert/strict');

module.exports = async function archiveCases({ query, denied, lit, test, randomUUID }) {
    const student = randomUUID();
    const inactive = randomUUID();
    const item = randomUUID();
    const hidden = randomUUID();
    const actorSql = (id, sql) => `BEGIN; SET LOCAL ROLE sgtca_api; SET LOCAL sgtca.actor_id=${lit(id)}; ${sql}; COMMIT;`;
    const catalog = (id, sql) => JSON.parse(query(actorSql(id, sql)).split(/\r?\n/).find(line => line.startsWith('{')));
    query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
        (${lit(student)},'Aluno de acervo',${lit(student + '@example.test')},'aluno',true),
        (${lit(inactive)},'Aluno desativado',${lit(inactive + '@example.test')},'aluno',false);
        INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao)
        VALUES (${lit(student)},'aluno','Acesso sintético de consulta ao acervo'),
        (${lit(inactive)},'aluno','Acesso sintético de consulta ao acervo');
        INSERT INTO sgtca.itens_acervo(id,origem,referencia_origem,titulo,tema,resumo,ano,area)
        VALUES (${lit(item)},'historico','hist-2024-1','Captação de água da chuva','Sustentabilidade hídrica',
            'Pesquisa sintética sobre coleta de água da chuva na escola.',2024,'Ciências da Natureza'),
            (${lit(hidden)},'historico','hist-2023-1','Memória do bairro','História oral da comunidade',
            'Pesquisa sintética sobre a memória cultural do bairro.',2023,'Ciências Humanas');`);

    await test('P5 acervo: papéis públicos não leem tabela nem executam pesquisa', () => {
        for (const role of ['anon', 'authenticated', 'service_role']) {
            denied(`SET ROLE ${role}; SELECT * FROM sgtca.itens_acervo;`, /permission denied/);
            denied(`SET ROLE ${role}; SELECT sgtca.pesquisar_acervo();`, /permission denied/);
        }
        denied('SET ROLE sgtca_api; SELECT * FROM sgtca.itens_acervo;', /permission denied/);
    });
    await test('P5 acervo: rascunhos são invisíveis e publicação incompleta é recusada', () => {
        assert.equal(catalog(student, 'SELECT sgtca.pesquisar_acervo()').total, 0);
        denied(`UPDATE sgtca.itens_acervo SET estado='publicado', publicado_em=clock_timestamp() WHERE id=${lit(item)};`, /chk_acervo_publicacao/);
        denied(actorSql(student, 'SELECT sgtca.consultar_item_acervo(' + lit(item) + ')'), /SGTCA_ACERVO_NAO_ENCONTRADO/);
    });
    await test('P5 acervo: conta inativa ou ator ausente são recusados', () => {
        denied(actorSql(inactive, 'SELECT sgtca.pesquisar_acervo()'), /SGTCA_ATOR_NAO_AUTORIZADO/);
        denied('BEGIN; SET LOCAL ROLE sgtca_api; SELECT sgtca.pesquisar_acervo();', /SGTCA_ATOR_AUSENTE|SGTCA_ATOR_INVALIDO/);
    });
    await test('P5 acervo: busca encontra título e tema somente após decisão registrada', () => {
        query(`UPDATE sgtca.itens_acervo SET estado='publicado',
            aprovado_em=clock_timestamp(), concluido_em=clock_timestamp(),
            publicavel_decisao_em=clock_timestamp(),
            decisao_fundamento='Decisão sintética de publicação para homologação.',
            arquivo_inspecionado_em=clock_timestamp(),
            chave_arquivo_privado='arquivo/sintetico-2024.pdf',
            sha256_arquivo=${lit('a'.repeat(64))}, tipo_arquivo='application/pdf',
            publicado_em=clock_timestamp() WHERE id=${lit(item)};`);
        const title = catalog(student, `SELECT sgtca.pesquisar_acervo('chuva',1,NULL,NULL)`);
        assert.equal(title.total, 1);
        assert.equal(title.items[0].id, item);
        assert.equal(catalog(student, `SELECT sgtca.pesquisar_acervo('hídrica',1,NULL,NULL)`).total, 1);
        assert.equal(catalog(student, `SELECT sgtca.pesquisar_acervo(NULL,1,'Ciências Humanas',NULL)`).total, 0);
        assert.equal(catalog(student, `SELECT sgtca.pesquisar_acervo(NULL,1,NULL,2023)`).total, 0);
        const detail = catalog(student, `SELECT sgtca.consultar_item_acervo(${lit(item)})`);
        assert.equal(detail.title, 'Captação de água da chuva');
        for (const field of ['chave_arquivo_privado', 'storageKey', 'decisao_fundamento']) {
            assert.equal(Object.hasOwn(detail, field), false);
            assert.equal(Object.hasOwn(title.items[0], field), false);
        }
    });
    await test('P5 acervo: retirada remove busca e detalhe imediatamente', () => {
        query(`UPDATE sgtca.itens_acervo SET estado='retirado', retirado_em=clock_timestamp(),
            motivo_retirada='Retirada sintética para homologar revogação.' WHERE id=${lit(item)};`);
        assert.equal(catalog(student, `SELECT sgtca.pesquisar_acervo('chuva',1,NULL,NULL)`).total, 0);
        denied(actorSql(student, `SELECT sgtca.consultar_item_acervo(${lit(item)})`), /SGTCA_ACERVO_NAO_ENCONTRADO/);
        denied(actorSql(student, `UPDATE sgtca.itens_acervo SET estado='publicado' WHERE id=${lit(item)}`), /permission denied/);
    });
};
