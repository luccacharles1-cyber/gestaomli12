"""Gera o SQL de importação a partir do export.json (dados lidos do banco antigo).

Uso: python3 -I gerar_import.py export.json saida.sql [--supabase]
  --supabase: cria os usuários no formato do Auth real do Supabase (auth.users + auth.identities),
              sem senha. Sem a flag, usa o formato mínimo do banco descartável.

Regras:
- Mesmos IDs (UUID) do banco antigo: vínculos de vendas, pagamentos, membros etc. ficam intactos.
- Gatilhos desligados tabela a tabela durante a cópia (ALTER TABLE ... DISABLE TRIGGER USER): nada de lançamentos
  financeiros, movimentações, auditoria ou notificações extras.
- Colunas geradas pelo banco ficam de fora (ele recalcula).
- Tudo numa transação: se algo falhar, nada fica gravado.
"""
import json, sys

GENERATED = {"device_costs": {"total_cost"}, "sale_product_items": {"subtotal"}, "accessory_movements": {"delta"}}
ORDER = ["stores", "store_members", "store_subscriptions", "store_card_settings", "user_roles",
         "clients", "devices", "device_imeis", "device_costs", "device_photos", "device_movements",
         "accessories", "accessory_costs", "accessory_movements",
         "evaluation_prices", "evaluation_adjustments", "opportunities", "crm_tasks", "evaluations",
         "sales", "sale_items", "sale_payments", "sale_trade_ins", "sale_events",
         "sale_product_items", "sale_product_costs", "sale_invoice_files",
         "financial_accounts", "financial_categories", "credit_contracts", "credit_installments",
         "financial_entries", "contract_templates", "contracts"]


def lit(value: str) -> str:
    tag = "$mli$"
    assert tag not in value
    return f"{tag}{value}{tag}"


def main():
    src, out = sys.argv[1], sys.argv[2]
    supabase = "--supabase" in sys.argv
    data = json.load(open(src, encoding="utf-8"))
    tables = [x for x in ORDER if data.get(x)]
    sql = ["BEGIN;", "-- Gatilhos desligados por tabela (no Supabase, session_replication_role nao e permitido)."]
    sql += [f"ALTER TABLE public.{x} DISABLE TRIGGER USER;" for x in tables] + [""]

    users = data.get("auth_users") or []
    if supabase:
        sql.append("-- Usuários: mesmo UUID e e-mail; sem senha (entram por Google ou 'Esqueci minha senha').")
        sql.append(f"""INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous,
  confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, phone_change, phone_change_token, reauthentication_token)
SELECT '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated', u.email, '', u.email_confirmed_at, u.created_at, now(),
  '{{"provider":"email","providers":["email"]}}'::jsonb, '{{}}'::jsonb, false, false,
  '', '', '', '', '', '', '', ''
FROM jsonb_to_recordset({lit(json.dumps(users, ensure_ascii=False))}::jsonb)
  AS u(id uuid, email text, email_confirmed_at timestamptz, created_at timestamptz);""")
        sql.append(f"""INSERT INTO auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
SELECT u.id::text, u.id, jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true), 'email', null, u.created_at, now()
FROM jsonb_to_recordset({lit(json.dumps(users, ensure_ascii=False))}::jsonb) AS u(id uuid, email text, created_at timestamptz);""")
    else:
        sql.append(f"""INSERT INTO auth.users (id, email, email_confirmed_at)
SELECT u.id, u.email, u.email_confirmed_at FROM jsonb_to_recordset({lit(json.dumps(users, ensure_ascii=False))}::jsonb)
  AS u(id uuid, email text, email_confirmed_at timestamptz);""")
    sql.append("")

    unknown = set(data) - set(ORDER) - {"auth_users"}
    assert not unknown, f"tabelas sem ordem definida: {unknown}"
    for table in ORDER:
        rows = data.get(table) or []
        if not rows:
            continue
        cols = sorted({k for r in rows for k in r} - GENERATED.get(table, set()))
        collist = ", ".join(f'"{c}"' for c in cols)
        sql.append(f"-- {table}: {len(rows)} linha(s)")
        sql.append(f"INSERT INTO public.{table} ({collist})\nSELECT {collist} FROM jsonb_populate_recordset(NULL::public.{table}, "
                   f"{lit(json.dumps(rows, ensure_ascii=False))}::jsonb);")
    # JSON com o texto exato do banco antigo (o conector normaliza números: 5800.00 -> 5800).
    exact_path = next((a.split("=",1)[1] for a in sys.argv if a.startswith("--jsonb-exato=")), None)
    if exact_path:
        exact = json.load(open(exact_path, encoding="utf-8"))
        sql.append("")
        sql.append("-- Campos JSON com o texto exato do banco antigo")
        for table, by_id in exact.items():
            for row_id, cols in by_id.items():
                sets = ", ".join(f'"{c}" = {lit(v)}::jsonb' for c, v in cols.items())
                sql.append(f"UPDATE public.{table} SET {sets} WHERE id = '{row_id}';")
    sql += [""] + [f"ALTER TABLE public.{x} ENABLE TRIGGER USER;" for x in tables]
    sql += ["", "COMMIT;", ""]
    open(out, "w", encoding="utf-8").write("\n".join(sql))
    print(f"{out}: {sum(len(data.get(t) or []) for t in ORDER) + len(users)} linhas")


if __name__ == "__main__":
    main()
