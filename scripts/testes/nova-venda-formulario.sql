-- Testes do formulário de nova venda (0079) contra um Postgres LOCAL com as migrações aplicadas. Tudo é desfeito no fim (ROLLBACK).
-- Uso: psql -v ON_ERROR_STOP=1 -d <banco_local> -f scripts/testes/nova-venda-formulario.sql   (nunca em produção)
BEGIN;
CREATE SCHEMA tst;
CREATE FUNCTION tst.ok(_t text, _c boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF _c IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _t; END IF; RAISE NOTICE 'ok: %', _t; END $$;
CREATE FUNCTION tst.login(_n int) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', ('00000000-0000-0000-0000-' || lpad(_n::text, 12, '0')), true) $$;
CREATE FUNCTION tst.u(_n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('00000000-0000-0000-0000-' || lpad(_n::text, 12, '0'))::uuid $$;
CREATE FUNCTION tst.fails(_sql text, _like text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN EXECUTE _sql; RETURN false; EXCEPTION WHEN others THEN
  IF SQLERRM NOT ILIKE _like THEN RAISE NOTICE 'erro inesperado: %', SQLERRM; RETURN false; END IF; RETURN true; END $$;
GRANT USAGE ON SCHEMA tst TO authenticated, anon;
CREATE TEMP TABLE v (k text PRIMARY KEY, x text); GRANT ALL ON v TO authenticated, anon;
CREATE FUNCTION tst.g(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT x::uuid FROM v WHERE k = _k $$;

INSERT INTO auth.users (id, email, email_confirmed_at) SELECT tst.u(n), 'n' || n || '@teste.local', now() FROM generate_series(1, 5) n;
SET ROLE authenticated;
SELECT tst.login(1); INSERT INTO v SELECT 'A', create_store('Loja A');
SELECT tst.login(2); INSERT INTO v SELECT 'B', create_store('Loja B');
RESET ROLE;
INSERT INTO store_members (store_id, user_id, email, role) VALUES (tst.g('A'), tst.u(3), 'n3@teste.local', 'seller'), (tst.g('A'), tst.u(4), 'n4@teste.local', 'manager');
INSERT INTO store_members (store_id, user_id, email, role, can_register_sales, can_give_discounts) VALUES (tst.g('A'), tst.u(5), 'n5@teste.local', 'manager', true, false);
SET ROLE authenticated; SELECT tst.login(1);
SELECT set_member_active((SELECT id FROM store_members WHERE user_id = tst.u(4)), false);
RESET ROLE;
INSERT INTO v SELECT k, gen_random_uuid() FROM unnest(ARRAY['D1','D2','D3','P1']) k;
INSERT INTO devices (id, store_id, category, brand, model, condition, status, sale_price) SELECT tst.g(k), tst.g('A'), 'iPhone', 'Apple', 'iPhone ' || k, 'seminovo', 'disponivel', 1000 FROM unnest(ARRAY['D1','D2','D3']) k;
INSERT INTO accessories (id, store_id, name, quantity, sale_price) VALUES (tst.g('P1'), tst.g('A'), 'Capa', 5, 100);
CREATE FUNCTION tst.venda(_token text, _dev text, _det jsonb, _loja text DEFAULT 'A') RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT complete_sale_form(%L, NULL, %L, 100, ''[{"method":"pix","amount":"1100","installments":null}]'', NULL, ''obs'', %L, NULL, %L)', tst.g(_loja),
    jsonb_build_array(jsonb_build_object('device_id', tst.g(_dev), 'price', '1000.00'), jsonb_build_object('accessory_id', tst.g('P1'), 'quantity', 2, 'price', '100.00')), _token, _det) $$;

SET ROLE authenticated;
SELECT tst.login(2); SELECT tst.ok('outra loja não vende aqui', tst.fails(tst.venda('t0', 'D1', '{}'), '%Sem permissão%'));
SELECT tst.login(3); SELECT tst.ok('perfil Vendedor não registra venda', tst.fails(tst.venda('t0', 'D1', '{}'), '%Sem permissão%'));
SELECT tst.login(1);
SELECT tst.ok('vendedor de outra loja recusado', tst.fails(tst.venda('t1', 'D1', jsonb_build_object('seller_id', tst.u(2))), '%Vendedor não encontrado%'));
SELECT tst.ok('vendedor desativado recusado', tst.fails(tst.venda('t1', 'D1', jsonb_build_object('seller_id', tst.u(4))), '%Vendedor não encontrado%'));
SELECT tst.ok('vendedor inválido recusado', tst.fails(tst.venda('t1', 'D1', '{"seller_id":"abc"}'), '%Vendedor não encontrado%'));
SELECT complete_sale_form(tst.g('A'), NULL, jsonb_build_array(jsonb_build_object('device_id', tst.g('D1'), 'price', '1000.00'), jsonb_build_object('accessory_id', tst.g('P1'), 'quantity', 2, 'price', '100.00')), 100,
  '[{"method":"pix","amount":"1100","installments":null}]', NULL, 'obs', 'tok-1', NULL,
  jsonb_build_object('seller_id', tst.u(3), 'sale_type', ' Trafego Pago ', 'delivery_type', 'Retirada', 'channel', '', 'internal_note', 'só equipe')) AS id \gset
SELECT tst.ok('grava os detalhes e os totais', (SELECT seller_id = tst.u(3) AND created_by = tst.u(1) AND sale_type = 'Trafego Pago' AND delivery_type = 'Retirada' AND channel IS NULL
  AND internal_note = 'só equipe' AND total = 1100 AND discount = 100 AND balance = 0 FROM sales WHERE id = :'id'));
SELECT tst.ok('observação interna não vai para o recibo', (SELECT receipt_snapshot::text NOT LIKE '%só equipe%' FROM sales WHERE id = :'id'));
SELECT tst.ok('baixa o estoque', (SELECT quantity = 3 FROM accessories WHERE id = tst.g('P1')) AND (SELECT status = 'vendido' FROM devices WHERE id = tst.g('D1')));
SELECT tst.ok('repetir o token devolve a mesma venda', complete_sale_form(tst.g('A'), NULL, jsonb_build_array(jsonb_build_object('device_id', tst.g('D1'), 'price', '1000.00')), 0, '[]', NULL, NULL, 'tok-1', NULL, '{"sale_type":"outro"}') = :'id'
  AND (SELECT sale_type = 'Trafego Pago' FROM sales WHERE id = :'id'));
-- A versão antiga do site continua vendendo, e os detalhes de uma venda não vazam para a seguinte.
SELECT complete_sale_evaluated(tst.g('A'), NULL, jsonb_build_array(jsonb_build_object('device_id', tst.g('D2'), 'price', '1000.00')), 0, '[]', NULL, NULL, 'tok-2', NULL) AS id2 \gset
SELECT tst.ok('caminho antigo intacto', (SELECT sale_type IS NULL AND internal_note IS NULL AND seller_id = tst.u(1) FROM sales WHERE id = :'id2'));
SELECT tst.ok('reserva inexistente recusada', tst.fails(format('SELECT complete_sale_form(%L, NULL, ''[]'', 0, ''[]'', NULL, NULL, ''t9'', NULL, ''{}'', %L)', tst.g('A'), gen_random_uuid()), '%Reserva não encontrada%'));
-- Brindes (0080)
SELECT tst.ok('aparelho a zero recusado', tst.fails(format('SELECT complete_sale_form(%L, NULL, %L, 0, ''[]'', NULL, NULL, ''b1'', NULL, ''{}'')', tst.g('A'), jsonb_build_array(jsonb_build_object('device_id', tst.g('D3'), 'price', '0'))), '%Preço inválido%'));
SELECT tst.ok('venda só com brinde recusada', tst.fails(format('SELECT complete_sale_form(%L, NULL, %L, 0, ''[]'', NULL, NULL, ''b2'', NULL, ''{}'')', tst.g('A'), jsonb_build_array(jsonb_build_object('accessory_id', tst.g('P1'), 'quantity', 1, 'price', '0'))), '%ao menos um item com valor%'));
SELECT tst.ok('preço negativo recusado', tst.fails(format('SELECT complete_sale_form(%L, NULL, %L, 0, ''[]'', NULL, NULL, ''b3'', NULL, ''{}'')', tst.g('A'), jsonb_build_array(jsonb_build_object('accessory_id', tst.g('P1'), 'quantity', 1, 'price', '-1'))), '%Preço inválido%'));
SELECT tst.login(5);
SELECT tst.ok('sem permissão de desconto não dá brinde de produto com preço', tst.fails(format('SELECT complete_sale_form(%L, NULL, %L, 0, ''[]'', NULL, NULL, ''b4'', NULL, ''{}'')', tst.g('A'), jsonb_build_array(jsonb_build_object('device_id', tst.g('D3'), 'price', '1000'), jsonb_build_object('accessory_id', tst.g('P1'), 'quantity', 1, 'price', '0'))), '%Sem permissão para reduzir%'));
SELECT tst.login(1);
SELECT complete_sale_form(tst.g('A'), NULL, jsonb_build_array(jsonb_build_object('device_id', tst.g('D3'), 'price', '1000'), jsonb_build_object('accessory_id', tst.g('P1'), 'quantity', 2, 'price', '0')), 0, '[{"method":"pix","amount":"1000"}]', NULL, NULL, 'b5', NULL, '{}') AS idb \gset
SELECT tst.ok('brinde não muda o total, baixa o estoque e sai no recibo', (SELECT total = 1000 AND balance = 0 AND receipt_snapshot::text LIKE '%Capa%' FROM sales WHERE id = :'idb') AND (SELECT quantity = 1 FROM accessories WHERE id = tst.g('P1')));
SELECT cancel_sale(:'idb', 'teste');
SELECT tst.ok('cancelar devolve o brinde ao estoque', (SELECT quantity = 3 FROM accessories WHERE id = tst.g('P1')));
-- Reserva
RESET ROLE; UPDATE devices SET status = 'disponivel' WHERE id = tst.g('D2'); DELETE FROM sale_items WHERE device_id = tst.g('D2');
INSERT INTO v SELECT 'R', gen_random_uuid(); UPDATE devices SET status = 'reservado' WHERE id = tst.g('D2');
INSERT INTO device_reservations (id, store_id, device_id, total_amount) VALUES (tst.g('R'), tst.g('A'), tst.g('D2'), 1000);
SET ROLE authenticated; SELECT tst.login(1);
SELECT complete_sale_form(tst.g('A'), NULL, jsonb_build_array(jsonb_build_object('device_id', tst.g('D2'), 'price', '1000.00')), 0, '[]', NULL, NULL, 'tok-3', NULL, jsonb_build_object('seller_id', tst.u(3), 'channel', 'Instagram'), tst.g('R')) AS id3 \gset
SELECT tst.ok('reserva vira venda com os detalhes', (SELECT channel = 'Instagram' AND seller_id = tst.u(3) FROM sales WHERE id = :'id3') AND (SELECT status = 'convertida' FROM device_reservations WHERE id = tst.g('R')));
SET ROLE anon;
SELECT tst.ok('anon não executa', tst.fails(format('SELECT complete_sale_form(%L, NULL, ''[]'', 0, ''[]'', NULL, NULL, ''t'', NULL, ''{}'')', tst.g('A')), '%permission denied%'));
ROLLBACK;
