import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Copy, Info } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { isValidImei, normalizeImei, validateImeiPair } from "@/lib/imei";
import { applyAutofill, type AutofillData } from "@/lib/imei-autofill";
import { deviceByImei } from "@/lib/imei-autofill.functions";
import { centsToInput, formatCents, parseBRLToCents, toCents } from "@/lib/money";
import { STATUS_LABEL, STATUS_ORDER, STORAGE_OPTIONS, TEST_CHECKLIST, type Device, type DeviceStatus } from "@/lib/devices";
import { changedFields, parseTags } from "@/lib/device-edit";
import { formatDate, todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DeviceAudit, DeviceMovements, DevicePhotosTab } from "@/components/app/DeviceEditorTabs";
import { EditField, EditorFooter, EditorTabs, EditSection, PricePanel } from "@/components/app/ProductEditor";
import { SearchSelect } from "@/components/app/SearchSelect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type DeviceCosts = { purchase_cost: string | number; freight_cost: string | number; other_costs: string | number } | null;

const RAM_OPTIONS = ["2 GB", "3 GB", "4 GB", "6 GB", "8 GB", "12 GB", "16 GB"];
const SECTIONS = ["identificacao", "dados", "classificacao", "estoque", "origem", "outras"] as const;
type SectionKey = (typeof SECTIONS)[number];
const moneyText = (v: string | number | null | undefined) => (v == null ? "" : centsToInput(toCents(v)));

function initialForm(device: Device | undefined, costs: DeviceCosts | undefined, copy: boolean) {
  return {
    // Ao duplicar, o que identifica a unidade (IMEI, série, código) fica em branco.
    internal_code: copy ? "" : (device?.internal_code ?? ""),
    imei1: copy ? "" : (device?.imei1 ?? ""),
    imei2: copy ? "" : (device?.imei2 ?? ""),
    serial_number: copy ? "" : (device?.serial_number ?? ""),
    category: device?.category ?? "iPhone",
    subcategory: device?.subcategory ?? "",
    brand: device?.brand ?? "Apple",
    model: device?.model ?? "",
    storage: device?.storage ?? "",
    ram: device?.ram ?? "",
    color: device?.color ?? "",
    condition: device?.condition ?? "seminovo",
    conservation: device?.conservation ?? "",
    battery_health: device?.battery_health?.toString() ?? "",
    battery_cycles: device?.battery_cycles?.toString() ?? "",
    replaced_parts: device?.replaced_parts ?? "",
    defects: device?.defects ?? "",
    notes: device?.notes ?? "",
    tags: (device?.tags ?? []).join(", "),
    origin_name: copy ? "" : (device?.origin_name ?? ""),
    acquired_at: copy ? todayISO() : device ? (device.acquired_at ?? "") : todayISO(),
    warranty_days: device?.warranty_days?.toString() ?? "",
    sale_price: moneyText(device?.sale_price),
    min_price: moneyText(device?.min_price),
    location: device?.location ?? "",
    status: (copy ? "em_conferencia" : (device?.status ?? "em_conferencia")) as DeviceStatus,
    purchase_cost: moneyText(costs?.purchase_cost),
    freight_cost: moneyText(costs?.freight_cost),
    other_costs: moneyText(costs?.other_costs),
  };
}

