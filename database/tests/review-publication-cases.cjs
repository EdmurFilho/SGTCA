'use strict';

// Cenários A08 para o executor PostgreSQL coordenado pelo agente principal.
// Este módulo não inicia, reinicia nem limpa a instância local.
function quote(value) {
    return `'${String(value).replaceAll("'", "''")}'`;
}

function buildReviewPublicationCases(ids) {
    const required = ['professor', 'student', 'otherProfessor', 'project', 'version'];
    for (const field of required) {
        if (!ids?.[field]) throw new TypeError(`ID sintético ausente: ${field}`);
    }
    const request = ids.request || 'a23e4567-e89b-42d3-a456-426614174010';
    const review = ids.review || 'b23e4567-e89b-42d3-a456-426614174011';
    const publishRequest = ids.publishRequest || 'c23e4567-e89b-42d3-a456-426614174012';
    const correctionRequest = ids.correctionRequest || 'd23e4567-e89b-42d3-a456-426614174013';
    const correctionReview = ids.correctionReview || 'e23e4567-e89b-42d3-a456-426614174014';
    return [
        {
            name: 'papéis do navegador não leem pareceres diretamente',
            sql: "SET LOCAL ROLE authenticated; SELECT parecer FROM public.revisoes_versao LIMIT 1;",
            error: /permission denied/i,
        },
        {
            name: 'professor sem vínculo não salva parecer por ID conhecido',
            sql: `SELECT public.salvar_parecer_orientacao(${quote(review)},${quote(request)},${quote(ids.version)},${quote(ids.otherProfessor)},'Parecer sintético privado',false,0,NULL);`,
            error: /REVISAO_NAO_AUTORIZADA/,
        },
        {
            name: 'primeiro rascunho permanece não publicado',
            sql: `SELECT concluida,publicada_em,numero_revisao,versao_controle FROM public.salvar_parecer_orientacao(${quote(review)},${quote(request)},${quote(ids.version)},${quote(ids.professor)},'Parecer sintético privado',false,0,NULL);`,
            rows: [{ concluida: 'f', publicada_em: '', numero_revisao: '1', versao_controle: '1' }],
        },
        {
            name: 'repetição idempotente não cria segunda revisão',
            sql: `SELECT count(*) FROM public.salvar_parecer_orientacao(${quote(review)},${quote(request)},${quote(ids.version)},${quote(ids.professor)},'Parecer sintético privado',false,0,NULL); SELECT count(*) FROM public.revisoes_versao WHERE id_versao=${quote(ids.version)};`,
            scalarSequence: ['1', '1'],
        },
        {
            name: 'chave idempotente não pode ser reutilizada com outro texto',
            sql: `SELECT public.salvar_parecer_orientacao(${quote(review)},${quote(request)},${quote(ids.version)},${quote(ids.professor)},'Outro parecer sintético',false,0,NULL);`,
            error: /REQUISICAO_REVISAO_REUTILIZADA/,
        },
        {
            name: 'controle otimista recusa cliente desatualizado',
            sql: `SELECT public.salvar_parecer_orientacao(gen_random_uuid(),gen_random_uuid(),${quote(ids.version)},${quote(ids.professor)},'Parecer concorrente sintético',true,0,NULL);`,
            error: /REVISAO_DESATUALIZADA/,
        },
        {
            name: 'conclusão publica o rascunho explicitamente',
            sql: `SELECT concluida,numero_revisao,versao_controle,(publicada_em IS NOT NULL) AS publicada FROM public.salvar_parecer_orientacao(gen_random_uuid(),${quote(publishRequest)},${quote(ids.version)},${quote(ids.professor)},'Parecer sintético publicado',true,1,NULL);`,
            rows: [{ concluida: 't', numero_revisao: '1', versao_controle: '2', publicada: 't' }],
        },
        {
            name: 'parecer publicado não volta a rascunho',
            sql: `SELECT public.salvar_parecer_orientacao(gen_random_uuid(),gen_random_uuid(),${quote(ids.version)},${quote(ids.professor)},'Tentativa de reabrir parecer',false,2,NULL);`,
            error: /REVISAO_PUBLICADA_IMUTAVEL/,
        },
        {
            name: 'correção publicada exige justificativa',
            sql: `SELECT public.salvar_parecer_orientacao(gen_random_uuid(),gen_random_uuid(),${quote(ids.version)},${quote(ids.professor)},'Parecer corrigido sem justificativa',true,2,NULL);`,
            error: /JUSTIFICATIVA_OBRIGATORIA/,
        },
        {
            name: 'correção cria nova revisão e preserva a anterior',
            sql: `SELECT numero_revisao,versao_controle,id_revisao_anterior FROM public.salvar_parecer_orientacao(${quote(correctionReview)},${quote(correctionRequest)},${quote(ids.version)},${quote(ids.professor)},'Parecer sintético corrigido',true,2,'Correção de referência no parecer anterior'); SELECT string_agg(numero_revisao::TEXT || ':' || parecer,'|' ORDER BY numero_revisao) FROM public.revisoes_versao WHERE id_versao=${quote(ids.version)};`,
            scalarSequence: [`2|3|${review}`, '1:Parecer sintético publicado|2:Parecer sintético corrigido'],
        },
        {
            name: 'linha publicada recusa alteração e exclusão diretas',
            sql: `UPDATE public.revisoes_versao SET parecer='Sobrescrita indevida' WHERE id=${quote(review)};`,
            error: /REVISAO_PUBLICADA_IMUTAVEL|permission denied for table revisoes_versao/i,
        },
        {
            name: 'repetição de correção não cria nova linha nem novo evento',
            sql: `SELECT numero_revisao FROM public.salvar_parecer_orientacao(${quote(correctionReview)},${quote(correctionRequest)},${quote(ids.version)},${quote(ids.professor)},'Parecer sintético corrigido',true,2,'Correção de referência no parecer anterior'); SELECT count(*) FROM public.revisoes_versao WHERE id_versao=${quote(ids.version)}; SELECT count(*) FROM public.eventos_auditoria WHERE request_id=${quote(correctionRequest)};`,
            scalarSequence: ['2', '2', '1'],
        },
    ];
}

const concurrentReviewPublication = Object.freeze({
    name: 'duas publicações com a mesma versão esperada',
    expectation: 'exatamente uma transação conclui; a outra recebe REVISAO_DESATUALIZADA; permanece uma única revisão publicada para esse passo',
    transactionSql({ version, professor, expectedRevision, request, review, text, justification = null }) {
        return `BEGIN; SELECT numero_revisao,versao_controle FROM public.salvar_parecer_orientacao(${quote(review)},${quote(request)},${quote(version)},${quote(professor)},${quote(text)},true,${Number(expectedRevision)},${justification === null ? 'NULL' : quote(justification)}); COMMIT;`;
    },
});

module.exports = { buildReviewPublicationCases, concurrentReviewPublication };
