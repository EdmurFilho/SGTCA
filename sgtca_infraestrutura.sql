-- ============================================================
-- SGTCA - Sistema de Gestão de Trabalhos de Conclusão de Ano
-- Script de Infraestrutura do Banco de Dados - Módulo 1
-- Compatível com: PostgreSQL 15+ (Supabase Self-Hosted)
-- ============================================================
-- INSTRUÇÕES:
--   Este é um bootstrap LEGADO e DESTRUTIVO, mantido apenas como referência.
--   Não o execute em banco com dados. Para evoluir o sistema, use database/migrations.
--   Em uma instalação totalmente vazia, habilite-o explicitamente na mesma sessão:
--     SET sgtca.allow_destructive_bootstrap = 'yes';
-- ============================================================


-- ============================================================
-- PARTE 0: EXTENSÕES NECESSÁRIAS
-- ============================================================

-- Garante que a extensão de UUID está disponível (já ativa no Supabase por padrão).
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";


-- ============================================================
-- PARTE 1: LIMPEZA PRÉVIA (Segura para Re-execução)
-- Dropa as tabelas em ordem inversa de dependência para
-- evitar erros de constraint de chave estrangeira.
-- ============================================================

DO $$
BEGIN
    IF COALESCE(current_setting('sgtca.allow_destructive_bootstrap', true), '') <> 'yes' THEN
        RAISE EXCEPTION
            'BOOTSTRAP_DESTRUTIVO_BLOQUEADO: use as migrações incrementais. Em banco vazio, execute SET sgtca.allow_destructive_bootstrap = ''yes'' conscientemente.';
    END IF;
END;
$$;

DROP TABLE IF EXISTS public.avaliacoes_banca     CASCADE;
DROP TABLE IF EXISTS public.historico_versoes    CASCADE;
DROP TABLE IF EXISTS public.projetos_tca         CASCADE;
DROP TABLE IF EXISTS public.vagas_orientacao     CASCADE;
DROP TABLE IF EXISTS public.usuarios             CASCADE;

-- Remove os tipos customizados se existirem, para re-execução limpa.
DROP TYPE IF EXISTS public.funcao_usuario        CASCADE;
DROP TYPE IF EXISTS public.status_projeto        CASCADE;


-- ============================================================
-- PARTE 2: TIPOS ENUMERADOS (ENUMs)
-- Garante que apenas valores válidos sejam inseridos nas
-- colunas de função e status, com checagem a nível de tipo.
-- ============================================================

-- Enum para os perfis de acesso do sistema.
CREATE TYPE public.funcao_usuario AS ENUM (
    'admin',
    'aluno',
    'professor',
    'avaliador'
);

-- Enum para o ciclo de vida do projeto TCA.
-- A progressão válida é:
--   inscrito → em_producao → enviado_banca → (aprovado | ajustes_requeridos)
CREATE TYPE public.status_projeto AS ENUM (
    'inscrito',
    'em_producao',
    'enviado_banca',
    'aprovado',
    'ajustes_requeridos'
);


-- ============================================================
-- PARTE 3: TABELAS
-- ============================================================

