import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { useStore } from "@/lib/store-context";
import { fiscalList } from "@/lib/fiscal.functions";
import {
  DELIVERY_STATUS_LABEL,
  FISCAL_STATUS_LABEL,
  type DeliveryStatus,
  type FiscalStatus,
} from "@/lib/fiscal";
import { formatBRL } from "@/lib/money";
import { formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/app/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export const Route = createFileRoute("/_authenticated/app/notas-fiscais")({
  head: () => ({
    meta: [
      { title: "Notas fiscais — MLI Gestão" },
      { name: "description", content: "NFC-e emitidas pela loja, situação fiscal e envios." },
      { property: "og:title", content: "Notas fiscais — MLI Gestão" },
      {
        property: "og:description",
        content: "NFC-e emitidas pela loja, situação fiscal e envios.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: NotasFiscais,
});

const STATUS_FILTERS: Array<[string, string]> = [
  ["todas", "Todas"],
  ...(Object.entries(FISCAL_STATUS_LABEL).filter(([k]) => k !== "nao_emitida") as Array<
    [string, string]
  >),
];
const deliveryText = (s: DeliveryStatus | null) => (s ? DELIVERY_STATUS_LABEL[s] : "Não enviado");

function NotasFiscais() {
  const { store, perms } = useStore();
  const list = useServerFn(fiscalList);
  const [status, setStatus] = useState("todas");
  const [environment, setEnvironment] = useState("todos");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [number, setNumber] = useState("");
  const allowed = perms.registerSales || perms.viewContracts;
  const q = useQuery({
    queryKey: ["fiscal-list", store.id, status, environment, from, to, number],
    enabled: allowed,
    queryFn: () =>
      list({
        data: {
          storeId: store.id,
          status: status as "todas",
          environment: environment as "todos",
          from: from || null,
          to: to || null,
          number: /^\d+$/.test(number) ? Number(number) : null,
        },
      }),
  });
  if (!allowed)
    return (
      <div className="mx-auto max-w-5xl">
        <PageHeader title="Notas fiscais" />
        <p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
          Você não tem permissão para ver notas fiscais. Peça ao proprietário para liberar o acesso.
        </p>
      </div>
    );
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader
        title="Notas fiscais"
        subtitle="NFC-e emitidas a partir das vendas. A emissão, a consulta e o envio ficam na página de cada venda."
      />
      <div className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-5">
        <div className="space-y-1">
          <Label>Situação</Label>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger aria-label="Situação">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_FILTERS.map(([k, v]) => (
                <SelectItem key={k} value={k}>
                  {v}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Ambiente</Label>
          <Select value={environment} onValueChange={setEnvironment}>
            <SelectTrigger aria-label="Ambiente">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos</SelectItem>
              <SelectItem value="producao">Produção</SelectItem>
              <SelectItem value="homologacao">Homologação</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="nf-from">De</Label>
          <Input id="nf-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="nf-to">Até</Label>
          <Input id="nf-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="nf-num">Número</Label>
          <Input
            id="nf-num"
            inputMode="numeric"
            value={number}
            onChange={(e) => setNumber(e.target.value.replace(/\D/g, ""))}
          />
        </div>
      </div>
      {q.error ? (
        <p role="alert" className="text-sm text-destructive">
          Não foi possível carregar as notas fiscais.
        </p>
      ) : q.isLoading ? (
        <p className="text-sm">Carregando…</p>
      ) : !q.data?.length ? (
        <p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
          Nenhuma nota fiscal encontrada.
        </p>
      ) : (
        <ul className="space-y-2">
          {q.data.map((d) => (
            <li key={d.id} className="rounded-xl border bg-card p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {d.numero != null
                    ? `NFC-e nº ${d.numero} · série ${d.serie ?? "—"}`
                    : "NFC-e sem número"}{" "}
                  ·{" "}
                  <Link
                    to="/app/vendas/$id"
                    params={{ id: d.sale_id }}
                    className="text-primary underline"
                  >
                    Venda nº {d.saleNumber ?? "—"}
                  </Link>
                </p>
                <div className="flex flex-wrap gap-2">
                  <Badge
                    variant={
                      d.status === "autorizada"
                        ? "default"
                        : d.status === "rejeitada" || d.status === "denegada"
                          ? "destructive"
                          : "secondary"
                    }
                  >
                    {FISCAL_STATUS_LABEL[d.status as FiscalStatus]}
                  </Badge>
                  {d.environment === "homologacao" && <Badge variant="outline">Homologação</Badge>}
                </div>
              </div>
              <p className="mt-1 text-muted-foreground">
                {d.clientName ?? "Consumidor não identificado"} ·{" "}
                {formatDateTime(d.authorized_at ?? d.created_at)} · {formatBRL(d.total)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                WhatsApp: {deliveryText(d.delivery.whatsapp)} · E-mail:{" "}
                {deliveryText(d.delivery.email)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
