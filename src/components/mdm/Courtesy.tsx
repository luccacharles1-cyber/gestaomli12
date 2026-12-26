import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Gift, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/format";
import type { MdmAccess } from "./plans";
import { Panel } from "./sections";

// Acesso de cortesia do MDM: o benefício é decidido só no banco (mdm_access / mdm_is_complimentary).
// Estas telas não criam assinatura, fatura nem ativação; a inscrição real segue dependendo do fornecedor.

// Funções novas (0057) ainda fora dos tipos gerados.
const rpc = (fn: string, a: Record<string, unknown>) =>
  (supabase as unknown as { rpc: (f: string, x: Record<string, unknown>) => Promise<{ error: { message: string } | null }> }).rpc(fn, a);

export function CourtesyNotice() {
  return (
    <Panel title="Acesso de cortesia">
      <div className="space-y-2 p-4 text-sm">
        <p className="flex items-center gap-2 font-medium"><Gift className="h-4 w-4 text-gold" />Esta loja usa o MDM sem plano, mensalidade ou cobrança.</p>
        <p className="text-muted-foreground">
          O benefício é da sua conta e vale só nas lojas em que você é proprietário. A inscrição dos telefones no fornecedor de MDM continua
          dependendo da integração e da confirmação do fornecedor ou da equipe.
        </p>
      </div>
    </Panel>
  );
}

export function TechnicalSettings({ storeId, access }: { storeId: string; access: MdmAccess }) {
  const qc = useQueryClient();
  const [org, setOrg] = useState(access.provider_org_id ?? "");
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const { error } = await rpc("mdm_set_technical", { _store_id: storeId, _provider_org_id: org.trim() || null });
    setBusy(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Configuração técnica salva.");
    void qc.invalidateQueries({ queryKey: ["mdm", storeId] });
  };
  return (
    <Panel title="Configuração técnica">
      <form onSubmit={save} className="space-y-3 p-4 text-sm">
        <div className="space-y-1.5">
          <Label htmlFor="mdm-org">Identificador da organização no fornecedor de MDM</Label>
          <Input id="mdm-org" value={org} onChange={(e) => setOrg(e.target.value)} maxLength={200} placeholder="Informado pelo fornecedor" />
          <p className="text-xs text-muted-foreground">
            Usado quando a integração com o fornecedor estiver disponível. Salvar este dado não inscreve nem ativa nenhum aparelho.
            {access.technical_updated_at ? ` Atualizado em ${formatDateTime(access.technical_updated_at)}.` : ""}
          </p>
        </div>
        <Button size="sm" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Salvar</Button>
      </form>
    </Panel>
  );
}
