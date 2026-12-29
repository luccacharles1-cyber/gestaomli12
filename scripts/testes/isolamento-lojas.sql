-- Isolamento entre lojas (todas as tabelas com store_id) contra um Postgres LOCAL com as migrações aplicadas.
-- Tudo é desfeito no fim (ROLLBACK). Nunca em produção. Uso: psql -v ON_ERROR_STOP=1 -d <banco_local> -f este_arquivo
-- Para cada tabela com store_id, com dados da loja B semeados, confere como dono da loja A, vendedor da loja A,
-- usuário sem loja e anônimo: não lê linhas de B, não insere/atualiza/apaga em B e não move linhas próprias para B.
BEGIN;
CREATE TEMP TABLE r (k text PRIMARY KEY, v text);
GRANT ALL ON r TO authenticated, anon;
INSERT INTO auth.users (id, email, email_confirmed_at)
SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'u' || n || '@teste.local', now() FROM generate_series(1, 5) n;

-- Lojas A (usuário 1) e B (usuário 2), criadas pela RPC como no app.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
INSERT INTO r SELECT 'A', create_store('Loja A', NULL)::text;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
INSERT INTO r SELECT 'B', create_store('Loja B', NULL)::text;
RESET ROLE;

-- Vendedor na loja A (usuário 4). Dados fictícios nas duas lojas.
INSERT INTO store_members (store_id, user_id, role, email)
SELECT (SELECT v FROM r WHERE k = 'A')::uuid, '00000000-0000-0000-0000-000000000004', 'seller', 'u4@teste.local';
DO $$
DECLARE s uuid; d uuid; c uuid; cv uuid; who uuid;
BEGIN
  FOREACH s IN ARRAY ARRAY[(SELECT v FROM r WHERE k = 'A')::uuid, (SELECT v FROM r WHERE k = 'B')::uuid] LOOP
    who := (SELECT user_id FROM store_members WHERE store_id = s AND role = 'owner' LIMIT 1);
    INSERT INTO clients (store_id, name, document, whatsapp) VALUES (s, 'Cliente Teste', '00000000191', '5511900000000') RETURNING id INTO c;
    INSERT INTO devices (store_id, model) VALUES (s, 'iPhone Teste') RETURNING id INTO d;
    INSERT INTO device_costs (device_id, store_id, purchase_cost) VALUES (d, s, 1000);
    INSERT INTO accessories (store_id, name) VALUES (s, 'Capa Teste');
    INSERT INTO financial_entries (store_id, kind, amount, description) VALUES (s, 'despesa', 10, 'Teste');
    INSERT INTO notifications (store_id, user_id, kind, payload) VALUES (s, who, 'sale_completed', '{}');
    INSERT INTO conversations (store_id, phone) VALUES (s, '5511900000000') RETURNING id INTO cv;
    INSERT INTO messages (store_id, conversation_id, direction, body) VALUES (s, cv, 'in', 'oi');
    INSERT INTO opportunities (store_id, client_id, owner_id) VALUES (s, c, who);
    INSERT INTO mdm_phones (store_id, model, serial_number) VALUES (s, 'iPhone Teste', 'SERIAL' || left(s::text, 8));
    INSERT INTO store_invites (store_id, email) VALUES (s, 'convite' || left(s::text, 4) || '@teste.local');
  END LOOP;
END $$;

