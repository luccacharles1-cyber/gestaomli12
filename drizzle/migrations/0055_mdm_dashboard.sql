-- MDM: dashboard do lojista (telefones, clientes, fiadores, vínculos, financeiro MDM).
--
-- Reaproveita `clients` (cadastro único da loja: CRM, vendas e MDM) com campos estruturados novos.
-- Fiadores (`mdm_guarantors`) só por função: sem política de leitura, CPF mascarado para quem não tem
-- `mdm_full_data`. Telefones (`mdm_phones`) são o cadastro local; a inscrição no MDM é um estado separado
-- (local → pendente → gerenciado | falha | encerrado) que só o fornecedor ou o administrador confirmam.
-- Vínculo (`mdm_contracts`) = cliente + telefone + fiador opcional da contratação; encerrar preserva o histórico
-- e só um vínculo ativo por telefone. Vagas: telefones "pendente" e "gerenciado" ocupam vaga; o limite é
-- conferido com a assinatura travada (FOR UPDATE), inclusive em pedidos simultâneos, e um gatilho impede
-- reduzir a capacidade abaixo das vagas ocupadas. Nenhum comando remoto existe nesta versão.

-- Permissões novas (padrão desligado; proprietário tem todas) ------------------------------------------------
ALTER TABLE public.store_members
  ADD COLUMN IF NOT EXISTS can_mdm_clients boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS can_mdm_full_data boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS can_mdm_remote boolean NOT NULL DEFAULT false;
GRANT UPDATE (can_mdm_clients, can_mdm_full_data, can_mdm_remote) ON public.store_members TO authenticated;

CREATE OR REPLACE FUNCTION public.has_store_permission(_store_id uuid, _perm text)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT public.store_access_ok(_store_id) AND EXISTS (
    SELECT 1 FROM public.store_members m
    WHERE m.store_id = _store_id AND m.user_id = auth.uid() AND m.deactivated_at IS NULL
      AND (m.role = 'owner'
           OR (m.role = 'seller' AND _perm = 'attend_chats')
           OR (m.role <> 'seller' AND CASE _perm
        WHEN 'view_costs' THEN m.can_view_costs
        WHEN 'view_finance' THEN m.can_view_finance
        WHEN 'give_discounts' THEN m.can_give_discounts
        WHEN 'approve_evaluations' THEN m.can_approve_evaluations
        WHEN 'manage_inventory' THEN m.can_manage_inventory
        WHEN 'manage_team' THEN m.can_manage_team
        WHEN 'register_sales' THEN m.can_register_sales
        WHEN 'cancel_sales' THEN m.can_cancel_sales
        WHEN 'register_payments' THEN m.can_register_payments
        WHEN 'reverse_payments' THEN m.can_reverse_payments
        WHEN 'approve_credit' THEN m.can_approve_credit
        WHEN 'renegotiate' THEN m.can_renegotiate
        WHEN 'view_contracts' THEN m.can_view_contracts
        WHEN 'attend_chats' THEN m.can_attend_chats
        WHEN 'use_ai' THEN m.can_use_ai
        WHEN 'mdm_clients' THEN m.can_mdm_clients
        WHEN 'mdm_full_data' THEN m.can_mdm_full_data
        WHEN 'mdm_remote' THEN m.can_mdm_remote
        ELSE false END))
  )
$function$;

-- Cliente: campos estruturados (o texto `address` continua sendo usado pelo CRM) ---------------------------------
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS birth_date date,
  ADD COLUMN IF NOT EXISTS phone2 text,
  ADD COLUMN IF NOT EXISTS cep text,
  ADD COLUMN IF NOT EXISTS street text,
  ADD COLUMN IF NOT EXISTS street_number text,
  ADD COLUMN IF NOT EXISTS complement text,
  ADD COLUMN IF NOT EXISTS district text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS state text;
CREATE INDEX IF NOT EXISTS clients_store_doc_digits ON public.clients (store_id, (regexp_replace(coalesce(document, ''), '\D', '', 'g')));

-- Tabelas ----------------------------------------------------------------------------------------------------------
CREATE TABLE public.mdm_guarantors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  name text NOT NULL,
  cpf text,                 -- só dígitos
  birth_date date,
  whatsapp text,
  phone2 text,
  email text,
  cep text, street text, street_number text, complement text, district text, city text, state text,
  notes text,
  anonymized_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mdm_guarantors_store_cpf ON public.mdm_guarantors (store_id, cpf) WHERE cpf IS NOT NULL;

CREATE TABLE public.mdm_phones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  device_id uuid REFERENCES public.devices(id) ON DELETE SET NULL,
  model text NOT NULL,
  color text,
  storage text,
  serial_number text,
  imei1 text,
  imei2 text,
  notes text,
  enrollment_status text NOT NULL DEFAULT 'local'
    CHECK (enrollment_status IN ('local', 'pendente', 'gerenciado', 'falha', 'encerrado')),
  enrollment_requested_at timestamptz,
  enrollment_requested_by uuid,
  status_source text CHECK (status_source IN ('fornecedor', 'administrador')),
  status_updated_at timestamptz,
  status_note text,
  supervised boolean,
  ios_version text,
  last_seen_at timestamptz,          -- última comunicação informada pela integração
  last_synced_at timestamptz,
  provider_device_id text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (serial_number IS NOT NULL OR imei1 IS NOT NULL)
);
CREATE UNIQUE INDEX mdm_phones_store_serial ON public.mdm_phones (store_id, serial_number) WHERE serial_number IS NOT NULL;
CREATE UNIQUE INDEX mdm_phones_store_imei1 ON public.mdm_phones (store_id, imei1) WHERE imei1 IS NOT NULL;
CREATE UNIQUE INDEX mdm_phones_store_device ON public.mdm_phones (store_id, device_id) WHERE device_id IS NOT NULL;
CREATE INDEX mdm_phones_store_status ON public.mdm_phones (store_id, enrollment_status);

CREATE TABLE public.mdm_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  phone_id uuid NOT NULL REFERENCES public.mdm_phones(id) ON DELETE RESTRICT,
  guarantor_id uuid REFERENCES public.mdm_guarantors(id) ON DELETE RESTRICT,
  guarantor_relation text,
  modality text NOT NULL CHECK (modality IN ('locacao', 'venda_parcelada', 'outra')),
  modality_note text,
  delivered_on date,
  reference text,
  sale_id uuid REFERENCES public.sales(id) ON DELETE SET NULL,
  notes text,
  status text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'encerrado')),
  ended_at timestamptz,
  ended_by uuid,
  end_reason text,
  client_token text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, client_token)
);
CREATE UNIQUE INDEX mdm_contracts_one_active_phone ON public.mdm_contracts (phone_id) WHERE status = 'ativo';
CREATE INDEX mdm_contracts_client ON public.mdm_contracts (client_id);
CREATE INDEX mdm_contracts_store ON public.mdm_contracts (store_id, created_at DESC);

-- Comandos remotos: só leitura nesta versão (nenhum fornecedor integrado; nada é enviado aos aparelhos).
CREATE TABLE public.mdm_phone_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  phone_id uuid NOT NULL REFERENCES public.mdm_phones(id) ON DELETE CASCADE,
  command text NOT NULL,
  status text NOT NULL CHECK (status IN ('solicitado', 'enviado', 'confirmado', 'falhou', 'cancelado')),
  requested_by uuid,
  requested_at timestamptz NOT NULL DEFAULT now(),
  provider_ref text,
  status_at timestamptz,
  result_note text
);
CREATE INDEX mdm_phone_commands_phone ON public.mdm_phone_commands (phone_id, requested_at DESC);