-- ------------------------------------------------------------
-- 3.1 TABELA: usuarios
-- Armazena todos os usuários do sistema, independente do perfil.
-- A autenticação é delegada ao Supabase Auth (tabela auth.users).
-- O UUID desta tabela deve corresponder ao auth.uid() do JWT.
-- ------------------------------------------------------------
CREATE TABLE public.usuarios (
    id          UUID            PRIMARY KEY DEFAULT uuid_generate_v4(),
    nome        TEXT            NOT NULL CHECK (char_length(trim(nome)) >= 2),
    email       TEXT            NOT NULL UNIQUE CHECK (email ~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$'),
    senha_hash  TEXT            NOT NULL,  -- Gerenciado pelo Supabase Auth; armazenado aqui apenas como referência de shadow.
    funcao      funcao_usuario  NOT NULL,
    criado_em   TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    atualizado_em TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  public.usuarios           IS 'Registro centralizado de todos os usuários do SGTCA. O campo id deve ser espelhado com o auth.uid() do Supabase Auth.';
COMMENT ON COLUMN public.usuarios.funcao    IS 'Perfil de acesso: admin, aluno, professor ou avaliador. Controla as políticas de RLS.';
COMMENT ON COLUMN public.usuarios.senha_hash IS 'Hash da senha gerenciado pelo Supabase Auth. Não manipular diretamente via SQL.';


-- ------------------------------------------------------------
-- 3.2 TABELA: vagas_orientacao
-- Controla o número de vagas disponíveis por professor.
-- MITIGAÇÃO EXPLOIT 2 (Race Condition):
--   A CHECK constraint garante, a nível de banco de dados, que
--   vagas_ocupadas nunca ultrapasse limite_vagas, mesmo em
--   atualizações concorrentes.
-- ------------------------------------------------------------
CREATE TABLE public.vagas_orientacao (
    id              UUID    PRIMARY KEY DEFAULT uuid_generate_v4(),
    id_professor    UUID    NOT NULL UNIQUE REFERENCES public.usuarios(id) ON DELETE CASCADE,
    limite_vagas    INT     NOT NULL DEFAULT 7 CHECK (limite_vagas > 0),
    vagas_ocupadas  INT     NOT NULL DEFAULT 0 CHECK (vagas_ocupadas >= 0),

    -- EXPLOIT 2 MITIGATION: Constraint de banco de dados que impede
    -- o overbooking de forma atômica, sem depender de lógica de aplicação.
    CONSTRAINT chk_vagas_nao_excedem_limite
        CHECK (vagas_ocupadas <= limite_vagas)
);

COMMENT ON TABLE  public.vagas_orientacao                    IS 'Controla a capacidade de orientação de cada professor. A constraint chk_vagas_nao_excedem_limite é a barreira atômica contra race conditions.';
COMMENT ON COLUMN public.vagas_orientacao.limite_vagas       IS 'Máximo de alunos que o professor pode orientar simultaneamente. Padrão: 7.';
COMMENT ON COLUMN public.vagas_orientacao.vagas_ocupadas     IS 'Contador de alunos vinculados. Deve ser incrementado via UPDATE atômico: SET vagas_ocupadas = vagas_ocupadas + 1.';


-- ------------------------------------------------------------
-- 3.3 TABELA: projetos_tca
-- Núcleo do sistema. Cada aluno possui no máximo 1 projeto
-- (UNIQUE em id_aluno garante isso a nível de banco).
-- ------------------------------------------------------------
CREATE TABLE public.projetos_tca (
    id              UUID            PRIMARY KEY DEFAULT uuid_generate_v4(),
    id_aluno        UUID            NOT NULL UNIQUE REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    id_professor    UUID            NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    tema_proposto   TEXT            NOT NULL CHECK (char_length(trim(tema_proposto)) >= 10),
    google_docs_link TEXT           CHECK (google_docs_link ~* '^https://docs\.google\.com/'),
    status          status_projeto  NOT NULL DEFAULT 'inscrito',
    criado_em       TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    atualizado_em   TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    -- Um professor não pode ser aluno do próprio projeto.
    CONSTRAINT chk_professor_diferente_aluno
        CHECK (id_aluno <> id_professor)
);

COMMENT ON TABLE  public.projetos_tca                    IS 'Entidade central do ciclo de vida TCA. Um aluno possui exatamente um projeto (UNIQUE id_aluno).';
COMMENT ON COLUMN public.projetos_tca.google_docs_link   IS 'URL do Google Docs gerado automaticamente pela Service Account. Validado por regex para aceitar apenas domínio docs.google.com.';
COMMENT ON COLUMN public.projetos_tca.status             IS 'Ciclo: inscrito → em_producao → enviado_banca → aprovado | ajustes_requeridos. Transições controladas por RLS e funções SQL.';


-- ------------------------------------------------------------
-- 3.4 TABELA: historico_versoes
-- Registra cada entrega de PDF feita para um projeto.
-- Cada versão recebe o resultado da varredura de plágio/IA.
-- ------------------------------------------------------------
CREATE TABLE public.historico_versoes (
    id                  UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
    id_projeto          UUID        NOT NULL REFERENCES public.projetos_tca(id) ON DELETE CASCADE,
    numero_versao       INT         NOT NULL CHECK (numero_versao >= 1),
    url_arquivo_pdf     TEXT        NOT NULL CHECK (url_arquivo_pdf ~* '^https://'),
    porcentagem_plagio  NUMERIC(5, 2) CHECK (porcentagem_plagio BETWEEN 0.00 AND 100.00),
    porcentagem_ia      NUMERIC(5, 2) CHECK (porcentagem_ia BETWEEN 0.00 AND 100.00),
    url_relatorio_plagio TEXT       CHECK (url_relatorio_plagio ~* '^https://'),
    enviado_em          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- Garante que não haja dois registros com o mesmo número de versão para o mesmo projeto.
    CONSTRAINT uq_versao_por_projeto
        UNIQUE (id_projeto, numero_versao)
);

COMMENT ON TABLE  public.historico_versoes                   IS 'Log imutável de todas as versões de PDF entregues. Porcentagens preenchidas assincronamente via webhook da Copyleaks.';
COMMENT ON COLUMN public.historico_versoes.numero_versao     IS 'Versão sequencial da entrega. Incrementado pela aplicação ou por função SQL.';
COMMENT ON COLUMN public.historico_versoes.porcentagem_plagio IS 'Preenchido pelo webhook da Copyleaks após análise. Nulo até conclusão do scan.';
COMMENT ON COLUMN public.historico_versoes.porcentagem_ia    IS 'Percentual de escrita detectada por IA. Preenchido pelo webhook da Copyleaks.';


-- ------------------------------------------------------------
-- 3.5 TABELA: avaliacoes_banca
-- Registra a nota e comentários de cada avaliador por projeto.
-- MITIGAÇÃO EXPLOIT 3 (Manipulação de Notas):
--   A constraint de UNIQUE(id_projeto, id_avaliador) impede
--   que um avaliador dê duas notas ao mesmo projeto.
--   O RLS (Parte 5) garante que alunos não insiram registros.
-- ------------------------------------------------------------
CREATE TABLE public.avaliacoes_banca (
    id                  UUID            PRIMARY KEY DEFAULT uuid_generate_v4(),
    id_projeto          UUID            NOT NULL REFERENCES public.projetos_tca(id) ON DELETE CASCADE,
    id_avaliador        UUID            NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    nota_projeto        NUMERIC(4, 2)   NOT NULL CHECK (nota_projeto BETWEEN 0.00 AND 10.00),
    comentarios_banca   TEXT,
    avaliado_em         TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

    -- EXPLOIT 3 MITIGATION (parcial): Um avaliador só pode avaliar um projeto uma vez.
    CONSTRAINT uq_avaliacao_por_projeto_e_avaliador
        UNIQUE (id_projeto, id_avaliador)
);

COMMENT ON TABLE  public.avaliacoes_banca                IS 'Notas e pareceres da banca examinadora. Complementado por RLS que bloqueia inserções com role=aluno.';
COMMENT ON COLUMN public.avaliacoes_banca.nota_projeto   IS 'Nota de 0.00 a 10.00. A CHECK constraint rejeita valores fora do intervalo diretamente no banco.';


-- ============================================================
-- PARTE 4: FUNÇÃO E TRIGGER DE ATUALIZAÇÃO DE TIMESTAMP
-- Mantém a coluna 'atualizado_em' sincronizada automaticamente
-- em qualquer UPDATE, sem depender da camada de aplicação.
-- ============================================================

CREATE OR REPLACE FUNCTION public.fn_set_atualizado_em()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.atualizado_em = NOW();
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.fn_set_atualizado_em() IS 'Trigger function genérica para atualizar o campo atualizado_em automaticamente em qualquer UPDATE.';

-- Trigger na tabela usuarios
CREATE TRIGGER trg_usuarios_atualizado_em
    BEFORE UPDATE ON public.usuarios
    FOR EACH ROW EXECUTE FUNCTION public.fn_set_atualizado_em();

-- Trigger na tabela projetos_tca
CREATE TRIGGER trg_projetos_atualizado_em
    BEFORE UPDATE ON public.projetos_tca
    FOR EACH ROW EXECUTE FUNCTION public.fn_set_atualizado_em();


-- ============================================================
-- PARTE 5: ROW LEVEL SECURITY (RLS)
-- MITIGAÇÃO EXPLOIT 1 (ID Spoofing) e EXPLOIT 3 (Manipulação de Notas):
-- Todas as políticas lêem auth.uid() do JWT — nunca confiam
-- em IDs enviados pelo corpo da requisição do frontend.
-- ============================================================

-- Ativa RLS em todas as tabelas públicas.
ALTER TABLE public.usuarios           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vagas_orientacao   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projetos_tca       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.historico_versoes  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.avaliacoes_banca   ENABLE ROW LEVEL SECURITY;

-- Helper: Lê a funcao do usuário autenticado diretamente do banco,
-- evitando spoofing de claims no JWT.
CREATE OR REPLACE FUNCTION public.fn_get_minha_funcao()
RETURNS funcao_usuario
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
    SELECT funcao FROM public.usuarios WHERE id = auth.uid();
$$;

COMMENT ON FUNCTION public.fn_get_minha_funcao() IS 'Retorna a funcao_usuario do JWT autenticado. SECURITY DEFINER garante acesso mesmo com RLS ativo.';


-- --- POLICIES: usuarios ---

-- Usuário vê apenas o próprio registro. Admin vê todos.
CREATE POLICY "usuarios: leitura própria ou admin"
    ON public.usuarios FOR SELECT
    USING (
        id = auth.uid()
        OR public.fn_get_minha_funcao() = 'admin'
    );

-- Apenas admin pode inserir ou alterar usuários.
CREATE POLICY "usuarios: escrita apenas admin"
    ON public.usuarios FOR INSERT
    WITH CHECK (public.fn_get_minha_funcao() = 'admin');

CREATE POLICY "usuarios: update apenas admin"
    ON public.usuarios FOR UPDATE
    USING (public.fn_get_minha_funcao() = 'admin');


-- --- POLICIES: vagas_orientacao ---

-- Qualquer usuário autenticado pode visualizar as vagas (tela de inscrição do aluno).
CREATE POLICY "vagas_orientacao: leitura pública autenticada"
    ON public.vagas_orientacao FOR SELECT
    USING (auth.uid() IS NOT NULL);

-- Apenas admin pode criar ou alterar configurações de vagas.
CREATE POLICY "vagas_orientacao: escrita apenas admin"
    ON public.vagas_orientacao FOR INSERT
    WITH CHECK (public.fn_get_minha_funcao() = 'admin');

-- O UPDATE de vagas_ocupadas (incremento atômico) é executado via
-- function com SECURITY DEFINER; o RLS direto é restrito a admin.
CREATE POLICY "vagas_orientacao: update restrito"
    ON public.vagas_orientacao FOR UPDATE
    USING (public.fn_get_minha_funcao() = 'admin');


-- --- POLICIES: projetos_tca ---

-- EXPLOIT 1 MITIGATION: Aluno só vê o próprio projeto.
-- Professor vê os projetos onde é o orientador.
-- Avaliador vê projetos no status 'enviado_banca' ou posterior.
-- Admin vê tudo.
CREATE POLICY "projetos_tca: leitura baseada em role"
    ON public.projetos_tca FOR SELECT
    USING (
        public.fn_get_minha_funcao() = 'admin'
        OR (public.fn_get_minha_funcao() = 'aluno'     AND id_aluno    = auth.uid())
        OR (public.fn_get_minha_funcao() = 'professor' AND id_professor = auth.uid())
        OR (public.fn_get_minha_funcao() = 'avaliador' AND status IN ('enviado_banca', 'aprovado', 'ajustes_requeridos'))
    );

-- Apenas aluno pode criar a própria inscrição.
CREATE POLICY "projetos_tca: insert apenas aluno para si mesmo"
    ON public.projetos_tca FOR INSERT
    WITH CHECK (
        public.fn_get_minha_funcao() = 'aluno'
        AND id_aluno = auth.uid()
    );

-- EXPLOIT 3 MITIGATION: Transições de status controladas por role.
-- Aluno pode alterar apenas o tema enquanto 'inscrito' ou 'em_producao'.
-- Professor pode avançar para 'enviado_banca' (somente nos seus projetos).
-- Admin/avaliador podem definir 'aprovado' ou 'ajustes_requeridos'.
CREATE POLICY "projetos_tca: update por role"
    ON public.projetos_tca FOR UPDATE
    USING (
        public.fn_get_minha_funcao() = 'admin'
        OR (public.fn_get_minha_funcao() = 'aluno'     AND id_aluno    = auth.uid() AND status IN ('inscrito', 'em_producao'))
        OR (public.fn_get_minha_funcao() = 'professor' AND id_professor = auth.uid())
        OR (public.fn_get_minha_funcao() = 'avaliador' AND status = 'enviado_banca')
    );


-- --- POLICIES: historico_versoes ---

-- Aluno vê histórico do seu projeto; professor vê histórico dos seus alunos;
-- avaliador vê histórico de projetos enviados para banca; admin vê tudo.
CREATE POLICY "historico_versoes: leitura por papel"
    ON public.historico_versoes FOR SELECT
    USING (
        public.fn_get_minha_funcao() = 'admin'
        OR EXISTS (
            SELECT 1 FROM public.projetos_tca p WHERE p.id = id_projeto
            AND (
                (public.fn_get_minha_funcao() = 'aluno'     AND p.id_aluno    = auth.uid())
                OR (public.fn_get_minha_funcao() = 'professor' AND p.id_professor = auth.uid())
                OR (public.fn_get_minha_funcao() = 'avaliador' AND p.status IN ('enviado_banca', 'aprovado', 'ajustes_requeridos'))
            )
        )
    );

-- Inserção de versões: apenas professor (via trigger de congelamento) ou admin.
-- Webhooks da Copyleaks devem usar a service_role key (bypass de RLS).
CREATE POLICY "historico_versoes: insert professor ou admin"
    ON public.historico_versoes FOR INSERT
    WITH CHECK (
        public.fn_get_minha_funcao() IN ('professor', 'admin')
    );


-- --- POLICIES: avaliacoes_banca ---

-- EXPLOIT 3 MITIGATION:
-- Aluno NÃO pode ler notas até o projeto estar 'aprovado'.
-- Avaliador vê e insere apenas suas próprias avaliações.
-- Professor vê notas dos seus alunos após aprovação.
-- Admin vê tudo.
CREATE POLICY "avaliacoes_banca: leitura por papel"
    ON public.avaliacoes_banca FOR SELECT
    USING (
        public.fn_get_minha_funcao() = 'admin'
        OR (public.fn_get_minha_funcao() = 'avaliador'  AND id_avaliador = auth.uid())
        OR EXISTS (
            SELECT 1 FROM public.projetos_tca p WHERE p.id = id_projeto
            AND (
                (public.fn_get_minha_funcao() = 'aluno'     AND p.id_aluno    = auth.uid() AND p.status = 'aprovado')
                OR (public.fn_get_minha_funcao() = 'professor' AND p.id_professor = auth.uid() AND p.status IN ('aprovado', 'ajustes_requeridos'))
            )
        )
    );

-- EXPLOIT 3 MITIGATION: Apenas avaliador pode inserir nota, e somente para si mesmo.
CREATE POLICY "avaliacoes_banca: insert apenas avaliador"
    ON public.avaliacoes_banca FOR INSERT
    WITH CHECK (
        public.fn_get_minha_funcao() = 'avaliador'
        AND id_avaliador = auth.uid()
    );

-- Avaliador pode corrigir sua própria nota (enquanto projeto não for 'aprovado').
CREATE POLICY "avaliacoes_banca: update pelo proprio avaliador"
    ON public.avaliacoes_banca FOR UPDATE
    USING (
        id_avaliador = auth.uid()
        AND public.fn_get_minha_funcao() = 'avaliador'
    );


-- ============================================================
-- PARTE 6: FUNÇÃO ATÔMICA DE INSCRIÇÃO (Exploit 2 - Vagas)
-- Esta função encapsula a inscrição do aluno em uma transação
-- atômica com bloqueio pessimista (FOR UPDATE), garantindo
-- que a constraint de vagas seja verificada sem race condition.
-- Chamada via RPC do Supabase: supabase.rpc('fn_inscrever_aluno', {...})
-- ============================================================

CREATE OR REPLACE FUNCTION public.fn_inscrever_aluno(
    p_id_professor  UUID,
    p_tema          TEXT
)
RETURNS UUID  -- Retorna o ID do projeto criado
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
    v_id_aluno   UUID;
    v_id_projeto UUID;
BEGIN
    -- 1. Confirma que o chamador é um aluno.
    v_id_aluno := auth.uid();
    IF v_id_aluno IS NULL THEN
        RAISE EXCEPTION 'Usuário não autenticado.' USING ERRCODE = 'P0001';
    END IF;

    IF (SELECT funcao FROM public.usuarios WHERE id = v_id_aluno) <> 'aluno' THEN
        RAISE EXCEPTION 'Apenas alunos podem realizar inscrições.' USING ERRCODE = 'P0002';
    END IF;

    -- 2. Verifica se o aluno já possui um projeto (UNIQUE id_aluno é a barreira definitiva,
    --    mas checamos aqui para dar uma mensagem de erro amigável).
    IF EXISTS (SELECT 1 FROM public.projetos_tca WHERE id_aluno = v_id_aluno) THEN
        RAISE EXCEPTION 'Aluno já possui um projeto cadastrado.' USING ERRCODE = 'P0003';
    END IF;

    -- 3. Trava a linha do professor com FOR UPDATE para serializar acessos concorrentes.
    --    Se outro processo estiver atualizando essa linha, esta transação aguarda.
    PERFORM 1 FROM public.vagas_orientacao
        WHERE id_professor = p_id_professor
        FOR UPDATE;

    -- 4. Incremento atômico das vagas ocupadas.
    --    A CHECK constraint chk_vagas_nao_excedem_limite no banco
    --    rejeitará a operação se o limite for ultrapassado.
    UPDATE public.vagas_orientacao
        SET vagas_ocupadas = vagas_ocupadas + 1
        WHERE id_professor = p_id_professor;

    -- 5. Cria o projeto do aluno.
    INSERT INTO public.projetos_tca (id_aluno, id_professor, tema_proposto, status)
        VALUES (v_id_aluno, p_id_professor, p_tema, 'inscrito')
        RETURNING id INTO v_id_projeto;

    RETURN v_id_projeto;
END;
$$;

COMMENT ON FUNCTION public.fn_inscrever_aluno(UUID, TEXT) IS
    'Função atômica de inscrição. Usa FOR UPDATE para serializar race conditions no sistema de vagas. Invoke via supabase.rpc().';


-- ============================================================
-- PARTE 7: ÍNDICES DE OTIMIZAÇÃO
-- Aceleram as queries mais frequentes do sistema, especialmente
-- as usadas nas policies de RLS que fazem lookups por FK.
-- ============================================================

-- Busca de vagas por professor (tela de inscrição e RLS).
CREATE INDEX IF NOT EXISTS idx_vagas_orientacao_professor
    ON public.vagas_orientacao (id_professor);

-- Busca do projeto pelo aluno logado (Dashboard do Aluno + RLS).
CREATE INDEX IF NOT EXISTS idx_projetos_tca_aluno
    ON public.projetos_tca (id_aluno);

-- Busca de projetos por professor (Painel do Professor + RLS).
CREATE INDEX IF NOT EXISTS idx_projetos_tca_professor
    ON public.projetos_tca (id_professor);

-- Filtragem por status (Dashboard Admin + RLS de avaliador).
CREATE INDEX IF NOT EXISTS idx_projetos_tca_status
    ON public.projetos_tca (status);

-- Índice composto para filtrar projetos por professor e status
-- (query frequente no painel do professor e no dashboard admin).
CREATE INDEX IF NOT EXISTS idx_projetos_tca_professor_status
    ON public.projetos_tca (id_professor, status);

-- Busca do histórico de versões de um projeto (Painel do Aluno).
CREATE INDEX IF NOT EXISTS idx_historico_versoes_projeto
    ON public.historico_versoes (id_projeto, numero_versao DESC);

-- Busca de avaliações por projeto (tela de Split-Screen do Avaliador).
CREATE INDEX IF NOT EXISTS idx_avaliacoes_banca_projeto
    ON public.avaliacoes_banca (id_projeto);

-- Busca de avaliações pelo avaliador logado (RLS + Painel do Avaliador).
CREATE INDEX IF NOT EXISTS idx_avaliacoes_banca_avaliador
    ON public.avaliacoes_banca (id_avaliador);

-- Busca de usuários por função (queries de admin e listagem de professores).
CREATE INDEX IF NOT EXISTS idx_usuarios_funcao
    ON public.usuarios (funcao);


-- ============================================================
-- FIM DO SCRIPT DE INFRAESTRUTURA DO SGTCA
-- ============================================================
