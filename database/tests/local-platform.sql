-- Fixture exclusiva do runner local. NÃO instalar no Supabase.
-- Papéis e superfícies SQL mínimas; não simula validação JWT ou Storage real.
DO $$ BEGIN
    IF current_database() !~ '^sgtca_test_[a-f0-9]{16}$' THEN
        RAISE EXCEPTION 'BANCO_DE_TESTE_OBRIGATORIO';
    END IF;
END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$
    SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID;
$$;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, public BOOLEAN NOT NULL DEFAULT FALSE,
    file_size_limit BIGINT, allowed_mime_types TEXT[]
);
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
-- Pré-condição explícita: privilégios iniciais típicos da plataforma.
-- As migrações devem retirar acesso acadêmico dos papéis de navegador.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