-- Histórico: autor, data, registro e NOMES dos campos alterados (nunca os valores pessoais).
CREATE TABLE public.mdm_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  actor uuid,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id uuid NOT NULL,
  fields text[] NOT NULL DEFAULT '{}',
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mdm_activity_store ON public.mdm_activity (store_id, created_at DESC);
CREATE INDEX mdm_activity_entity ON public.mdm_activity (entity_id, created_at DESC);

-- Faturas do serviço MDM: vencimento, comprovante e cobrança cancelada.
ALTER TABLE public.mdm_payments ADD COLUMN IF NOT EXISTS due_date date;
ALTER TABLE public.mdm_payments ADD COLUMN IF NOT EXISTS receipt_url text;
ALTER TABLE public.mdm_payments DROP CONSTRAINT IF EXISTS mdm_payments_status_check;
ALTER TABLE public.mdm_payments ADD CONSTRAINT mdm_payments_status_check
  CHECK (status IN ('pendente', 'pago', 'falhou', 'estornado', 'cancelado'));

-- RLS -----------------------------------------------------------------------------------------------------------
ALTER TABLE public.mdm_guarantors ENABLE ROW LEVEL SECURITY;   -- sem política: só pelas funções
ALTER TABLE public.mdm_phones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_phone_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdm_activity ENABLE ROW LEVEL SECURITY;
CREATE POLICY "mdm phones read" ON public.mdm_phones FOR SELECT TO authenticated USING (public.is_store_member(store_id));
CREATE POLICY "mdm contracts read" ON public.mdm_contracts FOR SELECT TO authenticated USING (public.is_store_member(store_id));
CREATE POLICY "mdm commands read" ON public.mdm_phone_commands FOR SELECT TO authenticated USING (public.is_store_member(store_id));
CREATE POLICY "mdm activity read" ON public.mdm_activity FOR SELECT TO authenticated USING (public.is_store_member(store_id));
REVOKE ALL ON public.mdm_guarantors, public.mdm_phones, public.mdm_contracts, public.mdm_phone_commands, public.mdm_activity
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.mdm_phones, public.mdm_contracts, public.mdm_phone_commands, public.mdm_activity TO authenticated;
GRANT ALL ON public.mdm_guarantors, public.mdm_phones, public.mdm_contracts, public.mdm_phone_commands, public.mdm_activity
  TO service_role;

