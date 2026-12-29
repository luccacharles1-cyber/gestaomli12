-- Testes do espelho do Mercado Phone (0077) contra um Postgres LOCAL com as migrações aplicadas. Tudo é desfeito no fim (ROLLBACK).
-- Uso: psql -v ON_ERROR_STOP=1 -d <banco_local> -f scripts/testes/espelho-mercado-phone.sql   (nunca em produção)
BEGIN;
CREATE SCHEMA tst;
CREATE FUNCTION tst.ok(_t text, _c boolean) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF _c IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _t; END IF; RAISE NOTICE 'ok: %', _t; END $$;
CREATE FUNCTION tst.fails(_sql text, _like text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN EXECUTE _sql; RETURN false; EXCEPTION WHEN others THEN IF SQLERRM NOT ILIKE _like THEN RAISE NOTICE 'erro inesperado: %', SQLERRM; RETURN false; END IF; RETURN true; END $$;
GRANT USAGE ON SCHEMA tst TO authenticated, service_role;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('00000000-0000-0000-0000-000000000001', 'e1@teste.local', now());
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
SET ROLE authenticated; SELECT set_config('tst.s', create_store('Loja E')::text, true); RESET ROLE;
CREATE FUNCTION tst.s() RETURNS uuid LANGUAGE sql AS $$ SELECT current_setting('tst.s')::uuid $$;
CREATE FUNCTION tst.sale(_id text, _total numeric, _imei text, _price numeric, _name text DEFAULT 'ANA') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('remote_id', _id, 'sold_on', '2026-12-10', 'client_name', _name, 'client_phone', '31988887777', 'seller_name', 'V', 'payment_method', 'PIX', 'total', _total,
   'items', jsonb_build_array(jsonb_build_object('kind','aparelho','product_id',10,'description','IPHONE 12 - Id: 10','imei',_imei,'quantity',1,'unit_price',_price,'unit_cost',1000),
     jsonb_build_object('kind','produto','product_id',20,'description','PELICULA - Id: 20','imei',null,'quantity',2,'unit_price',0,'unit_cost',2.5))) $$;
CREATE FUNCTION tst.stock(_dev boolean, _q int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT CASE WHEN _dev THEN '[{"kind":"aparelho","ref":"mp:11","model":"IPHONE 13","quantity":1,"imei1":"111111111111111","cost":1500,"condition":"novo","battery":90}]'::jsonb ELSE '[]' END
    || jsonb_build_array(jsonb_build_object('kind','acessorio','ref','mp:20','model','PELICULA','quantity',_q,'cost',2.5)) $$;

INSERT INTO mercado_phone_import_state (store_id, import_from) VALUES (tst.s(), '2026-12-01');
SELECT tst.ok('desligado não grava', tst.fails(format('SELECT mp_mirror_sale(%L, tst.sale(''1'', 1500, ''222222222222222'', 1500), ''h'')', tst.s()), '%desligado%')
  AND tst.fails(format('SELECT mp_mirror_stock(%L, tst.stock(true, 5))', tst.s()), '%desligado%'));

-- Antes do espelho: a venda 1 está repetida (histórico sem número + PDV com financeiro); aparelho dela parado no estoque.
INSERT INTO devices (id, store_id, model, imei1, status, created_by) VALUES ('00000000-0000-0000-0000-0000000000d1', tst.s(), 'IPHONE 12', '222222222222222', 'disponivel', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-0000000000d2', tst.s(), 'Aparelho recebido na troca', NULL, 'em_conferencia', '00000000-0000-0000-0000-000000000001');
INSERT INTO accessories (store_id, name, quantity, external_ref) VALUES (tst.s(), 'PELICULA', 9, 'mp:20'), (tst.s(), 'SOBRA', 3, 'mp:99');
WITH i AS (INSERT INTO sale_history_imports (store_id, source, file_name, file_sha256, sales_in_file, client_token, created_by)
  VALUES (tst.s(), 'mercado_phone', 'x', repeat('a', 64), 1, 'token-de-teste-01', '00000000-0000-0000-0000-000000000001') RETURNING id),
 h AS (INSERT INTO historical_sales (store_id, import_id, source, fingerprint, sold_on, client_name, items_total, total) SELECT tst.s(), id, 'mercado_phone', 'f1', '2026-12-10', 'ANA', 1400, 1400 FROM i RETURNING id)
INSERT INTO historical_sale_items (store_id, historical_sale_id, position, kind, description, imei, unit_price, condition) SELECT tst.s(), id, 1, 'aparelho', 'IPHONE 12', '222222222222222', 1400, 'Seminovo' FROM h;
INSERT INTO sales (id, store_id, status, items_total, total, amount_received, receipt_number) VALUES ('00000000-0000-0000-0000-0000000000a1', tst.s(), 'concluida', 1400, 1400, 1400, 1);
INSERT INTO financial_entries (store_id, sale_id, kind, amount, status, paid_amount, paid_at, due_date, competence_date, description, method)
  VALUES (tst.s(), '00000000-0000-0000-0000-0000000000a1', 'entrada', 1400, 'pago', 1400, '2026-12-10', '2026-12-10', '2026-12-10', 'Venda', 'pix');
INSERT INTO mercado_phone_imports (store_id, remote_id, sale_id, status) VALUES (tst.s(), 1, '00000000-0000-0000-0000-0000000000a1', 'importada');
UPDATE mercado_phone_import_state SET mirror = true WHERE store_id = tst.s();

SELECT tst.ok('usuário não chama o espelho', NOT has_function_privilege('authenticated', 'mp_mirror_sale(uuid,jsonb,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'mp_mirror_stock(uuid,jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'mp_mirror_remove_missing(uuid,date,date,bigint[])', 'EXECUTE')
  AND NOT has_table_privilege('authenticated', 'mercado_phone_mirror_removed', 'SELECT'));
SET ROLE service_role;
SELECT tst.ok('aproveita a venda repetida', mp_mirror_sale(tst.s(), tst.sale('1', 1500, '222222222222222', 1500), 'h1')->>'status' = 'atualizada');
SELECT tst.ok('uma só venda, total de lá', (SELECT count(*) = 1 AND sum(total) = 1500 AND min(source_sale_id) = '1' FROM historical_sales WHERE store_id = tst.s()));
SELECT tst.ok('PDV sai da contagem, financeiro intacto', (SELECT status = 'cancelada' AND refund_due = 0 FROM sales WHERE id = '00000000-0000-0000-0000-0000000000a1')
  AND (SELECT count(*) = 1 AND sum(paid_amount) = 1400 FROM financial_entries WHERE store_id = tst.s()));
RESET ROLE;
SELECT tst.ok('lucro com brindes', historical_sale_profit(id) = 495) FROM historical_sales WHERE store_id = tst.s();
SELECT tst.ok('guarda a versão anterior e a condição', (SELECT count(*) = 1 FROM mercado_phone_mirror_removed WHERE store_id = tst.s()) AND EXISTS (SELECT 1 FROM historical_sale_items WHERE store_id = tst.s() AND condition = 'Seminovo'));
SET ROLE service_role;
SELECT mp_mirror_sale(tst.s(), tst.sale('1', 1500, '222222222222222', 1500), 'h1');
SELECT mp_mirror_sale(tst.s(), tst.sale('2', 1700, '333333333333333', 1600, 'BIA'), 'h2');
SELECT tst.ok('repetir não duplica; total acima dos itens vale o total', (SELECT count(*) = 2 AND sum(total) = 3200 FROM historical_sales WHERE store_id = tst.s()));
SELECT tst.ok('cria um cliente só', (SELECT count(*) = 1 FROM clients WHERE store_id = tst.s()));

SELECT mp_mirror_stock(tst.s(), tst.stock(true, 5));
SELECT tst.ok('estoque igual ao de lá', (SELECT count(*) = 1 AND min(external_ref) = 'mp:11' FROM devices WHERE store_id = tst.s() AND archived_at IS NULL AND status NOT IN ('vendido'))
  AND (SELECT sum(quantity) = 5 FROM accessories WHERE store_id = tst.s()));
SELECT tst.ok('vendido e fora do estoque, com histórico', (SELECT status = 'vendido' FROM devices WHERE id = '00000000-0000-0000-0000-0000000000d1') AND (SELECT archived_at IS NOT NULL FROM devices WHERE id = '00000000-0000-0000-0000-0000000000d2'));
CREATE TEMP TABLE antes AS SELECT (SELECT count(*) FROM audit_log) a, (SELECT count(*) FROM accessory_movements) m;
SELECT tst.ok('repetir o estoque não grava nada', (mp_mirror_stock(tst.s(), tst.stock(true, 5)) - 'problems') = '{"created":0,"changed":0,"removed":0,"accessories":0}'::jsonb);
SELECT tst.ok('sem movimentos novos', (SELECT a = (SELECT count(*) FROM audit_log) AND m = (SELECT count(*) FROM accessory_movements) FROM antes));
SELECT tst.ok('estoque vazio recusa', tst.fails(format('SELECT mp_mirror_stock(%L, ''[]'')', tst.s()), '%vazio%'));
SELECT mp_mirror_stock(tst.s(), tst.stock(true, 100));
SELECT tst.ok('queda brusca recusa', tst.fails(format('SELECT mp_mirror_stock(%L, tst.stock(true, 5))', tst.s()), '%por segurança%'));
-- Devolvido lá: o aparelho vendido volta ao estoque daqui, com outro código.
SELECT mp_mirror_stock(tst.s(), tst.stock(true, 100) || '[{"kind":"aparelho","ref":"mp:12","model":"IPHONE 12","quantity":1,"imei1":"222222222222222"}]');
SELECT tst.ok('devolvido volta ao estoque', (SELECT status = 'disponivel' AND external_ref = 'mp:12' FROM devices WHERE id = '00000000-0000-0000-0000-0000000000d1'));

SELECT tst.ok('uma venda removida', mp_mirror_remove_missing(tst.s(), '2026-12-01', '2026-12-31', '{1}') = 1);
SELECT tst.ok('venda cancelada lá sai daqui, com cópia', (SELECT count(*) = 1 FROM historical_sales WHERE store_id = tst.s()) AND EXISTS (SELECT 1 FROM mercado_phone_mirror_removed WHERE source_sale_id = '2' AND data->'items' IS NOT NULL));
SELECT mp_mirror_sale(tst.s(), tst.sale(n::text, 100, NULL, 100, 'C' || n), 'h') FROM generate_series(10, 14) n;
SELECT tst.ok('muitas a menos recusa', tst.fails(format('SELECT mp_mirror_remove_missing(%L, ''2026-12-01'', ''2026-12-31'', ''{1}'')', tst.s()), '%por segurança%'));
RESET ROLE;
SELECT tst.ok('venda direta recusada com o espelho', tst.fails(format('INSERT INTO sales (store_id, items_total, total, receipt_number) VALUES (%L, 1, 1, 9)', tst.s()), '%espelha o Mercado Phone%'));
UPDATE mercado_phone_import_state SET mirror = false WHERE store_id = tst.s();
INSERT INTO sales (store_id, items_total, total, receipt_number) VALUES (tst.s(), 1, 1, 9);
ROLLBACK;
