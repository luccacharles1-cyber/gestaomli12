-- Testes de bloquear e desbloquear iPhone (0070) contra um Postgres LOCAL com as migrações aplicadas. Tudo é desfeito no fim (ROLLBACK).
-- Uso: psql -v ON_ERROR_STOP=1 -d <banco_local> -f scripts/testes/mdm-bloqueio.sql   (nunca em produção)
BEGIN;
CREATE SCHEMA tst;
CREATE FUNCTION tst.ok(_t text, _c boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF _c IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _t; END IF; RAISE NOTICE 'ok: %', _t; END $$;
CREATE FUNCTION tst.login(_n int) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', ('00000000-0000-0000-0000-' || lpad(_n::text, 12, '0')), true) $$;
CREATE FUNCTION tst.fails(_sql text, _like text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN EXECUTE _sql; RETURN false; EXCEPTION WHEN others THEN
  IF SQLERRM NOT ILIKE _like THEN RAISE NOTICE 'erro inesperado: %', SQLERRM; RETURN false; END IF; RETURN true; END $$;
GRANT USAGE ON SCHEMA tst TO authenticated, anon, service_role;
CREATE TEMP TABLE v (k text PRIMARY KEY, x text); GRANT ALL ON v TO authenticated, anon, service_role;
CREATE FUNCTION tst.g(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT x::uuid FROM v WHERE k = _k $$;

INSERT INTO auth.users (id, email, email_confirmed_at) SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'r' || n || '@teste.local', now() FROM generate_series(1, 2) n;
INSERT INTO mdm_complimentary_users (user_id, email) VALUES ('00000000-0000-0000-0000-000000000001', 'r1@teste.local');
SET ROLE authenticated;
SELECT tst.login(1); INSERT INTO v SELECT 'A', create_store('Loja A');
-- Gerente G da loja A sem mdm_remote; telefone com e sem número de série
RESET ROLE;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('00000000-0000-0000-0000-000000000003', 'r3@teste.local', now());
INSERT INTO store_members (store_id, user_id, email, role) VALUES (tst.g('A'), '00000000-0000-0000-0000-000000000003', 'r3@teste.local', 'manager');
INSERT INTO v SELECT 'P', id FROM (SELECT gen_random_uuid() id) x; INSERT INTO v SELECT 'Q', gen_random_uuid();
INSERT INTO mdm_phones (id, store_id, model, serial_number, imei1) VALUES (tst.g('P'), tst.g('A'), 'iPhone 15', 'ABC123', NULL), (tst.g('Q'), tst.g('A'), 'iPhone 14', NULL, '490154203237518');
CREATE FUNCTION tst.beg(_p text, _a text, _t text, _r text DEFAULT 'aparelho furtado') RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT mdm_phone_lock_begin(%L, %L, %L, %L)', tst.g(_p), _a, _r, _t) $$;
SET ROLE authenticated;

-- Configuração
SELECT tst.login(2);
SELECT tst.ok('outra loja não configura nem pede', tst.fails(format('SELECT mdm_lock_set_policy(%L, 9, ''x'')', tst.g('A')), '%Sem acesso%')
  AND tst.fails(format('SELECT mdm_lock_confirm(%L, 1)', tst.g('A')), '%Sem acesso%') AND tst.fails(tst.beg('P', 'bloquear', 'token-outra'), '%Sem permissão%'));
SELECT tst.login(1);
SELECT tst.ok('sem vínculo recusa', tst.fails(tst.beg('P', 'bloquear', 'token-0000'), '%não está vinculada%'));
SELECT mdm_ninjaone_link_set(tst.g('A'), 1, 'Org');
SELECT mdm_restrictions_save(tst.g('A'), '{allowEraseContentAndSettings}', 30, 0);
SELECT tst.ok('bloqueio exige a política normal antes', tst.fails(format('SELECT mdm_lock_set_policy(%L, 9, ''Bloq'')', tst.g('A')), '%política normal%'));
SELECT mdm_restrictions_set_policy(tst.g('A'), 7, 'Normal');
SELECT tst.ok('as duas políticas são diferentes', tst.fails(format('SELECT mdm_lock_set_policy(%L, 7, ''x'')', tst.g('A')), '%precisa ser outra%'));
SELECT tst.ok('escolhe a de bloqueio', (mdm_lock_set_policy(tst.g('A'), 9, 'Bloq')->>'locked_policy_id')::int = 9);
SELECT tst.ok('normal não vira a de bloqueio', tst.fails(format('SELECT mdm_restrictions_set_policy(%L, 9, ''x'')', tst.g('A')), '%precisa ser outra%'));
SELECT tst.ok('não bloqueia antes de confirmar o perfil', tst.fails(tst.beg('P', 'bloquear', 'token-0000'), '%Configure antes%'));
SELECT tst.ok('confirma', (mdm_lock_confirm(tst.g('A'), 1)->>'locked_applied_revision')::int = 1 AND tst.fails(format('SELECT mdm_lock_confirm(%L, 0)', tst.g('A')), '%outra tela%'));

-- Pedido
SELECT tst.ok('valida ação, motivo e série', tst.fails(tst.beg('P', 'apagar', 'token-0000'), '%Ação inválida%')
  AND tst.fails(tst.beg('P', 'bloquear', 'token-0000', '  x '), '%motivo%') AND tst.fails(tst.beg('Q', 'bloquear', 'token-0000'), '%número de série%'));
SELECT tst.login(3);
SELECT tst.ok('gerente sem mdm_remote não pede', tst.fails(tst.beg('P', 'bloquear', 'token-0000'), '%Sem permissão%'));
SELECT tst.login(1);
INSERT INTO v SELECT 'j', mdm_phone_lock_begin(tst.g('P'), 'bloquear', 'aparelho furtado', 'token-0001')::text;
SELECT tst.ok('pedido leva a política de bloqueio', (SELECT (x::jsonb->>'policy_id')::int = 9 AND (x::jsonb->>'organization_id')::int = 1 AND x::jsonb->>'serial_number' = 'ABC123' FROM v WHERE k = 'j'));
INSERT INTO v SELECT 'c1', x::jsonb->>'id' FROM v WHERE k = 'j';
SELECT tst.ok('repetir o token não cria outro', (SELECT (j->>'replay')::boolean AND (j->>'id')::uuid = tst.g('c1') FROM mdm_phone_lock_begin(tst.g('P'), 'bloquear', 'aparelho furtado', 'token-0001') j));
SELECT tst.ok('um pedido por vez', tst.fails(tst.beg('P', 'desbloquear', 'token-0002'), '%em andamento%'));
SELECT tst.ok('usuário não grava resultado nem tabela', tst.fails(format('SELECT mdm_phone_lock_finish(%L, true, NULL, NULL)', tst.g('c1')), '%permission denied%')
  AND tst.fails('UPDATE mdm_phone_commands SET status = ''enviado''', '%permission denied%'));
RESET ROLE; SET ROLE service_role;
SELECT mdm_phone_lock_finish(tst.g('c1'), true, '77', NULL); SELECT mdm_phone_lock_finish(tst.g('c1'), false, NULL, 'x');
RESET ROLE;
SELECT tst.ok('resultado concluído não muda', (SELECT status = 'enviado' AND provider_ref = '77' FROM mdm_phone_commands WHERE id = tst.g('c1')));
UPDATE store_members SET can_mdm_remote = true WHERE store_id = tst.g('A') AND user_id = '00000000-0000-0000-0000-000000000003';
DELETE FROM mdm_complimentary_users;
SET ROLE authenticated; SELECT tst.login(3);
SELECT tst.ok('sem cortesia não bloqueia', tst.fails(tst.beg('P', 'bloquear', 'token-0003'), '%não está vinculada%'));
SELECT tst.ok('gerente com mdm_remote desbloqueia, mesmo sem cortesia, com a política normal', (mdm_phone_lock_begin(tst.g('P'), 'desbloquear', 'recuperado', 'token-0004')->>'policy_id')::int = 7);
RESET ROLE;
UPDATE mdm_phone_commands SET requested_at = now() - interval '5 minutes' WHERE client_token = 'token-0004';
SET ROLE authenticated;
SELECT mdm_phone_lock_begin(tst.g('P'), 'desbloquear', 'recuperado', 'token-0005');
RESET ROLE;
SELECT tst.ok('pedido sem resposta vira falha', (SELECT status = 'falhou' FROM mdm_phone_commands WHERE client_token = 'token-0004'));
SELECT tst.ok('histórico com autor', (SELECT count(*) FROM mdm_activity WHERE entity_id = tst.g('P') AND action IN ('bloqueio_pedido', 'bloqueio_enviado') AND actor = '00000000-0000-0000-0000-000000000001') = 2);
ROLLBACK;
