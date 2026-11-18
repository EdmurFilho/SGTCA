'use strict';
// F1-B (074): orientadores — lista da coordenação, linha de interesse e foto. O banco decide quem pode
// (campanhas.gerenciar global para gerir; qualquer ator em estado normal para ver a foto aprovada).
// Este serviço só monta as chamadas, confere o formato das respostas e traduz os erros em frases.
const { createHash } = require('node:crypto');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { ADVISOR_PHOTO_MAX_BYTES, ADVISOR_PHOTO_TYPES } = require('../advisor-photo-validation');

const MESSAGES = new Map([
    ['SGTCA_ACESSO_NEGADO', [403, 'Sua conta não pode gerenciar os orientadores.']],
    ['SGTCA_PERMISSAO_NEGADA', [403, 'Sua conta não pode gerenciar os orientadores.']],
    ['SGTCA_ATOR_NAO_AUTORIZADO', [403, 'Sua conta não tem acesso.']],
    ['SGTCA_AUTORIZACAO_OCUPADA', [409, 'Outra alteração deste orientador está em andamento. Tente de novo em instantes.']],
    ['ORIENTADOR_NAO_ENCONTRADO', [404, 'Orientador não encontrado. Confira se a conta é de um professor ativo.']],
    ['ORIENTADOR_SEM_FOTO', [404, 'Este orientador ainda não tem foto.']],
    ['ORIENTADOR_LINHA_INVALIDA', [400, 'A linha de interesse aceita até 60 caracteres, sem quebras de linha.']],
    ['ORIENTADOR_FOTO_INVALIDA', [422, 'Não foi possível guardar esta foto. Gere a foto de novo pelo recorte da tela.']],
]);
const HEX64 = /^[0-9a-f]{64}$/;

function unavailable() { return new HttpError(503, 'ADVISORS_UNAVAILABLE', 'Os orientadores estão temporariamente indisponíveis. Tente de novo em instantes.'); }
function mapError(error) {
    if (error instanceof HttpError) return error;
    const text = typeof error?.message === 'string' ? error.message : '';
    if (error?.code === 'P0001') {
        for (const [marker, [status, message]] of MESSAGES) if (text.includes(marker)) return new HttpError(status, marker, message);
    }
    if (error?.code === '55P03' || error?.code === '40P01' || error?.code === '40001') {
        return new HttpError(409, 'ADVISOR_BUSY', 'Outra alteração deste orientador está em andamento. Tente de novo em instantes.');
    }
    return unavailable();
}
function advisorId(value) {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new HttpError(400, 'ADVISOR_ID_INVALID', 'Identificador de orientador inválido.');
    return value.toLowerCase();
}

const isText = (v, max) => v === null || (typeof v === 'string' && v.length <= max);
const isDate = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
const int = v => (Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : null);

// Só os campos que a tela usa, conferidos; qualquer coisa fora do formato vira indisponibilidade (falha fechada).
function advisorDto(o) {
    if (!o || typeof o !== 'object' || !UUID_PATTERN.test(o.id || '') || typeof o.nome !== 'string' || !isText(o.linha_interesse ?? null, 60)) throw unavailable();
    const foto = o.foto ? { versao: String(o.foto.versao || ''), tipo: o.foto.tipo, enviada_em: o.foto.enviada_em } : null;
    if (foto && (!/^[0-9a-f]{16}$/.test(foto.versao) || !ADVISOR_PHOTO_TYPES.includes(foto.tipo) || !isDate(foto.enviada_em))) throw unavailable();
    const pendente = o.foto_em_verificacao ? { enviada_em: o.foto_em_verificacao.enviada_em } : null;
    if (pendente && !isDate(pendente.enviada_em)) throw unavailable();
    const recusa = o.ultima_recusa && ['rejeitada', 'falhou'].includes(o.ultima_recusa.situacao)
        ? { situacao: o.ultima_recusa.situacao, em: isDate(o.ultima_recusa.em) ? o.ultima_recusa.em : null } : null;
    const vagas = o.vagas ? { total: int(o.vagas.total), ocupadas: int(o.vagas.ocupadas),
        area: typeof o.vagas.area === 'string' ? o.vagas.area.slice(0, 500) : null } : null;
    if (vagas && (vagas.total === null || vagas.ocupadas === null)) throw unavailable();
    return { id: o.id.toLowerCase(), nome: o.nome, linha_interesse: o.linha_interesse ?? null, foto, foto_em_verificacao: pendente,
        ultima_recusa: recusa, vagas };
}

