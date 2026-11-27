select json_object_agg(t, n::text||' '||left(h,10) order by t) as assinaturas from (
select 'stores' t, count(*) n, md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) h from public.stores x where x.id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'user_roles', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.user_roles x where x.user_id in (select user_id from public.store_members where store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296'))
union all
select 'auth_users', count(*), md5(coalesce(string_agg(md5(x.id::text||x.email||x.email_confirmed_at::text), ',' order by x.id),'')) from auth.users x where x.id in (select user_id from public.store_members where store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296'))
union all
select 'store_members', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.store_members x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'store_subscriptions', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.store_subscriptions x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'store_card_settings', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.store_card_settings x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'clients', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.clients x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'devices', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.devices x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'device_imeis', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.device_imeis x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'device_costs', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.device_costs x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'device_photos', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.device_photos x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'device_movements', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.device_movements x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'accessories', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.accessories x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'accessory_costs', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.accessory_costs x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'accessory_movements', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.accessory_movements x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'evaluation_prices', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.evaluation_prices x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'evaluation_adjustments', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.evaluation_adjustments x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'opportunities', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.opportunities x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'crm_tasks', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.crm_tasks x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'evaluations', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.evaluations x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'sales', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.sales x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'sale_items', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.sale_items x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'sale_payments', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.sale_payments x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'sale_trade_ins', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.sale_trade_ins x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'sale_events', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.sale_events x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'sale_product_items', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.sale_product_items x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'sale_product_costs', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.sale_product_costs x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'sale_invoice_files', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.sale_invoice_files x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'financial_accounts', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.financial_accounts x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'financial_categories', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.financial_categories x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'credit_contracts', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.credit_contracts x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'credit_installments', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.credit_installments x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'financial_entries', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.financial_entries x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'contract_templates', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.contract_templates x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
union all
select 'contracts', count(*), md5(coalesce(string_agg(md5(to_jsonb(x)::text), ',' order by md5(to_jsonb(x)::text)),'')) from public.contracts x where x.store_id in ('62daf78e-3e80-44f4-bae7-a8c77b38b0be','57935ff1-6f76-4ebf-b3be-485342c14273','af80deae-a6e3-4c76-9bf5-5e802b476296')
) z
