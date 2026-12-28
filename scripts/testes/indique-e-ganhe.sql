-- Testes do "Indique e ganhe" (0068) contra um Postgres LOCAL com as migrações aplicadas. Tudo é desfeito no fim (ROLLBACK).
-- Uso: psql -v ON_ERROR_STOP=1 -d <banco_local> -f scripts/testes/indique-e-ganhe.sql   (nunca em produção). Precisa de banco sem indicações.
BEGIN;
CREATE SCHEMA tst;
CREATE FUNCTION tst.ok(_t text, _c boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF _c IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _t; END IF; RAISE NOTICE 'ok: %', _t; END $$;
-- Troca de usuário como a API faz: papel authenticated + claim.
CREATE FUNCTION tst.login(_n int) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', ('00000000-0000-0000-0000-' || lpad(_n::text, 12, '0')), true) $$;
CREATE FUNCTION tst.fails(_sql text, _like text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN EXECUTE _sql; RETURN false; EXCEPTION WHEN others THEN
  IF SQLERRM NOT ILIKE _like THEN RAISE NOTICE 'erro inesperado: %', SQLERRM; RETURN false; END IF; RETURN true; END $$;
GRANT USAGE ON SCHEMA tst TO authenticated, anon, service_role;
CREATE TEMP TABLE v (k text PRIMARY KEY, x text); GRANT ALL ON v TO authenticated, anon, service_role;
CREATE FUNCTION tst.g(_k text) RETURNS text LANGUAGE sql AS $$ SELECT x FROM v WHERE k = _k $$;

INSERT INTO auth.users (id, email, email_confirmed_at) SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'u' || n || '@teste.local', now() FROM generate_series(1, 12) n;
INSERT INTO user_roles (user_id, role) SELECT ('00000000-0000-0000-0000-000000000009')::uuid, r::app_role FROM unnest(ARRAY['admin', 'super_admin']) r;
INSERT INTO plans (name, monthly_price) VALUES ('Elegível', 100), ('Outro', 50);
INSERT INTO v SELECT 'p' || row_number() OVER (ORDER BY name), id FROM plans WHERE name IN ('Elegível', 'Outro');

-- Loja A (indicadora) e código
SET ROLE authenticated; SELECT tst.login(1);
INSERT INTO v SELECT 'A', create_store('Loja A');
INSERT INTO v SELECT 'code', referral_overview(tst.g('A')::uuid)->>'code';
SELECT tst.ok('código estável e sem ID', tst.g('code') = referral_overview(tst.g('A')::uuid)->>'code' AND tst.g('code') ~ '^[A-Z2-9]{10}$');

-- Link público
RESET ROLE; SET ROLE anon;
SELECT tst.ok('código inválido', NOT (referral_visit('XXXX')->>'valid')::boolean AND NOT (referral_visit('AAAAAAAAAA')->>'valid')::boolean);
SELECT tst.ok('visita não revela a loja', (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(referral_visit(tst.g('code'))) k) = ARRAY['expires_at', 'token', 'valid']);
INSERT INTO v SELECT 'tok', referral_visit(tst.g('code'))->>'token';
SELECT tst.ok('anon não lê tabelas', tst.fails('SELECT * FROM referral_codes', '%permission denied%'));
SELECT tst.ok('anon não chama a concessão', tst.fails('SELECT referral_process_payment(gen_random_uuid())', '%permission denied%'));

-- Cadastros: válido (navegador), válido (conta), inválido, sem indicação, comprovante adulterado, vencido
RESET ROLE; UPDATE auth.users SET raw_user_meta_data = jsonb_build_object('referral', tst.g('tok')) WHERE email = 'u3@teste.local';
INSERT INTO v SELECT 'old', p || '.' || referral_sign(p) FROM (SELECT tst.g('code') || '.' || extract(epoch FROM now() - interval '31 days')::bigint AS p) x;
SET ROLE authenticated;
SELECT tst.login(2); INSERT INTO v SELECT 'B', create_store('Loja B', tst.g('tok'));
SELECT tst.login(3); INSERT INTO v SELECT 'C', create_store('Loja C');
SELECT tst.login(4); INSERT INTO v SELECT 'D', create_store('Loja D', 'lixo');
SELECT tst.login(5); INSERT INTO v SELECT 'E', create_store('Loja E', tst.g('code') || '.' || extract(epoch FROM now())::bigint || '.' || repeat('0', 64));
SELECT tst.login(6); INSERT INTO v SELECT 'F', create_store('Loja F', tst.g('old'));
SELECT tst.login(1); INSERT INTO v SELECT 'A2', create_store('Loja A2', tst.g('tok'));
SELECT tst.login(2); INSERT INTO v SELECT 'B2', create_store('Loja B2', tst.g('tok'));
RESET ROLE;
SELECT tst.ok('cadastro com indicação válida vincula (navegador e conta)', (SELECT count(*) FROM referrals WHERE referrer_store_id = tst.g('A')::uuid) = 2
  AND (SELECT origin FROM referrals WHERE referred_store_id = tst.g('C')::uuid) = 'link_conta');
SELECT tst.ok('inválido, adulterado e vencido criam a loja sem vínculo', (SELECT count(*) FROM stores WHERE id::text IN (tst.g('D'), tst.g('E'), tst.g('F'))) = 3
  AND NOT EXISTS (SELECT 1 FROM referrals WHERE referred_store_id::text IN (tst.g('D'), tst.g('E'), tst.g('F'))));
SELECT tst.ok('autoindicação e cliente já cadastrado recusados', (SELECT array_agg(detail ORDER BY detail) FROM referral_events WHERE kind = 'indicacao_recusada') = ARRAY['autoindicacao', 'cliente_ja_cadastrado']);
SET ROLE authenticated; SELECT tst.login(2);
SELECT tst.ok('lojista não altera vínculo nem cria recompensa', tst.fails('UPDATE referrals SET referrer_store_id = gen_random_uuid()', '%permission denied%') AND tst.fails('INSERT INTO referral_rewards(status) VALUES (''ativa'')', '%permission denied%'));
SELECT tst.ok('lojista não aplica pagamento', tst.fails('SELECT platform_payment_apply(''x'', ''{}'')', '%permission denied%'));
SELECT tst.ok('isolamento: B não lê A', tst.fails(format('SELECT referral_overview(%L)', tst.g('A')), '%Sem acesso%') AND tst.fails(format('SELECT referral_licenses(%L)', tst.g('A')), '%Sem acesso%'));
SELECT tst.ok('isolamento: B não vê indicações de A', jsonb_array_length(referral_overview(tst.g('B')::uuid)->'referrals') = 0);
SELECT tst.ok('lojista não usa funções administrativas', tst.fails('SELECT admin_referrals(null,null,null,null)', '%restrito%') AND tst.fails('SELECT admin_referral_save(true, ''{}'', ''motivo'')', '%restrito%'));

-- Pagamentos
RESET ROLE;
UPDATE store_subscriptions SET plan_id = tst.g('p1')::uuid, contracted_price = 100 WHERE store_id::text IN (tst.g('B'), tst.g('C'));
UPDATE stores SET document = '11.222.333/0001-81' WHERE id::text = tst.g('A');
UPDATE stores SET document = '44.555.666/0001-00' WHERE id::text = tst.g('B');
CREATE FUNCTION tst.ev(_id text, _pay text, _st text, _store text, _min int DEFAULT 0, _amount text DEFAULT '100') RETURNS text LANGUAGE sql AS $$
  SELECT platform_payment_apply('teste', jsonb_build_object('event_id', _id, 'payment_id', _pay, 'status', _st, 'store_ref', tst.g(_store), 'amount', _amount, 'occurred_at', now() + make_interval(mins => _min))) $$;
SET ROLE service_role;
SELECT tst.ok('pagamento pendente não concede: evento aplicado', tst.ev('e1', 'pay1', 'pendente', 'B') = 'aplicado');
SELECT tst.ok('pagamento pendente não concede', NOT EXISTS (SELECT 1 FROM referral_rewards));
SELECT tst.ok('sem planos elegíveis não concede: evento aplicado', tst.ev('e2', 'pay1', 'pago', 'B', 1) = 'aplicado');
SELECT tst.ok('sem planos elegíveis não concede', NOT EXISTS (SELECT 1 FROM referral_rewards)
  AND (SELECT issue FROM referrals WHERE referred_store_id = tst.g('B')::uuid) = 'sem_regra');
SELECT tst.ok('loja desconhecida não corresponde', platform_payment_apply('teste', jsonb_build_object('event_id', 'z', 'payment_id', 'z', 'status', 'pago', 'store_ref', gen_random_uuid(), 'occurred_at', now())) = 'assinatura_nao_corresponde');
SELECT tst.ok('pagamento não troca de loja', tst.ev('z2', 'pay1', 'pago', 'C', 5) = 'loja_nao_corresponde');
RESET ROLE; SET ROLE authenticated; SELECT tst.login(9);
SELECT admin_referral_save(true, ARRAY[tst.g('p2')::uuid], 'teste de regra');
SELECT tst.ok('plano não elegível', admin_referral_reprocess((admin_referrals(tst.g('B')::uuid, null, null, null)->0->>'id')::uuid, 'reprocessar') = 'plano_nao_elegivel');
SELECT admin_referral_save(true, ARRAY[tst.g('p1')::uuid], 'teste de regra');
SELECT tst.ok('reprocessar concede uma vez', admin_referral_reprocess((admin_referrals(tst.g('B')::uuid, null, null, null)->0->>'id')::uuid, 'reprocessar') = 'concedida'
  AND admin_referral_reprocess((admin_referrals(tst.g('B')::uuid, null, null, null)->0->>'id')::uuid, 'reprocessar') = 'ja_concedida');
RESET ROLE; SET ROLE service_role;
SELECT tst.ok('evento repetido', tst.ev('e2', 'pay1', 'pago', 'B', 1) = 'duplicado');
SELECT tst.ok('renovação sem recompensa adicional: evento aplicado', tst.ev('e3', 'pay2', 'pago', 'B', 2) = 'aplicado');
SELECT tst.ok('renovação sem recompensa adicional', (SELECT count(*) FROM referral_rewards) = 1);
SELECT tst.ok('evento antigo ignorado', tst.ev('e4', 'pay1', 'pendente', 'B', -10) = 'fora_de_ordem');
SELECT tst.ok('primeiro pagamento automático; sem documento vai para análise: evento aplicado', tst.ev('c1', 'payc', 'pago', 'C') = 'aplicado');
SELECT tst.ok('primeiro pagamento automático; sem documento vai para análise', (SELECT w.status || '/' || w.review_reason FROM referral_rewards w JOIN referrals f ON f.id = w.referral_id WHERE f.referred_store_id = tst.g('C')::uuid) = 'em_analise/sem_documento');
RESET ROLE;
SELECT tst.ok('versão da regra registrada e não muda depois', (SELECT rule_version FROM referral_rewards ORDER BY granted_at LIMIT 1) = (SELECT max(version) FROM referral_rules));

-- Mesma empresa (filial, mesma raiz de CNPJ) e empresa já cadastrada
SET ROLE authenticated;
SELECT tst.login(7); INSERT INTO v SELECT 'G', create_store('Loja G', tst.g('tok'));
SELECT tst.login(8); INSERT INTO v SELECT 'H', create_store('Loja H', tst.g('tok'));
RESET ROLE;
UPDATE store_subscriptions SET plan_id = tst.g('p1')::uuid, contracted_price = 100 WHERE store_id::text IN (tst.g('G'), tst.g('H'));
UPDATE stores SET document = '11222333000262' WHERE id::text = tst.g('G');
UPDATE stores SET document = '44555666000100', created_at = now() + interval '1 second' WHERE id::text = tst.g('H');
SELECT tst.ev('g1', 'payg', 'pago', 'G'), tst.ev('h1', 'payh', 'pago', 'H');
SELECT tst.ok('mesma empresa e empresa já cadastrada ficam inválidas', (SELECT array_agg(issue ORDER BY issue) FROM referrals WHERE status = 'invalida') = ARRAY['empresa_ja_cadastrada', 'mesma_empresa']);

-- Licença: ativação, falha, confirmação e 12 meses
INSERT INTO v SELECT 'w', w.id FROM referral_rewards w JOIN referrals f ON f.id = w.referral_id WHERE f.referred_store_id = tst.g('B')::uuid;
SET ROLE authenticated; SELECT tst.login(2);
SELECT tst.ok('outra loja não ativa', tst.fails(format('SELECT referral_activate(%L, null, ''{"model":"iPhone 13","serial_number":"ABCD12345678"}'')', tst.g('w')), '%não encontrada%'));
SELECT tst.login(1);
SELECT tst.ok('telefone sem identificação recusado', tst.fails(format('SELECT referral_activate(%L, null, ''{"model":"iPhone 13"}'')', tst.g('w')), '%série ou o IMEI%'));
SELECT referral_activate(tst.g('w')::uuid, NULL, '{"model":"iPhone 13","serial_number":"ABCD12345678"}');
SELECT tst.ok('ativação fica em processamento, sem datas', (SELECT l->>'status' = 'processando' AND l->>'expires_at' IS NULL FROM jsonb_array_elements(referral_licenses(tst.g('A')::uuid)->'licenses') l WHERE l->>'id' = tst.g('w')));
SELECT tst.ok('segunda ativação recusada', tst.fails(format('SELECT referral_activate(%L, null, ''{"model":"iPhone 13","serial_number":"ZZCD12345678"}'')', tst.g('w')), '%já está em ativação%'));
RESET ROLE; INSERT INTO v SELECT 'ph', phone_id FROM referral_rewards WHERE id = tst.g('w')::uuid;
SELECT tst.ok('não ocupa vaga do plano', mdm_slots_used(tst.g('A')::uuid) = 0);
SET ROLE service_role;
SELECT tst.ok('sem identificador do fornecedor não ativa', tst.fails(format('SELECT mdm_phone_set_status(%L, ''gerenciado'', ''{}'', ''fornecedor'', null)', tst.g('ph')), '%identificador do aparelho%'));
SELECT mdm_phone_set_status(tst.g('ph')::uuid, 'falha', '{}', 'fornecedor', 'recusado');
RESET ROLE; SELECT tst.ok('falha do fornecedor não ativa', (SELECT status = 'falha_ativacao' AND activated_at IS NULL FROM referral_rewards WHERE id = tst.g('w')::uuid));
SET ROLE authenticated; SELECT referral_activate(tst.g('w')::uuid, tst.g('ph')::uuid, NULL);
RESET ROLE; SET ROLE service_role; SELECT mdm_phone_set_status(tst.g('ph')::uuid, 'gerenciado', '{"provider_device_id":"dev-1"}', 'fornecedor', null);
RESET ROLE;
SELECT tst.ok('ativa com validade de 12 meses e ID do fornecedor', (SELECT status = 'ativa' AND expires_at = activated_at + interval '12 months' AND provider_device_id = 'dev-1' FROM referral_rewards WHERE id = tst.g('w')::uuid));

-- Plano MDM pago de 1 vaga: a licença de indicação fica por fora, mesmo com a contagem do fornecedor somando os dois.
INSERT INTO mdm_subscriptions (store_id, plan_name, device_limit, monthly_price, status, payment_mode, payment_status, terms_version, terms_accepted_at, terms_accepted_by, requested_by, client_token, devices_enrolled)
SELECT tst.g('A')::uuid, 'Teste', 1, 10, 'ativa', 'manual', 'pago', '1', now(), created_by, created_by, 'teste-0123456789abcdef', 1 FROM stores WHERE id = tst.g('A')::uuid;
INSERT INTO mdm_phones (store_id, model, serial_number) SELECT tst.g('A')::uuid, 'iPhone', x FROM unnest(ARRAY['PLANO1234567', 'PLANO7654321']) x;
SET ROLE authenticated; SELECT tst.login(1);
SELECT mdm_phone_request_enroll(id) FROM mdm_phones WHERE serial_number = 'PLANO1234567';
SELECT tst.ok('limite do plano pago continua valendo', tst.fails((SELECT format('SELECT mdm_phone_request_enroll(%L)', id) FROM mdm_phones WHERE serial_number = 'PLANO7654321'), '%Sem vagas%'));
RESET ROLE;

-- Estorno
SET ROLE service_role; SELECT tst.ok('estorno aplicado', tst.ev('r1', 'pay1', 'chargeback', 'B', 10) = 'aplicado'); RESET ROLE;
SELECT tst.ok('estorno vai para análise sem mexer no aparelho', (SELECT status = 'em_analise' AND status_before_review = 'ativa' AND review_reason = 'chargeback' FROM referral_rewards WHERE id = tst.g('w')::uuid)
  AND (SELECT enrollment_status FROM mdm_phones WHERE id = tst.g('ph')::uuid) = 'gerenciado');
SET ROLE authenticated; SELECT tst.login(9);
SELECT tst.ok('decisão exige justificativa', tst.fails(format('SELECT admin_referral_decide(%L, true, '''')', tst.g('w')), '%justificativa%'));
SELECT admin_referral_decide(tst.g('w')::uuid, true, 'conferido com o cliente');
RESET ROLE; SELECT tst.ok('aprovar devolve o estado anterior', (SELECT status FROM referral_rewards WHERE id = tst.g('w')::uuid) = 'ativa');
SET ROLE authenticated; SELECT admin_referral_decide(tst.g('w')::uuid, false, 'fraude confirmada');
RESET ROLE; SELECT tst.ok('revogar não bloqueia o aparelho', (SELECT status FROM referral_rewards WHERE id = tst.g('w')::uuid) = 'revogada' AND (SELECT enrollment_status FROM mdm_phones WHERE id = tst.g('ph')::uuid) = 'gerenciado');
SELECT tst.ok('auditoria registrada', (SELECT count(*) FROM admin_audit WHERE action LIKE 'indicacao%' AND reason IS NOT NULL AND actor IS NOT NULL) = 7);

-- Expiração
UPDATE referral_rewards SET status = 'ativa', activated_at = now() - interval '13 months', expires_at = now() - interval '1 month' WHERE id = tst.g('w')::uuid;
SET ROLE authenticated; SELECT tst.login(1);
SELECT tst.ok('vencida aparece como expirada', (SELECT l->>'status' FROM jsonb_array_elements(referral_licenses(tst.g('A')::uuid)->'licenses') l WHERE l->>'id' = tst.g('w')) = 'expirada');

-- Registro manual do administrador e programa pausado
SELECT tst.login(9);
SELECT tst.ok('pagamento manual exige contexto da loja', tst.fails(format('SELECT admin_platform_payment(%L, ''PIX-1'', 100, current_date - 1, null, ''conferido'')', tst.g('D')), '%Selecione a loja%'));
SELECT admin_open_store_context(tst.g('D')::uuid, 'registro de mensalidade');
SELECT tst.ok('pagamento manual exige plano', tst.fails(format('SELECT admin_platform_payment(%L, ''PIX-1'', 100, current_date - 1, null, ''conferido'')', tst.g('D')), '%Vincule um plano%'));
SELECT admin_assign_plan(tst.g('D')::uuid, tst.g('p1')::uuid, 'plano de teste');
INSERT INTO v SELECT 'mp', admin_platform_payment(tst.g('D')::uuid, 'PIX-1', 100, current_date - 1, current_date + 29, 'conferido');
SELECT tst.ok('referência manual repetida recusada', tst.fails(format('SELECT admin_platform_payment(%L, ''pix-1'', 100, current_date - 1, null, ''conferido'')', tst.g('D')), '%Já existe%'));
SELECT admin_platform_payment_reverse(tst.g('mp')::uuid, 'devolvido');
SELECT admin_referral_save(false, ARRAY[tst.g('p1')::uuid], 'pausar programa');
SELECT tst.ok('programa pausado não aceita novas indicações', NOT (referral_visit(tst.g('code'))->>'valid')::boolean);
SELECT tst.login(10); INSERT INTO v SELECT 'J', create_store('Loja J', tst.g('tok'));
RESET ROLE; SELECT tst.ok('pausado: loja criada sem vínculo', tst.g('J') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM referrals WHERE referred_store_id = tst.g('J')::uuid));
ROLLBACK;
