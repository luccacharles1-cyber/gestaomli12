import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { Plus, Search, SlidersHorizontal, Smartphone, FileText } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { STATUS_LABEL, STATUS_ORDER, STORAGE_OPTIONS, daysInStock } from "@/lib/devices";
import { stockCode } from "@/lib/stock-view";
import { signedUrls } from "@/lib/storage";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { AccessoriesPanel } from "@/components/app/AccessoriesPanel";
import { MercadoPhoneStock } from "@/components/app/MercadoPhoneStock";
import { DeviceStockTable } from "@/components/app/DeviceStockTable";
import { mercadoPhoneStatus } from "@/lib/mercado-phone.functions";
import { useServerFn } from "@tanstack/react-start";

export const Route = createFileRoute("/_authenticated/app/estoque/")({
  head: () => ({ meta: [{ title: "Estoque — MLI Gestão" }, { name: "description", content: "Aparelhos e acessórios da loja." }, { property: "og:title", content: "Estoque — MLI Gestão" }, { property: "og:description", content: "Aparelhos e acessórios da loja." },{property:"og:type",content:"website"},{name:"twitter:card",content:"summary"}] }),
  component: Estoque,
});


function Estoque() {
  const { store, perms } = useStore();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<string>("ativos");
  const [storage, setStorage] = useState("todos");
  const [condition, setCondition] = useState("todas");
  const [area, setArea] = useState("todas");
  const [age, setAge] = useState("todos");
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(1);
  /** Todo filtro volta para a primeira página. */
  const pick = (set: (v: string) => void) => (v: string) => { set(v); setPage(1); };
  const filtersOn = [status !== "ativos", area !== "todas", storage !== "todos", condition !== "todas", age !== "todos"].filter(Boolean).length;
  function clearFilters() { setQ(""); setStatus("ativos"); setArea("todas"); setStorage("todos"); setCondition("todas"); setAge("todos"); setPage(1); }
  const mpStatus = useServerFn(mercadoPhoneStatus);
  const { data: mp } = useQuery({ queryKey: ["mercado-phone-status", store.id], staleTime: 300_000, retry: false, queryFn: () => mpStatus({ data: { storeId: store.id } }) });

  const { data, isLoading, error } = useQuery({
    queryKey: ["devices", store.id, perms.viewCosts],
    // Os links das fotos valem 30 minutos.
    refetchInterval: 25 * 60_000,
    queryFn: async () => {
      const [{ data: devices, error }, { data: photos }, { data: costs }] = await Promise.all([
        supabase.from("devices").select("*").eq("store_id", store.id).order("created_at", { ascending: false }),
        supabase.from("device_photos").select("device_id, path, position").eq("store_id", store.id).order("position"),
        // Custo (mesmo valor do "Valor custo" do Mercado Phone) só para quem vê custos.
        perms.viewCosts
          ? supabase.from("device_costs").select("device_id, total_cost").eq("store_id", store.id)
          : Promise.resolve({ data: [] as Array<{ device_id: string; total_cost: number | null }> }),
      ]);
      const costOf = new Map((costs ?? []).map((c) => [c.device_id, c.total_cost]));
      if (error) throw error;
      const main = new Map<string, string>(), count = new Map<string, number>();
      for (const p of photos ?? []) { if (!main.has(p.device_id)) main.set(p.device_id, p.path); count.set(p.device_id, (count.get(p.device_id) ?? 0) + 1); }
      const urls = await signedUrls([...main.values()]);
      return (devices ?? []).map((d) => ({ ...d, photoUrl: urls[main.get(d.id) ?? ""] ?? null, photoCount: count.get(d.id) ?? 0, cost: costOf.get(d.id) ?? null }));
    },
  });

  // Contagem das abas: aparelhos em estoque (sem vendidos, devolvidos ou excluídos) e acessórios ativos.
  const inStock = (data ?? []).filter((d) => !d.archived_at && !["vendido", "devolvido_fornecedor", "devolvido_cliente"].includes(d.status)).length;
  const { data: accCount } = useQuery({
    queryKey: ["accessories-count", store.id],
    queryFn: async () => {
      const { data } = await supabase.from("accessories").select("quantity, archived, archived_at").eq("store_id", store.id);
      const active = (data ?? []).filter((a) => !a.archived && !a.archived_at);
      return { items: active.length, units: active.reduce((t, a) => t + (a.quantity ?? 0), 0) };
    },
  });

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (data ?? []).filter((d) => {
      // Excluídos (archived_at) só aparecem no filtro "Excluídos"; em todos os outros ficam de fora.
      if (status === "arquivados") { if (!d.archived_at) return false; }
      else if (d.archived_at) return false;
      else if (status === "ativos" ? ["vendido", "devolvido_fornecedor"].includes(d.status) : status !== "todos" && d.status !== status) return false;
      if (storage !== "todos" && d.storage !== storage) return false;
      if (area !== "todas" && d.category !== area) return false;
      if (condition !== "todas" && d.condition !== condition) return false;
      const days = daysInStock(d.acquired_at, d.created_at);
      if (age === "30" && days > 30) return false;
      if (age === "30-60" && (days <= 30 || days > 60)) return false;
      if (age === "60" && days <= 60) return false;
      if (term) {
        const hay = [d.model, d.color, d.imei1, d.imei2, d.serial_number, stockCode(d), d.brand, d.category].filter(Boolean).join(" ").toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [data, q, status, storage, condition, age, area]);
  // Áreas dos aparelhos em estoque (iPhone, iPad…) com a quantidade de cada uma.
  const areas = new Map<string, number>();
  for (const d of data ?? []) if (!d.archived_at && !["vendido", "devolvido_fornecedor", "devolvido_cliente"].includes(d.status)) areas.set(d.category, (areas.get(d.category) ?? 0) + 1);

  return (
    <div>
      <PageHeader
        title="Estoque"
        subtitle="Aparelhos controlados por unidade e acessórios por quantidade."
        actions={perms.manageInventory && <><Button asChild variant="outline"><Link to="/app/estoque/importar-pdf"><FileText className="mr-1 h-4 w-4" />Importar PDF</Link></Button><Button asChild><Link to="/app/estoque/novo"><Plus className="mr-1 h-4 w-4" />Cadastrar aparelho</Link></Button></>}
      />
      <Tabs defaultValue="aparelhos">
        <TabsList className="flex-wrap"><TabsTrigger value="aparelhos">Aparelhos{data ? ` (${inStock})` : ""}</TabsTrigger><TabsTrigger value="acessorios">Acessórios{accCount ? ` (${accCount.items} · ${accCount.units} un.)` : ""}</TabsTrigger>{(mp?.connected || mp?.migrated) && <TabsTrigger value="mercado-phone">Mercado Phone</TabsTrigger>}</TabsList>
        <TabsContent value="aparelhos" className="mt-4">
          <div className="mb-3 rounded-xl border bg-card p-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 flex-1 basis-60">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input aria-label="Buscar aparelho" className="h-9 rounded-full pl-9" placeholder="Produto, IMEI, série, código, marca ou categoria" value={q} onChange={(e) => pick(setQ)(e.target.value)} />
              </div>
              <Button variant="outline" size="sm" className="h-9 rounded-full" aria-expanded={more} onClick={() => setMore(!more)}><SlidersHorizontal className="mr-1 h-4 w-4" />Mais filtros{filtersOn > 0 && ` (${filtersOn})`}</Button>
              {(filtersOn > 0 || q) && <Button variant="ghost" size="sm" className="h-9 rounded-full" onClick={clearFilters}>Limpar</Button>}
            </div>
            {more && <div className="mt-3 grid gap-3 border-t pt-3 sm:grid-cols-2 xl:grid-cols-5">
              <Filter label="Disponibilidade" value={status} onChange={pick(setStatus)} options={[["ativos", "Em estoque"], ["todos", "Todos os status"], ...STATUS_ORDER.map((s) => [s, STATUS_LABEL[s]] as [string, string]), ["arquivados", "Excluídos"]]} />
              <Filter label="Área" value={area} onChange={pick(setArea)} options={[["todas", "Todas"], ...[...areas].sort((a, b) => b[1] - a[1]).map(([a, n]) => [a, `${a} (${n})`] as [string, string])]} />
              <Filter label="Armazenamento" value={storage} onChange={pick(setStorage)} options={[["todos", "Todos"], ...STORAGE_OPTIONS.map((s) => [s, s] as [string, string])]} />
              <Filter label="Condição" value={condition} onChange={pick(setCondition)} options={[["todas", "Todas"], ["novo", "Novo"], ["seminovo", "Seminovo"]]} />
              <Filter label="Tempo em estoque" value={age} onChange={pick(setAge)} options={[["todos", "Todos"], ["30", "Até 30 dias"], ["30-60", "31 a 60 dias"], ["60", "Mais de 60 dias"]]} />
            </div>}
          </div>

          {isLoading ? (
            <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
          ) : error ? (
            <p className="text-destructive">Erro ao carregar o estoque.</p>
          ) : filtered.length === 0 ? (
            <div className="rounded-xl border border-dashed bg-card p-12 text-center">
              <Smartphone className="mx-auto h-8 w-8 text-muted-foreground" />
              <p className="mt-3 font-semibold">{data?.length ? "Nenhum aparelho com esses filtros" : "Nenhum aparelho cadastrado"}</p>
              {!data?.length && perms.manageInventory && <Button asChild className="mt-4"><Link to="/app/estoque/novo">Cadastrar o primeiro</Link></Button>}
            </div>
          ) : (
            <DeviceStockTable rows={filtered} page={page} onPage={setPage} />
          )}
        </TabsContent>
        <TabsContent value="acessorios" className="mt-4"><AccessoriesPanel /></TabsContent>
        {(mp?.connected || mp?.migrated) && <TabsContent value="mercado-phone" className="mt-4"><MercadoPhoneStock queryEnabled={!!mp?.stockQueryEnabled} /></TabsContent>}
      </Tabs>
    </div>
  );
}

function Filter({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]> }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>{options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}
