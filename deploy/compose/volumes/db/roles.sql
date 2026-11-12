-- Executado UMA vez, na criação do cluster (docker-entrypoint-initdb.d). Senhas vêm do ambiente do contêiner;
-- nada é gravado neste arquivo. Mesmo padrão do Supabase self-hosted, mas tolerante a papéis ausentes:
-- a imagem 17.x não tem supabase_functions_admin (sem Edge Functions), e um erro aqui abortaria o resto da
-- inicialização da imagem (que acerta, entre outros, os donos das funções do esquema auth).
\set pgpass `echo "$POSTGRES_PASSWORD"`

SELECT format('ALTER ROLE %I WITH PASSWORD %L', r, :'pgpass')
  FROM unnest(ARRAY['authenticator','pgbouncer','supabase_auth_admin','supabase_functions_admin','supabase_storage_admin']) AS r
 WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
\gexec
