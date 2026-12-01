import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ArrowLeft, Ban, Plus, ShoppingCart, Undo2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { formatBRL, formatCents, toCents } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/format";
import { PAYMENT_LABEL, type PaymentMethod } from "@/lib/sales";
import {
  PAY_BADGE,
  RESERVATION_PAYMENT_LABEL,
  RESERVATION_STATUS_LABEL,
  REVERSAL_KIND_LABEL,
  reservationSummary,
  type ReservationStatus,
} from "@/lib/reservations";
import {
  CancelReservationDialog,
  RegisterPaymentDialog,
  ReversePaymentDialog,
} from "@/components/app/ReservationDialogs";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";

export const Route = createFileRoute("/_authenticated/app/reservas_/$id")({
  head: () => ({
    meta: [
      { title: "Reserva — MLI Gestão" },
      { name: "description", content: "Detalhes da reserva, pagamentos e saldo." },
      { property: "og:title", content: "Reserva — MLI Gestão" },
      { property: "og:description", content: "Detalhes da reserva, pagamentos e saldo." },
    ],
  }),
  component: ReservaPage,
});

type Pay = {
  id: string;
  amount: number;
  method: PaymentMethod;
  installments: number | null;
  paid_on: string;
  seller_id: string;
  note: string | null;
  is_deposit: boolean;
  status: string;
  reversal_kind: string | null;
  reversal_reason: string | null;
  reversed_at: string | null;
  sale_id: string | null;
  created_at: string;
};

