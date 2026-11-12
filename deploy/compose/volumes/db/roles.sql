-- Executado UMA vez, na criação do cluster (docker-entrypoint-initdb.d). Senhas vêm do ambiente do contêiner;
-- nada é gravado neste arquivo. Mesmo padrão do Supabase self-hosted.
\set pgpass `echo "$POSTGRES_PASSWORD"`

ALTER USER authenticator WITH PASSWORD :'pgpass';
ALTER USER pgbouncer WITH PASSWORD :'pgpass';
ALTER USER supabase_auth_admin WITH PASSWORD :'pgpass';
ALTER USER supabase_functions_admin WITH PASSWORD :'pgpass';
ALTER USER supabase_storage_admin WITH PASSWORD :'pgpass';