-- Utilitários ------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mdm_digits(_t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(coalesce(_t, ''), '\D', '', 'g') $$;

-- CPF: só formato e dígitos verificadores (não confirma identidade nem crédito).
CREATE OR REPLACE FUNCTION public.mdm_cpf_valid(_d text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s int; r int; i int;
BEGIN
  IF _d IS NULL OR _d !~ '^\d{11}$' OR _d ~ '^(\d)\1{10}$' THEN RETURN false; END IF;
  s := 0; FOR i IN 1..9 LOOP s := s + substr(_d, i, 1)::int * (11 - i); END LOOP;
  r := (s * 10) % 11; IF r = 10 THEN r := 0; END IF;
  IF r <> substr(_d, 10, 1)::int THEN RETURN false; END IF;
  s := 0; FOR i IN 1..10 LOOP s := s + substr(_d, i, 1)::int * (12 - i); END LOOP;
  r := (s * 10) % 11; IF r = 10 THEN r := 0; END IF;
  RETURN r = substr(_d, 11, 1)::int;
END $$;

CREATE OR REPLACE FUNCTION public.mdm_mask_cpf(_t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN length(public.mdm_digits(_t)) = 11
    THEN '***.' || substr(public.mdm_digits(_t), 4, 3) || '.' || substr(public.mdm_digits(_t), 7, 3) || '-**'
    WHEN coalesce(_t, '') = '' THEN NULL ELSE '***' END $$;

CREATE OR REPLACE FUNCTION public.mdm_fmt_cpf(_d text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT substr(_d, 1, 3) || '.' || substr(_d, 4, 3) || '.' || substr(_d, 7, 3) || '-' || substr(_d, 10, 2) $$;

CREATE OR REPLACE FUNCTION public.mdm_txt(_d jsonb, _k text, _max int DEFAULT 200) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT nullif(left(btrim(coalesce(_d->>_k, '')), _max), '') $$;

CREATE OR REPLACE FUNCTION public.mdm_log(_store uuid, _action text, _entity text, _id uuid, _fields text[], _note text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  INSERT INTO mdm_activity (store_id, actor, action, entity, entity_id, fields, note)
  VALUES (_store, auth.uid(), _action, _entity, _id, coalesce(_fields, '{}'), _note) $$;

CREATE OR REPLACE FUNCTION public.mdm_slots_used(_store_id uuid) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public' AS $$
  SELECT count(*)::int FROM mdm_phones WHERE store_id = _store_id AND enrollment_status IN ('pendente', 'gerenciado') $$;

CREATE OR REPLACE FUNCTION public.mdm_require(_store_id uuid, _perm text) RETURNS void LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF _perm = 'view' THEN
    IF NOT public.is_store_member(_store_id) THEN RAISE EXCEPTION 'Sem acesso ao MDM desta loja.'; END IF;
  ELSIF NOT public.has_store_permission(_store_id, _perm) THEN
    RAISE EXCEPTION '%', CASE _perm
      WHEN 'mdm_clients' THEN 'Sem permissão para cadastrar ou editar clientes do MDM.'
      WHEN 'mdm_full_data' THEN 'Sem permissão para ver os dados completos de clientes e fiadores.'
      ELSE 'Sem permissão.' END;
  END IF;
END $$;

-- Capacidade: nunca reduzir abaixo das vagas ocupadas (pendentes + gerenciados) nem dos aparelhos do fornecedor.
CREATE OR REPLACE FUNCTION public.mdm_subscriptions_capacity_guard() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _used int;
BEGIN
  IF NEW.device_limit < OLD.device_limit THEN
    _used := greatest(public.mdm_slots_used(NEW.store_id), coalesce(NEW.devices_enrolled, 0));
    IF _used > NEW.device_limit THEN
      RAISE EXCEPTION 'Há % telefone(s) ocupando vagas, acima do novo limite de %.', _used, NEW.device_limit;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mdm_subscriptions_capacity_guard BEFORE UPDATE OF device_limit ON public.mdm_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.mdm_subscriptions_capacity_guard();

CREATE OR REPLACE FUNCTION public.mdm_request_change(_store_id uuid, _plan_id uuid, _message text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE sub mdm_subscriptions; p mdm_plans; s mdm_settings; _kind text; _id uuid; _used int;
BEGIN
  IF NOT public.mdm_can_manage(_store_id) THEN
    RAISE EXCEPTION 'Só o proprietário ou quem gerencia a equipe pode alterar o plano.'; END IF;
  PERFORM 1 FROM stores WHERE id = _store_id FOR UPDATE;
  sub := public.mdm_open_subscription(_store_id);
  IF sub.id IS NULL OR sub.status <> 'ativa' THEN
    RAISE EXCEPTION 'A mudança de plano só pode ser pedida com a assinatura ativa.'; END IF;
  SELECT * INTO p FROM mdm_plans WHERE id = _plan_id;
  IF NOT FOUND OR NOT p.active OR p.is_custom THEN RAISE EXCEPTION 'Plano indisponível.'; END IF;
  IF p.device_limit = sub.device_limit THEN RAISE EXCEPTION 'Este plano tem a mesma capacidade do atual.'; END IF;
  _kind := CASE WHEN p.device_limit > sub.device_limit THEN 'aumento' ELSE 'reducao' END;
  _used := greatest(public.mdm_slots_used(_store_id), coalesce(sub.devices_enrolled, 0));
  IF _kind = 'reducao' AND _used > p.device_limit THEN
    RAISE EXCEPTION 'Há % telefone(s) ocupando vagas, acima do limite de % do novo plano.', _used, p.device_limit; END IF;
  SELECT * INTO s FROM mdm_settings WHERE id = 1;
  BEGIN
    INSERT INTO mdm_requests (store_id, subscription_id, kind, from_limit, from_price, to_plan_id, to_plan_name, to_limit,
      to_price, message, effective_note, created_by)
    VALUES (_store_id, sub.id, _kind, sub.device_limit, sub.monthly_price, p.id, p.name, p.device_limit, p.monthly_price,
      nullif(left(btrim(coalesce(_message, '')), 2000), ''), s.change_rule, auth.uid())
    RETURNING id INTO _id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Já existe uma solicitação de mudança ou cancelamento em aberto.';
  END;
  RETURN _id;
END $$;

-- Escrita de pessoa (cliente ou fiador): valida, evita CPF duplicado na loja e devolve os campos alterados. ------
CREATE OR REPLACE FUNCTION public.mdm_person_check(_d jsonb, _who text) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE _cpf text := nullif(public.mdm_digits(_d->>'cpf'), ''); _wa text := nullif(public.mdm_digits(_d->>'whatsapp'), '');
  _p2 text := nullif(public.mdm_digits(_d->>'phone2'), ''); _em text := lower(public.mdm_txt(_d, 'email', 200));
  _cep text := nullif(public.mdm_digits(_d->>'cep'), ''); _uf text := upper(public.mdm_txt(_d, 'state', 2));
  _bd date;
BEGIN
  IF public.mdm_txt(_d, 'name', 200) IS NULL THEN RAISE EXCEPTION 'Informe o nome completo do %.', _who; END IF;
  IF _cpf IS NOT NULL AND NOT public.mdm_cpf_valid(_cpf) THEN RAISE EXCEPTION 'CPF do % inválido.', _who; END IF;
  IF _wa IS NOT NULL AND length(_wa) NOT BETWEEN 10 AND 13 THEN RAISE EXCEPTION 'WhatsApp do % inválido.', _who; END IF;
  IF _p2 IS NOT NULL AND length(_p2) NOT BETWEEN 10 AND 13 THEN RAISE EXCEPTION 'Telefone adicional do % inválido.', _who; END IF;
  IF _em IS NOT NULL AND _em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RAISE EXCEPTION 'E-mail do % inválido.', _who; END IF;
  IF _wa IS NULL AND _p2 IS NULL AND _em IS NULL THEN
    RAISE EXCEPTION 'Informe ao menos um contato do % (WhatsApp, telefone ou e-mail).', _who; END IF;
  IF _cep IS NOT NULL AND length(_cep) <> 8 THEN RAISE EXCEPTION 'CEP do % inválido.', _who; END IF;
  IF _uf IS NOT NULL AND _uf !~ '^[A-Z]{2}$' THEN RAISE EXCEPTION 'Estado (UF) do % inválido.', _who; END IF;
  BEGIN _bd := nullif(_d->>'birth_date', '')::date;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'Data de nascimento do % inválida.', _who; END;
  IF _bd IS NOT NULL AND (_bd > current_date OR _bd < date '1900-01-01') THEN
    RAISE EXCEPTION 'Data de nascimento do % inválida.', _who; END IF;
  RETURN jsonb_build_object('name', public.mdm_txt(_d, 'name', 200), 'cpf', _cpf, 'birth_date', _bd, 'whatsapp', _wa,
    'phone2', _p2, 'email', _em, 'cep', _cep, 'street', public.mdm_txt(_d, 'street', 200),
    'street_number', public.mdm_txt(_d, 'street_number', 20), 'complement', public.mdm_txt(_d, 'complement', 100),
    'district', public.mdm_txt(_d, 'district', 100), 'city', public.mdm_txt(_d, 'city', 100), 'state', _uf,
    'notes', public.mdm_txt(_d, 'notes', 2000));
END $$;

CREATE OR REPLACE FUNCTION public.mdm_changed(_old jsonb, _new jsonb) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(array_agg(k ORDER BY k), '{}') FROM jsonb_object_keys(_new) k
  WHERE (_old->k) IS DISTINCT FROM (_new->k) $$;

CREATE OR REPLACE FUNCTION public.mdm_client_write(_store_id uuid, _id uuid, _d jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb := public.mdm_person_check(_d, 'cliente'); c clients; _old jsonb; _new jsonb; _addr text;
BEGIN
  IF v->>'cpf' IS NOT NULL AND EXISTS (SELECT 1 FROM clients WHERE store_id = _store_id
      AND public.mdm_digits(document) = v->>'cpf' AND id IS DISTINCT FROM _id) THEN
    RAISE EXCEPTION 'Já existe um cliente com este CPF nesta loja. Use "Buscar cliente" para vinculá-lo.'; END IF;
  _addr := nullif(concat_ws(', ', nullif(concat_ws(' ', v->>'street', v->>'street_number'), ''), v->>'complement',
    v->>'district', nullif(concat_ws('/', v->>'city', v->>'state'), ''), CASE WHEN v->>'cep' IS NOT NULL THEN 'CEP ' || (v->>'cep') END), '');
  IF _id IS NULL THEN
    INSERT INTO clients (store_id, name, document, birth_date, whatsapp, phone2, email, cep, street, street_number,
      complement, district, city, state, address, notes, origin, created_by)
    VALUES (_store_id, v->>'name', CASE WHEN v->>'cpf' IS NOT NULL THEN public.mdm_fmt_cpf(v->>'cpf') END,
      (v->>'birth_date')::date, v->>'whatsapp', v->>'phone2', v->>'email', v->>'cep', v->>'street', v->>'street_number',
      v->>'complement', v->>'district', v->>'city', v->>'state', _addr, v->>'notes', 'MDM', auth.uid())
    RETURNING * INTO c;
    PERFORM public.mdm_log(_store_id, 'cliente_cadastrado', 'cliente', c.id, '{}', NULL);
    RETURN c.id;
  END IF;
  SELECT * INTO c FROM clients WHERE id = _id AND store_id = _store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cliente não encontrado nesta loja.'; END IF;
  _old := jsonb_build_object('name', c.name, 'cpf', nullif(public.mdm_digits(c.document), ''), 'birth_date', c.birth_date,
    'whatsapp', nullif(public.mdm_digits(c.whatsapp), ''), 'phone2', c.phone2, 'email', c.email, 'cep', c.cep, 'street', c.street,
    'street_number', c.street_number, 'complement', c.complement, 'district', c.district, 'city', c.city, 'state', c.state,
    'notes', c.notes);
  _new := v;
  UPDATE clients SET name = v->>'name', document = CASE WHEN v->>'cpf' IS NOT NULL THEN public.mdm_fmt_cpf(v->>'cpf') END,
    birth_date = (v->>'birth_date')::date,
    whatsapp = CASE WHEN v->>'whatsapp' IS DISTINCT FROM nullif(public.mdm_digits(c.whatsapp), '') THEN v->>'whatsapp' ELSE c.whatsapp END,
    phone2 = v->>'phone2', email = v->>'email', cep = v->>'cep', street = v->>'street', street_number = v->>'street_number',
    complement = v->>'complement', district = v->>'district', city = v->>'city', state = v->>'state',
    address = coalesce(_addr, c.address), notes = v->>'notes'
  WHERE id = c.id;
  IF cardinality(public.mdm_changed(_old, _new)) > 0 THEN
    PERFORM public.mdm_log(_store_id, 'cliente_editado', 'cliente', c.id, public.mdm_changed(_old, _new), NULL);
  END IF;
  RETURN c.id;
END $$;

CREATE OR REPLACE FUNCTION public.mdm_guarantor_write(_store_id uuid, _id uuid, _d jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v jsonb := public.mdm_person_check(_d, 'fiador'); g mdm_guarantors; _old jsonb;
BEGIN
  IF v->>'cpf' IS NOT NULL AND EXISTS (SELECT 1 FROM mdm_guarantors WHERE store_id = _store_id AND cpf = v->>'cpf'
      AND id IS DISTINCT FROM _id) THEN
    RAISE EXCEPTION 'Já existe um fiador com este CPF nesta loja. Selecione o fiador já cadastrado.'; END IF;
  IF _id IS NULL THEN
    INSERT INTO mdm_guarantors (store_id, name, cpf, birth_date, whatsapp, phone2, email, cep, street, street_number,
      complement, district, city, state, notes, created_by)
    VALUES (_store_id, v->>'name', v->>'cpf', (v->>'birth_date')::date, v->>'whatsapp', v->>'phone2', v->>'email', v->>'cep',
      v->>'street', v->>'street_number', v->>'complement', v->>'district', v->>'city', v->>'state', v->>'notes', auth.uid())
    RETURNING * INTO g;
    PERFORM public.mdm_log(_store_id, 'fiador_cadastrado', 'fiador', g.id, '{}', NULL);
    RETURN g.id;
  END IF;
  SELECT * INTO g FROM mdm_guarantors WHERE id = _id AND store_id = _store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fiador não encontrado nesta loja.'; END IF;
  IF g.anonymized_at IS NOT NULL THEN RAISE EXCEPTION 'Este fiador foi anonimizado.'; END IF;
  _old := to_jsonb(g) - 'id' - 'store_id' - 'anonymized_at' - 'created_by' - 'created_at' - 'updated_at';
  UPDATE mdm_guarantors SET name = v->>'name', cpf = v->>'cpf', birth_date = (v->>'birth_date')::date,
    whatsapp = v->>'whatsapp', phone2 = v->>'phone2', email = v->>'email', cep = v->>'cep', street = v->>'street',
    street_number = v->>'street_number', complement = v->>'complement', district = v->>'district', city = v->>'city',
    state = v->>'state', notes = v->>'notes', updated_at = now()
  WHERE id = g.id;
  IF cardinality(public.mdm_changed(_old, v)) > 0 THEN
    PERFORM public.mdm_log(_store_id, 'fiador_editado', 'fiador', g.id, public.mdm_changed(_old, v), NULL);
  END IF;
  RETURN g.id;
END $$;

CREATE OR REPLACE FUNCTION public.mdm_phone_write(_store_id uuid, _id uuid, _d jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_phones; _old jsonb; v jsonb; _sn text := upper(regexp_replace(coalesce(_d->>'serial_number', ''), '[^A-Za-z0-9]', '', 'g'));
  _i1 text := public.mdm_digits(_d->>'imei1'); _i2 text := public.mdm_digits(_d->>'imei2'); _dev uuid := nullif(_d->>'device_id', '')::uuid;
BEGIN
  _sn := nullif(_sn, ''); _i1 := nullif(_i1, ''); _i2 := nullif(_i2, '');
  IF public.mdm_txt(_d, 'model', 100) IS NULL THEN RAISE EXCEPTION 'Informe o modelo do iPhone.'; END IF;
  IF _sn IS NULL AND _i1 IS NULL THEN RAISE EXCEPTION 'Informe o número de série ou o IMEI do telefone.'; END IF;
  IF _sn IS NOT NULL AND length(_sn) NOT BETWEEN 8 AND 14 THEN RAISE EXCEPTION 'Número de série inválido.'; END IF;
  IF _i1 IS NOT NULL AND length(_i1) <> 15 THEN RAISE EXCEPTION 'IMEI inválido (15 dígitos).'; END IF;
  IF _i2 IS NOT NULL AND length(_i2) <> 15 THEN RAISE EXCEPTION 'IMEI 2 inválido (15 dígitos).'; END IF;
  IF _i2 IS NOT NULL AND _i2 = _i1 THEN RAISE EXCEPTION 'IMEI 2 igual ao IMEI.'; END IF;
  IF _dev IS NOT NULL AND NOT EXISTS (SELECT 1 FROM devices WHERE id = _dev AND store_id = _store_id) THEN
    RAISE EXCEPTION 'Telefone do estoque não encontrado nesta loja.'; END IF;
  IF EXISTS (SELECT 1 FROM mdm_phones WHERE store_id = _store_id AND id IS DISTINCT FROM _id AND (
      (_sn IS NOT NULL AND serial_number = _sn)
      OR (_i1 IS NOT NULL AND _i1 IN (imei1, imei2)) OR (_i2 IS NOT NULL AND _i2 IN (imei1, imei2))
      OR (_dev IS NOT NULL AND device_id = _dev))) THEN
    RAISE EXCEPTION 'Este telefone já está cadastrado no MDM da loja. Selecione-o em "Telefone já cadastrado".'; END IF;
  v := jsonb_build_object('model', public.mdm_txt(_d, 'model', 100), 'color', public.mdm_txt(_d, 'color', 60),
    'storage', public.mdm_txt(_d, 'storage', 20), 'serial_number', _sn, 'imei1', _i1, 'imei2', _i2, 'device_id', _dev,
    'notes', public.mdm_txt(_d, 'notes', 2000));
  IF _id IS NULL THEN
    INSERT INTO mdm_phones (store_id, device_id, model, color, storage, serial_number, imei1, imei2, notes, created_by)
    VALUES (_store_id, _dev, v->>'model', v->>'color', v->>'storage', _sn, _i1, _i2, v->>'notes', auth.uid())
    RETURNING * INTO p;
    PERFORM public.mdm_log(_store_id, 'telefone_cadastrado', 'telefone', p.id, '{}', p.model);
    RETURN p.id;
  END IF;
  SELECT * INTO p FROM mdm_phones WHERE id = _id AND store_id = _store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Telefone não encontrado nesta loja.'; END IF;
  _old := jsonb_build_object('model', p.model, 'color', p.color, 'storage', p.storage, 'serial_number', p.serial_number,
    'imei1', p.imei1, 'imei2', p.imei2, 'device_id', p.device_id, 'notes', p.notes);
  UPDATE mdm_phones SET model = v->>'model', color = v->>'color', storage = v->>'storage', serial_number = _sn, imei1 = _i1,
    imei2 = _i2, device_id = _dev, notes = v->>'notes', updated_at = now() WHERE id = p.id;
  IF cardinality(public.mdm_changed(_old, v)) > 0 THEN
    PERFORM public.mdm_log(_store_id, 'telefone_editado', 'telefone', p.id, public.mdm_changed(_old, v), p.model);
  END IF;
  RETURN p.id;
END $$;

-- Cadastro completo (cliente + fiador + telefone + vínculo) numa só transação; idempotente por client_token. ------
CREATE OR REPLACE FUNCTION public.mdm_save_registration(_store_id uuid, _client_token text, _payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k mdm_contracts; _client uuid; _guar uuid; _phone uuid; _sale uuid; _ct jsonb := coalesce(_payload->'contract', '{}');
  _mod text := _ct->>'modality'; _cid uuid; _delivered date;
BEGIN
  PERFORM public.mdm_require(_store_id, 'mdm_clients');
  IF coalesce(btrim(_client_token), '') = '' OR length(_client_token) > 100 THEN RAISE EXCEPTION 'Token inválido.'; END IF;
  SELECT * INTO k FROM mdm_contracts WHERE store_id = _store_id AND client_token = _client_token;
  IF FOUND THEN
    RETURN jsonb_build_object('contract_id', k.id, 'client_id', k.client_id, 'phone_id', k.phone_id,
      'guarantor_id', k.guarantor_id, 'replayed', true);
  END IF;
  IF (public.mdm_open_subscription(_store_id)).id IS NULL THEN
    RAISE EXCEPTION 'A loja não tem contratação de MDM.'; END IF;
  -- Serializa cadastros da mesma loja (duplicidade de CPF/serial em envios simultâneos).
  PERFORM pg_advisory_xact_lock(hashtextextended('mdm_registry:' || _store_id::text, 0));

  IF _mod IS NULL OR _mod NOT IN ('locacao', 'venda_parcelada', 'outra') THEN RAISE EXCEPTION 'Escolha a modalidade.'; END IF;
  IF _mod = 'outra' AND public.mdm_txt(_ct, 'modality_note', 200) IS NULL THEN RAISE EXCEPTION 'Descreva a modalidade.'; END IF;
  BEGIN _delivered := nullif(_ct->>'delivered_on', '')::date;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'Data de entrega inválida.'; END;

  -- Cliente: existente da loja ou novo.
  _cid := nullif(_payload->'client'->>'id', '')::uuid;
  IF _cid IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM clients WHERE id = _cid AND store_id = _store_id) THEN
      RAISE EXCEPTION 'Cliente não encontrado nesta loja.'; END IF;
    _client := _cid;
  ELSE
    _client := public.mdm_client_write(_store_id, NULL, coalesce(_payload->'client', '{}'));
  END IF;

  -- Fiador opcional, ligado a ESTA contratação.
  IF _payload->'guarantor' IS NOT NULL AND jsonb_typeof(_payload->'guarantor') = 'object' THEN
    IF nullif(_payload->'guarantor'->>'id', '') IS NOT NULL THEN
      SELECT id INTO _guar FROM mdm_guarantors WHERE id = (_payload->'guarantor'->>'id')::uuid AND store_id = _store_id
        AND anonymized_at IS NULL;
      IF _guar IS NULL THEN RAISE EXCEPTION 'Fiador não encontrado nesta loja.'; END IF;
    ELSE
      _guar := public.mdm_guarantor_write(_store_id, NULL, _payload->'guarantor');
    END IF;
  END IF;

  -- Telefone: existente da loja ou novo cadastro local (não significa inscrição no MDM).
  IF nullif(_payload->'phone'->>'id', '') IS NOT NULL THEN
    SELECT id INTO _phone FROM mdm_phones WHERE id = (_payload->'phone'->>'id')::uuid AND store_id = _store_id;
    IF _phone IS NULL THEN RAISE EXCEPTION 'Telefone não encontrado nesta loja.'; END IF;
  ELSE
    _phone := public.mdm_phone_write(_store_id, NULL, coalesce(_payload->'phone', '{}'));
  END IF;

  _sale := nullif(_ct->>'sale_id', '')::uuid;
  IF _sale IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sales WHERE id = _sale AND store_id = _store_id AND client_id = _client) THEN
    RAISE EXCEPTION 'A venda escolhida não é deste cliente nesta loja.'; END IF;

  BEGIN
    INSERT INTO mdm_contracts (store_id, client_id, phone_id, guarantor_id, guarantor_relation, modality, modality_note,
      delivered_on, reference, sale_id, notes, client_token, created_by)
    VALUES (_store_id, _client, _phone, _guar, CASE WHEN _guar IS NOT NULL THEN public.mdm_txt(_payload, 'guarantor_relation', 60) END,
      _mod, public.mdm_txt(_ct, 'modality_note', 200), _delivered, public.mdm_txt(_ct, 'reference', 100), _sale,
      public.mdm_txt(_ct, 'notes', 2000), _client_token, auth.uid())
    RETURNING * INTO k;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Este telefone já tem um vínculo ativo. Encerre o vínculo atual antes de vincular outro cliente.';
  END;
  PERFORM public.mdm_log(_store_id, 'vinculo_criado', 'vinculo', k.id, '{}', _mod);
  RETURN jsonb_build_object('contract_id', k.id, 'client_id', _client, 'phone_id', _phone, 'guarantor_id', _guar, 'replayed', false);
END $$;

CREATE OR REPLACE FUNCTION public.mdm_update_client(_client_id uuid, _data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _s uuid;
BEGIN
  SELECT store_id INTO _s FROM clients WHERE id = _client_id;
  IF _s IS NULL THEN RAISE EXCEPTION 'Cliente não encontrado.'; END IF;
  PERFORM public.mdm_require(_s, 'mdm_clients'); PERFORM public.mdm_require(_s, 'mdm_full_data');
  PERFORM pg_advisory_xact_lock(hashtextextended('mdm_registry:' || _s::text, 0));
  PERFORM public.mdm_client_write(_s, _client_id, _data);
END $$;

CREATE OR REPLACE FUNCTION public.mdm_update_guarantor(_guarantor_id uuid, _data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _s uuid;
BEGIN
  SELECT store_id INTO _s FROM mdm_guarantors WHERE id = _guarantor_id;
  IF _s IS NULL THEN RAISE EXCEPTION 'Fiador não encontrado.'; END IF;
  PERFORM public.mdm_require(_s, 'mdm_clients'); PERFORM public.mdm_require(_s, 'mdm_full_data');
  PERFORM pg_advisory_xact_lock(hashtextextended('mdm_registry:' || _s::text, 0));
  PERFORM public.mdm_guarantor_write(_s, _guarantor_id, _data);
END $$;

CREATE OR REPLACE FUNCTION public.mdm_update_phone(_phone_id uuid, _data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _s uuid;
BEGIN
  SELECT store_id INTO _s FROM mdm_phones WHERE id = _phone_id;
  IF _s IS NULL THEN RAISE EXCEPTION 'Telefone não encontrado.'; END IF;
  PERFORM public.mdm_require(_s, 'mdm_clients');
  PERFORM pg_advisory_xact_lock(hashtextextended('mdm_registry:' || _s::text, 0));
  PERFORM public.mdm_phone_write(_s, _phone_id, _data);
END $$;

-- Encerrar vínculo: preserva o registro; não mexe na inscrição do telefone nem envia comandos.
CREATE OR REPLACE FUNCTION public.mdm_end_contract(_contract_id uuid, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k mdm_contracts;
BEGIN
  SELECT * INTO k FROM mdm_contracts WHERE id = _contract_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vínculo não encontrado.'; END IF;
  PERFORM public.mdm_require(k.store_id, 'mdm_clients');
  IF k.status <> 'ativo' THEN RAISE EXCEPTION 'Este vínculo já está encerrado.'; END IF;
  IF coalesce(btrim(_reason), '') = '' THEN RAISE EXCEPTION 'Informe o motivo.'; END IF;
  UPDATE mdm_contracts SET status = 'encerrado', ended_at = now(), ended_by = auth.uid(), end_reason = left(btrim(_reason), 500)
  WHERE id = k.id;
  PERFORM public.mdm_log(k.store_id, 'vinculo_encerrado', 'vinculo', k.id, '{}', NULL);
END $$;

-- Inscrição: pedir reserva uma vaga (limite conferido com a assinatura travada); retirar libera.
CREATE OR REPLACE FUNCTION public.mdm_phone_request_enroll(_phone_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_phones; sub mdm_subscriptions; _used int;
BEGIN
  SELECT * INTO p FROM mdm_phones WHERE id = _phone_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Telefone não encontrado.'; END IF;
  PERFORM public.mdm_require(p.store_id, 'mdm_clients');
  SELECT * INTO sub FROM mdm_subscriptions WHERE store_id = p.store_id AND status NOT IN ('cancelada', 'recusada') FOR UPDATE;
  IF NOT FOUND OR sub.status <> 'ativa' THEN RAISE EXCEPTION 'A inscrição só pode ser pedida com o MDM ativo.'; END IF;
  SELECT * INTO p FROM mdm_phones WHERE id = _phone_id FOR UPDATE;
  IF p.enrollment_status IN ('pendente', 'gerenciado') THEN RAISE EXCEPTION 'Este telefone já ocupa uma vaga do plano.'; END IF;
  _used := greatest(public.mdm_slots_used(p.store_id), coalesce(sub.devices_enrolled, 0));
  IF _used >= sub.device_limit THEN
    RAISE EXCEPTION 'Sem vagas: % de % telefones em uso. Aumente o plano para inscrever mais.', _used, sub.device_limit; END IF;
  UPDATE mdm_phones SET enrollment_status = 'pendente', enrollment_requested_at = now(), enrollment_requested_by = auth.uid(),
    status_source = NULL, status_updated_at = now(), status_note = NULL, updated_at = now() WHERE id = p.id;
  PERFORM public.mdm_log(p.store_id, 'inscricao_solicitada', 'telefone', p.id, '{}', p.model);
END $$;

CREATE OR REPLACE FUNCTION public.mdm_phone_withdraw_enroll(_phone_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_phones;
BEGIN
  SELECT * INTO p FROM mdm_phones WHERE id = _phone_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Telefone não encontrado.'; END IF;
  PERFORM public.mdm_require(p.store_id, 'mdm_clients');
  IF p.enrollment_status <> 'pendente' THEN RAISE EXCEPTION 'Só inscrições pendentes podem ser retiradas.'; END IF;
  UPDATE mdm_phones SET enrollment_status = 'local', status_updated_at = now(), updated_at = now() WHERE id = p.id;
  PERFORM public.mdm_log(p.store_id, 'inscricao_retirada', 'telefone', p.id, '{}', p.model);
END $$;

-- Situação técnica: só fornecedor (service_role) ou administrador da plataforma.
CREATE OR REPLACE FUNCTION public.mdm_phone_set_status(_phone_id uuid, _status text, _data jsonb, _source text, _note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_phones;
BEGIN
  IF _status NOT IN ('pendente', 'gerenciado', 'falha', 'encerrado') THEN RAISE EXCEPTION 'Situação inválida.'; END IF;
  SELECT * INTO p FROM mdm_phones WHERE id = _phone_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Telefone não encontrado.'; END IF;
  UPDATE mdm_phones SET enrollment_status = _status, status_source = _source, status_updated_at = now(),
    status_note = left(nullif(btrim(coalesce(_note, '')), ''), 500),
    supervised = CASE WHEN _data ? 'supervised' THEN (_data->>'supervised')::boolean ELSE supervised END,
    ios_version = coalesce(public.mdm_txt(_data, 'ios_version', 20), ios_version),
    last_seen_at = coalesce(nullif(_data->>'last_seen_at', '')::timestamptz, last_seen_at),
    provider_device_id = coalesce(public.mdm_txt(_data, 'provider_device_id', 100), provider_device_id),
    last_synced_at = CASE WHEN _source = 'fornecedor' THEN now() ELSE last_synced_at END,
    updated_at = now()
  WHERE id = p.id;
  INSERT INTO mdm_activity (store_id, actor, action, entity, entity_id, note)
  VALUES (p.store_id, auth.uid(), 'inscricao_' || _status, 'telefone', p.id, 'Informado pelo ' || _source);
END $$;

CREATE OR REPLACE FUNCTION public.mdm_admin_phone_status(_phone_id uuid, _status text, _data jsonb, _reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_phones;
BEGIN
  PERFORM public.require_platform_admin();
  IF coalesce(btrim(_reason), '') = '' THEN RAISE EXCEPTION 'Informe o motivo.'; END IF;
  SELECT * INTO p FROM mdm_phones WHERE id = _phone_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Telefone não encontrado.'; END IF;
  PERFORM public.mdm_phone_set_status(_phone_id, _status, coalesce(_data, '{}'), 'administrador', _reason);
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (p.store_id, auth.uid(), 'mdm_telefone_' || _status, _reason,
    jsonb_build_object('telefone', p.id, 'situacao', p.enrollment_status), jsonb_build_object('situacao', _status));
END $$;

CREATE OR REPLACE FUNCTION public.mdm_admin_phones(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.require_platform_admin();
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'model', model, 'status', enrollment_status,
      'serial_hint', right(serial_number, 4), 'imei_hint', right(imei1, 4), 'requested_at', enrollment_requested_at,
      'status_updated_at', status_updated_at, 'last_seen_at', last_seen_at, 'provider_device_id', provider_device_id)
    ORDER BY (enrollment_status = 'pendente') DESC, created_at DESC) FROM mdm_phones WHERE store_id = _store_id), '[]');
END $$;

-- Faturas manuais do serviço MDM (enquanto não há provedor): lançar, dar baixa com referência ou cancelar.
CREATE OR REPLACE FUNCTION public.mdm_admin_billing(_subscription_id uuid, _action text, _data jsonb, _reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b mdm_subscriptions; pay mdm_payments; _amt numeric(12,2); _due date;
BEGIN
  PERFORM public.require_platform_admin();
  IF coalesce(btrim(_reason), '') = '' THEN RAISE EXCEPTION 'Informe o motivo.'; END IF;
  SELECT * INTO b FROM mdm_subscriptions WHERE id = _subscription_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Assinatura não encontrada.'; END IF;
  IF _action = 'lancar_cobranca' THEN
    _amt := coalesce(nullif(_data->>'amount', '')::numeric(12,2), b.monthly_price);
    _due := nullif(_data->>'due_date', '')::date;
    IF _amt IS NULL OR _amt <= 0 THEN RAISE EXCEPTION 'Valor inválido.'; END IF;
    IF _due IS NULL THEN RAISE EXCEPTION 'Informe o vencimento.'; END IF;
    INSERT INTO mdm_payments (store_id, subscription_id, source, external_id, amount, status, due_date, period_end,
      last_event_at, note)
    VALUES (b.store_id, b.id, 'manual', b.id || ':fatura:' || _due, _amt, 'pendente', _due,
      nullif(_data->>'period_end', '')::date, now(), _reason)
    ON CONFLICT (source, external_id) DO NOTHING RETURNING * INTO pay;
    IF pay.id IS NULL THEN RAISE EXCEPTION 'Já existe uma cobrança com este vencimento.'; END IF;
    UPDATE mdm_subscriptions SET payment_status = 'pendente', payment_updated_at = now(), next_charge_date = _due,
      updated_at = now() WHERE id = b.id AND status IN ('ativa', 'cancelamento_solicitado');
  ELSIF _action IN ('baixar_cobranca', 'cancelar_cobranca') THEN
    SELECT * INTO pay FROM mdm_payments WHERE id = nullif(_data->>'payment_id', '')::uuid AND subscription_id = b.id FOR UPDATE;
    IF NOT FOUND OR pay.status <> 'pendente' THEN RAISE EXCEPTION 'Cobrança pendente não encontrada.'; END IF;
    IF _action = 'baixar_cobranca' THEN
      IF coalesce(btrim(_data->>'reference'), '') = '' THEN RAISE EXCEPTION 'Informe a referência do pagamento.'; END IF;
      UPDATE mdm_payments SET status = 'pago', paid_at = now(), last_event_at = now(), updated_at = now(),
        receipt_url = CASE WHEN coalesce(_data->>'receipt_url', '') ~ '^https://' THEN _data->>'receipt_url' END,
        note = concat_ws(' · ', note, 'Ref.: ' || btrim(_data->>'reference')) WHERE id = pay.id;
      -- Contratação ainda aguardando pagamento: segue para ativação (nunca ativa sozinha).
      UPDATE mdm_subscriptions SET status = 'aguardando_ativacao' WHERE id = b.id AND status IN ('solicitada', 'aguardando_pagamento');
    ELSE
      UPDATE mdm_payments SET status = 'cancelado', last_event_at = now(), updated_at = now(),
        note = concat_ws(' · ', note, 'Cancelada: ' || _reason) WHERE id = pay.id;
    END IF;
    UPDATE mdm_subscriptions SET payment_status = CASE WHEN EXISTS (SELECT 1 FROM mdm_payments WHERE subscription_id = b.id
        AND status = 'pendente') THEN 'pendente' WHEN _action = 'baixar_cobranca' THEN 'pago' ELSE payment_status END,
      payment_updated_at = now(), updated_at = now() WHERE id = b.id;
  ELSE
    RAISE EXCEPTION 'Ação desconhecida.';
  END IF;
  INSERT INTO admin_audit (store_id, actor, action, reason, before, after)
  VALUES (b.store_id, auth.uid(), 'mdm_' || _action, _reason, jsonb_build_object('assinatura', b.id),
    jsonb_build_object('fatura', pay.id, 'valor', coalesce(_amt, pay.amount), 'vencimento', coalesce(_due, pay.due_date)));
END $$;

-- Anonimização controlada do fiador (sem vínculo ativo): mantém o registro e os vínculos, apaga os dados pessoais.
CREATE OR REPLACE FUNCTION public.mdm_anonymize_guarantor(_guarantor_id uuid, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE g mdm_guarantors;
BEGIN
  SELECT * INTO g FROM mdm_guarantors WHERE id = _guarantor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fiador não encontrado.'; END IF;
  IF NOT public.is_store_owner(g.store_id) THEN RAISE EXCEPTION 'Só o proprietário pode anonimizar dados.'; END IF;
  IF coalesce(btrim(_reason), '') = '' THEN RAISE EXCEPTION 'Informe o motivo.'; END IF;
  IF EXISTS (SELECT 1 FROM mdm_contracts WHERE guarantor_id = g.id AND status = 'ativo') THEN
    RAISE EXCEPTION 'O fiador está em uma contratação ativa. Encerre o vínculo antes.'; END IF;
  UPDATE mdm_guarantors SET name = 'Fiador anonimizado', cpf = NULL, birth_date = NULL, whatsapp = NULL, phone2 = NULL,
    email = NULL, cep = NULL, street = NULL, street_number = NULL, complement = NULL, district = NULL, city = NULL,
    state = NULL, notes = NULL, anonymized_at = now(), updated_at = now() WHERE id = g.id;
  PERFORM public.mdm_log(g.store_id, 'fiador_anonimizado', 'fiador', g.id, '{}', NULL);
END $$;

-- Leituras ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mdm_person_json(_full boolean, _name text, _cpf text, _birth date, _wa text, _p2 text,
  _email text, _cep text, _street text, _num text, _comp text, _district text, _city text, _state text, _notes text)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('name', _name, 'cpf_masked', public.mdm_mask_cpf(_cpf),
    'cpf', CASE WHEN _full THEN nullif(public.mdm_digits(_cpf), '') END, 'birth_date', CASE WHEN _full THEN _birth END,
    'whatsapp', _wa, 'phone2', _p2, 'email', _email, 'cep', CASE WHEN _full THEN _cep END,
    'street', CASE WHEN _full THEN _street END, 'street_number', CASE WHEN _full THEN _num END,
    'complement', CASE WHEN _full THEN _comp END, 'district', _district, 'city', _city, 'state', _state, 'notes', _notes) $$;

-- Busca para vincular: clientes de toda a loja ou fiadores; CPF sempre mascarado.
CREATE OR REPLACE FUNCTION public.mdm_people_search(_store_id uuid, _kind text, _q text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _t text := btrim(coalesce(_q, '')); _d text := public.mdm_digits(_q);
BEGIN
  PERFORM public.mdm_require(_store_id, 'view');
  IF length(_t) < 2 THEN RETURN '[]'; END IF;
  IF _kind = 'fiador' THEN
    RETURN coalesce((SELECT jsonb_agg(x) FROM (SELECT jsonb_build_object('id', id, 'name', name, 'cpf_masked',
        public.mdm_mask_cpf(cpf), 'whatsapp', whatsapp) x FROM mdm_guarantors
      WHERE store_id = _store_id AND anonymized_at IS NULL AND (name ILIKE '%' || _t || '%'
        OR (length(_d) >= 4 AND (cpf LIKE '%' || _d || '%' OR public.mdm_digits(whatsapp) LIKE '%' || _d || '%')))
      ORDER BY name LIMIT 20) s), '[]');
  END IF;
  RETURN coalesce((SELECT jsonb_agg(x) FROM (SELECT jsonb_build_object('id', id, 'name', name, 'cpf_masked',
      public.mdm_mask_cpf(document), 'whatsapp', whatsapp, 'email', email) x FROM clients
    WHERE store_id = _store_id AND (name ILIKE '%' || _t || '%'
      OR (length(_d) >= 4 AND (public.mdm_digits(document) LIKE '%' || _d || '%' OR public.mdm_digits(whatsapp) LIKE '%' || _d || '%')))
    ORDER BY name LIMIT 20) s), '[]');
END $$;

CREATE OR REPLACE FUNCTION public.mdm_clients_list(_store_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.mdm_require(_store_id, 'view');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'cpf_masked', public.mdm_mask_cpf(c.document),
      'whatsapp', c.whatsapp, 'created_at', c.created_at,
      'phones_active', k.active, 'contracts', k.total, 'with_guarantor', k.guar, 'last_contract_at', k.last)
    ORDER BY k.last DESC)
    FROM clients c JOIN LATERAL (SELECT count(*) FILTER (WHERE status = 'ativo') active, count(*) total,
        count(*) FILTER (WHERE guarantor_id IS NOT NULL) guar, max(created_at) last
      FROM mdm_contracts WHERE client_id = c.id) k ON k.total > 0
    WHERE c.store_id = _store_id), '[]');
END $$;

-- Busca por CPF no servidor (a lista não carrega o CPF completo).
CREATE OR REPLACE FUNCTION public.mdm_clients_match_doc(_store_id uuid, _digits text) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM public.mdm_require(_store_id, 'view');
  IF length(public.mdm_digits(_digits)) < 4 THEN RETURN '{}'; END IF;
  RETURN coalesce((SELECT array_agg(DISTINCT c.id) FROM clients c JOIN mdm_contracts k ON k.client_id = c.id
    WHERE c.store_id = _store_id AND public.mdm_digits(c.document) LIKE '%' || public.mdm_digits(_digits) || '%'), '{}');
END $$;

CREATE OR REPLACE FUNCTION public.mdm_client_profile(_client_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c clients; _full boolean;
BEGIN
  SELECT * INTO c FROM clients WHERE id = _client_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cliente não encontrado.'; END IF;
  PERFORM public.mdm_require(c.store_id, 'view');
  _full := public.has_store_permission(c.store_id, 'mdm_full_data');
  RETURN jsonb_build_object('id', c.id, 'store_id', c.store_id, 'full', _full, 'created_at', c.created_at, 'origin', c.origin,
    'address_text', CASE WHEN _full THEN c.address END,
    'person', public.mdm_person_json(_full, c.name, c.document, c.birth_date, c.whatsapp, c.phone2, c.email, c.cep, c.street,
      c.street_number, c.complement, c.district, c.city, c.state, c.notes),
    'contracts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', k.id, 'status', k.status, 'modality', k.modality,
        'modality_note', k.modality_note, 'delivered_on', k.delivered_on, 'reference', k.reference, 'sale_id', k.sale_id,
        'notes', k.notes, 'created_at', k.created_at, 'ended_at', k.ended_at, 'end_reason', k.end_reason,
        'phone', jsonb_build_object('id', p.id, 'model', p.model, 'color', p.color, 'storage', p.storage,
          'serial_hint', right(p.serial_number, 4), 'imei_hint', right(p.imei1, 4), 'status', p.enrollment_status),
        'guarantor', CASE WHEN g.id IS NOT NULL THEN public.mdm_person_json(_full, g.name, g.cpf, g.birth_date, g.whatsapp,
          g.phone2, g.email, g.cep, g.street, g.street_number, g.complement, g.district, g.city, g.state, g.notes)
          || jsonb_build_object('id', g.id, 'relation', k.guarantor_relation, 'anonymized', g.anonymized_at IS NOT NULL) END)
      ORDER BY k.created_at DESC)
      FROM mdm_contracts k JOIN mdm_phones p ON p.id = k.phone_id LEFT JOIN mdm_guarantors g ON g.id = k.guarantor_id
      WHERE k.client_id = c.id), '[]'),
    'history', coalesce((SELECT jsonb_agg(jsonb_build_object('action', a.action, 'fields', a.fields, 'note', a.note,
        'created_at', a.created_at, 'actor', coalesce(m.email, 'Equipe')) ORDER BY a.created_at DESC)
      FROM mdm_activity a LEFT JOIN store_members m ON m.store_id = a.store_id AND m.user_id = a.actor
      WHERE a.store_id = c.store_id AND (a.entity_id = c.id OR a.entity_id IN (SELECT id FROM mdm_contracts WHERE client_id = c.id)
        OR a.entity_id IN (SELECT guarantor_id FROM mdm_contracts WHERE client_id = c.id AND guarantor_id IS NOT NULL))), '[]'));
END $$;

CREATE OR REPLACE FUNCTION public.mdm_phone_detail(_phone_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE p mdm_phones;
BEGIN
  SELECT * INTO p FROM mdm_phones WHERE id = _phone_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Telefone não encontrado.'; END IF;
  PERFORM public.mdm_require(p.store_id, 'view');
  RETURN jsonb_build_object('phone', to_jsonb(p) - 'store_id',
    'links', coalesce((SELECT jsonb_agg(jsonb_build_object('id', k.id, 'status', k.status, 'modality', k.modality,
        'modality_note', k.modality_note, 'delivered_on', k.delivered_on, 'reference', k.reference, 'sale_id', k.sale_id,
        'created_at', k.created_at, 'ended_at', k.ended_at, 'end_reason', k.end_reason,
        'client', jsonb_build_object('id', c.id, 'name', c.name),
        'guarantor', CASE WHEN g.id IS NOT NULL THEN jsonb_build_object('name', g.name, 'relation', k.guarantor_relation) END)
      ORDER BY k.created_at DESC)
      FROM mdm_contracts k JOIN clients c ON c.id = k.client_id LEFT JOIN mdm_guarantors g ON g.id = k.guarantor_id
      WHERE k.phone_id = p.id), '[]'),
    'commands', coalesce((SELECT jsonb_agg(to_jsonb(x) - 'store_id' ORDER BY x.requested_at DESC) FROM mdm_phone_commands x
      WHERE x.phone_id = p.id), '[]'),
    'history', coalesce((SELECT jsonb_agg(jsonb_build_object('action', a.action, 'fields', a.fields, 'note', a.note,
        'created_at', a.created_at, 'actor', coalesce(m.email, CASE WHEN a.note LIKE 'Informado pelo%' THEN 'Equipe MLI' ELSE 'Equipe' END))
      ORDER BY a.created_at DESC)
      FROM mdm_activity a LEFT JOIN store_members m ON m.store_id = a.store_id AND m.user_id = a.actor
      WHERE a.entity_id = p.id OR a.entity_id IN (SELECT id FROM mdm_contracts WHERE phone_id = p.id)), '[]'));
END $$;

-- Grants -----------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.mdm_log(uuid, text, text, uuid, text[], text), public.mdm_slots_used(uuid),
  public.mdm_require(uuid, text), public.mdm_subscriptions_capacity_guard(),
  public.mdm_client_write(uuid, uuid, jsonb), public.mdm_guarantor_write(uuid, uuid, jsonb),
  public.mdm_phone_write(uuid, uuid, jsonb), public.mdm_phone_set_status(uuid, text, jsonb, text, text),
  public.mdm_save_registration(uuid, text, jsonb), public.mdm_update_client(uuid, jsonb),
  public.mdm_update_guarantor(uuid, jsonb), public.mdm_update_phone(uuid, jsonb), public.mdm_end_contract(uuid, text),
  public.mdm_phone_request_enroll(uuid), public.mdm_phone_withdraw_enroll(uuid),
  public.mdm_admin_phone_status(uuid, text, jsonb, text), public.mdm_admin_phones(uuid),
  public.mdm_admin_billing(uuid, text, jsonb, text), public.mdm_anonymize_guarantor(uuid, text),
  public.mdm_people_search(uuid, text, text), public.mdm_clients_list(uuid), public.mdm_clients_match_doc(uuid, text),
  public.mdm_client_profile(uuid), public.mdm_phone_detail(uuid), public.mdm_request_change(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdm_save_registration(uuid, text, jsonb), public.mdm_update_client(uuid, jsonb),
  public.mdm_update_guarantor(uuid, jsonb), public.mdm_update_phone(uuid, jsonb), public.mdm_end_contract(uuid, text),
  public.mdm_phone_request_enroll(uuid), public.mdm_phone_withdraw_enroll(uuid),
  public.mdm_admin_phone_status(uuid, text, jsonb, text), public.mdm_admin_phones(uuid),
  public.mdm_admin_billing(uuid, text, jsonb, text), public.mdm_anonymize_guarantor(uuid, text),
  public.mdm_people_search(uuid, text, text), public.mdm_clients_list(uuid), public.mdm_clients_match_doc(uuid, text),
  public.mdm_client_profile(uuid), public.mdm_phone_detail(uuid), public.mdm_request_change(uuid, uuid, text)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.mdm_phone_set_status(uuid, text, jsonb, text, text), public.mdm_slots_used(uuid) TO service_role;