function createAdvisorPhotosService({ gateway }) {
    async function run(actor, sql, values) {
        if (!gateway || typeof gateway.withActor !== 'function') throw unavailable();
        try {
            return await gateway.withActor({ userId: actor.userId, requestId: actor.requestId }, async tx => {
                const result = await tx.query(sql, values);
                if (!Array.isArray(result?.rows) || result.rows.length !== 1) throw new Error('resposta');
                return result.rows[0];
            });
        } catch (error) { throw mapError(error); }
    }
    return Object.freeze({
        async list(actor) {
            const r = (await run(actor, 'SELECT sgtca.listar_orientadores_coordenacao() AS r', [])).r;
            if (!r || typeof r !== 'object' || !Array.isArray(r.orientadores)) throw unavailable();
            const c = r.campanha;
            const campanha = c && UUID_PATTERN.test(c.id || '') && typeof c.nome === 'string'
                ? { id: c.id, nome: c.nome, codigo: typeof c.codigo === 'string' ? c.codigo : null, estado: typeof c.estado === 'string' ? c.estado : null } : null;
            return { campanha, orientadores: r.orientadores.map(advisorDto), total: int(r.total), limite: int(r.limite) };
        },
        async setInterest(actor, id, linha) {
            const r = (await run(actor, 'SELECT sgtca.definir_linha_interesse_orientador($1::uuid,$2::text) AS r', [advisorId(id), linha])).r;
            if (!r || r.id !== advisorId(id) || !isText(r.linha_interesse ?? null, 60)) throw unavailable();
            return { id: r.id, linha_interesse: r.linha_interesse ?? null };
        },
        async upload(actor, id, photo) {
            if (!photo || !Buffer.isBuffer(photo.bytes) || photo.bytes.length > ADVISOR_PHOTO_MAX_BYTES || !ADVISOR_PHOTO_TYPES.includes(photo.type)) throw unavailable();
            const r = (await run(actor, 'SELECT sgtca.enviar_foto_orientador($1::uuid,$2::bytea,$3::text) AS r', [advisorId(id), photo.bytes, photo.type])).r;
            if (!r || r.id !== advisorId(id) || !isDate(r.foto_em_verificacao?.enviada_em)) throw unavailable();
            return { id: r.id, foto_em_verificacao: { enviada_em: r.foto_em_verificacao.enviada_em }, tem_foto_atual: r.tem_foto_atual === true };
        },
        async remove(actor, id) {
            const r = (await run(actor, 'SELECT sgtca.remover_foto_orientador($1::uuid) AS r', [advisorId(id)])).r;
            if (!r || r.id !== advisorId(id)) throw unavailable();
            return { id: r.id, foto: null, foto_em_verificacao: null };
        },
        // Entrega: confere tipo, tamanho e hash do que veio do banco antes de devolver os bytes.
        async read(actor, id, knownSha256 = null) {
            const known = typeof knownSha256 === 'string' && HEX64.test(knownSha256) ? knownSha256 : null;
            const row = await run(actor, 'SELECT foto_conteudo, foto_tipo, foto_sha256, foto_tamanho FROM sgtca.ler_foto_orientador($1::uuid,$2::text)', [advisorId(id), known]);
            const size = Number(row.foto_tamanho);
            if (!ADVISOR_PHOTO_TYPES.includes(row.foto_tipo) || !HEX64.test(row.foto_sha256 || '') || !Number.isSafeInteger(size)
                || size < 1 || size > ADVISOR_PHOTO_MAX_BYTES) throw unavailable();
            if (row.foto_conteudo == null) {
                if (known !== row.foto_sha256) throw unavailable();
                return { notModified: true, type: row.foto_tipo, sha256: row.foto_sha256 };
            }
            const bytes = row.foto_conteudo;
            if (!Buffer.isBuffer(bytes) || bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== row.foto_sha256) throw unavailable();
            return { notModified: false, bytes, type: row.foto_tipo, sha256: row.foto_sha256 };
        },
    });
}

module.exports = { createAdvisorPhotosService, mapAdvisorError: mapError };
