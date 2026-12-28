-- Testes das restrições do iPhone (0069) contra um Postgres LOCAL com as migrações aplicadas. Tudo é desfeito no fim (ROLLBACK).
-- Uso: psql -v ON_ERROR_STOP=1 -d <banco_local> -f scripts/testes/mdm-restricoes.sql   (nunca em produção)
BEGIN;
CREATE SCHEMA tst;
CREATE FUNCTION tst.ok(_t text, _c boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF _c IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _t; END IF; RAISE NOTICE 'ok: %', _t; END $$;
CREATE FUNCTION tst.login(_n int) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', ('00000000-0000-0000-0000-' || lpad(_n::text, 12, '0')), true) $$;
CREATE FUNCTION tst.fails(_sql text, _like text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN EXECUTE _sql; RETURN false; EXCEPTION WHEN others THEN
  IF SQLERRM NOT ILIKE _like THEN RAISE NOTICE 'erro inesperado: %', SQLERRM; RETURN false; END IF; RETURN true; END $$;
GRANT USAGE ON SCHEMA tst TO authenticated, anon;
CREATE TEMP TABLE v (k text PRIMARY KEY, x text); GRANT ALL ON v TO authenticated, anon;
CREATE FUNCTION tst.g(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT x::uuid FROM v WHERE k = _k $$;

INSERT INTO auth.users (id, email, email_confirmed_at) SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'r' || n || '@teste.local', now() FROM generate_series(1, 2) n;
INSERT INTO mdm_complimentary_users (user_id, email) VALUES ('00000000-0000-0000-0000-000000000001', 'r1@teste.local');
SET ROLE authenticated;
SELECT tst.login(1); INSERT INTO v SELECT 'A', create_store('Loja A');
SELECT tst.login(2); INSERT INTO v SELECT 'B', create_store('Loja B');

-- Sem permissão: proprietário sem cortesia, outra loja, anônimo, tabela direta
SELECT tst.ok('sem cortesia não lê nem salva na própria loja', tst.fails(format('SELECT mdm_restrictions_get(%L)', tst.g('B')), '%Sem acesso%')
  AND tst.fails(format('SELECT mdm_restrictions_save(%L, ''{allowCamera}'', 30, 0)', tst.g('B')), '%Sem acesso%'));
SELECT tst.ok('não alcança a loja A', tst.fails(format('SELECT mdm_restrictions_get(%L)', tst.g('A')), '%Sem acesso%')
  AND tst.fails(format('SELECT mdm_restrictions_set_policy(%L, 1, ''x'')', tst.g('A')), '%Sem acesso%')
  AND tst.fails(format('SELECT mdm_restrictions_confirm(%L, 1)', tst.g('A')), '%Sem acesso%'));
SELECT tst.login(1);
SELECT tst.ok('cortesia não vale na loja de outra pessoa', tst.fails(format('SELECT mdm_restrictions_get(%L)', tst.g('B')), '%Sem acesso%'));
SELECT tst.ok('tabela fechada', tst.fails('SELECT * FROM mdm_restriction_profiles', '%permission denied%')
  AND tst.fails('INSERT INTO mdm_restriction_profiles (store_id) VALUES (gen_random_uuid())', '%permission denied%'));
RESET ROLE; SET ROLE anon;
SELECT tst.ok('anônimo não chama', tst.fails('SELECT mdm_restrictions_get(gen_random_uuid())', '%permission denied%'));
RESET ROLE; SET ROLE authenticated; SELECT tst.login(1);

-- Salvar
SELECT tst.ok('nunca salva = null', mdm_restrictions_get(tst.g('A')) IS NULL);
SELECT tst.ok('chave desconhecida e nula recusadas', tst.fails(format('SELECT mdm_restrictions_save(%L, ''{allowX}'', 30, 0)', tst.g('A')), '%desconhecida%')
  AND tst.fails(format('SELECT mdm_restrictions_save(%L, ARRAY[NULL]::text[], 30, 0)', tst.g('A')), '%desconhecida%'));
SELECT tst.ok('prazo fora da faixa recusado', tst.fails(format('SELECT mdm_restrictions_save(%L, ''{}'', 91, 0)', tst.g('A')), '%1 a 90%'));
SELECT tst.ok('salva sem repetir chaves', (SELECT j->'keys' = '["allowCamera","allowSafari"]' AND (j->>'revision')::int = 1
  FROM mdm_restrictions_save(tst.g('A'), '{allowSafari,allowCamera,allowCamera}', 30, 0) j));
SELECT tst.ok('repetir igual não cria versão', (mdm_restrictions_save(tst.g('A'), '{allowCamera,allowSafari}', 30, 1)->>'revision')::int = 1);
SELECT tst.ok('versão antiga recusada', tst.fails(format('SELECT mdm_restrictions_save(%L, ''{}'', 30, 0)', tst.g('A')), '%outra tela%'));

-- Política e confirmação
SELECT tst.ok('não confirma sem política', tst.fails(format('SELECT mdm_restrictions_confirm(%L, 1)', tst.g('A')), '%Escolha a política%'));
SELECT tst.ok('política exige organização vinculada', tst.fails(format('SELECT mdm_restrictions_set_policy(%L, 7, ''iPhone'')', tst.g('A')), '%Vincule%'));
SELECT mdm_ninjaone_link_set(tst.g('A'), 1, 'Org');
SELECT tst.ok('escolhe política', (mdm_restrictions_set_policy(tst.g('A'), 7, 'iPhone')->>'policy_id')::int = 7);
SELECT tst.ok('confirma a versão atual', (mdm_restrictions_confirm(tst.g('A'), 1)->>'applied_revision')::int = 1);
INSERT INTO v SELECT 'uuid', mdm_restrictions_get(tst.g('A'))->>'profile_uuid';
SELECT tst.ok('mudar volta a ficar pendente e mantém o UUID', (SELECT (j->>'revision')::int = 2 AND (j->>'applied_revision')::int = 1 AND (j->>'profile_uuid')::uuid = tst.g('uuid')
  FROM mdm_restrictions_save(tst.g('A'), '{allowCamera}', 30, 1) j));
SELECT tst.ok('não confirma versão antiga', tst.fails(format('SELECT mdm_restrictions_confirm(%L, 1)', tst.g('A')), '%outra tela%'));
SELECT mdm_restrictions_confirm(tst.g('A'), 2);
SELECT tst.ok('trocar de política zera o aplicado', mdm_restrictions_set_policy(tst.g('A'), 8, 'Outra')->>'applied_revision' IS NULL);
RESET ROLE;
SELECT tst.ok('histórico guarda autor e chaves alteradas', (SELECT count(*) FROM mdm_activity WHERE store_id = tst.g('A') AND action LIKE 'restricoes_%') = 6
  AND EXISTS (SELECT 1 FROM mdm_activity WHERE store_id = tst.g('A') AND action = 'restricoes_salvas' AND fields = '{allowSafari}' AND actor IS NOT NULL));
ROLLBACK;
