-- Editar aparelho no layout do Mercado Phone: campos que ainda não existiam no cadastro.
-- Só acrescenta colunas opcionais; RLS, guardas e auditoria da tabela já valem para elas.
ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS ram text,
  ADD COLUMN IF NOT EXISTS battery_cycles integer,
  ADD COLUMN IF NOT EXISTS subcategory text,
  ADD COLUMN IF NOT EXISTS warranty_days integer,
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.devices
  ADD CONSTRAINT devices_battery_cycles_check CHECK (battery_cycles IS NULL OR battery_cycles BETWEEN 0 AND 100000),
  ADD CONSTRAINT devices_warranty_days_check CHECK (warranty_days IS NULL OR warranty_days BETWEEN 0 AND 3650);
