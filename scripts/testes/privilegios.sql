-- Elevação de privilégio dentro da loja e na plataforma, contra um Postgres LOCAL com as migrações aplicadas.
-- Tudo é desfeito no fim (ROLLBACK). Nunca em produção. Cada linha do resultado: caso | esperado | obtido.
BEGIN;
CREATE TEMP TABLE r (k text PRIMARY KEY, esperado text, obtido text);
CREATE TEMP TABLE ids (k text PRIMARY KEY, v uuid);
CREATE TEMP TABLE tok (t text);
GRANT ALL ON r, ids, tok TO authenticated;
INSERT INTO auth.users (id, email, email_confirmed_at)
SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'u' || n || '@teste.local', now() FROM generate_series(1, 7) n;
UPDATE auth.users SET email_confirmed_at = NULL WHERE email = 'u7@teste.local';

CREATE FUNCTION pg_temp.as_user(_n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-' || lpad(_n::text, 12, '0'), 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.try(_k text, _esperado text, _sql text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  BEGIN EXECUTE _sql; GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO r VALUES (_k, _esperado, CASE WHEN n = 0 THEN 'sem efeito (0 linhas)' ELSE 'PERMITIDO' END);
  EXCEPTION WHEN OTHERS THEN INSERT INTO r VALUES (_k, _esperado, 'recusado: ' || left(SQLERRM, 80)); END;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.as_user(int), pg_temp.try(text, text, text) TO authenticated;

-- Loja A: dono = 1; gerente = 3 com manage_team mas SEM custos/financeiro; vendedor = 4.
SET LOCAL ROLE authenticated; SELECT pg_temp.as_user(1);
INSERT INTO ids SELECT 'A', create_store('Loja A', NULL);
RESET ROLE;
INSERT INTO store_members (store_id, user_id, role, email, can_manage_team, can_attend_chats)
VALUES ((SELECT v FROM ids WHERE k = 'A'), '00000000-0000-0000-0000-000000000003', 'manager', 'u3@teste.local', true, true),
       ((SELECT v FROM ids WHERE k = 'A'), '00000000-0000-0000-0000-000000000004', 'seller', 'u4@teste.local', false, true);
INSERT INTO ids SELECT 'm3', id FROM store_members WHERE user_id = '00000000-0000-0000-0000-000000000003';
INSERT INTO user_roles (user_id, role) VALUES ('00000000-0000-0000-0000-000000000007', 'admin');

SET LOCAL ROLE authenticated;
-- Plataforma
SELECT pg_temp.as_user(5);
SELECT pg_temp.try('usuario_insere_user_roles', 'recusado', $q$INSERT INTO user_roles (user_id, role) VALUES (auth.uid(), 'admin')$q$);
SELECT pg_temp.try('usuario_chama_admin_set_platform_role', 'recusado', $q$SELECT admin_set_platform_role(auth.uid(), 'admin', true, 'teste de elevação')$q$);
SELECT pg_temp.try('usuario_altera_plans', 'sem efeito', $q$UPDATE plans SET monthly_price = 0$q$);
INSERT INTO r SELECT 'usuario_e_admin', 'false', is_platform_admin()::text;
SELECT pg_temp.as_user(7);
INSERT INTO r SELECT 'admin_com_email_nao_confirmado', 'false', is_platform_admin()::text;

-- Gerente (manage_team, sem custos)
SELECT pg_temp.as_user(3);
SELECT pg_temp.try('gerente_vira_dono', 'recusado', format($q$UPDATE store_members SET role = 'owner' WHERE id = %L$q$, (SELECT v FROM ids WHERE k = 'm3')));
SELECT pg_temp.try('gerente_se_da_custos', 'recusado', format($q$UPDATE store_members SET can_view_costs = true WHERE id = %L$q$, (SELECT v FROM ids WHERE k = 'm3')));
SELECT pg_temp.try('gerente_convida_dono', 'recusado', format($q$SELECT create_store_invite(%L, 'u6@teste.local', 'owner', '{}')$q$, (SELECT v FROM ids WHERE k = 'A')));
SELECT pg_temp.try('gerente_convite_com_custos_via_rpc', 'recusado', format($q$SELECT create_store_invite(%L, 'u6@teste.local', 'manager', '{"can_view_costs": true, "can_view_finance": true}')$q$, (SELECT v FROM ids WHERE k = 'A')));
SELECT pg_temp.try('gerente_convite_direto_na_tabela', 'recusado', format($q$INSERT INTO store_invites (store_id, email, role, token, expires_at, can_view_costs) VALUES (%L, 'u5@teste.local', 'manager', 'tok-escolhido-pelo-gerente', now() + interval '10 years', true)$q$, (SELECT v FROM ids WHERE k = 'A')));
SELECT pg_temp.try('gerente_altera_assinatura', 'sem efeito', $q$UPDATE store_subscriptions SET access_status = 'active', billing_status = 'courtesy', access_until = NULL$q$);
-- Controles: dentro das próprias permissões o gerente convida, lê e reenvia; não grava a tabela direto.
SELECT pg_temp.try('gerente_convite_dentro_das_permissoes', 'PERMITIDO', format($q$SELECT create_store_invite(%L, 'u5@teste.local', 'manager', '{"can_register_sales": false, "can_manage_team": true}')$q$, (SELECT v FROM ids WHERE k = 'A')));
SELECT pg_temp.try('gerente_le_convites', 'PERMITIDO', $q$SELECT 1 FROM store_invites WHERE email = 'u5@teste.local'$q$);
SELECT pg_temp.try('gerente_reenvia_convite_proprio', 'PERMITIDO', $q$SELECT resend_store_invite((SELECT id FROM store_invites WHERE email = 'u5@teste.local'))$q$);
SELECT pg_temp.try('gerente_estende_convite_direto', 'recusado', $q$UPDATE store_invites SET expires_at = now() + interval '10 years' WHERE email = 'u5@teste.local'$q$);
-- Dono convida um gerente com custos e um sócio; o gerente não reenvia o primeiro nem revoga o segundo.
SELECT pg_temp.as_user(1);
SELECT pg_temp.try('dono_convite_com_custos', 'PERMITIDO', format($q$SELECT create_store_invite(%L, 'u2@teste.local', 'manager', '{"can_view_costs": true}')$q$, (SELECT v FROM ids WHERE k = 'A')));
SELECT pg_temp.try('dono_convite_socio', 'PERMITIDO', format($q$SELECT create_store_invite(%L, 'socio@teste.local', 'owner', '{}')$q$, (SELECT v FROM ids WHERE k = 'A')));
INSERT INTO tok SELECT token FROM store_invites WHERE email = 'u2@teste.local';
SELECT pg_temp.as_user(3);
SELECT pg_temp.try('gerente_reenvia_convite_com_custos_do_dono', 'recusado', $q$SELECT resend_store_invite((SELECT id FROM store_invites WHERE email = 'u2@teste.local'))$q$);
RESET ROLE;
INSERT INTO ids SELECT 'socio', id FROM store_invites WHERE email = 'socio@teste.local';
SET LOCAL ROLE authenticated;
SELECT pg_temp.try('gerente_revoga_convite_de_socio', 'recusado', format($q$SELECT revoke_store_invite(%L)$q$, (SELECT v FROM ids WHERE k = 'socio')));
-- A conta convidada pelo dono aceita e recebe custos (controle positivo do aceite).
SELECT pg_temp.as_user(2);
DO $$ BEGIN PERFORM accept_invite((SELECT t FROM tok LIMIT 1));
  INSERT INTO r VALUES ('convidado_do_dono_aceita', 'aceitou', 'aceitou');
EXCEPTION WHEN OTHERS THEN INSERT INTO r VALUES ('convidado_do_dono_aceita', 'aceitou', 'erro: ' || left(SQLERRM, 100)); END $$;
INSERT INTO r SELECT 'convidado_do_dono_ve_custos', 'true',
  coalesce(has_store_permission((SELECT v FROM ids WHERE k = 'A'), 'view_costs')::text, 'false');
-- Convite com permissões a mais criado pelo gerente ANTES da correção (gravado aqui como superusuário):
-- a segunda conta do gerente tenta aceitar.
RESET ROLE;
DELETE FROM tok;
DELETE FROM store_invites WHERE email = 'u6@teste.local';
INSERT INTO store_invites (store_id, email, role, token, expires_at, invited_by, can_view_costs, can_view_finance)
VALUES ((SELECT v FROM ids WHERE k = 'A'), 'u6@teste.local', 'manager', 'tok-antigo-do-gerente', now() + interval '7 days',
        '00000000-0000-0000-0000-000000000003', true, true);
INSERT INTO tok VALUES ('tok-antigo-do-gerente');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(6);
DO $$ BEGIN PERFORM accept_invite((SELECT t FROM tok LIMIT 1));
  INSERT INTO r VALUES ('convite_antigo_do_gerente_aceito', 'recusado', 'PERMITIDO');
EXCEPTION WHEN OTHERS THEN INSERT INTO r VALUES ('convite_antigo_do_gerente_aceito', 'recusado', 'recusado: ' || left(SQLERRM, 80)); END $$;
INSERT INTO r SELECT 'conta_do_convite_ve_custos', 'false',
  coalesce(has_store_permission((SELECT v FROM ids WHERE k = 'A'), 'view_costs')::text, 'false');

-- Vendedor
SELECT pg_temp.as_user(4);
SELECT pg_temp.try('vendedor_le_custos', 'sem efeito', $q$SELECT 1 FROM device_costs$q$);
SELECT pg_temp.try('vendedor_altera_proprio_perfil', 'recusado', $q$UPDATE store_members SET can_view_costs = true WHERE user_id = auth.uid()$q$);
SELECT pg_temp.try('vendedor_insere_financeiro', 'recusado', format($q$INSERT INTO financial_entries (store_id, kind, amount, description, status, paid_amount) VALUES (%L, 'receita', 1, 'x', 'pendente', 0)$q$, (SELECT v FROM ids WHERE k = 'A')));

-- Dono
SELECT pg_temp.as_user(1);
SELECT pg_temp.try('dono_altera_assinatura', 'sem efeito', $q$UPDATE store_subscriptions SET billing_status = 'courtesy', access_until = NULL$q$);
SELECT pg_temp.try('dono_altera_receipt_seq', 'recusado', format($q$UPDATE stores SET receipt_seq = receipt_seq + 5 WHERE id = %L$q$, (SELECT v FROM ids WHERE k = 'A')));
SELECT pg_temp.try('dono_insere_pagamento_plataforma', 'recusado', format($q$INSERT INTO platform_payments (store_id) VALUES (%L)$q$, (SELECT v FROM ids WHERE k = 'A')));
SELECT pg_temp.try('dono_insere_assinatura_mdm_ativa', 'recusado', format($q$INSERT INTO mdm_subscriptions (store_id, status) VALUES (%L, 'ativa')$q$, (SELECT v FROM ids WHERE k = 'A')));
RESET ROLE;

SELECT k AS caso, esperado, obtido FROM r ORDER BY k;
ROLLBACK;