-- Conferência genérica: roda como cada papel e grava as falhas em r.
CREATE FUNCTION pg_temp.check_as(_label text, _claims text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE t text; n bigint; a uuid := (SELECT v FROM r WHERE k = 'A')::uuid; b uuid := (SELECT v FROM r WHERE k = 'B')::uuid;
  leaks text[] := '{}'; writes text[] := '{}'; moves text[] := '{}';
BEGIN
  FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
            WHERE c.table_schema = 'public' AND c.column_name = 'store_id' AND x.table_type = 'BASE TABLE' ORDER BY 1 LOOP
    PERFORM set_config('request.jwt.claims', _claims, true);
    IF _label = 'anon' THEN SET LOCAL ROLE anon; ELSE SET LOCAL ROLE authenticated; END IF;
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I WHERE store_id = $1', t) INTO n USING b;
      IF n > 0 THEN leaks := leaks || t; END IF;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      EXECUTE format('INSERT INTO public.%I (store_id) VALUES ($1)', t) USING b;
      writes := writes || ('insert:' || t);
    EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN
      EXECUTE format('UPDATE public.%I SET store_id = store_id WHERE store_id = $1', t) USING b;
      GET DIAGNOSTICS n = ROW_COUNT; IF n > 0 THEN writes := writes || ('update:' || t); END IF;
      EXECUTE format('DELETE FROM public.%I WHERE store_id = $1', t) USING b;
      GET DIAGNOSTICS n = ROW_COUNT; IF n > 0 THEN writes := writes || ('delete:' || t); END IF;
      RAISE EXCEPTION 'desfazer';
    EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN
      EXECUTE format('UPDATE public.%I SET store_id = $1 WHERE store_id = $2', t) USING b, a;
      GET DIAGNOSTICS n = ROW_COUNT; IF n > 0 THEN moves := moves || t; END IF;
      RAISE EXCEPTION 'desfazer';
    EXCEPTION WHEN OTHERS THEN NULL; END;
    RESET ROLE;
  END LOOP;
  INSERT INTO r VALUES (_label || ':le_B', array_to_string(leaks, ',')), (_label || ':escreve_B', array_to_string(writes, ',')),
    (_label || ':move_para_B', array_to_string(moves, ','));
END $$;

SELECT pg_temp.check_as('dono_A', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}');
SELECT pg_temp.check_as('vendedor_A', '{"sub":"00000000-0000-0000-0000-000000000004","role":"authenticated"}');
SELECT pg_temp.check_as('sem_loja', '{"sub":"00000000-0000-0000-0000-000000000005","role":"authenticated"}');
SELECT pg_temp.check_as('anon', '{"role":"anon"}');

-- Controle: o dono de B enxerga os próprios dados (o teste não passaria "por acaso" com tudo vazio).
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
INSERT INTO r SELECT 'controle_dono_B_clientes', count(*)::text FROM clients WHERE store_id = (SELECT v FROM r WHERE k = 'B')::uuid;
INSERT INTO r SELECT 'controle_dono_B_custos', count(*)::text FROM device_costs WHERE store_id = (SELECT v FROM r WHERE k = 'B')::uuid;
RESET ROLE;

-- Controle de escrita: o dono de A altera os próprios clientes; e ligações cruzadas (registro de A apontando para B).
DO $$
DECLARE a uuid := (SELECT v FROM r WHERE k = 'A')::uuid; b uuid := (SELECT v FROM r WHERE k = 'B')::uuid;
  cb uuid; db uuid; cvb uuid; n bigint; x text; cross_ok text[] := '{}';
BEGIN
  SELECT id INTO cb FROM clients WHERE store_id = b; SELECT id INTO db FROM devices WHERE store_id = b;
  SELECT id INTO cvb FROM conversations WHERE store_id = b;
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  SET LOCAL ROLE authenticated;
  UPDATE clients SET name = name WHERE store_id = a; GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO r VALUES ('controle_dono_A_altera_proprios', n::text);
  BEGIN INSERT INTO opportunities (store_id, client_id, owner_id) VALUES (a, cb, auth.uid()); cross_ok := array_append(cross_ok, 'opportunities.client_id'); EXCEPTION WHEN OTHERS THEN NULL; END;
  BEGIN INSERT INTO device_photos (store_id, device_id, path) VALUES (a, db, a::text || '/devices/x.jpg'); cross_ok := array_append(cross_ok, 'device_photos.device_id'); EXCEPTION WHEN OTHERS THEN NULL; END;
  BEGIN INSERT INTO crm_tasks (store_id, client_id, title, assigned_to, due_at) VALUES (a, cb, 'x', auth.uid(), now()); cross_ok := array_append(cross_ok, 'crm_tasks.client_id'); EXCEPTION WHEN OTHERS THEN NULL; END;
  BEGIN UPDATE conversations SET client_id = cb WHERE store_id = a; GET DIAGNOSTICS n = ROW_COUNT; IF n > 0 THEN cross_ok := array_append(cross_ok, 'conversations.client_id'); END IF; EXCEPTION WHEN OTHERS THEN NULL; END;
  RESET ROLE;
  INSERT INTO r VALUES ('dono_A:liga_registro_de_B', array_to_string(cross_ok, ','));
END $$;

SELECT k, coalesce(nullif(v, ''), '(nenhuma)') AS resultado FROM r WHERE k NOT IN ('A', 'B') ORDER BY k;
ROLLBACK;
