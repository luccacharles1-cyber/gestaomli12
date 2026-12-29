-- Testes do pagamento dos pacotes do MDM pelo Asaas (0074) contra um Postgres LOCAL com as migrações aplicadas. Tudo é desfeito no fim (ROLLBACK).
-- Uso: psql -v ON_ERROR_STOP=1 -d <banco_local> -f scripts/testes/mdm-pagamento-asaas.sql   (nunca em produção)
BEGIN;
CREATE SCHEMA tst;
CREATE FUNCTION tst.ok(_t text, _c boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF _c IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _t; END IF; RAISE NOTICE 'ok: %', _t; END $$;
CREATE FUNCTION tst.u(_n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('00000000-0000-0000-0000-' || lpad(_n::text, 12, '0'))::uuid $$;
CREATE FUNCTION tst.login(_n int) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', tst.u(_n)::text, true) $$;
CREATE FUNCTION tst.fails(_sql text, _like text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN EXECUTE _sql; RETURN false; EXCEPTION WHEN others THEN
  IF SQLERRM NOT ILIKE _like THEN RAISE NOTICE 'erro inesperado: %', SQLERRM; RETURN false; END IF; RETURN true; END $$;
GRANT USAGE ON SCHEMA tst TO authenticated, anon, service_role;
CREATE TEMP TABLE v (k text PRIMARY KEY, x text); GRANT ALL ON v TO authenticated, anon, service_role;
CREATE FUNCTION tst.g(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT x::uuid FROM v WHERE k = _k $$;
CREATE FUNCTION tst.sub() RETURNS mdm_subscriptions LANGUAGE sql SECURITY DEFINER AS $$ SELECT * FROM public.mdm_subscriptions WHERE store_id = (SELECT x::uuid FROM v WHERE k = 'A') $$;

INSERT INTO auth.users (id, email, email_confirmed_at) SELECT tst.u(n), 'p' || n || '@teste.local', now() FROM generate_series(1, 2) n;
UPDATE mdm_plans SET active = (term_months IS NOT NULL) WHERE NOT is_custom;
UPDATE mdm_settings SET terms_text = 'Termos de teste', terms_version = 'v1' WHERE id = 1;
SET ROLE authenticated;
SELECT tst.login(1); INSERT INTO v SELECT 'A', create_store('Loja A');

-- Preço de cada pacote ligado: Pix igual ao cadastrado, cartão com a taxa
RESET ROLE;
SELECT tst.ok('os 10 pacotes cobram o valor cadastrado no Pix', (SELECT count(*) = 10 AND bool_and((mdm_package_price(term_months, device_limit, 'pix')).total = monthly_price) FROM mdm_plans WHERE term_months IS NOT NULL));
SELECT tst.ok('12 meses no cartão com 4,3%', (SELECT array_agg((mdm_package_price(12, q, 'cartao')).total ORDER BY q) = ARRAY[156.45, 1251.60, 2503.20, 3754.80, 6258.00] FROM unnest(ARRAY[1, 10, 20, 30, 50]) q));

SET ROLE authenticated;
SELECT mdm_start_package(tst.g('A'), 12, 30, 'pix', 'token-inicio-0000001');
RESET ROLE; SET ROLE service_role;
SELECT tst.ok('sem aceitar os termos não abre pagamento', tst.fails(format('SELECT mdm_checkout_begin(%L, ''producao'', NULL)', tst.g('A')), '%aguardando pagamento online%'));
RESET ROLE; SET ROLE authenticated;
SELECT mdm_subscribe(tst.g('A'), (tst.sub()).plan_id, 'v1', '{"responsavel":"Ana","email":"a@b.c"}', 'token-conclui-000001', 'provedor');
SELECT tst.ok('usuário comum não alcança funções nem tabelas', tst.fails(format('SELECT mdm_checkout_begin(%L, ''producao'', NULL)', tst.g('A')), '%permission denied%')
  AND tst.fails('SELECT mdm_checkout_apply(''x'', ''pago'', 1)', '%permission denied%') AND tst.fails(format('SELECT mdm_checkout_reset(%L, NULL)', tst.g('A')), '%permission denied%')
  AND tst.fails('SELECT * FROM mdm_checkouts', '%permission denied%') AND tst.fails('SELECT * FROM mdm_checkout_config', '%permission denied%'));

RESET ROLE; SET ROLE service_role;
INSERT INTO v SELECT 'j', mdm_checkout_begin(tst.g('A'), 'producao', tst.u(1))::text;
SELECT tst.ok('valor vem da contratação', (SELECT (x::jsonb->>'amount')::numeric = 3600 AND x::jsonb->>'method' = 'pix' AND (x::jsonb->>'quantity')::int = 30 FROM v WHERE k = 'j'));
SELECT tst.ok('dois cliques não abrem duas páginas', tst.fails(format('SELECT mdm_checkout_begin(%L, ''producao'', NULL)', tst.g('A')), '%já está sendo aberta%'));
SELECT mdm_checkout_opened((SELECT (x::jsonb->>'id')::uuid FROM v WHERE k = 'j'), 'chk-1', 'https://asaas.com/checkoutSession/show?id=chk-1', now() + interval '1 day');
SELECT tst.ok('reaproveita a página aberta', mdm_checkout_begin(tst.g('A'), 'producao', NULL)->>'url' LIKE '%chk-1');
SELECT tst.ok('não troca de pacote com página aberta', tst.fails(format('SELECT mdm_checkout_reset(%L, NULL)', tst.g('A')), '%em andamento%'));
SELECT tst.ok('checkout de outro sistema é ignorado', mdm_checkout_apply('outro', 'pago', 3600) = 'desconhecido');
SELECT tst.ok('pendente não muda nada', mdm_checkout_apply('chk-1', 'pendente', 0) = 'aberto' AND (tst.sub()).status = 'aguardando_pagamento');

-- Trocar de pacote: cancela a página e volta a escolher, agora 20 no cartão
SELECT tst.ok('cancela a página', mdm_checkout_apply('chk-1', 'cancelado', 0) = 'cancelado');
SELECT mdm_checkout_reset(tst.g('A'), tst.u(1));
SELECT tst.ok('contratação volta para iniciada', (tst.sub()).status = 'iniciada' AND (tst.sub()).payment_mode = 'manual');
RESET ROLE;
SELECT tst.ok('pedido antigo sai da fila', NOT EXISTS (SELECT 1 FROM mdm_requests WHERE store_id = tst.g('A') AND status = 'aberta'));
SET ROLE authenticated;
SELECT mdm_start_package(tst.g('A'), 12, 20, 'cartao', 'token-inicio-0000002');
SELECT mdm_subscribe(tst.g('A'), (tst.sub()).plan_id, 'v1', '{"responsavel":"Ana","email":"a@b.c"}', 'token-conclui-000002', 'provedor');
RESET ROLE; SET ROLE service_role;
SELECT mdm_checkout_opened((mdm_checkout_begin(tst.g('A'), 'producao', NULL)->>'id')::uuid, 'chk-2', 'https://asaas.com/checkoutSession/show?id=chk-2', now() + interval '1 day');

-- Valor diferente vai para conferência; valor certo confirma
SELECT tst.ok('valor diferente não confirma', mdm_checkout_apply('chk-2', 'pago', 2400) = 'revisar' AND (tst.sub()).status = 'aguardando_pagamento');
SELECT tst.ok('em conferência não paga de novo', tst.fails(format('SELECT mdm_checkout_begin(%L, ''producao'', NULL)', tst.g('A')), '%em conferência%'));
SELECT tst.ok('valor certo confirma e não ativa', mdm_checkout_apply('chk-2', 'pago', 2503.20) = 'pago' AND (tst.sub()).status = 'aguardando_ativacao' AND (tst.sub()).payment_status = 'pago' AND (tst.sub()).activated_at IS NULL);
SELECT mdm_checkout_apply('chk-2', 'pago', 2503.20); SELECT mdm_checkout_apply('chk-2', 'expirado', 0);
RESET ROLE;
SELECT tst.ok('aviso repetido não duplica a fatura', (SELECT count(*) = 1 AND sum(amount) = 2503.20 AND min(status) = 'pago' FROM mdm_payments WHERE store_id = tst.g('A')));
SET ROLE service_role;
SELECT tst.ok('pago não abre outra página nem volta', tst.fails(format('SELECT mdm_checkout_begin(%L, ''producao'', NULL)', tst.g('A')), '%aguardando pagamento%') AND tst.fails(format('SELECT mdm_checkout_reset(%L, NULL)', tst.g('A')), '%aguardando pagamento%'));

-- Pagamento em dobro (página antiga paga depois): registra, avisa a equipe, e o estorno dele não derruba o outro
SELECT tst.ok('segunda página paga', mdm_checkout_apply('chk-1', 'pago', 3600) = 'pago');
SELECT tst.ok('estorno da segunda mantém pago', mdm_checkout_apply('chk-1', 'estornado', 0) = 'estornado' AND (tst.sub()).payment_status = 'pago');
SELECT tst.ok('aviso velho não ressuscita o estornado', mdm_checkout_apply('chk-1', 'pago', 3600) = 'estornado');
SELECT tst.ok('contestação vai para conferência', mdm_checkout_apply('chk-2', 'revisar', 0) = 'revisar');
SELECT tst.ok('estorno total marca a contratação', mdm_checkout_apply('chk-2', 'estornado', 0) = 'estornado' AND (tst.sub()).payment_status = 'estornado');
RESET ROLE;
SELECT tst.ok('histórico registra o alerta de pagamento em dobro', EXISTS (SELECT 1 FROM admin_audit WHERE store_id = tst.g('A') AND action = 'mdm_asaas_pago' AND reason LIKE '%em dobro%'));
ROLLBACK;
