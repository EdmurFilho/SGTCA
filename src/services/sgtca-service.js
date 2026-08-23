'use strict';

const { HttpError } = require('../errors');

function rpcMessage(error) {
    return `${error?.message || ''} ${error?.details || ''}`;
}

function createSgtcaService({ supabaseAdmin }) {
    if (!supabaseAdmin) throw new TypeError('supabaseAdmin é obrigatório.');

    async function getProfile(userId, expectedRole) {
        const { data: profile, error } = await supabaseAdmin
            .from('usuarios')
            .select('id,nome,email,funcao')
            .eq('id', userId)
            .maybeSingle();

        if (error) throw error;
        if (!profile) {
            throw new HttpError(403, 'PROFILE_NOT_FOUND', 'Perfil de usuário não encontrado.');
        }
        if (expectedRole && profile.funcao !== expectedRole) {
            throw new HttpError(403, 'ROLE_FORBIDDEN', 'Seu perfil não possui acesso a este recurso.');
        }
        return profile;
    }

    return {
        async authenticate(token) {
            const { data, error } = await supabaseAdmin.auth.getUser(token);
            if (error || !data?.user) {
                throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido ou expirado.');
            }
            return { userId: data.user.id, email: data.user.email || null };
        },

        async getMyProfile({ userId }) {
            return getProfile(userId);
        },

        async checkReadiness() {
            const { error } = await supabaseAdmin
                .from('usuarios')
                .select('id', { head: true, count: 'exact' })
                .limit(1);
            if (error) throw error;
        },

        async enrollStudent({ studentId, professorId, theme }) {
            await getProfile(studentId, 'aluno');

            const { data, error } = await supabaseAdmin.rpc('inscrever_aluno_atomico', {
                p_id_aluno: studentId,
                p_id_professor: professorId,
                p_tema: theme,
            });

            if (error) {
                const message = rpcMessage(error);
                if (message.includes('VAGAS_ESGOTADAS')) {
                    throw new HttpError(409, 'NO_VACANCIES', 'As vagas deste orientador se esgotaram. Escolha outro professor.');
                }
                if (message.includes('JA_INSCRITO')) {
                    throw new HttpError(409, 'ALREADY_ENROLLED', 'Você já possui uma inscrição ativa.');
                }
                if (message.includes('PROFESSOR_NAO_ENCONTRADO')) {
                    throw new HttpError(404, 'ADVISOR_NOT_FOUND', 'Orientador não encontrado.');
                }
                throw error;
            }

            return data;
        },

        async getStudentDashboard({ studentId }) {
            const profile = await getProfile(studentId, 'aluno');
            const { data: project, error: projectError } = await supabaseAdmin
                .from('projetos_tca')
                .select(`
                    id,
                    tema_proposto,
                    google_docs_link,
                    status,
                    usuarios_professor:id_professor ( nome )
                `)
                .eq('id_aluno', studentId)
                .maybeSingle();

            if (projectError) throw projectError;
            if (project) return { perfil: profile, projeto: project, orientadores: [] };

            const { data: vacancies, error: vacanciesError } = await supabaseAdmin
                .from('vagas_orientacao')
                .select(`
                    id,
                    id_professor,
                    limite_vagas,
                    vagas_ocupadas,
                    usuarios!vagas_orientacao_id_professor_fkey ( nome )
                `)
                .order('vagas_ocupadas', { ascending: true });

            if (vacanciesError) throw vacanciesError;
            const advisors = (vacancies || []).filter(
                (vacancy) => vacancy.vagas_ocupadas < vacancy.limite_vagas,
            );
            return { perfil: profile, projeto: null, orientadores: advisors };
        },

        async getProfessorDashboard({ professorId }) {
            const profile = await getProfile(professorId, 'professor');
            const { data: vacancy, error: vacancyError } = await supabaseAdmin
                .from('vagas_orientacao')
                .select('limite_vagas,vagas_ocupadas')
                .eq('id_professor', professorId)
                .maybeSingle();

            if (vacancyError) throw vacancyError;

            const { data: projects, error: projectsError } = await supabaseAdmin
                .from('projetos_tca')
                .select(`
                    id,
                    id_professor,
                    tema_proposto,
                    google_docs_link,
                    status,
                    aluno_info:id_aluno ( nome, email )
                `)
                .eq('id_professor', professorId)
                .order('status', { ascending: true });

            if (projectsError) throw projectsError;
            return { perfil: profile, vaga: vacancy, projetos: projects || [] };
        },

        async sendProjectToBoard({ professorId, projectId }) {
            await getProfile(professorId, 'professor');

            const { data: current, error: findError } = await supabaseAdmin
                .from('projetos_tca')
                .select('id,status,id_professor')
                .eq('id', projectId)
                .eq('id_professor', professorId)
                .single();

            if (findError || !current) {
                throw new HttpError(404, 'PROJECT_NOT_FOUND', 'Projeto não encontrado ou não vinculado à sua orientação.');
            }
            if (current.status !== 'em_producao') {
                throw new HttpError(409, 'INVALID_PROJECT_STATE', 'Somente projetos em produção podem ser enviados à banca.');
            }

            const { data: updated, error: updateError } = await supabaseAdmin
                .from('projetos_tca')
                .update({ status: 'enviado_banca' })
                .eq('id', projectId)
                .eq('id_professor', professorId)
                .eq('status', 'em_producao')
                .select()
                .single();

            if (updateError || !updated) {
                throw new HttpError(409, 'PROJECT_STATE_CHANGED', 'O projeto foi alterado por outra operação. Atualize a página e tente novamente.');
            }
            return updated;
        },
    };
}

module.exports = { createSgtcaService };