function ReservaPage() {
  const { id } = Route.useParams();
  const { store, perms } = useStore();
  const qc = useQueryClient();
  const [payOpen, setPayOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reverse, setReverse] = useState<Pay | null>(null);
  const key = ["reservation", id];
  const { data, isLoading } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const [r, p, team] = await Promise.all([
        supabase
          .from("device_reservations")
          .select("*, devices(id,model,storage,color,imei1,status), clients(id,name,whatsapp)")
          .eq("id", id)
          .eq("store_id", store.id)
          .maybeSingle(),
        supabase
          .from("reservation_payments")
          .select("*")
          .eq("reservation_id", id)
          .order("created_at"),
        supabase.from("store_members").select("user_id,email").eq("store_id", store.id),
      ]);
      if (r.error) throw r.error;
      return { res: r.data, payments: (p.data ?? []) as Pay[], team: team.data ?? [] };
    },
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ["reservations"] });
    void qc.invalidateQueries({ queryKey: ["device"] });
  };

  if (isLoading) return <Skeleton className="mx-auto h-64 max-w-4xl" />;
  const r = data?.res;
  if (!r)
    return (
      <p>
        Reserva não encontrada.{" "}
        <Link to="/app/reservas" className="underline">
          Voltar às reservas
        </Link>
      </p>
    );
  const sum = reservationSummary(r.total_amount, data.payments);
  const seller = (uid: string | null) => data.team.find((m) => m.user_id === uid)?.email ?? "—";
  const status = r.status as ReservationStatus;
  const active = status === "ativa";
  const toRefund = status === "cancelada" ? sum.paidCents : 0;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <Link
        to="/app/reservas"
        className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="mr-1 h-4 w-4" />
        Reservas
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">
            {r.devices?.model} {r.devices?.storage}
          </h1>
          <p className="text-sm text-muted-foreground">
            {[r.devices?.color, r.devices?.imei1 ? `IMEI ${r.devices.imei1}` : null]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="text-sm">
            Cliente: {r.clients?.name ?? "não informado"}
            {r.clients?.whatsapp ? ` · ${r.clients.whatsapp}` : ""}
          </p>
          <p className="text-xs text-muted-foreground">
            Reservado em {formatDateTime(r.created_at)} por {seller(r.seller_id)}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          <Badge variant="outline">Reserva: {RESERVATION_STATUS_LABEL[status]}</Badge>
          <Badge variant="secondary" className={PAY_BADGE[sum.status]}>
            {RESERVATION_PAYMENT_LABEL[sum.status]}
          </Badge>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs uppercase tracking-wider text-muted-foreground">
            Valor total do iPhone
          </p>
          <p className="mt-1 text-2xl font-semibold">{formatCents(sum.totalCents)}</p>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Já pago</p>
          <p className="mt-1 text-2xl font-semibold">{formatCents(sum.paidCents)}</p>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Falta pagar</p>
          <p className="mt-1 text-2xl font-semibold">{formatCents(sum.balanceCents)}</p>
        </div>
      </div>

      {toRefund > 0 && (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          Reserva cancelada com {formatCents(toRefund)} pagos pelo cliente. Registre a devolução em
          cada pagamento (Estornar → Devolução ao cliente).
        </p>
      )}
      {status === "convertida" && r.sale_id && (
        <p className="rounded-lg border p-3 text-sm">
          Esta reserva virou venda.{" "}
          <Link to="/app/vendas/$id" params={{ id: r.sale_id }} className="underline">
            Abrir a venda
          </Link>
        </p>
      )}
      {r.notes && <p className="text-sm text-muted-foreground">Observações: {r.notes}</p>}

      {active && perms.registerSales && (
        <div className="flex flex-wrap gap-2">
          {sum.balanceCents > 0 && (
            <Button onClick={() => setPayOpen(true)}>
              <Plus className="mr-1 h-4 w-4" />
              Registrar pagamento
            </Button>
          )}
          <Button asChild variant={sum.balanceCents > 0 ? "outline" : "default"}>
            <Link to="/app/vendas/nova" search={{ reserva: r.id }}>
              <ShoppingCart className="mr-1 h-4 w-4" />
              Finalizar venda
              {sum.balanceCents > 0 ? ` (cobrar ${formatCents(sum.balanceCents)})` : ""}
            </Link>
          </Button>
          <Button variant="outline" onClick={() => setCancelOpen(true)}>
            <Ban className="mr-1 h-4 w-4" />
            Cancelar reserva
          </Button>
        </div>
      )}

      <section className="rounded-xl border bg-card">
        <h2 className="border-b p-4 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Histórico de pagamentos
        </h2>
        {!data.payments.length ? (
          <p className="p-4 text-sm text-muted-foreground">Nenhum pagamento registrado.</p>
        ) : (
          <ul className="divide-y">
            {data.payments.map((p) => (
              <li
                key={p.id}
                className={`flex flex-wrap items-start justify-between gap-3 p-4 ${p.status === "estornado" ? "opacity-70" : ""}`}
              >
                <div className="min-w-0 space-y-0.5 text-sm">
                  <p className="font-medium">
                    <span className={p.status === "estornado" ? "line-through" : ""}>
                      {formatBRL(p.amount)}
                    </span>{" "}
                    · {PAYMENT_LABEL[p.method]}
                    {p.installments ? ` · ${p.installments}x` : ""}
                    {p.is_deposit && (
                      <Badge variant="secondary" className="ml-2">
                        Sinal
                      </Badge>
                    )}
                    {p.status === "estornado" && (
                      <Badge variant="destructive" className="ml-2">
                        Estornado
                      </Badge>
                    )}
                    {p.sale_id && (
                      <Badge variant="outline" className="ml-2">
                        Na venda
                      </Badge>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDate(p.paid_on)} · Vendedor: {seller(p.seller_id)}
                    {p.note ? ` · ${p.note}` : ""}
                  </p>
                  {p.status === "estornado" && (
                    <p className="text-xs text-muted-foreground">
                      {REVERSAL_KIND_LABEL[p.reversal_kind ?? ""] ?? "Estorno"} em{" "}
                      {formatDateTime(p.reversed_at)} · Motivo: {p.reversal_reason}
                    </p>
                  )}
                </div>
                {perms.reversePayments && p.status === "valido" && !p.sale_id && (
                  <Button size="sm" variant="outline" onClick={() => setReverse(p)}>
                    <Undo2 className="mr-1 h-4 w-4" />
                    Estornar
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <RegisterPaymentDialog
        reservationId={r.id}
        balanceCents={sum.balanceCents}
        open={payOpen}
        onOpenChange={setPayOpen}
        onDone={() => {
          setPayOpen(false);
          refresh();
        }}
      />
      <CancelReservationDialog
        reservationId={r.id}
        paidCents={sum.paidCents}
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        onDone={() => {
          setCancelOpen(false);
          refresh();
        }}
      />
      <ReversePaymentDialog
        payment={reverse}
        open={!!reverse}
        onOpenChange={(v) => {
          if (!v) setReverse(null);
        }}
        onDone={() => {
          setReverse(null);
          refresh();
        }}
      />
      <p className="text-xs text-muted-foreground">
        Total pago considera só pagamentos válidos (estornos não contam).{" "}
        {toCents(r.paid_amount) !== sum.paidCents && "Atualizando…"}
      </p>
    </div>
  );
}
