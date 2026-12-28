import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { SalePushSettings } from "@/components/app/SalePushSettings";
import { formatBRL } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/format";

type Payload = {
  seller?: string | null;
  total?: number;
  receipt_number?: number;
  source_sale_id?: string | null;
  sold_at?: string;
  items?: string;
};

/** Central de notificações (funciona sem push). Vendedor não abre a página de vendas: vai para Minhas vendas. */
export function NotificationsBell({
  storeId,
  userId,
  sellerOnly = false,
}: {
  storeId: string;
  userId: string;
  sellerOnly?: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const key = ["notifications", storeId, userId];
  const { data = [] } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("notifications")
        .select("id, kind, sale_id, historical_sale_id, payload, read_at, created_at")
        .eq("store_id", storeId)
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(30);
      if (error) throw error;
      return data;
    },
  });
  const saleIds = data.filter((n) => n.sale_id).map((n) => n.sale_id!);
  const { data: cancelled = [] } = useQuery({
    queryKey: ["notifications-cancelled", storeId, saleIds.join(",")],
    enabled: !sellerOnly && saleIds.length > 0,
    queryFn: async () =>
      (
        await supabase.from("sales").select("id").in("id", saleIds).eq("status", "cancelada")
      ).data?.map((s) => s.id) ?? [],
  });

  useEffect(() => {
    const ch = supabase
      .channel(`notif-${userId}-${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` },
        () => qc.invalidateQueries({ queryKey: ["notifications", storeId, userId] }),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [qc, storeId, userId]);

  const unread = data.filter((n) => !n.read_at).length;
  async function markRead(ids: string[]) {
    if (!ids.length) return;
    await supabase.rpc("mark_notifications_read", { _ids: ids });
    qc.invalidateQueries({ queryKey: key });
  }
  async function markAll() {
    await supabase.rpc("mark_all_notifications_read", { _store: storeId });
    qc.invalidateQueries({ queryKey: key });
  }

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="relative"
            aria-label={`Notificações${unread ? ` (${unread} não lidas)` : ""}`}
          >
            <Bell className="h-5 w-5" />
            {unread > 0 && (
              <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-destructive-foreground">
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 max-w-[calc(100vw-1rem)] p-0">
          <div className="flex items-center justify-between border-b px-3 py-2">
            <p className="text-sm font-semibold">Notificações</p>
            {unread > 0 && (
              <button className="text-xs underline" onClick={markAll}>
                Marcar todas como lidas
              </button>
            )}
          </div>
          <ul className="max-h-96 divide-y overflow-y-auto">
            {data.length === 0 && (
              <li className="p-4 text-sm text-muted-foreground">Nenhuma notificação.</li>
            )}
            {data.map((n) => {
              const p = n.payload as Payload;
              const mp = n.kind === "mp_sale";
              const isCancelled = !!n.sale_id && cancelled.includes(n.sale_id);
              const title = mp
                ? `Venda Mercado Phone${p.source_sale_id ? ` nº ${p.source_sale_id}` : ""}`
                : `Venda nº ${p.receipt_number ?? ""}`;
              const when = mp
                ? `${formatDate(p.sold_at ?? n.created_at)} · recebida ${formatDateTime(n.created_at)}`
                : formatDateTime(p.sold_at ?? n.created_at);
              const body = (
                <>
                  <p className="font-medium">
                    {title} · {formatBRL(p.total ?? 0)}
                    {isCancelled && <span className="ml-1 text-destructive">(cancelada)</span>}
                  </p>
                  {p.items && (
                    <p className="line-clamp-2 text-xs text-muted-foreground">{p.items}</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {p.seller ?? "Vendedor"} · {when}
                  </p>
                </>
              );
              const onOpen = () => {
                if (!n.read_at) void markRead([n.id]);
              };
              const cls = "block min-w-0 flex-1 space-y-0.5 px-3 py-2 text-sm";
              return (
                <li key={n.id} className={`flex items-start ${n.read_at ? "" : "bg-muted/50"}`}>
                  {sellerOnly ? (
                    <Link to="/app/minhas-vendas" onClick={onOpen} className={cls}>
                      {body}
                    </Link>
                  ) : mp && n.historical_sale_id ? (
                    <Link
                      to="/app/vendas/historico/$id"
                      params={{ id: n.historical_sale_id }}
                      onClick={onOpen}
                      className={cls}
                    >
                      {body}
                    </Link>
                  ) : n.sale_id ? (
                    <Link
                      to="/app/vendas/$id"
                      params={{ id: n.sale_id }}
                      onClick={onOpen}
                      className={cls}
                    >
                      {body}
                    </Link>
                  ) : (
                    <div className={cls}>{body}</div>
                  )}
                  {!n.read_at && (
                    <button
                      className="m-1 shrink-0 rounded p-2 text-muted-foreground hover:bg-muted"
                      onClick={() => markRead([n.id])}
                      aria-label="Marcar como lida"
                      title="Marcar como lida"
                    >
                      <Check className="h-4 w-4" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="border-t px-3 py-2">
            <button
              className="text-xs underline"
              onClick={() => {
                setOpen(false);
                setSettings(true);
              }}
            >
              Notificações no celular
            </button>
          </div>
        </PopoverContent>
      </Popover>
      <Dialog open={settings} onOpenChange={setSettings}>
        <DialogContent className="max-h-[90vh] overflow-y-auto p-0 sm:max-w-lg">
          <DialogTitle className="sr-only">Notificações de vendas</DialogTitle>
          {settings && <SalePushSettings storeId={storeId} userId={userId} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
