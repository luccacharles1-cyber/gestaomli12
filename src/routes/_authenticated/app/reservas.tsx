import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Bookmark, Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { formatBRL, toCents, formatCents } from "@/lib/money";
import { formatDate } from "@/lib/format";
import {
  PAY_BADGE,
  RESERVATION_PAYMENT_LABEL,
  RESERVATION_STATUS_LABEL,
  type ReservationPaymentStatus,
  type ReservationStatus,
} from "@/lib/reservations";
import { PageHeader } from "@/components/app/PageHeader";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export const Route = createFileRoute("/_authenticated/app/reservas")({
  head: () => ({
    meta: [
      { title: "Reservas — MLI Gestão" },
      { name: "description", content: "Reservas de iPhone com sinal e pagamentos até a quitação." },
      { property: "og:title", content: "Reservas — MLI Gestão" },
      {
        property: "og:description",
        content: "Reservas de iPhone com sinal e pagamentos até a quitação.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Reservas,
});

function Reservas() {
  const { store } = useStore();
  const [status, setStatus] = useState<"ativa" | "todas" | ReservationStatus>("ativa");
  const [q, setQ] = useState("");
  const { data = [], isLoading } = useQuery({
    queryKey: ["reservations", store.id, status],
    queryFn: async () => {
      let query = supabase
        .from("device_reservations")
        .select(
          "id,status,payment_status,total_amount,paid_amount,created_at,devices(model,storage,color,imei1),clients(name)",
        )
        .eq("store_id", store.id)
        .order("created_at", { ascending: false })
        .limit(500);
      if (status !== "todas") query = query.eq("status", status);
      const { data, error } = await query;
      if (error) throw error;
      return data ?? [];
    },
  });
  const term = q.trim().toLowerCase();
  const rows = data.filter(
    (r) =>
      !term ||
      [r.devices?.model, r.devices?.storage, r.devices?.imei1, r.clients?.name]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(term),
  );

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Reservas" />
      <p className="mb-4 text-sm text-muted-foreground">
        Para reservar, abra o aparelho em Estoque e clique em Reservar. O sinal pode ser registrado
        na hora.
      </p>
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            className="pl-9"
            placeholder="Buscar por aparelho, IMEI ou cliente"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ativa">Ativas</SelectItem>
            <SelectItem value="convertida">Viraram venda</SelectItem>
            <SelectItem value="cancelada">Canceladas</SelectItem>
            <SelectItem value="todas">Todas</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {isLoading ? (
        <Skeleton className="h-40" />
      ) : !rows.length ? (
        <div className="grid place-items-center rounded-xl border p-10 text-center text-sm text-muted-foreground">
          <Bookmark className="mb-2 h-6 w-6" />
          Nenhuma reserva {status === "ativa" ? "ativa" : "encontrada"}.
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <table className="hidden w-full text-sm md:table">
            <thead className="bg-muted/50 text-left text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="p-3">Aparelho</th>
                <th className="p-3">Cliente</th>
                <th className="p-3 text-right">Valor total</th>
                <th className="p-3 text-right">Já pago</th>
                <th className="p-3 text-right">Falta pagar</th>
                <th className="p-3">Pagamento</th>
                <th className="p-3">Reserva</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-muted/40">
                  <td className="p-3">
                    <Link
                      to="/app/reservas/$id"
                      params={{ id: r.id }}
                      className="font-medium hover:underline"
                    >
                      {r.devices?.model} {r.devices?.storage}
                    </Link>
                    <p className="text-xs text-muted-foreground">{formatDate(r.created_at)}</p>
                  </td>
                  <td className="p-3">{r.clients?.name ?? "—"}</td>
                  <td className="p-3 text-right">{formatBRL(r.total_amount)}</td>
                  <td className="p-3 text-right">{formatBRL(r.paid_amount)}</td>
                  <td className="p-3 text-right font-medium">
                    {formatCents(Math.max(0, toCents(r.total_amount) - toCents(r.paid_amount)))}
                  </td>
                  <td className="p-3">
                    <Badge
                      variant="secondary"
                      className={PAY_BADGE[r.payment_status as ReservationPaymentStatus]}
                    >
                      {RESERVATION_PAYMENT_LABEL[r.payment_status as ReservationPaymentStatus]}
                    </Badge>
                  </td>
                  <td className="p-3">
                    <Badge variant="outline">
                      {RESERVATION_STATUS_LABEL[r.status as ReservationStatus]}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="divide-y md:hidden">
            {rows.map((r) => (
              <li key={r.id}>
                <Link to="/app/reservas/$id" params={{ id: r.id }} className="block p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">
                      {r.devices?.model} {r.devices?.storage}
                    </span>
                    <Badge
                      variant="secondary"
                      className={PAY_BADGE[r.payment_status as ReservationPaymentStatus]}
                    >
                      {RESERVATION_PAYMENT_LABEL[r.payment_status as ReservationPaymentStatus]}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {r.clients?.name ?? "Sem cliente"} ·{" "}
                    {RESERVATION_STATUS_LABEL[r.status as ReservationStatus]}
                  </p>
                  <p className="mt-1 text-sm">
                    Já pago {formatBRL(r.paid_amount)} ·{" "}
                    <span className="font-medium">
                      Falta pagar{" "}
                      {formatCents(Math.max(0, toCents(r.total_amount) - toCents(r.paid_amount)))}
                    </span>
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
