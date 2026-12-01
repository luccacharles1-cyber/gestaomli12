import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { MoreHorizontal, RotateCcw, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { BUCKET } from "@/lib/storage";
import { STATUS_LABEL, type DeviceStatus } from "@/lib/devices";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type StockKind = "device" | "accessory";
export type StockAction = "delete" | "archive" | "unarchive";

/** O que o banco diz sobre o item (stock_item_eligibility): mesmas regras revalidadas na hora da ação. */
export type StockEligibility = {
  kind: StockKind;
  id: string;
  store_name: string;
  name: string;
  ident: string | null;
  serial: string | null;
  status: DeviceStatus | null;
  archived: boolean;
  quantity: number | null;
  /** true: cadastro isolado, apagado de vez; false: item com histórico, sai do estoque e o histórico fica. */
  hard_delete: boolean;
  /** Por que o item tem histórico (quando não é apagado de vez). */
  history: string | null;
  /** Impede excluir agora (ex.: aparelho reservado). */
  delete_block: string | null;
  can_unarchive: boolean;
};

const TITLE: Record<StockAction, string> = {
  delete: "Excluir",
  archive: "Excluir",
  unarchive: "Restaurar",
};

export function useStockEligibility(kind: StockKind, id: string, enabled: boolean) {
  return useQuery({
    queryKey: ["stock-eligibility", kind, id],
    enabled,
    staleTime: 0,
    queryFn: async () => {
      const r = await supabase.rpc("stock_item_eligibility", { _kind: kind, _id: id });
      if (r.error) throw r.error;
      return r.data as unknown as StockEligibility;
    },
  });
}

/** Menu: "Excluir" (ou "Restaurar" para itens já excluídos, no filtro Excluídos). */
export function StockMenuItems({
  e,
  onPick,
}: {
  e: StockEligibility | undefined;
  onPick: (a: StockAction) => void;
}) {
  if (!e) return <DropdownMenuItem disabled>Conferindo…</DropdownMenuItem>;
  if (e.archived)
    return (
      <DropdownMenuItem onSelect={() => onPick("unarchive")}>
        <RotateCcw />
        Restaurar
      </DropdownMenuItem>
    );
  return (
    <DropdownMenuItem onSelect={() => onPick("delete")}>
      <Trash2 />
      Excluir
    </DropdownMenuItem>
  );
}

/** Confirmação: produto, loja e IMEI/série/SKU (e saldo, para acessórios). Mostra o bloqueio quando houver. */
export function StockItemDialog({
  kind,
  id,
  action,
  onClose,
  onDone,
}: {
  kind: StockKind;
  id: string;
  action: StockAction | null;
  onClose: () => void;
  onDone?: (a: StockAction) => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { data: e, isFetching, error } = useStockEligibility(kind, id, !!action);
  const block =
    !e || !action
      ? null
      : action === "unarchive"
        ? e.can_unarchive
          ? null
          : "Este item não foi excluído."
        : e.delete_block;

  async function confirm() {
    if (!action || busy) return;
    setBusy(true);
    try {
      const r = await supabase.rpc("stock_item_action", { _kind: kind, _id: id, _action: action });
      if (r.error) throw r.error;
      const out = r.data as unknown as { message: string; photo_paths: string[] };
      if (out.photo_paths?.length) await supabase.storage.from(BUCKET).remove(out.photo_paths);
      toast.success(out.message);
      await Promise.all(
        [
          "devices",
          "device",
          "accessories",
          "sale-form-data",
          "dashboard",
          "stock-eligibility",
          "product-history",
        ].map((k) => qc.invalidateQueries({ queryKey: [k] })),
      );
      onClose();
      onDone?.(action);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : String((err as { message?: string }).message ?? "Não foi possível concluir."),
      );
      await qc.invalidateQueries({ queryKey: ["stock-eligibility", kind, id] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!action}
      onOpenChange={(v) => {
        if (!v && !busy) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{action ? TITLE[action] : ""}</DialogTitle>
          <DialogDescription>
            {action === "unarchive"
              ? "Volta o item ao estoque com o mesmo status e saldo de antes."
              : !e
                ? "Conferindo o item…"
                : e.hard_delete
                  ? "Apaga o cadastro de vez. Não gera venda, estorno nem caixa."
                  : `${e.history ?? ""} O item sai do estoque, das listas, do PDV e do Início; as vendas ligadas a ele continuam em Vendas e nos relatórios, sem mexer no caixa. Dá para restaurar no filtro Excluídos.`}
          </DialogDescription>
        </DialogHeader>
        {isFetching && !e ? (
          <p className="text-sm text-muted-foreground">Conferindo o item…</p>
        ) : error ? (
          <p className="text-sm text-destructive">
            {error instanceof Error ? error.message : "Não foi possível conferir o item."}
          </p>
        ) : (
          e && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Produto</dt>
              <dd className="font-medium">{e.name}</dd>
              <dt className="text-muted-foreground">Loja</dt>
              <dd>{e.store_name}</dd>
              {kind === "device" && e.ident && (
                <>
                  <dt className="text-muted-foreground">IMEI</dt>
                  <dd className="font-mono">{e.ident}</dd>
                </>
              )}
              {kind === "device" && e.serial && (
                <>
                  <dt className="text-muted-foreground">Série</dt>
                  <dd className="font-mono">{e.serial}</dd>
                </>
              )}
              {kind === "accessory" && e.ident && (
                <>
                  <dt className="text-muted-foreground">SKU</dt>
                  <dd className="font-mono">{e.ident}</dd>
                </>
              )}
              {kind === "accessory" && (
                <>
                  <dt className="text-muted-foreground">Saldo atual</dt>
                  <dd>{e.quantity ?? 0}</dd>
                </>
              )}
              {kind === "device" && e.status && (
                <>
                  <dt className="text-muted-foreground">Status</dt>
                  <dd>{STATUS_LABEL[e.status]}</dd>
                </>
              )}
            </dl>
          )
        )}
        {block && (
          <p
            role="alert"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
          >
            {block}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant={action === "delete" ? "destructive" : "default"}
            disabled={busy || !e || !!block}
            onClick={() => void confirm()}
          >
            {busy ? "Aguarde…" : action ? TITLE[action] : ""}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Menu "Mais ações" da ficha do aparelho, ao lado de "Editar". */
export function DeviceStockActions({
  deviceId,
  triggerClassName,
}: {
  deviceId: string;
  triggerClassName?: string;
}) {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [action, setAction] = useState<StockAction | null>(null);
  const { data: e } = useStockEligibility("device", deviceId, menu);
  return (
    <>
      <DropdownMenu open={menu} onOpenChange={setMenu}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="icon"
            className={triggerClassName}
            aria-label="Mais ações do aparelho"
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <StockMenuItems e={e} onPick={setAction} />
        </DropdownMenuContent>
      </DropdownMenu>
      <StockItemDialog
        kind="device"
        id={deviceId}
        action={action}
        onClose={() => setAction(null)}
        onDone={(a) => {
          if (a === "delete") void navigate({ to: "/app/estoque" });
        }}
      />
    </>
  );
}