/** Cadastro e edição de aparelho na ordem do Mercado Phone: abas, seções que abrem e fecham e quadro de preço e margem. */
export function DeviceForm({ device, costs, copy = false, onSaved, onClose, onDuplicate, onDirty }: {
  device?: Device | undefined; costs?: DeviceCosts | undefined; copy?: boolean;
  onSaved: (id: string) => void; onClose?: () => void; onDuplicate?: () => void; onDirty?: (dirty: boolean) => void;
}) {
  const { store, perms, member } = useStore();
  /** Aparelho sendo alterado; ao duplicar, `device` serve só de modelo. */
  const current = copy ? undefined : device;
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("cadastro");
  const [initial] = useState(() => initialForm(device, costs, copy));
  const [f, setF] = useState(initial);
  const [initialChecks] = useState<Record<string, boolean>>(() => (copy ? {} : ((device?.test_checklist as Record<string, boolean> | null) ?? {})));
  const [checklist, setChecklist] = useState(initialChecks);
  const [openSections, setOpenSections] = useState<SectionKey[]>(current ? [] : [...SECTIONS]);
  const [originChoice, setOriginChoice] = useState<"fornecedor" | "cliente" | null>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const show = (s: SectionKey) => { setTab("cadastro"); setOpenSections((p) => (p.includes(s) ? p : [...p, s])); };
  const section = (key: SectionKey) => ({ open: openSections.includes(key), onToggle: () => setOpenSections((p) => (p.includes(key) ? p.filter((x) => x !== key) : [...p, key])) });

  // Aparelho novo: com o IMEI completo, busca IMEI 2, modelo e demais dados. O que a pessoa digitou não é trocado.
  const lookup = useServerFn(deviceByImei);
  const auto = useRef<AutofillData>({});
  const lastImei = useRef("");
  const [imeiNote, setImeiNote] = useState("");
  function changeImei(value: string) {
    const imei = normalizeImei(value) ?? "";
    const next = { ...f, imei1: value };
    if (current || imei === lastImei.current) return setF(next);
    lastImei.current = imei;
    // IMEI mudou: sai o que tinha vindo do IMEI anterior.
    const defaults: AutofillData = { category: initial.category, brand: initial.brand, model: initial.model, storage: initial.storage, color: initial.color };
    const cleared = applyAutofill(next, auto.current, defaults, {});
    auto.current = {};
    setF(cleared.form);
    if (!isValidImei(imei)) return setImeiNote(imei.length === 15 ? "IMEI inválido. Confira os números." : "");
    setImeiNote("Buscando dados do aparelho…");
    lookup({ data: { storeId: store.id, imei } }).then((r) => {
      if (lastImei.current !== imei) return;
      setF((p) => {
        const filled = applyAutofill(p, {}, defaults, r.data);
        auto.current = filled.auto;
        return filled.form;
      });
      const found = { cadastrado: "", mercado_phone: "Dados preenchidos pelo Mercado Phone. Confira antes de salvar.", consulta: "Dados preenchidos pela consulta do IMEI. Confira antes de salvar.", modelo: "Modelo preenchido por outro aparelho igual da loja. Complete o restante.", nada: r.aviso ? "" : "Não encontramos dados deste IMEI. Preencha à mão." }[r.origem];
      setImeiNote([r.aviso, found].filter(Boolean).join(" "));
    }).catch(() => { if (lastImei.current === imei) setImeiNote("Não foi possível buscar os dados agora. Preencha à mão."); });
  }

  const dirty = JSON.stringify([f, checklist]) !== JSON.stringify([initial, initialChecks]);
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);

  const { data: clients } = useQuery({
    queryKey: ["client-names", store.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name").eq("store_id", store.id).order("name");
      if (error) throw error;
      return [...new Set(data.map((c) => c.name))];
    },
  });
  // O banco guarda só o nome da origem: é cliente quando o nome está no cadastro de clientes.
  const origin = originChoice ?? (f.origin_name && clients?.includes(f.origin_name) ? "cliente" : "fornecedor");
  const clientOptions = [...(f.origin_name && !clients?.includes(f.origin_name) ? [f.origin_name] : []), ...(clients ?? [])].map((n) => ({ value: n, label: n }));

  const extraCents = (parseBRLToCents(f.freight_cost) ?? 0) + (parseBRLToCents(f.other_costs) ?? 0);
  const purchaseCents = parseBRLToCents(f.purchase_cost) ?? 0;
  const checked = TEST_CHECKLIST.filter((t) => checklist[t]).length;
  const extraChecks = Object.keys(checklist).filter((t) => !(TEST_CHECKLIST as readonly string[]).includes(t));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const fail = (message: string, s?: SectionKey) => { if (s) show(s); toast.error(message); };
    if (!f.model.trim()) return fail("Informe o modelo do aparelho.", "identificacao");
    const imei1 = normalizeImei(f.imei1), imei2 = normalizeImei(f.imei2);
    const imeiErr = validateImeiPair(imei1, imei2);
    if (imeiErr) return fail(imeiErr, "identificacao");
    const int = (s: string, max: number) => (!s.trim() ? null : /^\d+$/.test(s.trim()) && Number(s) <= max ? Number(s) : undefined);
    const battery = int(f.battery_health, 100), cycles = int(f.battery_cycles, 100000), warranty = int(f.warranty_days, 3650);
    if (battery === undefined) return fail("Saúde da bateria deve ser entre 0 e 100.", "dados");
    if (cycles === undefined) return fail("Ciclos de bateria inválidos.", "dados");
    if (warranty === undefined) return fail("Dias de garantia inválidos.", "estoque");
    const money: Record<string, number | null> = {};
    for (const [k, label] of [["sale_price", "Valor de venda"], ["min_price", "Preço mínimo"], ["purchase_cost", "Valor de custo"], ["freight_cost", "Frete"], ["other_costs", "Outros custos"]] as const) {
      const cents = parseBRLToCents(f[k]);
      if (f[k].trim() && cents == null) return fail(`Valor inválido em ${label}.`);
      money[k] = cents == null ? null : cents / 100;
    }
    if (money["sale_price"] && money["min_price"] && money["min_price"] > money["sale_price"]) return fail("O preço mínimo não pode ser maior que o valor de venda.");

    const values = {
      internal_code: f.internal_code.trim() || null,
      category: f.category.trim() || "iPhone",
      subcategory: f.subcategory.trim() || null,
      brand: f.brand.trim() || "Apple",
      model: f.model.trim(),
      storage: f.storage || null,
      ram: f.ram || null,
      color: f.color.trim() || null,
      imei1, imei2,
      serial_number: f.serial_number.trim() || null,
      condition: f.condition as "novo" | "seminovo",
      conservation: f.conservation.trim() || null,
      battery_health: battery,
      battery_cycles: cycles,
      replaced_parts: f.replaced_parts.trim() || null,
      defects: f.defects.trim() || null,
      notes: f.notes.trim() || null,
      tags: parseTags(f.tags),
      test_checklist: checklist,
      origin_name: f.origin_name.trim() || null,
      acquired_at: f.acquired_at || null,
      warranty_days: warranty,
      sale_price: money["sale_price"] ?? null,
      min_price: money["min_price"] ?? null,
      location: f.location.trim() || null,
      status: f.status,
    };

    setBusy(true);
    try {
      // Só vai para o banco o que mudou: não desfaz venda ou reserva feita por outra pessoa com a tela aberta.
      const changes = changedFields(values, current);
      let id = current?.id;
      if (!id || Object.keys(changes).length) {
        const res = id
          ? await supabase.from("devices").update(changes).eq("id", id).eq("store_id", store.id).select("id").single()
          : await supabase.from("devices").insert({ ...changes, model: values.model, store_id: store.id }).select("id").single();
        if (res.error) {
          if (res.error.code === "23505" || /IMEI/.test(res.error.message)) throw new Error("Este IMEI já está cadastrado em outro aparelho da loja.");
          if (res.error.code === "PGRST204") throw new Error("O banco ainda não tem os campos novos do aparelho (atualização 0082).");
          throw new Error(res.error.message);
        }
        id = res.data.id;
      }
      const costFields = ["purchase_cost", "freight_cost", "other_costs"] as const;
      const costChanged = current ? costFields.some((k) => f[k] !== initial[k]) : costFields.some((k) => f[k].trim());
      if (perms.viewCosts && perms.manageInventory && costChanged) {
        const { error } = await supabase.from("device_costs").upsert({
          device_id: id, store_id: store.id,
          purchase_cost: money["purchase_cost"] ?? 0, freight_cost: money["freight_cost"] ?? 0, other_costs: money["other_costs"] ?? 0,
        });
        if (error) throw new Error("Aparelho salvo, mas os custos não: " + error.message);
      }
      toast.success(current ? "Aparelho atualizado." : "Aparelho cadastrado.");
      onSaved(id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erro ao salvar.");
    } finally {
      setBusy(false);
    }
  }

  const text = (k: keyof typeof f, extra?: { placeholder?: string; numeric?: boolean; maxLength?: number }) => (
    <Input id={`ed-${k}`} value={f[k]} onChange={(e) => set(k)(e.target.value)} placeholder={extra?.placeholder} maxLength={extra?.maxLength} {...(extra?.numeric ? { inputMode: "numeric" as const } : {})} />
  );
  const options = (k: "storage" | "ram", list: string[]) => (
    <Select value={f[k] || "nenhum"} onValueChange={(v) => set(k)(v === "nenhum" ? "" : v)}>
      <SelectTrigger id={`ed-${k}`}><SelectValue /></SelectTrigger>
      <SelectContent><SelectItem value="nenhum">Selecione</SelectItem>{(f[k] && !list.includes(f[k]) ? [f[k], ...list] : list).map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
    </Select>
  );

  const tabs = [
    { key: "cadastro", label: "Cadastro" },
    { key: "fiscal", label: "Fiscal" },
    ...(perms.viewCosts ? [{ key: "custos", label: "Despesas e custos" }] : []),
    { key: "checklist", label: "Checklist", count: checked },
    ...(current ? [{ key: "anexos", label: "Anexos" }, { key: "movimentacao", label: "Movimentação" }, ...(member.role === "owner" ? [{ key: "historico", label: "Histórico" }] : [])] : []),
  ];

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
      <EditorTabs tabs={tabs} value={tab} onChange={setTab} />
      <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto p-4">
        {tab === "cadastro" && (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="min-w-0 space-y-3">
              <EditSection title="Identificação" {...section("identificacao")} summary={[f.model, f.category, (f.imei1 || f.imei2) && `IMEI ${[f.imei1, f.imei2].filter(Boolean).join(" / ")}`, f.serial_number && `Série ${f.serial_number}`]}>
                <EditField label="IMEI" id="ed-imei1" span={2}>
                  <Input id="ed-imei1" value={f.imei1} onChange={(e) => changeImei(e.target.value)} inputMode="numeric" maxLength={15} />
                  <p role="status" className="text-xs text-muted-foreground empty:hidden">{imeiNote}</p>
                </EditField>
                <EditField label="IMEI 2" id="ed-imei2" span={2}>{text("imei2", { numeric: true, maxLength: 15 })}</EditField>
                <EditField label="Modelo do aparelho" id="ed-model" required span={2}>{text("model", { placeholder: "iPhone 13 Pro" })}</EditField>
                <EditField label="Tipo de produto" id="ed-category" span={2}>{text("category")}</EditField>
                <EditField label="Código interno" id="ed-internal_code" span={2}>{text("internal_code")}</EditField>
                <EditField label="Número de série" id="ed-serial_number" span={2}>{text("serial_number")}</EditField>
              </EditSection>

              <EditSection title="Dados do aparelho" {...section("dados")} summary={[f.storage, f.ram && `RAM ${f.ram}`, f.condition === "novo" ? "Novo" : "Seminovo", f.battery_health && `Bateria ${f.battery_health}%`, f.battery_cycles && `${f.battery_cycles} ciclos`, f.conservation]}>
                <EditField label="Armazenamento" id="ed-storage">{options("storage", STORAGE_OPTIONS)}</EditField>
                <EditField label="Memória RAM" id="ed-ram">{options("ram", RAM_OPTIONS)}</EditField>
                <EditField label="Estado do aparelho" id="ed-condition" span={2}>
                  <Select value={f.condition} onValueChange={set("condition")}>
                    <SelectTrigger id="ed-condition"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="novo">Novo</SelectItem><SelectItem value="seminovo">Seminovo</SelectItem></SelectContent>
                  </Select>
                </EditField>
                <EditField label="Saúde da bateria (%)" id="ed-battery_health">{text("battery_health", { numeric: true })}</EditField>
                <EditField label="Ciclos de bateria" id="ed-battery_cycles">{text("battery_cycles", { numeric: true })}</EditField>
                <EditField label="Estado de conservação" id="ed-conservation" span={2}>{text("conservation", { placeholder: "Ex.: Excelente, marcas leves" })}</EditField>
                <EditField label="Peças substituídas" id="ed-replaced_parts" span={2}>{text("replaced_parts")}</EditField>
                <EditField label="Defeitos" id="ed-defects" span={2}>{text("defects")}</EditField>
              </EditSection>

              <EditSection title="Classificação" {...section("classificacao")} summary={[f.subcategory, f.brand, f.color]}>
                <EditField label="Subcategoria" id="ed-subcategory" span={2}>{text("subcategory")}</EditField>
                <EditField label="Marca" id="ed-brand">{text("brand")}</EditField>
                <EditField label="Cor" id="ed-color">{text("color")}</EditField>
              </EditSection>

              <EditSection title="Estoque" {...section("estoque")} summary={[STATUS_LABEL[f.status], f.acquired_at && `Entrada em ${formatDate(f.acquired_at)}`, f.warranty_days && `Garantia de ${f.warranty_days} dias`, f.location]}>
                <EditField label="Disponibilidade" id="ed-status" required span={2}>
                  <Select value={f.status} onValueChange={set("status")}>
                    <SelectTrigger id="ed-status"><SelectValue /></SelectTrigger>
                    <SelectContent>{STATUS_ORDER.map((s) => <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>)}</SelectContent>
                  </Select>
                </EditField>
                <EditField label="Quantidade" id="ed-quantity" span={2} hint="Cada aparelho é uma unidade."><Input id="ed-quantity" value="1" disabled readOnly /></EditField>
                <EditField label="Dias de garantia" id="ed-warranty_days">{text("warranty_days", { numeric: true })}</EditField>
                <EditField label="Data de entrada" id="ed-acquired_at"><Input id="ed-acquired_at" type="date" value={f.acquired_at} onChange={(e) => set("acquired_at")(e.target.value)} /></EditField>
                <EditField label="Localização" id="ed-location" span={2}>{text("location", { placeholder: "Ex.: Vitrine 2" })}</EditField>
              </EditSection>

              <EditSection title="Origem" {...section("origem")} summary={[f.origin_name && `Veio do ${origin} ${f.origin_name}`]}>
                <div className="min-w-0 space-y-1.5 sm:col-span-2">
                  <p className="text-sm font-medium leading-none">Veio de</p>
                  <div role="group" aria-label="Veio de" className="grid h-9 grid-cols-2 overflow-hidden rounded-md border">
                    {(["fornecedor", "cliente"] as const).map((o) => (
                      <button key={o} type="button" aria-pressed={origin === o} onClick={() => setOriginChoice(o)} className={cn("text-sm font-semibold", origin === o ? "bg-gold-soft text-foreground" : "text-muted-foreground hover:text-foreground")}>{o === "cliente" ? "Cliente" : "Fornecedor"}</button>
                    ))}
                  </div>
                </div>
                <EditField label={origin === "cliente" ? "Cliente" : "Fornecedor"} id="ed-origin_name" span={2}>
                  {origin === "cliente"
                    ? <SearchSelect id="ed-origin_name" value={f.origin_name} options={clientOptions} onChange={set("origin_name")} onCreate={set("origin_name")} searchPlaceholder="Buscar cliente" />
                    : text("origin_name")}
                </EditField>
              </EditSection>

              <EditSection title="Outras informações" {...section("outras")} summary={[f.notes, f.tags && `Tags: ${f.tags}`]}>
                <EditField label="Observações internas" id="ed-notes" span={4}><Textarea id="ed-notes" rows={3} value={f.notes} onChange={(e) => set("notes")(e.target.value)} /></EditField>
                <EditField label="Tags" id="ed-tags" span={4} hint="Separe por vírgula.">{text("tags")}</EditField>
              </EditSection>
            </div>
            <PricePanel cost={f.purchase_cost} sale={f.sale_price} extraCents={extraCents} showCost={perms.viewCosts} onCost={set("purchase_cost")} onSale={set("sale_price")}>
              <div className="col-span-2 space-y-1.5"><label htmlFor="ed-min_price" className="text-sm font-medium leading-none">Preço mínimo autorizado</label><Input id="ed-min_price" inputMode="decimal" className="text-right tabular-nums" value={f.min_price} onChange={(e) => set("min_price")(e.target.value)} /></div>
            </PricePanel>
          </div>
        )}

        {tab === "fiscal" && (
          <p className="flex items-start gap-2 rounded-lg bg-gold-soft p-3 text-sm"><Info className="mt-0.5 h-4 w-4 shrink-0" />NCM, CEST, CFOP e tributação dos aparelhos são definidos por tipo (novo ou seminovo) em Configurações → Fiscal e valem para todas as unidades. Este aparelho usa a regra de aparelho {f.condition === "novo" ? "novo" : "seminovo"}.</p>
        )}

        {tab === "custos" && perms.viewCosts && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              {([["Custo da compra", purchaseCents], ["Frete e outros custos", extraCents], ["Custo total", purchaseCents + extraCents]] as const).map(([label, cents]) => (
                <div key={label} className="rounded-xl border bg-card p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="font-semibold tabular-nums">{formatCents(cents)}</p></div>
              ))}
            </div>
            <div className="grid gap-4 rounded-xl border bg-card p-4 sm:grid-cols-3">
              {([["purchase_cost", "Compra (R$)"], ["freight_cost", "Frete (R$)"], ["other_costs", "Outros custos (R$)"]] as const).map(([k, label]) => (
                <EditField key={k} label={label} id={`ed-tab-${k}`}><Input id={`ed-tab-${k}`} inputMode="decimal" value={f[k]} onChange={(e) => set(k)(e.target.value)} /></EditField>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">Estes valores entram no custo e no lucro do aparelho. Não criam conta a pagar no Financeiro.</p>
          </div>
        )}

        {tab === "checklist" && (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {[...TEST_CHECKLIST, ...extraChecks].map((t) => (
              <label key={t} className="flex items-center gap-2 rounded-md border bg-card p-3 text-sm">
                <Checkbox checked={!!checklist[t]} onCheckedChange={(v) => setChecklist((p) => ({ ...p, [t]: v === true }))} />{t}
              </label>
            ))}
          </div>
        )}
        {tab === "anexos" && current && <DevicePhotosTab deviceId={current.id} name={current.model} />}
        {tab === "movimentacao" && current && <DeviceMovements deviceId={current.id} />}
        {tab === "historico" && current && <DeviceAudit deviceId={current.id} />}
      </div>
      <EditorFooter busy={busy} saveLabel={current ? "Salvar" : "Cadastrar aparelho"} dirty={!!current && dirty} onClose={onClose}>
        {current && onDuplicate && <Button type="button" variant="outline" disabled={busy} onClick={onDuplicate}><Copy className="mr-1 h-4 w-4" />Duplicar</Button>}
      </EditorFooter>
    </form>
  );
}
