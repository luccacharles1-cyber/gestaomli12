import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Instagram, Search, Send } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { igWindowOpen } from "@/lib/instagram";
import { instagramSend } from "@/lib/instagram.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type Conv = {
  id: string;
  phone: string;
  contact_name: string | null;
  contact_username: string | null;
  client_id: string | null;
  opportunity_id: string | null;
  unread_count: number;
  last_message_at: string | null;
  last_message_preview: string | null;
  last_inbound_at: string | null;
};
const title = (c: Pick<Conv, "contact_name" | "contact_username">) =>
  c.contact_name ?? (c.contact_username ? `@${c.contact_username}` : "Cliente do Instagram");
const hour = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("pt-BR");
};

/** Atendimento › Instagram: DMs da conta conectada nesta loja (mesmas permissões de atendimento do WhatsApp). */
export function InstagramInbox() {
  const { store, member } = useStore();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const convKey = ["ig-conversations", store.id];
  const { data: conn } = useQuery({
    queryKey: ["ig-conn", store.id],
    queryFn: async () =>
      (
        await supabase
          .from("instagram_connections")
          .select("username,status,status_reason,history_note")
          .eq("store_id", store.id)
          .maybeSingle()
      ).data,
  });
  const { data: convs = [] } = useQuery({
    queryKey: convKey,
    refetchInterval: 20_000, // reserva se o Realtime cair
    queryFn: async () =>
      ((
        await supabase
          .from("conversations")
          .select(
            "id,phone,contact_name,contact_username,client_id,opportunity_id,unread_count,last_message_at,last_message_preview,last_inbound_at",
          )
          .eq("store_id", store.id)
          .eq("channel", "instagram")
          .order("last_message_at", { ascending: false, nullsFirst: false })
          .limit(300)
      ).data ?? []) as Conv[],
  });
  useEffect(() => {
    const ch = supabase
      .channel(`ig-${store.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversations", filter: `store_id=eq.${store.id}` },
        () => qc.invalidateQueries({ queryKey: convKey }),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "messages", filter: `store_id=eq.${store.id}` },
        () => qc.invalidateQueries({ queryKey: ["ig-messages"] }),
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          void qc.invalidateQueries({ queryKey: convKey });
          void qc.invalidateQueries({ queryKey: ["ig-messages"] });
        }
      });
    return () => {
      void supabase.removeChannel(ch);
    };
  }, [store.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const term = q.trim().toLowerCase().replace(/^@/, "");
  const list = convs.filter(
    (c) =>
      (!unreadOnly || c.unread_count > 0) &&
      (!term ||
        (c.contact_name ?? "").toLowerCase().includes(term) ||
        (c.contact_username ?? "").toLowerCase().includes(term)),
  );
  const current = convs.find((c) => c.id === sel) ?? null;
  const isOwner = member.role === "owner";

  return (
    <div className="space-y-3">
      {!conn || conn.status === "desconectado" ? (
        <p className="rounded-lg border p-3 text-sm">
          Instagram ainda não conectado nesta loja.{" "}
          {isOwner && (
            <Link to="/app/configuracoes" className="underline">
              Conectar em Configurações → Integrações
            </Link>
          )}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          <Instagram className="mr-1 inline h-3 w-3" />@{conn.username ?? "conta conectada"}
          {conn.status !== "conectado" && (
            <span className="text-destructive">
              {" "}
              · {conn.status_reason ?? "Conexão com problema"}
            </span>
          )}
          {conn.history_note && <span> · {conn.history_note}</span>}
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-[320px_1fr]">
        <div className={`rounded-xl border bg-card ${current ? "hidden md:block" : ""}`}>
          <div className="space-y-2 border-b p-2">
            <div className="relative">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="pl-8"
                placeholder="Buscar nome ou @"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={unreadOnly} onCheckedChange={(v) => setUnreadOnly(v === true)} />
              Só não lidas
            </label>
          </div>
          <ul className="max-h-[70vh] divide-y overflow-y-auto">
            {list.map((c) => (
              <li key={c.id}>
                <button
                  className={`w-full p-3 text-left hover:bg-muted ${sel === c.id ? "bg-muted" : ""}`}
                  onClick={() => setSel(c.id)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{title(c)}</span>
                    <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                      {hour(c.last_message_at)}
                      {c.unread_count > 0 && <Badge>{c.unread_count}</Badge>}
                    </span>
                  </div>
                  {c.contact_name && c.contact_username && (
                    <p className="truncate text-xs text-muted-foreground">@{c.contact_username}</p>
                  )}
                  <p className="truncate text-xs text-muted-foreground">
                    {c.last_message_preview ?? "—"}
                  </p>
                </button>
              </li>
            ))}
            {!list.length && (
              <li className="p-4 text-sm text-muted-foreground">
                {convs.length
                  ? "Nenhuma conversa com esse filtro."
                  : "Nenhuma conversa ainda. Elas aparecem quando um cliente envia uma DM para a conta conectada."}
              </li>
            )}
          </ul>
        </div>
        {current ? (
          <Chat key={current.id} conv={current} onBack={() => setSel(null)} />
        ) : (
          <div className="hidden place-items-center rounded-xl border p-8 text-sm text-muted-foreground md:grid">
            Selecione uma conversa.
          </div>
        )}
      </div>
    </div>
  );
}

function Chat({ conv, onBack }: { conv: Conv; onBack: () => void }) {
  const { store } = useStore();
  const qc = useQueryClient();
  const send = useServerFn(instagramSend);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const key = ["ig-messages", conv.id];
  const { data: msgs = [] } = useQuery({
    queryKey: key,
    refetchInterval: 20_000,
    queryFn: async () =>
      (
        await supabase
          .from("messages")
          .select("id,direction,type,body,status,sent_by,created_at,edited_at")
          .eq("conversation_id", conv.id)
          .order("created_at")
          .limit(500)
      ).data ?? [],
  });
  const { data: team = [] } = useQuery({
    queryKey: ["team-names", store.id],
    staleTime: 300_000,
    queryFn: async () =>
      (await supabase.from("store_members").select("user_id,email").eq("store_id", store.id))
        .data ?? [],
  });
  const seller = (id: string | null) => team.find((m) => m.user_id === id)?.email ?? "Equipe";
  const open = igWindowOpen(conv.last_inbound_at);
  useEffect(() => {
    bottom.current?.scrollIntoView();
  }, [msgs.length]);
  useEffect(() => {
    if (conv.unread_count > 0)
      void supabase
        .from("conversations")
        .update({ unread_count: 0 })
        .eq("id", conv.id)
        .then(() => qc.invalidateQueries({ queryKey: ["ig-conversations", store.id] }));
  }, [conv.id, conv.unread_count]); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setLastError(null);
    try {
      await send({
        data: {
          storeId: store.id,
          conversationId: conv.id,
          clientToken: crypto.randomUUID(),
          text: body,
        },
      });
      setText(""); // só apaga o texto quando a Meta aceitou
    } catch (err) {
      const m = err instanceof Error ? err.message : "Não foi possível enviar.";
      setLastError(m);
      toast.error(m);
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ["ig-conversations", store.id] });
    }
  }

  return (
    <div className="flex min-h-[70vh] flex-col rounded-xl border bg-card">
      <div className="space-y-2 border-b p-3">
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" className="md:hidden" onClick={onBack}>
            ←
          </Button>
          <p className="font-semibold">{title(conv)}</p>
          {conv.contact_username && conv.contact_name && (
            <span className="text-xs text-muted-foreground">@{conv.contact_username}</span>
          )}
        </div>
        <LeadLinks conv={conv} />
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-3" style={{ maxHeight: "55vh" }}>
        {msgs.map((m) => (
          <div
            key={m.id}
            className={`max-w-[80%] rounded-lg px-3 py-2 text-sm ${m.direction === "out" ? "ml-auto bg-primary text-primary-foreground" : "bg-muted"}`}
          >
            {m.body ? (
              <p className="whitespace-pre-wrap">{m.body}</p>
            ) : (
              <p className="italic opacity-80">
                [{m.type}] Abra no app do Instagram para ver este conteúdo.
              </p>
            )}
            <p className="mt-1 text-[10px] opacity-75">
              {new Date(m.created_at).toLocaleString("pt-BR")}
              {m.direction === "out" && (
                <> · {m.sent_by ? seller(m.sent_by) : "pelo app do Instagram"}</>
              )}
              {m.edited_at && <> · editada</>}
            </p>
          </div>
        ))}
        {!msgs.length && (
          <p className="text-sm text-muted-foreground">
            Sem mensagens carregadas. A Meta só libera as 20 mensagens mais recentes de cada
            conversa no histórico.
          </p>
        )}
        <div ref={bottom} />
      </div>
      {open ? (
        <form onSubmit={submit} className="space-y-1 border-t p-2">
          {lastError && (
            <p role="alert" className="px-1 text-xs text-destructive">
              {lastError}
            </p>
          )}
          <div className="flex items-end gap-2">
            <Textarea
              rows={2}
              className="flex-1"
              maxLength={1000}
              placeholder="Escreva a resposta"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) void submit(e);
              }}
            />
            <Button disabled={busy || !text.trim()} aria-label="Enviar">
              <Send className="h-4 w-4" />
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-1 border-t bg-muted/40 p-3 text-sm">
          <p className="font-medium">Fora da janela de 24 horas.</p>
          <p className="text-xs text-muted-foreground">
            Pelas regras da Meta, a loja só pode responder até 24 horas depois da última mensagem do
            cliente. Quando ele escrever de novo, a resposta volta a ser liberada.
          </p>
        </div>
      )}
    </div>
  );
}

/** Vincula a conversa a um lead existente ou cria um (cliente com origem "Instagram" + card em Novo contato). */
function LeadLinks({ conv }: { conv: Conv }) {
  const { store, userId } = useStore();
  const qc = useQueryClient();
  const [find, setFind] = useState("");
  const { data } = useQuery({
    queryKey: ["ig-lead", conv.id, conv.client_id],
    queryFn: async () => {
      const [clients, opps] = await Promise.all([
        supabase
          .from("clients")
          .select("id,name,instagram_id,instagram_username")
          .eq("store_id", store.id)
          .order("created_at", { ascending: false })
          .limit(2000),
        conv.client_id
          ? supabase
              .from("opportunities")
              .select("id,desired_model,stage")
              .eq("store_id", store.id)
              .eq("client_id", conv.client_id)
              .order("created_at", { ascending: false })
          : Promise.resolve({
              data: [] as { id: string; desired_model: string | null; stage: string }[],
            }),
      ]);
      return { clients: clients.data ?? [], opps: opps.data ?? [] };
    },
  });
  const sameIg = data?.clients.find((c) => c.instagram_id === conv.phone);
  const linked = data?.clients.find((c) => c.id === conv.client_id);
  const matches = useMemo(() => {
    const t = find.trim().toLowerCase().replace(/^@/, "");
    return t.length < 2
      ? []
      : (data?.clients ?? [])
          .filter(
            (c) =>
              c.name.toLowerCase().includes(t) ||
              (c.instagram_username ?? "").toLowerCase().includes(t),
          )
          .slice(0, 6);
  }, [find, data]);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["ig-conversations", store.id] });
    void qc.invalidateQueries({ queryKey: ["ig-lead", conv.id] });
  };

  async function link(clientId: string, alsoIg: boolean) {
    const { error } = await supabase
      .from("conversations")
      .update({ client_id: clientId })
      .eq("id", conv.id);
    if (error) {
      toast.error(error.message);
      return;
    }
    if (alsoIg)
      await supabase
        .from("clients")
        .update({ instagram_id: conv.phone, instagram_username: conv.contact_username })
        .eq("id", clientId)
        .is("instagram_id", null);
    toast.success("Conversa vinculada ao lead.");
    setFind("");
    refresh();
  }
  async function createLead() {
    if (sameIg) {
      await link(sameIg.id, false);
      return;
    }
    const { data: c, error } = await supabase
      .from("clients")
      .insert({
        store_id: store.id,
        name:
          conv.contact_name ??
          (conv.contact_username ? `@${conv.contact_username}` : "Cliente do Instagram"),
        origin: "Instagram",
        instagram_id: conv.phone,
        instagram_username: conv.contact_username,
        notes: "Lead criado a partir do Instagram Direct.",
      })
      .select("id")
      .single();
    if (error) {
      toast.error(
        error.code === "23505"
          ? "Já existe um cliente com este Instagram nesta loja."
          : error.message,
      );
      return;
    }
    const { data: o } = await supabase
      .from("opportunities")
      .insert({
        store_id: store.id,
        client_id: c.id,
        owner_id: userId,
        stage: "novo",
        notes: "Criada a partir do Atendimento (Instagram)",
      })
      .select("id")
      .single();
    await supabase
      .from("conversations")
      .update({ client_id: c.id, ...(o ? { opportunity_id: o.id } : {}) })
      .eq("id", conv.id);
    toast.success("Lead criado em Novo contato.");
    refresh();
  }

  if (conv.client_id) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant="secondary">Lead: {linked?.name ?? "vinculado"}</Badge>
        <Select
          value={conv.opportunity_id ?? "none"}
          onValueChange={async (v) => {
            await supabase
              .from("conversations")
              .update({ opportunity_id: v === "none" ? null : v })
              .eq("id", conv.id);
            refresh();
          }}
        >
          <SelectTrigger className="h-8 w-56">
            <SelectValue placeholder="Oportunidade" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Sem oportunidade</SelectItem>
            {data?.opps.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.desired_model ?? "Oportunidade"} · {o.stage}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {sameIg ? (
        <Button size="sm" variant="outline" onClick={() => void link(sameIg.id, false)}>
          Vincular {sameIg.name} (mesmo Instagram)
        </Button>
      ) : (
        <Button size="sm" variant="outline" onClick={() => void createLead()}>
          Criar lead
        </Button>
      )}
      <div className="relative">
        <Input
          className="h-8 w-56"
          placeholder="Vincular a um lead existente…"
          value={find}
          onChange={(e) => setFind(e.target.value)}
        />
        {!!matches.length && (
          <ul className="absolute z-10 mt-1 w-64 rounded-md border bg-popover shadow">
            {matches.map((c) => (
              <li key={c.id}>
                <button
                  className="w-full px-3 py-2 text-left hover:bg-muted"
                  onClick={() => void link(c.id, !c.instagram_id)}
                >
                  {c.name}
                  {c.instagram_username ? ` · @${c.instagram_username}` : ""}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
