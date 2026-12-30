-- Testes das ações de Vendas (0081) contra um Postgres LOCAL com as migrações aplicadas. Tudo é desfeito no fim (ROLLBACK).
-- Uso: psql -v ON_ERROR_STOP=1 -d <banco_local> -f scripts/testes/vendas-acoes.sql   (nunca em produção)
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

INSERT INTO clients (id, store_id, name, whatsapp) SELECT gen_random_uuid(), tst.g('A'), n, '3199999000' || i FROM (VALUES ('Ana', 1), ('Bia', 2)) z(n, i);
INSERT INTO v SELECT name, id FROM clients WHERE store_id = tst.g('A');
INSERT INTO v VALUES ('P2', gen_random_uuid());
INSERT INTO accessories (id, store_id, name, quantity, external_ref) VALUES (tst.g('P2'), tst.g('A'), 'Cabo', 10, 'mp:777');
INSERT INTO accessory_costs (accessory_id, store_id, unit_cost) VALUES (tst.g('P2'), tst.g('A'), 5) ON CONFLICT (accessory_id) DO UPDATE SET unit_cost = 5;
INSERT INTO financial_accounts (id, store_id, name, type) SELECT gen_random_uuid(), tst.g('A'), 'Caixa teste', 'caixa' WHERE NOT EXISTS (SELECT 1 FROM financial_accounts WHERE store_id = tst.g('A') AND type = 'caixa');
CREATE FUNCTION tst.ed(_id uuid, _d jsonb, _m text DEFAULT 'edicao') RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT sale_edit(%L, %L, %L)', _id, _d || jsonb_build_object('version', (SELECT edited_at FROM sales WHERE id = _id)), _m) $$;
CREATE FUNCTION tst.hd(_id uuid, _d jsonb, _m text DEFAULT 'edicao') RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT historical_sale_edit(%L, %L, %L)', _id, _d || jsonb_build_object('version', (SELECT edited_at FROM historical_sales WHERE id = _id)), _m) $$;
CREATE FUNCTION tst.run(_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$ DECLARE r jsonb; BEGIN EXECUTE _sql INTO r; RETURN r; END $$;
-- Tudo roda numa transação só (now() fixo): envelhece os movimentos para a ordem ficar como na vida real.
CREATE FUNCTION tst.passou() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ UPDATE public.device_movements SET created_at = created_at - interval '1 hour' $$;
-- Caixa: entradas pagas menos saídas pagas da venda.
CREATE FUNCTION tst.caixa(_s uuid) RETURNS numeric LANGUAGE sql SECURITY DEFINER AS $$ SELECT coalesce(sum(CASE kind WHEN 'entrada' THEN amount ELSE -amount END), 0) FROM public.financial_entries WHERE sale_id = _s AND status IN ('pago','estornado') $$;
GRANT ALL ON v TO authenticated;
CREATE FUNCTION tst.lucro(_h uuid) RETURNS numeric LANGUAGE sql SECURITY DEFINER AS $$ SELECT public.historical_sale_profit(_h) $$;

SET ROLE authenticated; SELECT tst.login(1);
SELECT complete_sale_form(tst.g('A'), tst.g('Ana'), jsonb_build_array(jsonb_build_object('device_id', tst.g('D1'), 'price', '1000'), jsonb_build_object('accessory_id', tst.g('P1'), 'quantity', 2, 'price', '100')), 0,
  '[{"method":"pix","amount":"700"},{"method":"cartao_credito","amount":"500","installments":3}]', NULL, NULL, 'x1', NULL, '{}') AS s \gset
SELECT id AS idev FROM sale_items WHERE sale_id = :'s' \gset
SELECT id AS iprod FROM sale_product_items WHERE sale_id = :'s' \gset
SELECT id AS ppix FROM sale_payments WHERE sale_id = :'s' AND method = 'pix' \gset
SELECT id AS pcard FROM sale_payments WHERE sale_id = :'s' AND method = 'cartao_credito' \gset

SELECT tst.login(2); SELECT tst.ok('outra loja não edita', tst.fails(tst.ed(:'s', '{"channel":"x","version":null}'), '%sem permissão%') );
SELECT tst.login(3); SELECT tst.ok('perfil Vendedor não edita', tst.fails(format('SELECT sale_edit(%L, ''{"channel":"x","version":null}'')', :'s'), '%sem permissão%'));
SELECT tst.login(5); SELECT tst.ok('sem permissão de cancelar não muda valores', tst.fails(tst.ed(:'s', '{"discount":0,"payments":[]}'), '%permissão de cancelar%'));
SELECT tst.run(tst.ed(:'s', jsonb_build_object('client_id', tst.g('Bia'), 'channel', 'Loja', 'seller_id', tst.u(1))));
SELECT tst.login(1);
SELECT tst.ok('troca cliente e canal sem mexer em valores', (SELECT client_id = tst.g('Bia') AND channel = 'Loja' AND total = 1200 AND receipt_snapshot->'client'->>'name' = 'Bia' FROM sales WHERE id = :'s') AND tst.caixa(:'s') = 700);
SELECT tst.ok('recibo anterior guardado', (SELECT detail->'previous'->'receipt'->'client'->>'name' = 'Ana' FROM sale_events WHERE sale_id = :'s' AND event = 'editada'));
SELECT tst.ok('tela desatualizada recusada', tst.fails(format('SELECT sale_edit(%L, ''{"channel":"y","version":null}'')', :'s'), '%Recarregue%'));
SELECT tst.ok('total menor que o pago recusado na edição', tst.fails(tst.ed(:'s', jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', :'idev', 'price', 900, 'quantity', 1)))), '%excedem o total%'));
SELECT tst.ok('estoque intacto depois da recusa', (SELECT quantity = 3 FROM accessories WHERE id = tst.g('P1')));
SELECT tst.ok('item de outra venda recusado', tst.fails(tst.ed(:'s', jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'price', 900, 'quantity', 1)))), '%não pertence%'));
SELECT tst.ok('acima do saldo recusado', tst.fails(tst.ed(:'s', jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', :'idev', 'price', 1000), jsonb_build_object('id', :'iprod', 'price', 100, 'quantity', 9)))), '%acima do saldo%'));
-- Sobe a quantidade (2→3), põe brinde e troca o pix de 700 por dinheiro de 800.
SELECT tst.run(tst.ed(:'s', jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', :'idev', 'price', 1000), jsonb_build_object('id', :'iprod', 'price', 100, 'quantity', 3), jsonb_build_object('accessory_id', tst.g('P2'), 'price', 0, 'quantity', 1)),
  'payments', jsonb_build_array(jsonb_build_object('id', :'pcard'), jsonb_build_object('method', 'dinheiro', 'amount', 800)))));
SELECT tst.ok('edição de itens e pagamento', (SELECT total = 1300 AND amount_received = 1300 AND balance = 0 AND jsonb_array_length(receipt_snapshot->'items') = 3 FROM sales WHERE id = :'s')
  AND (SELECT quantity = 2 FROM accessories WHERE id = tst.g('P1')) AND (SELECT quantity = 9 FROM accessories WHERE id = tst.g('P2')));
SELECT tst.ok('caixa: pix estornado e dinheiro lançado uma vez', tst.caixa(:'s') = 800 AND (SELECT count(*) = 1 FROM financial_entries WHERE sale_id = :'s' AND status = 'estornado') AND (SELECT count(*) = 1 FROM financial_entries WHERE sale_id = :'s' AND status = 'pendente'));
-- Troca: devolve o D1 danificado, leva o D2 mais barato, e o cliente recebe a diferença.
SELECT id AS ibr FROM sale_product_items WHERE sale_id = :'s' AND accessory_id = tst.g('P2') \gset
SELECT jsonb_build_array(jsonb_build_object('device_id', tst.g('D2'), 'price', 850), jsonb_build_object('id', :'iprod', 'price', 100, 'quantity', 3), jsonb_build_object('id', :'ibr', 'price', 0, 'quantity', 1)) AS novos \gset
SELECT tst.ok('troca exige motivo', tst.fails(tst.ed(:'s', jsonb_build_object('items', :'novos'::jsonb), 'troca'), '%motivo%'));
SELECT tst.ok('reembolso precisa ser confirmado no valor exato', tst.fails(tst.ed(:'s', jsonb_build_object('items', :'novos'::jsonb, 'reason', 'defeito', 'refund', '{"amount":100,"method":"pix"}'::jsonb), 'troca'), '%Confirme a devolução de R$ 150%'));
SELECT tst.run(tst.ed(:'s', jsonb_build_object('items', :'novos'::jsonb, 'reason', 'defeito', 'damaged', jsonb_build_array(:'idev'), 'refund', '{"amount":150,"method":"pix"}'::jsonb), 'troca'));
SELECT tst.ok('troca com reembolso', (SELECT total = 1150 AND balance = 0 AND amount_received = 1300 FROM sales WHERE id = :'s') AND tst.caixa(:'s') = 650
  AND (SELECT status = 'em_assistencia' FROM devices WHERE id = tst.g('D1')) AND (SELECT status = 'vendido' FROM devices WHERE id = tst.g('D2')));
-- Troca com diferença a pagar.
SELECT id AS id2 FROM sale_items WHERE sale_id = :'s' \gset
SELECT tst.run(tst.ed(:'s', jsonb_build_object('items', jsonb_build_array(jsonb_build_object('device_id', tst.g('D3'), 'price', 1200), jsonb_build_object('id', :'iprod', 'price', 100, 'quantity', 3)), 'reason', 'upgrade', 'add_payments', '[{"method":"pix","amount":350}]'::jsonb), 'troca'));
SELECT tst.ok('troca com diferença recebida', (SELECT total = 1500 AND balance = 0 FROM sales WHERE id = :'s') AND tst.caixa(:'s') = 1000 AND (SELECT status = 'disponivel' FROM devices WHERE id = tst.g('D2')) AND (SELECT quantity = 10 FROM accessories WHERE id = tst.g('P2')));
SELECT cancel_sale(:'s', 'teste');
SELECT tst.ok('cancelar depois: estoque inteiro de volta e reembolso sem contar duas vezes', (SELECT quantity = 5 FROM accessories WHERE id = tst.g('P1')) AND (SELECT status = 'disponivel' FROM devices WHERE id = tst.g('D3'))
  AND (SELECT refund_due - 150 = 1000 FROM sales WHERE id = :'s'));
SELECT tst.ok('venda cancelada não edita', tst.fails(tst.ed(:'s', '{"channel":"z"}'), '%cancelada%'));
-- Travas: NFC-e e crediário.
SELECT complete_sale_form(tst.g('A'), tst.g('Ana'), jsonb_build_array(jsonb_build_object('device_id', tst.g('D3'), 'price', '1000')), 0, '[]', NULL, NULL, 'x2', NULL, '{}') AS s2 \gset
RESET ROLE; INSERT INTO fiscal_documents (store_id, sale_id, provider, environment, status, client_token, total, snapshot, created_by) VALUES (tst.g('A'), :'s2', 'teste', 'homologacao', 'autorizada', 'nf1', 1000, '{}', tst.u(1)); SET ROLE authenticated;
SELECT tst.ok('NFC-e ativa trava o cliente', tst.fails(tst.ed(:'s2', jsonb_build_object('client_id', tst.g('Bia'))), '%NFC-e%'));
SELECT tst.ok('NFC-e ativa não trava o canal', (tst.run(tst.ed(:'s2', '{"channel":"Loja"}'))->>'total')::numeric = 1000);

-- Venda importada: D1 (assistência → disponível) e 3 cabos (custo 5).
RESET ROLE; UPDATE devices SET status = 'disponivel', imei1 = '350000000000001' WHERE id = tst.g('D1'); UPDATE device_costs SET purchase_cost = 600 WHERE device_id = tst.g('D1');
INSERT INTO device_costs (device_id, store_id, purchase_cost) SELECT tst.g('D1'), tst.g('A'), 600 WHERE NOT EXISTS (SELECT 1 FROM device_costs WHERE device_id = tst.g('D1')); SET ROLE authenticated;
SELECT tst.passou();
SELECT sale_history_import(tst.g('A'), jsonb_build_object('name', 'f', 'sha256', repeat('a', 64), 'kind', 'pdf', 'sales_in_file', 1), jsonb_build_array(jsonb_build_object('source_sale_id', '555', 'sold_on', '2026-12-20', 'client_name', 'ANA MP', 'review_note', 'ok', 'items',
  '[{"kind":"aparelho","description":"iPhone D1 - Id: 900","imei":"350000000000001","quantity":1,"unit_price":1000},{"kind":"produto","description":"Cabo - Id: 777","quantity":3,"unit_price":20}]'::jsonb)), 'token-import-000001')->'results'->0->>'id' AS h \gset
SELECT historical_sale_apply_stock(:'h'); SELECT tst.passou();
SELECT tst.ok('base importada', (SELECT quantity = 7 FROM accessories WHERE id = tst.g('P2')) AND tst.lucro(:'h') = 445);
SELECT historical_sale_set_profits(tst.g('A'), jsonb_build_array(jsonb_build_object('historical_sale_id', :'h', 'profit', 400)), 'manual');
SELECT id AS h1 FROM historical_sale_items WHERE historical_sale_id = :'h' AND kind = 'aparelho' \gset
SELECT id AS h2 FROM historical_sale_items WHERE historical_sale_id = :'h' AND kind = 'produto' \gset
SELECT tst.login(5); SELECT tst.ok('sem gerenciar equipe não edita importada', tst.fails(tst.hd(:'h', '{"channel":"x"}'), '%sem permissão%'));
SELECT tst.login(2); SELECT tst.ok('outra loja não edita importada', tst.fails(format('SELECT historical_sale_edit(%L, ''{"channel":"x","version":null}'')', :'h'), '%sem permissão%'));
SELECT tst.ok('outra loja não cancela importada', tst.fails(format('SELECT historical_sale_cancel(%L, ''x'')', :'h'), '%sem permissão%'));
SELECT tst.login(1);
SELECT tst.run(tst.hd(:'h', jsonb_build_object('client_id', tst.g('Ana'), 'sold_on', '2026-12-21', 'lead_source', 'Google', 'payment_method', 'PIX')));
SELECT tst.ok('importada: dados sem mudar valores nem lucro', (SELECT client_name = 'Ana' AND client_id = tst.g('Ana') AND sold_on = '2026-12-21' AND total = 1060 FROM historical_sales WHERE id = :'h') AND tst.lucro(:'h') = 400);
SELECT tst.run(tst.hd(:'h', jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', :'h1', 'price', 1100, 'quantity', 1), jsonb_build_object('id', :'h2', 'price', 20, 'quantity', 1), jsonb_build_object('accessory_id', tst.g('P1'), 'price', 0, 'quantity', 1)))));
SELECT tst.ok('importada: quantidade menor devolve e novo item baixa', (SELECT quantity = 9 FROM accessories WHERE id = tst.g('P2')) AND (SELECT quantity = 4 FROM accessories WHERE id = tst.g('P1')) AND (SELECT total = 1120 FROM historical_sales WHERE id = :'h'));
SELECT tst.ok('lucro informado sai quando falta custo', tst.lucro(:'h') IS NULL);
SELECT id AS h3 FROM historical_sale_items WHERE historical_sale_id = :'h' AND accessory_id = tst.g('P1') \gset
SELECT tst.run(tst.hd(:'h', jsonb_build_object('items', jsonb_build_array(jsonb_build_object('device_id', tst.g('D2'), 'price', 900, 'quantity', 1), jsonb_build_object('id', :'h2', 'price', 20, 'quantity', 1)), 'reason', 'troca', 'damaged', jsonb_build_array(:'h3')), 'troca'));
SELECT tst.ok('importada: troca de aparelho; acessório danificado não volta', (SELECT status = 'disponivel' FROM devices WHERE id = tst.g('D1')) AND (SELECT status = 'vendido' FROM devices WHERE id = tst.g('D2')) AND (SELECT quantity = 4 FROM accessories WHERE id = tst.g('P1')) AND (SELECT total = 920 FROM historical_sales WHERE id = :'h'));
SELECT tst.passou();
SELECT tst.ok('troca não mexe no caixa', NOT EXISTS (SELECT 1 FROM financial_entries WHERE description ILIKE '%mercado%'));
SELECT tst.ok('cancelar importada exige motivo', tst.fails(format('SELECT historical_sale_cancel(%L, '' '')', :'h'), '%motivo%'));
SELECT tst.ok('arquivo só na pasta da própria venda', sale_files_ok(format('%s/sales/%s/a.pdf', tst.g('A'), :'h')) AND NOT sale_files_ok(format('%s/sales/%s/a.pdf', tst.g('B'), :'h')) AND NOT sale_files_ok(format('%s/invoices/%s/a.pdf', tst.g('A'), :'h')));
SELECT tst.login(2); SELECT tst.ok('outra loja não envia arquivo', NOT sale_files_ok(format('%s/sales/%s/a.pdf', tst.g('A'), :'h'))); SELECT tst.login(1);
SELECT historical_sale_cancel(:'h', 'desistiu');
SELECT tst.ok('cancelada: sai do histórico, estoque volta, cópia guardada', NOT EXISTS (SELECT 1 FROM historical_sales WHERE id = :'h') AND (SELECT status = 'disponivel' FROM devices WHERE id = tst.g('D2')) AND (SELECT quantity = 10 FROM accessories WHERE id = tst.g('P2'))
  AND (SELECT total = 920 AND reason = 'desistiu' FROM historical_sales_cancelled WHERE id = :'h'));
SELECT tst.login(2); SELECT tst.ok('outra loja não vê canceladas nem eventos', NOT EXISTS (SELECT 1 FROM historical_sales_cancelled) AND NOT EXISTS (SELECT 1 FROM historical_sale_events));
SELECT tst.login(1); SELECT tst.ok('cliente não grava direto', tst.fails('UPDATE historical_sales_cancelled SET total = 0', '%permission denied%'));
RESET ROLE;
SELECT tst.ok('sincronização não traz de volta a cancelada', mp_auto_import_sale(tst.g('A'), 555, '{"sold_on":"2026-12-20","client_name":"ANA MP","items":[]}')->>'status' = 'existente');
SET ROLE anon; SELECT tst.ok('anon não executa', tst.fails('SELECT sale_edit(gen_random_uuid(), ''{}'')', '%permission denied%') AND tst.fails('SELECT historical_sale_cancel(gen_random_uuid(), ''x'')', '%permission denied%')); RESET ROLE;
ROLLBACK;
