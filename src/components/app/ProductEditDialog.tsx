import { useState, type FormEvent } from "react";
import type { Database } from "@/integrations/supabase/types";
import { useStore } from "@/lib/store-context";
import { formatCents, parseBRLToCents } from "@/lib/money";
import { STOCK_AREAS, stockArea } from "@/lib/stock-area";
import { EditField, EditorDialog, EditorFooter, EditSection, PricePanel } from "@/components/app/ProductEditor";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

type Product = Database["public"]["Tables"]["accessories"]["Row"];
export type ProductForm = { name: string; category: string; description: string; cost: string; price: string; quantity: string; reason: string };

/** "Editar produto" (acessórios) no mesmo layout do aparelho. Quem grava é o ProductActions, por manage_accessory. */
export function ProductEditDialog({ product, form, setForm, busy, onSubmit, onClose }: { product: Product; form: ProductForm; setForm: (f: ProductForm) => void; busy: boolean; onSubmit: (e: FormEvent) => void; onClose: () => void }) {
  const { perms } = useStore();
  const [initial] = useState(form);
  const [closed, setClosed] = useState<string[]>([]);
  const section = (key: string) => ({ open: !closed.includes(key), onToggle: () => setClosed((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key])) });
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const close = () => { if (!busy && (!dirty || window.confirm("Sair sem salvar as alterações?"))) onClose(); };
  const areas: Array<[string, string]> = form.category && !STOCK_AREAS.some(([v]) => v === form.category) ? [[form.category, stockArea(form.category)], ...STOCK_AREAS] : STOCK_AREAS;
  const cost = parseBRLToCents(form.cost);
  return (
    <EditorDialog title="Editar produto" code={product.sku || product.external_ref?.replace(/^mp:/, "")} onClose={close}>
      <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="min-w-0 space-y-3">
              <EditSection title="Identificação" {...section("id")} summary={[form.name, stockArea(form.category)]}>
                <EditField label="Nome do produto" id="product-name" required span={2}><Input id="product-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></EditField>
                <EditField label="Área" id="product-category" span={2}>
                  <Select value={form.category || "nenhuma"} onValueChange={(v) => setForm({ ...form, category: v === "nenhuma" ? "" : v })}>
                    <SelectTrigger id="product-category"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="nenhuma">Sem área</SelectItem>{areas.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
                  </Select>
                </EditField>
              </EditSection>
              <EditSection title="Estoque" {...section("estoque")} summary={[`${product.quantity} em estoque`]}>
                <EditField label="Quantidade" id="product-stock" span={2} hint="Para corrigir o saldo, use “Ajustar quantidade”, que registra o motivo."><Input id="product-stock" value={product.quantity} disabled readOnly /></EditField>
                {perms.viewCosts && cost != null && <EditField label="Custo do estoque" id="product-stock-cost" span={2}><Input id="product-stock-cost" value={formatCents(cost * product.quantity)} disabled readOnly /></EditField>}
              </EditSection>
              <EditSection title="Outras informações" {...section("outras")} summary={[form.description]}>
                <EditField label="Descrição" id="product-description" span={4}><Textarea id="product-description" rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></EditField>
              </EditSection>
            </div>
            <PricePanel cost={form.cost} sale={form.price} showCost={perms.viewCosts} onCost={(v) => setForm({ ...form, cost: v })} onSale={(v) => setForm({ ...form, price: v })} />
          </div>
        </div>
        <EditorFooter busy={busy} canSave={!!form.name.trim()} dirty={dirty} onClose={close} />
      </form>
    </EditorDialog>
  );
}
