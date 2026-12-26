import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/format";
import { ENROLLMENT_HINT, ENROLLMENT_LABEL, maskCep, maskCpf, maskPhone, type Enrollment, type MdmContract, type MdmPhone, type Person } from "@/lib/mdm-dashboard";

// Tabelas e funções do MDM (0053/0055) ainda fora dos tipos gerados: leitura com RLS, escrita só por RPC.
type Res = { data: any; error: { message: string } | null }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any; rpc: (fn: string, a: Record<string, unknown>) => Promise<Res> }; // eslint-disable-line @typescript-eslint/no-explicit-any
export const db = supabase as unknown as Db;

export async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const r = await db.rpc(fn, args);
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}
export const day = (d: string | null | undefined) => (d ? formatDate(d.length === 10 ? `${d}T12:00:00` : d) : "—");

/** Telefones e vínculos da loja (RLS). */
export function useMdmRegistry(storeId: string) {
  return useQuery({
    queryKey: ["mdm-registry", storeId],
    queryFn: async () => {
      const [p, k, a] = await Promise.all([
        db.from("mdm_phones").select("*").eq("store_id", storeId).order("created_at", { ascending: false }),
        db.from("mdm_contracts").select("id, client_id, phone_id, guarantor_id, modality, modality_note, status, created_at, ended_at, reference, delivered_on, sale_id, amount, down_payment, installments, installment_value, first_due_date").eq("store_id", storeId).order("created_at", { ascending: false }),
        db.from("mdm_activity").select("*").eq("store_id", storeId).order("created_at", { ascending: false }).limit(15),
      ]);
      const err = [p, k, a].find((r: Res) => r.error)?.error;
      if (err) throw new Error(err.message);
      const contracts = (k.data ?? []) as MdmContract[];
      const ids = [...new Set(contracts.map((c) => c.client_id))];
      const names = new Map<string, string>();
      if (ids.length) {
        const c = await supabase.from("clients").select("id, name").in("id", ids);
        for (const r of c.data ?? []) names.set(r.id, r.name);
      }
      return {
        phones: (p.data ?? []) as MdmPhone[],
        contracts,
        clientName: names,
        activity: (a.data ?? []) as Array<{ id: number; action: string; entity: string; entity_id: string; note: string | null; created_at: string; fields: string[] }>,
      };
    },
  });
}
export type Registry = NonNullable<ReturnType<typeof useMdmRegistry>["data"]>;

export function EnrollmentBadge({ status }: { status: Enrollment }) {
  return (
    <Badge
      title={ENROLLMENT_HINT[status]}
      variant="outline"
      className={cn(
        "whitespace-nowrap",
        status === "gerenciado" && "border-emerald-500/50 text-emerald-600 dark:text-emerald-400",
        status === "pendente" && "border-gold/60 text-gold",
        status === "falha" && "border-destructive/60 text-destructive",
        (status === "local" || status === "encerrado") && "text-muted-foreground",
      )}
    >
      {ENROLLMENT_LABEL[status]}
    </Badge>
  );
}

export function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-1", className)}>
      <Label className="text-xs">{label}</Label>
      {children}
    </div>
  );
}

/** Formulário de pessoa (cliente ou fiador) com máscaras; validação final no banco. */
export function PersonFields({ value, onChange, extra }: { value: Person; onChange: (p: Person) => void; extra?: ReactNode }) {
  const set = (k: keyof Person, v: string) => onChange({ ...value, [k]: v });
  return (
    <div className="grid gap-3 sm:grid-cols-6">
      <Field label="Nome completo *" className="sm:col-span-4">
        <Input value={value.name} maxLength={200} onChange={(e) => set("name", e.target.value)} />
      </Field>
      <Field label="CPF" className="sm:col-span-2">
        <Input inputMode="numeric" value={value.cpf} onChange={(e) => set("cpf", maskCpf(e.target.value))} placeholder="000.000.000-00" />
      </Field>
      <Field label="Data de nascimento" className="sm:col-span-2">
        <Input type="date" value={value.birth_date} onChange={(e) => set("birth_date", e.target.value)} />
      </Field>
      <Field label="WhatsApp" className="sm:col-span-2">
        <Input inputMode="tel" value={value.whatsapp} onChange={(e) => set("whatsapp", maskPhone(e.target.value))} placeholder="(11) 90000-0000" />
      </Field>
      <Field label="Telefone adicional" className="sm:col-span-2">
        <Input inputMode="tel" value={value.phone2} onChange={(e) => set("phone2", maskPhone(e.target.value))} />
      </Field>
      <Field label="E-mail" className="sm:col-span-3">
        <Input type="email" value={value.email} onChange={(e) => set("email", e.target.value)} />
      </Field>
      {extra && <div className="sm:col-span-3">{extra}</div>}
      <Field label="CEP" className="sm:col-span-2">
        <Input inputMode="numeric" value={value.cep} onChange={(e) => set("cep", maskCep(e.target.value))} placeholder="00000-000" />
      </Field>
      <Field label="Rua" className="sm:col-span-3">
        <Input value={value.street} onChange={(e) => set("street", e.target.value)} />
      </Field>
      <Field label="Número" className="sm:col-span-1">
        <Input value={value.street_number} onChange={(e) => set("street_number", e.target.value)} />
      </Field>
      <Field label="Complemento" className="sm:col-span-2">
        <Input value={value.complement} onChange={(e) => set("complement", e.target.value)} />
      </Field>
      <Field label="Bairro" className="sm:col-span-2">
        <Input value={value.district} onChange={(e) => set("district", e.target.value)} />
      </Field>
      <Field label="Cidade" className="sm:col-span-1">
        <Input value={value.city} onChange={(e) => set("city", e.target.value)} />
      </Field>
      <Field label="UF" className="sm:col-span-1">
        <Input value={value.state} maxLength={2} onChange={(e) => set("state", e.target.value.toUpperCase().replace(/[^A-Z]/g, ""))} />
      </Field>
      <Field label="Observações" className="sm:col-span-6">
        <Textarea rows={2} value={value.notes} onChange={(e) => set("notes", e.target.value)} />
      </Field>
    </div>
  );
}

export type ProfilePerson = { [K in "name" | "cpf" | "cpf_masked" | "birth_date" | "whatsapp" | "phone2" | "email" | "cep" | "street"
  | "street_number" | "complement" | "district" | "city" | "state" | "notes"]: string | null };
/** Converte a pessoa do perfil (RPC) em formulário. */
export function personFromProfile(p: ProfilePerson): Person {
  return {
    name: p.name ?? "", cpf: p.cpf ? maskCpf(p.cpf) : "", birth_date: p.birth_date ?? "", whatsapp: p.whatsapp ? maskPhone(p.whatsapp) : "",
    phone2: p.phone2 ? maskPhone(p.phone2) : "", email: p.email ?? "", cep: p.cep ? maskCep(p.cep) : "", street: p.street ?? "",
    street_number: p.street_number ?? "", complement: p.complement ?? "", district: p.district ?? "", city: p.city ?? "",
    state: p.state ?? "", notes: p.notes ?? "",
  };
}
