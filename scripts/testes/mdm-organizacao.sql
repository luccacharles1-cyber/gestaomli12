-- Testes da organização exclusiva da loja na NinjaOne (0087) contra um Postgres LOCAL com as migrações aplicadas. Tudo é desfeito no fim (ROLLBACK).
-- Uso: psql -v ON_ERROR_STOP=1 -d <banco_local> -f scripts/testes/mdm-organizacao.sql   (nunca em produção)
BEGIN;
CREATE SCHEMA tst;
CREATE FUNCTION tst.ok(_t text, _c boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF _c IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _t; END IF; RAISE NOTICE 'ok: %', _t; END $$;
CREATE FUNCTION tst.fails(_sql text, _like text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN EXECUTE _sql; RETURN false; EXCEPTION WHEN others THEN
  IF SQLERRM NOT ILIKE _like THEN RAISE NOTICE 'erro inesperado: %', SQLERRM; RETURN false; END IF; RETURN true; END $$;
GRANT USAGE ON SCHEMA tst TO authenticated, anon, service_role;

-- Loja A (cliente pagante), loja B (cortesia, organização 1 = "DELUCCA"), loja C (outro cliente)
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('00000000-0000-0000-0000-0000000000a1', 'org-teste@teste.local', now());
INSERT INTO stores (id, name, created_by) VALUES
  ('00000000-0000-0000-0000-00000000000a', 'Loja A', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-00000000000b', 'Loja B', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-00000000000c', 'Loja C', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO mdm_ninjaone_links (store_id, user_id, organization_id, organization_name)
VALUES ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000a1', 1, 'Internal Infrastructure');
INSERT INTO mdm_subscriptions (id, store_id, status, payment_mode, payment_status, plan_name, device_limit, monthly_price, term_months, pay_method, terms_version, terms_accepted_at, terms_accepted_by, client_token, requested_by)
SELECT ('00000000-0000-0000-0000-0000000001' || x)::uuid, ('00000000-0000-0000-0000-0000000000' || x)::uuid, 'aguardando_pagamento', 'provedor', 'pendente',
  '10 certificados · 12 meses', 10, 1200, 12, 'pix', 'v1', now(), '00000000-0000-0000-0000-0000000000a1', 'tst-org-' || x, '00000000-0000-0000-0000-0000000000a1'
FROM unnest(ARRAY['0a', '0b', '0c']) x;
CREATE FUNCTION tst.pay(_x text) RETURNS void LANGUAGE sql AS $$
  UPDATE mdm_subscriptions SET status = 'aguardando_ativacao', payment_status = 'pago' WHERE id = ('00000000-0000-0000-0000-0000000001' || _x)::uuid $$;
CREATE FUNCTION tst.claim(_x text, _gap int DEFAULT 0) RETURNS text LANGUAGE sql AS $$
  SELECT mdm_org_claim(('00000000-0000-0000-0000-0000000001' || _x)::uuid, _gap)->>'action' $$;
CREATE FUNCTION tst.sub(_x text) RETURNS mdm_subscriptions LANGUAGE sql AS $$
  SELECT * FROM mdm_subscriptions WHERE id = ('00000000-0000-0000-0000-0000000001' || _x)::uuid $$;

SELECT tst.ok('sem pagamento confirmado não configura nada', tst.claim('0a') = 'nada');
SELECT tst.pay('0a');
SELECT tst.ok('pago: reserva a criação', tst.claim('0a') = 'criar');
SELECT tst.ok('a reserva devolve a organização da cortesia como proibida',
  (mdm_org_claim('00000000-0000-0000-0000-00000000010a'::uuid, 0)) IS NOT NULL AND 1 = ANY (mdm_org_protected('00000000-0000-0000-0000-00000000000a')));
SELECT tst.ok('segunda execução simultânea fica de fora', tst.claim('0a') = 'ocupado');
SELECT tst.ok('organização da DELUCCA é recusada', tst.fails($$SELECT mdm_org_done('00000000-0000-0000-0000-00000000010a', 1)$$, '%cortesia ou a outra loja%'));
SELECT tst.ok('recusa não ativa nem vincula', (tst.sub('0a')).status = 'aguardando_ativacao' AND (tst.sub('0a')).provider_org_id IS NULL);

SELECT mdm_org_fail('00000000-0000-0000-0000-00000000010a', 'NinjaOne fora do ar');
SELECT mdm_org_fail('00000000-0000-0000-0000-00000000010a', 'NinjaOne fora do ar'); -- já em falha: não repete
SELECT tst.ok('falha fica registrada uma vez para a equipe', (SELECT count(*) = 1 FROM mdm_provisioning WHERE subscription_id = '00000000-0000-0000-0000-00000000010a' AND result = 'falha'));
SELECT tst.ok('tentar de novo pela tela respeita o intervalo', tst.claim('0a', 30) = 'ocupado');
SELECT tst.ok('a tarefa agendada retoma depois da falha', tst.claim('0a') = 'criar');
SELECT tst.ok('organização exclusiva ativa o pacote', mdm_org_done('00000000-0000-0000-0000-00000000010a', 900001) = 'ativa');
SELECT tst.ok('organização gravada na contratação', (tst.sub('0a')).status = 'ativa' AND (tst.sub('0a')).provider_org_id = '900001');
SELECT tst.ok('vínculo registrado na auditoria', EXISTS (SELECT 1 FROM admin_audit WHERE action = 'mdm_organizacao_vinculada' AND store_id = '00000000-0000-0000-0000-00000000000a'));
SELECT tst.ok('repetir depois de ativa não faz nada', tst.claim('0a') = 'nada');

SELECT tst.pay('0c');
SELECT tst.ok('outra loja: a organização da loja A é proibida', tst.claim('0c') = 'criar' AND 900001 = ANY (mdm_org_protected('00000000-0000-0000-0000-00000000000c')));
SELECT tst.ok('outra loja não recebe a organização da loja A', tst.fails($$SELECT mdm_org_done('00000000-0000-0000-0000-00000000010c', 900001)$$, '%cortesia ou a outra loja%'));
SELECT tst.ok('a própria loja A não vê a dela como proibida', NOT (900001 = ANY (mdm_org_protected('00000000-0000-0000-0000-00000000000a'))));

SELECT tst.pay('0b');
SELECT tst.ok('loja da cortesia nunca cria organização', tst.claim('0b') = 'manual' AND NOT EXISTS (SELECT 1 FROM mdm_org_setup WHERE store_id = '00000000-0000-0000-0000-00000000000b'));
SELECT tst.ok('organização da cortesia continua intacta', (SELECT organization_id = 1 FROM mdm_ninjaone_links WHERE store_id = '00000000-0000-0000-0000-00000000000b'));

SET ROLE authenticated;
SELECT tst.ok('usuário logado não reserva', tst.fails($$SELECT mdm_org_claim('00000000-0000-0000-0000-00000000010c', 0)$$, '%permission denied%'));
SELECT tst.ok('usuário logado não grava organização', tst.fails($$SELECT mdm_org_done('00000000-0000-0000-0000-00000000010c', 900002)$$, '%permission denied%'));
SELECT tst.ok('usuário logado não lê a configuração', tst.fails($$SELECT * FROM mdm_org_setup$$, '%permission denied%'));
RESET ROLE;
SET ROLE anon;
SELECT tst.ok('sem login não reserva', tst.fails($$SELECT mdm_org_claim('00000000-0000-0000-0000-00000000010c', 0)$$, '%permission denied%'));
RESET ROLE;
ROLLBACK;
