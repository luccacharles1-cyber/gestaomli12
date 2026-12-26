import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Check, Search, UserCheck, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatBRL } from "@/lib/money";
import { todayISO } from "@/lib/format";
import {
  MODALITY_LABEL, digits, emptyPerson, hint, personErrors, phoneErrors, type MdmPhone, type Modality, type Person, type PhoneForm,
} from "@/lib/mdm-dashboard";
import { DraftDocuments, useUploadClientFile, type DraftFile } from "./ClientFiles";
import { EnrollmentBadge, Field, PersonFields, day, rpc } from "./shared";

type Found = { id: string; name: string; cpf_masked: string | null; whatsapp: string | null };
const STEPS = ["Cliente", "Fiador", "iPhone", "Revisão"] as const;
/** "1.234,56" ou "1234.56" → número (NaN se inválido). */
const money = (v: string) => {
  const t = v.trim().replace(/\s|R\$/g, "");
  const n = Number(t.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
};
const emptyPhone = (): PhoneForm => ({ model: "", color: "", storage: "", serial_number: "", imei1: "", imei2: "", device_id: "", notes: "" });

/** Cadastro em etapas: cliente → fiador → iPhone → revisão. Um único envio atômico e idempotente (client_token):
 *  se falhar, os dados continuam no formulário e a nova tentativa não duplica nada. */
export function RegistrationDialog({ storeId, phones, presetClient, onClose }: {
  storeId: string;
  phones: MdmPhone[];
  presetClient?: Found | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [step, setStep] = useState(0);
  const [token] = useState(() => crypto.randomUUID());
  const [client, setClient] = useState<Found | null>(presetClient ?? null);
  const [newClient, setNewClient] = useState<Person>(emptyPerson);
  const [hasGuarantor, setHasGuarantor] = useState(false);
  const [guarantor, setGuarantor] = useState<Found | null>(null);
  const [newGuarantor, setNewGuarantor] = useState<Person>(emptyPerson);
  const [relation, setRelation] = useState("");
  const [phoneMode, setPhoneMode] = useState<"novo" | "existente">("novo");
  const [phoneId, setPhoneId] = useState("");
  const [phone, setPhone] = useState<PhoneForm>(emptyPhone);
  const [contract, setContract] = useState({ modality: "" as Modality | "", modality_note: "", delivered_on: "", reference: "", sale_id: "", notes: "",
    amount: "", down_payment: "", installments: "", installment_value: "", first_due_date: "" });
  const [files, setFiles] = useState<DraftFile[]>([]);
  // Preenchido depois que o cadastro foi gravado: daí em diante só falta enviar os documentos restantes.
  const [savedClientId, setSavedClientId] = useState<string | null>(null);
  const upload = useUploadClientFile();
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const today = todayISO();

  // `phones` já vem sem os telefones com vínculo ativo (o banco também recusa vínculo duplo).
  const free = phones;

  function validate(s: number): string[] {
    if (s === 0) return client ? [] : personErrors(newClient, "cliente", today);
    if (s === 1) {
      if (!hasGuarantor || guarantor) return [];
      return personErrors(newGuarantor, "fiador", today);
    }
    if (s === 2) {
      const e = phoneMode === "existente" ? (phoneId ? [] : ["Escolha o telefone já cadastrado."]) : phoneErrors(phone);
      if (!contract.modality) e.push("Escolha a modalidade.");
      if (contract.modality === "outra" && !contract.modality_note.trim()) e.push("Descreva a modalidade.");
      for (const k of ["amount", "down_payment", "installment_value"] as const)
        if (contract[k] && !(money(contract[k]) >= 0)) e.push("Valor inválido nas condições comerciais.");
      if (contract.installments && !(Number(contract.installments) >= 1 && Number(contract.installments) <= 120)) e.push("Quantidade de parcelas inválida (1 a 120).");
      if (contract.amount && contract.down_payment && money(contract.down_payment) > money(contract.amount)) e.push("A entrada não pode ser maior que o valor total.");
      return e;
    }
    return [];
  }
  function next() {
    const e = validate(step);
    setErrors(e);
    if (e.length === 0) setStep(step + 1);
  }

  /** Envia um a um; o que falhar continua na lista para tentar de novo. */
  async function sendFiles(clientId: string) {
    const failed: DraftFile[] = [];
    const messages: string[] = [];
    for (const f of files) {
      try { await upload(storeId, clientId, f); } catch (e) { failed.push(f); messages.push((e as Error).message); }
    }
    setFiles(failed);
    void qc.invalidateQueries({ queryKey: ["mdm-client-files", clientId] });
    if (failed.length === 0) { onClose(); return; }
    setErrors([`O cadastro foi salvo, mas ${failed.length} documento(s) não foram enviados. Tente de novo ou envie depois na ficha do cliente.`, ...messages]);
  }

  async function save() {
    if (savedClientId) {
      setBusy(true); setErrors([]);
      try { await sendFiles(savedClientId); } finally { setBusy(false); }
      return;
    }
    for (let s = 0; s < 3; s++) {
      const e = validate(s);
      if (e.length) { setErrors(e); setStep(s); return; }
    }
    setBusy(true);
    setErrors([]);
    try {
      const strip = (p: Person) => ({ ...p, cpf: digits(p.cpf), whatsapp: digits(p.whatsapp), phone2: digits(p.phone2), cep: digits(p.cep) });
      const saved = await rpc<{ client_id: string }>("mdm_save_registration", {
        _store_id: storeId,
        _client_token: token,
        _payload: {
          client: client ? { id: client.id } : strip(newClient),
          guarantor: hasGuarantor ? (guarantor ? { id: guarantor.id } : strip(newGuarantor)) : null,
          guarantor_relation: hasGuarantor ? relation : null,
          phone: phoneMode === "existente" ? { id: phoneId } : phone,
          contract: {
            ...contract,
            amount: contract.amount ? money(contract.amount) : null,
            down_payment: contract.down_payment ? money(contract.down_payment) : null,
            installment_value: contract.installment_value ? money(contract.installment_value) : null,
            installments: contract.installments ? Number(contract.installments) : null,
          },
        },
      });
      setSavedClientId(saved.client_id);
      toast.success("Cadastro salvo. O telefone ainda não está inscrito no MDM: peça a inscrição nos detalhes do telefone.");
      await Promise.all([qc.invalidateQueries({ queryKey: ["mdm-registry", storeId] }), qc.invalidateQueries({ queryKey: ["mdm-clients", storeId] }), qc.invalidateQueries({ queryKey: ["mdm-finance", storeId] }), qc.invalidateQueries({ queryKey: ["mdm-guarantors", storeId] })]);
      await sendFiles(saved.client_id);
    } catch (e) {
      // Nada foi gravado (transação única); os dados preenchidos continuam aqui para corrigir e tentar de novo.
      setErrors([(e as Error).message]);
    } finally {
      setBusy(false);
    }
  }

  const selectedPhone = phones.find((p) => p.id === phoneId);
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Cadastrar cliente e iPhone</DialogTitle>
          <DialogDescription>Os dados ficam só nesta loja. Nunca peça senha da Conta Apple ou de outras contas do cliente.</DialogDescription>
        </DialogHeader>

        <ol className="grid grid-cols-4 gap-1 text-xs">
          {STEPS.map((s, i) => (
            <li key={s}>
              <button type="button" disabled={i > step || !!savedClientId} onClick={() => { setErrors([]); setStep(i); }}
                className={cn("w-full rounded-md border px-2 py-1.5 text-left", i === step ? "border-gold bg-gold-soft font-semibold text-gold" : i < step ? "text-foreground" : "text-muted-foreground")}>
                {i < step ? <Check className="mr-1 inline h-3 w-3" /> : `${i + 1}. `}{s}
              </button>
            </li>
          ))}
        </ol>

        {step === 0 && (
          <div className="space-y-4">
            <PeoplePicker storeId={storeId} kind="cliente" selected={client} onSelect={setClient} />
            {!client && <PersonFields value={newClient} onChange={setNewClient} />}
            <DraftDocuments value={files} onChange={setFiles} />
            <p className="text-xs text-muted-foreground">Exigimos só nome e um contato. A validação do CPF confere apenas o formato e os dígitos: não confirma identidade nem aprova crédito.</p>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <label className="flex items-center gap-3 rounded-lg border p-3 text-sm">
              <Switch checked={hasGuarantor} onCheckedChange={setHasGuarantor} />Esta contratação possui fiador?
            </label>
            {hasGuarantor && <>
              <PeoplePicker storeId={storeId} kind="fiador" selected={guarantor} onSelect={setGuarantor} />
              {!guarantor && <PersonFields value={newGuarantor} onChange={setNewGuarantor} />}
              <Field label="Relação com o cliente"><Input value={relation} maxLength={60} placeholder="Ex.: pai, irmã, sócio" onChange={(e) => setRelation(e.target.value)} /></Field>
              <p className="rounded-lg border border-gold/40 bg-gold-soft/40 p-3 text-xs">
                O fiador fica ligado só a esta contratação. Cadastrar o nome do fiador <b>não</b> formaliza a garantia: a fiança só vale com o contrato assinado pelo fiador.
              </p>
            </>}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant={phoneMode === "novo" ? "default" : "outline"} onClick={() => setPhoneMode("novo")}>Novo cadastro</Button>
              <Button type="button" size="sm" variant={phoneMode === "existente" ? "default" : "outline"} onClick={() => setPhoneMode("existente")} disabled={free.length === 0}>Telefone já cadastrado</Button>
            </div>
            {phoneMode === "existente" ? (
              <Field label="Telefone">
                <select className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={phoneId} onChange={(e) => setPhoneId(e.target.value)}>
                  <option value="">Escolha…</option>
                  {free.map((p) => <option key={p.id} value={p.id}>{p.model}{p.color ? ` ${p.color}` : ""} · {hint(p.serial_number, p.imei1)}</option>)}
                </select>
              </Field>
            ) : (
              <PhoneFields storeId={storeId} value={phone} onChange={setPhone} />
            )}
            <div className="grid gap-3 sm:grid-cols-6">
              <Field label="Modalidade *" className="sm:col-span-2">
                <select className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={contract.modality}
                  onChange={(e) => setContract({ ...contract, modality: e.target.value as Modality })}>
                  <option value="">Escolha…</option>
                  {(Object.keys(MODALITY_LABEL) as Modality[]).map((m) => <option key={m} value={m}>{MODALITY_LABEL[m]}</option>)}
                </select>
              </Field>
              {contract.modality === "outra" && <Field label="Qual modalidade? *" className="sm:col-span-4"><Input value={contract.modality_note} maxLength={200} onChange={(e) => setContract({ ...contract, modality_note: e.target.value })} /></Field>}
              <Field label="Data de entrega" className="sm:col-span-2"><Input type="date" value={contract.delivered_on} onChange={(e) => setContract({ ...contract, delivered_on: e.target.value })} /></Field>
              <Field label="Referência da venda ou do contrato" className="sm:col-span-2"><Input value={contract.reference} maxLength={100} onChange={(e) => setContract({ ...contract, reference: e.target.value })} /></Field>
              {client && <SalePicker clientId={client.id} value={contract.sale_id} onChange={(v) => setContract({ ...contract, sale_id: v })} />}
              <Field label="Observações" className="sm:col-span-6"><Textarea rows={2} value={contract.notes} onChange={(e) => setContract({ ...contract, notes: e.target.value })} /></Field>
            </div>
            <fieldset className="space-y-2 rounded-lg border p-3">
              <legend className="px-1 text-xs font-medium">Condições comerciais combinadas</legend>
              <div className="grid gap-3 sm:grid-cols-5">
                <Field label="Valor total (R$)"><Input inputMode="decimal" value={contract.amount} onChange={(e) => setContract({ ...contract, amount: e.target.value })} placeholder="0,00" /></Field>
                <Field label="Entrada (R$)"><Input inputMode="decimal" value={contract.down_payment} onChange={(e) => setContract({ ...contract, down_payment: e.target.value })} placeholder="0,00" /></Field>
                <Field label="Nº de parcelas"><Input inputMode="numeric" value={contract.installments} onChange={(e) => setContract({ ...contract, installments: e.target.value.replace(/\D/g, "").slice(0, 3) })} /></Field>
                <Field label={contract.modality === "locacao" ? "Mensalidade (R$)" : "Valor da parcela (R$)"}><Input inputMode="decimal" value={contract.installment_value} onChange={(e) => setContract({ ...contract, installment_value: e.target.value })} placeholder="0,00" /></Field>
                <Field label="1º vencimento"><Input type="date" value={contract.first_due_date} onChange={(e) => setContract({ ...contract, first_due_date: e.target.value })} /></Field>
              </div>
              <p className="text-xs text-muted-foreground">
                Registro do que foi combinado. As cobranças de verdade vêm da venda no PDV com pagamento no crediário (escolha a venda acima ou vincule depois em Contratos), sem lançamento duplicado.
                {contract.modality === "locacao" ? " Locação ainda não gera cobrança no Gestão." : ""}
              </p>
            </fieldset>
            <p className="text-xs text-muted-foreground">Cadastrar o telefone aqui não o inscreve no MDM. A inscrição é pedida depois, nos detalhes do telefone, e só aparece como gerenciado quando o fornecedor ou a equipe MLI confirmar.</p>
          </div>
        )}

        {step === 3 && (
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <Summary title="Cliente">
              <p className="font-medium">{client ? client.name : newClient.name}</p>
              <p className="text-muted-foreground">{client ? (client.cpf_masked ?? "Sem CPF") + " · cadastro existente" : [newClient.cpf || "Sem CPF", newClient.whatsapp || newClient.email].filter(Boolean).join(" · ")}</p>
              <p className="text-muted-foreground">{files.length ? `${files.length} documento(s) para enviar` : "Sem documentos anexados"}</p>
            </Summary>
            <Summary title="Fiador">
              {hasGuarantor ? <><p className="font-medium">{guarantor ? guarantor.name : newGuarantor.name}</p><p className="text-muted-foreground">{relation || "Relação não informada"}{guarantor ? " · cadastro existente" : ""}</p></> : <p className="text-muted-foreground">Sem fiador</p>}
            </Summary>
            <Summary title="Telefone">
              {phoneMode === "existente" && selectedPhone ? <><p className="font-medium">{selectedPhone.model}</p><p className="text-muted-foreground">{hint(selectedPhone.serial_number, selectedPhone.imei1)}</p><EnrollmentBadge status={selectedPhone.enrollment_status} /></>
                : <><p className="font-medium">{[phone.model, phone.storage, phone.color].filter(Boolean).join(" · ")}</p><p className="text-muted-foreground">{hint(phone.serial_number.toUpperCase() || null, digits(phone.imei1) || null)} · Cadastro local (não inscrito)</p></>}
            </Summary>
            <Summary title="Contratação">
              <p className="font-medium">{contract.modality ? MODALITY_LABEL[contract.modality] : "—"}{contract.modality_note ? ` (${contract.modality_note})` : ""}</p>
              <p className="text-muted-foreground">Entrega: {day(contract.delivered_on || null)}{contract.reference ? ` · Ref.: ${contract.reference}` : ""}</p>
              {(contract.amount || contract.installments) && <p className="text-muted-foreground">
                {contract.amount ? formatBRL(money(contract.amount)) : "—"}{contract.down_payment ? ` · entrada ${formatBRL(money(contract.down_payment))}` : ""}
                {contract.installments ? ` · ${contract.installments}x${contract.installment_value ? ` de ${formatBRL(money(contract.installment_value))}` : ""}` : ""}
                {contract.first_due_date ? ` · 1º venc. ${day(contract.first_due_date)}` : ""}</p>}
              <p className="text-muted-foreground">{contract.sale_id ? "Venda do Gestão vinculada" : "Sem venda vinculada"}</p>
            </Summary>
          </div>
        )}

        {errors.length > 0 && (
          <ul className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            {errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        )}

        <div className="flex flex-wrap justify-between gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={() => (step === 0 || savedClientId ? onClose() : (setErrors([]), setStep(step - 1)))}>{savedClientId ? "Fechar" : step === 0 ? "Cancelar" : "Voltar"}</Button>
          {step < 3 ? <Button type="button" onClick={next}>Continuar</Button>
            : <Button type="button" disabled={busy} onClick={save} className="bg-gold text-gold-foreground hover:bg-gold/90">{busy ? (savedClientId ? "Enviando documentos…" : "Salvando…") : savedClientId ? "Tentar enviar de novo" : "Salvar cadastro"}</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Summary({ title, children }: { title: string; children: ReactNode }) {
  return <div className="rounded-lg border p-3"><p className="mb-1 text-xs uppercase tracking-wider text-muted-foreground">{title}</p>{children}</div>;
}

/** Busca na loja (CPF sempre mascarado) para vincular em vez de duplicar. */
function PeoplePicker({ storeId, kind, selected, onSelect }: { storeId: string; kind: "cliente" | "fiador"; selected: Found | null; onSelect: (f: Found | null) => void }) {
  const [q, setQ] = useState("");
  const { data = [], isFetching } = useQuery({
    queryKey: ["mdm-people", storeId, kind, q],
    queryFn: () => rpc<Found[]>("mdm_people_search", { _store_id: storeId, _kind: kind, _q: q }),
    enabled: q.trim().length >= 2 && !selected,
  });
  if (selected)
    return (
      <div className="flex items-center gap-3 rounded-lg border border-gold/50 bg-gold-soft/30 p-3 text-sm">
        <UserCheck className="h-5 w-5 text-gold" />
        <div className="min-w-0 flex-1"><p className="font-medium">{selected.name}</p><p className="text-xs text-muted-foreground">{selected.cpf_masked ?? "Sem CPF"} · {kind} já cadastrado nesta loja</p></div>
        <Button type="button" size="sm" variant="ghost" onClick={() => onSelect(null)}><X className="h-4 w-4" />Trocar</Button>
      </div>
    );
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Buscar ${kind} já cadastrado: nome, CPF ou telefone`} />
      </div>
      {q.trim().length >= 2 && (
        <ul className="max-h-48 divide-y overflow-y-auto rounded-lg border text-sm">
          {isFetching && <li className="p-2 text-muted-foreground">Buscando…</li>}
          {!isFetching && data.length === 0 && <li className="p-2 text-muted-foreground">Nenhum {kind} encontrado. Preencha o cadastro abaixo.</li>}
          {data.map((f) => (
            <li key={f.id}><button type="button" className="w-full p-2 text-left hover:bg-muted/50" onClick={() => onSelect(f)}>
              <span className="font-medium">{f.name}</span> <span className="text-muted-foreground">· {f.cpf_masked ?? "sem CPF"}{f.whatsapp ? ` · ${f.whatsapp}` : ""}</span>
            </button></li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Ou preencha um novo cadastro:</p>
    </div>
  );
}

/** Dados do iPhone; pode puxar de um aparelho do estoque da loja. */
export function PhoneFields({ storeId, value, onChange }: { storeId: string; value: PhoneForm; onChange: (p: PhoneForm) => void }) {
  const [q, setQ] = useState("");
  const set = (k: keyof PhoneForm, v: string) => onChange({ ...value, [k]: v });
  const { data: stock = [] } = useQuery({
    queryKey: ["mdm-stock-search", storeId, q],
    enabled: q.trim().length >= 3,
    queryFn: async () => {
      const t = q.trim().replace(/[%,()]/g, "");
      const r = await supabase.from("devices").select("id, model, color, storage, imei1, imei2, serial_number, status")
        .eq("store_id", storeId).or(`imei1.ilike.%${t}%,serial_number.ilike.%${t}%,model.ilike.%${t}%,internal_code.ilike.%${t}%`).limit(8);
      return r.data ?? [];
    },
  });
  return (
    <div className="space-y-3">
      <Field label="Referência no estoque (opcional)">
        {value.device_id ? (
          <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"><span>Ligado a um aparelho do estoque</span>
            <Button type="button" size="sm" variant="ghost" onClick={() => set("device_id", "")}>Remover</Button></div>
        ) : (
          <>
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar no estoque por IMEI, série, código ou modelo" />
            {q.trim().length >= 3 && stock.length > 0 && (
              <ul className="mt-1 max-h-40 divide-y overflow-y-auto rounded-lg border text-sm">
                {stock.map((d) => (
                  <li key={d.id}><button type="button" className="w-full p-2 text-left hover:bg-muted/50" onClick={() => {
                    onChange({ ...value, device_id: d.id, model: d.model ?? value.model, color: d.color ?? "", storage: d.storage ?? "",
                      serial_number: d.serial_number ?? "", imei1: d.imei1 ?? "", imei2: d.imei2 ?? "" });
                    setQ("");
                  }}>{d.model} {d.storage} {d.color} · {hint(d.serial_number, d.imei1)}</button></li>
                ))}
              </ul>
            )}
          </>
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-6">
        <Field label="Modelo do iPhone *" className="sm:col-span-3"><Input value={value.model} maxLength={100} placeholder="Ex.: iPhone 15 Pro" onChange={(e) => set("model", e.target.value)} /></Field>
        <Field label="Cor" className="sm:col-span-2"><Input value={value.color} maxLength={60} onChange={(e) => set("color", e.target.value)} /></Field>
        <Field label="Armazenamento" className="sm:col-span-1"><Input value={value.storage} maxLength={20} placeholder="128 GB" onChange={(e) => set("storage", e.target.value)} /></Field>
        <Field label="Número de série" className="sm:col-span-2"><Input value={value.serial_number} maxLength={20} onChange={(e) => set("serial_number", e.target.value.toUpperCase())} /></Field>
        <Field label="IMEI" className="sm:col-span-2"><Input inputMode="numeric" value={value.imei1} onChange={(e) => set("imei1", digits(e.target.value).slice(0, 15))} /></Field>
        <Field label="IMEI 2 (se houver)" className="sm:col-span-2"><Input inputMode="numeric" value={value.imei2} onChange={(e) => set("imei2", digits(e.target.value).slice(0, 15))} /></Field>
        <Field label="Observações do telefone" className="sm:col-span-6"><Textarea rows={2} value={value.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
      </div>
      <p className="text-xs text-muted-foreground">Informe o número de série ou o IMEI (um dos dois é obrigatório).</p>
    </div>
  );
}

/** Venda já registrada no Gestão para este cliente: reaproveita o financeiro existente (não cria cobrança). */
function SalePicker({ clientId, value, onChange }: { clientId: string; value: string; onChange: (v: string) => void }) {
  const { data = [] } = useQuery({
    queryKey: ["mdm-client-sales", clientId],
    queryFn: async () => (await supabase.from("sales").select("id, receipt_number, total, created_at, status").eq("client_id", clientId).order("created_at", { ascending: false }).limit(10)).data ?? [],
  });
  if (data.length === 0) return null;
  return (
    <Field label="Venda no Gestão (opcional)" className="sm:col-span-2">
      <select className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Nenhuma</option>
        {data.map((s) => <option key={s.id} value={s.id}>Nº {s.receipt_number ?? "—"} · {day(s.created_at)} · {formatBRL(s.total)}{s.status !== "concluida" ? ` (${s.status})` : ""}</option>)}
      </select>
    </Field>
  );
}
