-- P6 (02/11/2026): retirada dos privilégios de dados do service_role em public/sgtca.
-- Pré-requisito: 049 aplicada e API sem uso de .from()/.rpc() do cliente administrativo.
-- Mantém USAGE no esquema public; não toca auth, storage, extensions, realtime, vault, graphql*.
-- A reversão exata é docs/rollback_050.sql, gerada da linha de base efetiva capturada antes desta migração.
-- RISCOS NO SUPABASE HOSPEDADO (não provados localmente; capturar a linha de base real antes de aplicar):
--  * Concessões com grantor supabase_admin (ou outro papel de que o aplicador não é membro) NÃO são revogáveis pelo
--    papel postgres: o REVOKE é silenciosamente ineficaz e a asserção final aborta a migração (falha fechada).
--  * service_role pode ter CREATE em public (por herança da plataforma): REVOKE CREATE aqui só vale se o grantor for o aplicador.
--  * Funções de membros de extensões em public (pg_depend deptype 'e', ex.: uuid-ossp) ficam FORA do REVOKE em massa de funções e
--    da asserção (funcao e funcao_acl): têm dono/ACL da extensão. Revisar a lista na linha de base de homologação.
--  * ACL padrão FOR ROLE supabase_admin permanece (aviso) e pode reconceder privilégios a objetos futuros daquele papel.
BEGIN;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA sgtca FROM service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA sgtca FROM service_role;
REVOKE ALL ON SCHEMA sgtca FROM service_role;
REVOKE CREATE ON SCHEMA public FROM service_role;

-- Funções de public/sgtca (exceto membros de extensões, que não são alterados): REVOKE por assinatura em vez de ALL FUNCTIONS.
DO $$
DECLARE f record;
BEGIN
 FOR f IN
  SELECT p.oid::regprocedure::text AS assinatura FROM pg_catalog.pg_proc p
  WHERE p.pronamespace IN ('public'::regnamespace, 'sgtca'::regnamespace)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
 LOOP
  -- ROUTINE cobre funções e procedimentos (revisão independente 06/11: FUNCTION falha com 42809 em procedimento).
  EXECUTE format('REVOKE ALL ON ROUTINE %s FROM service_role', f.assinatura);
 END LOOP;
END $$;

-- Funções legadas e de gatilho sem ACL explícita herdariam EXECUTE de PUBLIC (e, portanto, do service_role).
-- O disparo de gatilho não exige EXECUTE do chamador; o privilégio só é conferido na criação do gatilho.
DO $$
DECLARE f record;
BEGIN
 FOR f IN
  SELECT format('public.%I(%s)', p.proname, pg_catalog.oidvectortypes(p.proargtypes)) AS assinatura FROM pg_catalog.pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
    AND (p.prorettype = 'trigger'::regtype OR p.proname IN ('fn_get_minha_funcao', 'fn_inscrever_aluno',
         'inscrever_aluno_atomico', 'alterar_tema_projeto', 'enviar_mensagem_projeto',
         'marcar_leitura_canal', 'marcar_notificacao_lida'))
 LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.assinatura);
 END LOOP;
END $$;

-- Default privileges dos papéis aplicadores (o atual e, se membro, postgres), em public, sgtca ou globais.
DO $$
DECLARE d record; v_tipo text;
BEGIN
 FOR d IN
  SELECT a.defaclrole, pg_catalog.pg_get_userbyid(a.defaclrole) AS papel, a.defaclnamespace, a.defaclobjtype,
         CASE WHEN a.defaclnamespace = 0 THEN NULL ELSE a.defaclnamespace::regnamespace::text END AS esquema
  FROM pg_catalog.pg_default_acl a
  WHERE EXISTS (SELECT 1 FROM pg_catalog.aclexplode(a.defaclacl) x WHERE x.grantee = 'service_role'::regrole)
    AND (a.defaclnamespace = 0 OR a.defaclnamespace IN ('public'::regnamespace, 'sgtca'::regnamespace))
 LOOP
  IF NOT (d.defaclrole = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = current_user)
          OR (d.papel = 'postgres' AND pg_catalog.pg_has_role(current_user, d.defaclrole, 'MEMBER'))) THEN
   RAISE WARNING 'ACL padrão do papel % com service_role não pôde ser alterada por %', d.papel, current_user;
   CONTINUE;
  END IF;
  v_tipo := CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS'
                                  WHEN 'T' THEN 'TYPES' WHEN 'n' THEN 'SCHEMAS' END;
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I %s REVOKE ALL ON %s FROM service_role',
                 d.papel, CASE WHEN d.esquema IS NULL THEN '' ELSE 'IN SCHEMA ' || quote_ident(d.esquema) END, v_tipo);
 END LOOP;
