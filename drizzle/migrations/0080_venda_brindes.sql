-- Brindes: produto por quantidade pode sair a R$ 0,00 na venda (baixa o estoque e entra no recibo). Aparelho continua
-- exigindo valor, e a venda precisa ter ao menos um item com valor. Reduzir o preço de um produto que tem preço cadastrado
-- continua exigindo a permissão de desconto (regra que já existe em complete_sale).
ALTER TABLE public.sale_product_items DROP CONSTRAINT IF EXISTS sale_product_items_unit_price_check;
ALTER TABLE public.sale_product_items ADD CONSTRAINT sale_product_items_unit_price_check CHECK (unit_price >= 0);

-- Altera só as duas linhas necessárias da função em vigor (mesmo método da 0017); se ela tiver mudado, para sem alterar nada.
DO $migration$
DECLARE d text := pg_get_functiondef('public.complete_sale(uuid,uuid,jsonb,numeric,jsonb,jsonb,text,text)'::regprocedure);
  old_price constant text := 'IF _price IS NULL OR _price <= 0 THEN';
  old_total constant text := '_total := _items_total - _discount;';
BEGIN
  IF position(old_price IN d) = 0 OR position(old_total IN d) = 0 THEN RAISE EXCEPTION 'complete_sale mudou: revise a 0080 antes de aplicar.'; END IF;
  d := replace(d, old_price, 'IF _price IS NULL OR _price < 0 OR (_price = 0 AND _item->>''accessory_id'' IS NULL) THEN');
  d := replace(d, old_total, 'IF _items_total <= 0 THEN RAISE EXCEPTION ''A venda precisa de ao menos um item com valor.''; END IF;' || E'\n ' || old_total);
  EXECUTE d;
END $migration$;
