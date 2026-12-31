-- Testes de editar/excluir usuário (0086) contra um Postgres LOCAL com as migrações aplicadas. Tudo é desfeito no fim (ROLLBACK).
-- Uso: psql -v ON_ERROR_STOP=1 -d <banco_local> -f scripts/testes/admin-usuarios.sql   (nunca em produção)
BEGIN;
CREATE SCHEMA tst;
CREATE FUNCTION tst.ok(_t text, _c boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF _c IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _t; END IF; RAISE NOTICE 'ok: %', _t; END $$;
CREATE FUNCTION tst.id(_n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('00000000-0000-0000-0000-' || lpad(_n::text, 12, '0'))::uuid $$;
CREATE FUNCTION tst.login(_n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', tst.id(_n), 'role', 'authenticated')::text, true); SELECT set_config('request.jwt.claim.sub', tst.id(_n)::text, true); SELECT NULL::void $$;
CREATE FUNCTION tst.fails(_sql text, _like text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN EXECUTE _sql; RETURN false; EXCEPTION WHEN others THEN
  IF SQLERRM NOT ILIKE _like THEN RAISE NOTICE 'erro inesperado: %', SQLERRM; RETURN false; END IF; RETURN true; END $$;
GRANT USAGE ON SCHEMA tst TO authenticated, anon;
CREATE TEMP TABLE v (k text PRIMARY KEY, x text); GRANT ALL ON v TO authenticated;
CREATE FUNCTION tst.g(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT x::uuid FROM v WHERE k = _k $$;

-- 1 dono da loja A; 2 dono da loja B; 3 vendedor da A; 8 administrador comum; 9 administrador principal
INSERT INTO auth.users (id, email, email_confirmed_at) SELECT tst.id(n), 'u' || n || '@teste.local', now() FROM generate_series(1, 9) n;
INSERT INTO auth.identities (id, provider_id, user_id, provider, identity_data)
  SELECT gen_random_uuid(), tst.id(n)::text, tst.id(n), 'email', jsonb_build_object('sub', tst.id(n), 'email', 'u' || n || '@teste.local') FROM generate_series(1, 9) n;
INSERT INTO user_roles (user_id, role) VALUES (tst.id(8), 'admin'), (tst.id(9), 'admin'), (tst.id(9), 'super_admin');
SET ROLE authenticated;
SELECT tst.login(1); INSERT INTO v SELECT 'A', create_store('Loja A', NULL);
SELECT tst.login(2); INSERT INTO v SELECT 'B', create_store('Loja B', NULL);
RESET ROLE;
INSERT INTO store_members (store_id, user_id, role, email) VALUES (tst.g('A'), tst.id(3), 'seller', 'u3@teste.local');
INSERT INTO clients (store_id, name) VALUES (tst.g('B'), 'Cliente B');
INSERT INTO conversations (store_id, phone, assigned_to) VALUES (tst.g('A'), '5511900000000', tst.id(3));

-- Permissão
SET ROLE anon;
SELECT tst.ok('anônimo não exclui', tst.fails($$SELECT admin_delete_user(tst.id(3), true, 'motivo teste')$$, '%permission denied%'));
SET ROLE authenticated;
SELECT tst.login(1);
SELECT tst.ok('dono de loja não edita', tst.fails($$SELECT admin_update_user(tst.id(3), 'x@teste.local', '{}', 'motivo teste')$$, '%administrador principal%'));
SELECT tst.ok('dono de loja não exclui', tst.fails($$SELECT admin_delete_user(tst.id(3), true, 'motivo teste')$$, '%administrador principal%'));
SELECT tst.ok('função interna fechada', tst.fails(format('SELECT set_member_role_core(%L, ''owner'', ''x'')', tst.id(3)), '%permission denied%'));
SELECT tst.login(8);
SELECT tst.ok('administrador comum não exclui', tst.fails($$SELECT admin_delete_user(tst.id(3), true, 'motivo teste')$$, '%administrador principal%'));
SELECT tst.login(9);
SELECT tst.ok('não exclui a si mesmo', tst.fails($$SELECT admin_delete_user(tst.id(9), true, 'motivo teste')$$, '%própria conta%'));
SELECT tst.ok('não edita administrador', tst.fails($$SELECT admin_update_user(tst.id(8), 'x@teste.local', '{}', 'motivo teste')$$, '%papel de plataforma%'));
SELECT tst.ok('não exclui administrador', tst.fails($$SELECT admin_delete_user(tst.id(8), true, 'motivo teste')$$, '%papel de plataforma%'));
SELECT tst.ok('motivo obrigatório', tst.fails($$SELECT admin_delete_user(tst.id(3), true, ' ')$$, '%motivo%'));

-- Editar
SELECT tst.ok('e-mail repetido', tst.fails($$SELECT admin_update_user(tst.id(3), 'U2@teste.local', '{}', 'motivo teste')$$, '%Já existe%'));
SELECT tst.ok('e-mail inválido', tst.fails($$SELECT admin_update_user(tst.id(3), 'abc', '{}', 'motivo teste')$$, '%inválido%'));
SELECT tst.ok('perfil inválido', tst.fails($$SELECT admin_update_user(tst.id(3), '', jsonb_build_object(tst.g('A'), 'chefe'), 'motivo teste')$$, '%Perfil inválido%'));
SELECT tst.ok('loja alheia', tst.fails($$SELECT admin_update_user(tst.id(3), '', jsonb_build_object(tst.g('B'), 'owner'), 'motivo teste')$$, '%não faz parte%'));
SELECT tst.ok('único dono não perde o perfil', tst.fails($$SELECT admin_update_user(tst.id(1), '', jsonb_build_object(tst.g('A'), 'seller'), 'motivo teste')$$, '%pelo menos um proprietário%'));
SELECT admin_update_user(tst.id(3), ' Novo@Teste.local ', jsonb_build_object(tst.g('A'), 'manager'), 'motivo teste');
RESET ROLE;
SELECT tst.ok('e-mail trocado em todos os lugares', (SELECT email FROM auth.users WHERE id = tst.id(3)) = 'novo@teste.local'
  AND (SELECT identity_data->>'email' FROM auth.identities WHERE user_id = tst.id(3)) = 'novo@teste.local'
  AND (SELECT email || role::text FROM store_members WHERE user_id = tst.id(3)) = 'novo@teste.localmanager');
SELECT tst.ok('edição auditada', (SELECT count(*) FROM admin_audit WHERE actor = tst.id(9) AND action IN ('user_email_changed', 'role_changed')) = 2);

-- A equipe continua trocando perfil como antes
SET ROLE authenticated; SELECT tst.login(1);
SELECT set_member_role((SELECT id FROM store_members WHERE user_id = tst.id(3)), 'seller', NULL);
SELECT tst.login(3);
SELECT tst.ok('não-dono não troca perfil', tst.fails($$SELECT set_member_role((SELECT id FROM store_members WHERE user_id = tst.id(3)), 'owner', NULL)$$, '%Somente propriet%'));

-- Excluir
SELECT tst.login(9);
SELECT tst.ok('lista marca o único dono', (SELECT (s->>'sole_owner')::boolean FROM jsonb_array_elements(admin_users()) u, jsonb_array_elements(u->'stores') s WHERE u->>'id' = tst.id(2)::text)
  AND NOT (SELECT (s->>'sole_owner')::boolean FROM jsonb_array_elements(admin_users()) u, jsonb_array_elements(u->'stores') s WHERE u->>'id' = tst.id(3)::text));
SELECT admin_delete_user(tst.id(3), false, 'motivo teste');
SELECT tst.ok('único dono pede confirmação', tst.fails($$SELECT admin_delete_user(tst.id(2), false, 'motivo teste')$$, '%ficaria sem proprietário%'));
RESET ROLE;
SELECT tst.ok('vendedor excluído e conversa liberada', NOT EXISTS (SELECT 1 FROM auth.users WHERE id = tst.id(3)) AND NOT EXISTS (SELECT 1 FROM auth.identities WHERE user_id = tst.id(3))
  AND NOT EXISTS (SELECT 1 FROM store_members WHERE user_id = tst.id(3)) AND (SELECT assigned_to IS NULL FROM conversations WHERE store_id = tst.g('A')));
SELECT tst.ok('loja A segue ativa', NOT EXISTS (SELECT 1 FROM store_subscriptions WHERE store_id = tst.g('A') AND access_status = 'suspended'));
SAVEPOINT mdm;
INSERT INTO mdm_subscriptions (store_id, status, plan_name, device_limit, monthly_price, payment_mode, payment_status, requested_by, client_token, terms_version, terms_accepted_at, terms_accepted_by)
  VALUES (tst.g('B'), 'ativa', 'Teste', 10, 100, 'manual', 'pago', tst.id(2), 'teste', '1', now(), tst.id(2));
SET ROLE authenticated; SELECT tst.login(9);
SELECT tst.ok('contrato de MDM ativo impede', tst.fails($$SELECT admin_delete_user(tst.id(2), true, 'motivo teste')$$, '%contrato de MDM%'));
ROLLBACK TO mdm;
SET ROLE authenticated; SELECT tst.login(9);
SELECT admin_delete_user(tst.id(2), true, 'motivo teste');
RESET ROLE;
SELECT tst.ok('dono excluído, loja suspensa com os dados', NOT EXISTS (SELECT 1 FROM auth.users WHERE id = tst.id(2))
  AND (SELECT access_status FROM store_subscriptions WHERE store_id = tst.g('B')) = 'suspended' AND EXISTS (SELECT 1 FROM clients WHERE store_id = tst.g('B')));
SELECT tst.ok('exclusão auditada com e-mail', (SELECT count(*) FROM admin_audit WHERE action = 'user_deleted' AND before->>'email' IN ('novo@teste.local', 'u2@teste.local')) = 2);
ROLLBACK;