END $$;

-- Asserção final: nenhum privilégio efetivo ou explícito do service_role em public/sgtca
-- (exceto USAGE do esquema public), nenhuma ACL padrão remanescente dos aplicadores e nenhuma associação
-- (qualquer opção) de service_role aos papéis sgtca_owner/sgtca_api/sgtca_document_worker/sgtca_upload_maintenance.
DO $$
DECLARE v_sr oid := 'service_role'::regrole; v_viol text[];
BEGIN
 SELECT array_agg(item ORDER BY item) INTO v_viol FROM (
  SELECT 'relacao:' || c.oid::regclass::text || ':' || a.privilege_type AS item
  FROM pg_catalog.pg_class c
  CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(c.relacl,
    pg_catalog.acldefault((CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))) a
  WHERE c.relnamespace IN ('public'::regnamespace, 'sgtca'::regnamespace)
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND a.grantee = v_sr
  UNION ALL
  SELECT 'dono_relacao:' || c.oid::regclass::text FROM pg_catalog.pg_class c
  WHERE c.relnamespace IN ('public'::regnamespace, 'sgtca'::regnamespace) AND c.relowner = v_sr
  UNION ALL
  SELECT 'efetivo_relacao:' || c.oid::regclass::text FROM pg_catalog.pg_class c
  WHERE c.relnamespace IN ('public'::regnamespace, 'sgtca'::regnamespace) AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND CASE WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f')
        THEN pg_catalog.has_table_privilege(v_sr, c.oid, (CASE WHEN pg_catalog.current_setting('server_version_num')::int>=170000 THEN 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN' ELSE 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER' END))
          OR pg_catalog.has_any_column_privilege(v_sr, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
        ELSE false END
  UNION ALL
  SELECT 'efetivo_sequencia:' || c.oid::regclass::text FROM pg_catalog.pg_class c
  WHERE c.relnamespace IN ('public'::regnamespace, 'sgtca'::regnamespace) AND c.relkind = 'S'
    AND CASE WHEN c.relkind = 'S' THEN pg_catalog.has_sequence_privilege(v_sr, c.oid, 'USAGE,SELECT,UPDATE') ELSE false END
  UNION ALL
  SELECT 'coluna:' || c.oid::regclass::text || '.' || t.attname || ':' || a.privilege_type
  FROM pg_catalog.pg_attribute t JOIN pg_catalog.pg_class c ON c.oid = t.attrelid
  CROSS JOIN LATERAL pg_catalog.aclexplode(t.attacl) a
  WHERE c.relnamespace IN ('public'::regnamespace, 'sgtca'::regnamespace)
    AND t.attnum > 0 AND NOT t.attisdropped AND t.attacl IS NOT NULL AND a.grantee = v_sr
  UNION ALL
  SELECT 'funcao:' || p.oid::regprocedure::text FROM pg_catalog.pg_proc p
  WHERE p.pronamespace IN ('public'::regnamespace, 'sgtca'::regnamespace)
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
    AND (p.proowner = v_sr OR pg_catalog.has_function_privilege(v_sr, p.oid, 'EXECUTE'))
  UNION ALL
  SELECT 'funcao_acl:' || p.oid::regprocedure::text FROM pg_catalog.pg_proc p
  CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
  WHERE p.pronamespace IN ('public'::regnamespace, 'sgtca'::regnamespace) AND a.grantee = v_sr
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  -- Privilégios efetivos de esquema (inclui herança de PUBLIC): sem CREATE em public nem USAGE em sgtca.
  SELECT 'esquema_efetivo:public:CREATE' WHERE pg_catalog.has_schema_privilege(v_sr, 'public', 'CREATE')
  UNION ALL
  SELECT 'esquema_efetivo:sgtca:USAGE' WHERE pg_catalog.has_schema_privilege(v_sr, 'sgtca', 'USAGE')
  UNION ALL
  -- service_role não pode assumir (SET) nem herdar (USAGE) nenhum dono de relação/função de public/sgtca.
  SELECT 'dono_acessivel:' || o.rolname || ':' || k.modo
  FROM pg_catalog.pg_roles o CROSS JOIN (VALUES ('SET'), ('USAGE')) k(modo)
  WHERE o.oid <> v_sr AND pg_catalog.pg_has_role(v_sr, o.oid, k.modo)
    AND (EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relowner = o.oid AND c.relnamespace IN ('public'::regnamespace, 'sgtca'::regnamespace))
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.proowner = o.oid AND p.pronamespace IN ('public'::regnamespace, 'sgtca'::regnamespace)))
  UNION ALL
  SELECT 'esquema:' || n.nspname || ':' || a.privilege_type FROM pg_catalog.pg_namespace n
  CROSS JOIN LATERAL pg_catalog.aclexplode(n.nspacl) a
  WHERE n.nspname IN ('public', 'sgtca') AND a.grantee = v_sr
    AND NOT (n.nspname = 'public' AND a.privilege_type = 'USAGE')
  UNION ALL
  -- service_role não pode ser membro (direto ou indireto, com qualquer opção INHERIT/SET/ADMIN) dos papéis do SGTCA:
  -- a associação devolveria por herança ou SET ROLE o acesso que esta migração retira.
  SELECT 'membro_catalogo:' || g.rolname || ':inherit=' || m.inherit_option::text || ':set=' || m.set_option::text || ':admin=' || m.admin_option::text
  FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles g ON g.oid = m.roleid
  WHERE m.member = v_sr AND g.rolname IN ('sgtca_owner', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance')
  UNION ALL
  SELECT 'membro_efetivo:' || g.rolname || ':' || k.modo
  FROM pg_catalog.pg_roles g CROSS JOIN (VALUES ('MEMBER'), ('SET'), ('USAGE')) k(modo)
  WHERE g.rolname IN ('sgtca_owner', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance')
    AND pg_catalog.pg_has_role(v_sr, g.oid, k.modo)
  UNION ALL
  SELECT 'acl_padrao:' || pg_catalog.pg_get_userbyid(d.defaclrole) || ':' || COALESCE(d.defaclnamespace::regnamespace::text, 'global') || ':' || d.defaclobjtype::text
  FROM pg_catalog.pg_default_acl d
  WHERE EXISTS (SELECT 1 FROM pg_catalog.aclexplode(d.defaclacl) x WHERE x.grantee = v_sr)
    AND (d.defaclnamespace = 0 OR d.defaclnamespace IN ('public'::regnamespace, 'sgtca'::regnamespace))
    AND (d.defaclrole = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = current_user)
         OR (pg_catalog.pg_get_userbyid(d.defaclrole) = 'postgres' AND pg_catalog.pg_has_role(current_user, d.defaclrole, 'MEMBER')))
 ) inventario;
 IF v_viol IS NOT NULL THEN
  RAISE EXCEPTION 'SERVICE_ROLE_PRIVILEGIOS_REMANESCENTES' USING DETAIL = array_to_string(v_viol, ', ');
 END IF;
END $$;
COMMIT;
