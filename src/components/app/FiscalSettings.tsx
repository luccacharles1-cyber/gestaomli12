import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import {
  fiscalOverview,
  fiscalSaveAccessoryRule,
  fiscalSaveCredentials,
  fiscalSaveRule,
  fiscalSaveSettings,
} from "@/lib/fiscal.functions";
import {
  CRT_LABEL,
  CSOSN_OPTIONS,
  CST_OPTIONS,
  ENVIRONMENT_LABEL,
  ITEM_KIND_LABEL,
  UFS,
  type FiscalEnvironment,
  type FiscalRule,
  type ItemKind,
  type StoredFiscalSettings,
} from "@/lib/fiscal";
import { PendencyList } from "@/components/app/FiscalSection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const errMsg = (e: unknown) =>
  e instanceof Error ? e.message : "Não foi possível concluir agora. Tente de novo.";
const Fld = ({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string | undefined;
}) => (
  <div className="space-y-1">
    <Label>{label}</Label>
    {children}
    {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
  </div>
);
const Box = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-4 rounded-xl border bg-card p-5">
    <h3 className="font-semibold">{title}</h3>
    {children}
  </section>
);

type Form = Omit<StoredFiscalSettings, "updated_at" | "consumer_id_threshold"> & {
  consumer_id_threshold: string;
  recipients: string;
};
const empty: Form = {
  legal_name: "",
  trade_name: "",
  cnpj: "",
  ie: "",
  crt: null,
  street: "",
  street_number: "",
  complement: "",
  district: "",
  city: "",
  city_ibge: "",
  uf: "",
  cep: "",
  phone: "",
  provider: null,
  environment: "homologacao",
  serie: 1,
  consumer_id_threshold: "",
  cancel_window_minutes: 30,
  pix_tpag: null,
  auto_send_whatsapp: false,
  auto_send_email: false,
  whatsapp_template_name: "",
  whatsapp_template_lang: "pt_BR",
  homolog_recipients: [],
  recipients: "",
};

export function FiscalSettings() {
  const { store, member, perms } = useStore();
  const owner = member.role === "owner";
  const overview = useServerFn(fiscalOverview);
  const q = useQuery({
    queryKey: ["fiscal-overview", store.id],
    enabled: perms.registerSales || perms.viewContracts,
    queryFn: () => overview({ data: { storeId: store.id } }),
  });
  if (!(perms.registerSales || perms.viewContracts))
    return (
      <p className="text-sm text-muted-foreground">Sem permissão para ver a configuração fiscal.</p>
    );
  if (q.isLoading) return <p className="text-sm">Carregando…</p>;
  if (q.error || !q.data)
    return (
      <p role="alert" className="text-sm text-destructive">
        {errMsg(q.error)}
      </p>
    );
  const d = q.data;
  return (
    <div className="space-y-4">
      <Box title="Situação da emissão de NFC-e">
        {!d.encryptionReady && (
          <p className="text-sm text-destructive">
            O servidor ainda não tem a chave de cifragem fiscal (FISCAL_ENCRYPTION_KEY). Sem ela,
            nenhuma credencial pode ser cadastrada.
          </p>
        )}
        {d.pendencies.length ? (
          <>
            <p className="text-sm">A emissão fica bloqueada até resolver:</p>
            <PendencyList items={d.pendencies} />
          </>
        ) : (
          <p className="text-sm">
            Configuração completa para o ambiente{" "}
            {d.settings ? ENVIRONMENT_LABEL[d.settings.environment] : "—"}. Ainda assim, valide em
            homologação antes de usar produção.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Cada loja usa o próprio emitente, certificado e credenciais. Nada é copiado de outra loja.
          Classificação fiscal e tributação devem ser confirmadas pelo contador da loja.
        </p>
        {!owner && (
          <p className="text-sm text-muted-foreground">
            Somente o proprietário altera a configuração fiscal.
          </p>
        )}
      </Box>
      <SettingsForm initial={d.settings} providers={d.providers} owner={owner} />
      {d.settings && (
        <CredentialsForm
          owner={owner}
          status={d.credentialStatus}
          needs={d.providerNeeds}
          current={d.settings.environment}
          encryptionReady={d.encryptionReady}
        />
      )}
      <RulesForm owner={owner} rules={d.rules} crt={d.settings?.crt ?? null} />
      <AccessoryRules owner={owner} overrides={d.accessoryRules} crt={d.settings?.crt ?? null} />
    </div>
  );
}

function SettingsForm({
  initial,
  providers,
  owner,
}: {
  initial: StoredFiscalSettings | null;
  providers: Array<{ id: string; label: string }>;
  owner: boolean;
}) {
  const { store } = useStore();
  const qc = useQueryClient();
  const save = useServerFn(fiscalSaveSettings);
  const [f, setF] = useState<Form>(empty);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!initial) return;
    const str = (v: string | null | undefined) => v ?? "";
    setF({
      ...empty,
      ...initial,
      legal_name: str(initial.legal_name),
      trade_name: str(initial.trade_name),
      cnpj: str(initial.cnpj),
      ie: str(initial.ie),
      street: str(initial.street),
      street_number: str(initial.street_number),
      complement: str(initial.complement),
      district: str(initial.district),
      city: str(initial.city),
      city_ibge: str(initial.city_ibge),
      uf: str(initial.uf),
      cep: str(initial.cep),
      phone: str(initial.phone),
      whatsapp_template_name: str(initial.whatsapp_template_name),
      consumer_id_threshold:
        initial.consumer_id_threshold == null ? "" : String(initial.consumer_id_threshold),
      recipients: (initial.homolog_recipients ?? []).join("\n"),
    });
  }, [initial]);
  const set = (k: keyof Form) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  const n = (v: string | null) => (v && v.trim() ? v.trim() : null);

  async function submit() {
    if (
      f.environment === "producao" &&
      initial?.environment !== "producao" &&
      !window.confirm(
        "Mudar para PRODUÇÃO: as próximas notas terão valor fiscal. Confirma que a loja já validou a emissão em homologação?",
      )
    )
      return;
    setBusy(true);
    try {
      await save({
        data: {
          storeId: store.id,
          settings: {
            legal_name: n(f.legal_name),
            trade_name: n(f.trade_name),
            cnpj: n(f.cnpj),
            ie: n(f.ie),
            crt: f.crt,
            street: n(f.street),
            street_number: n(f.street_number),
            complement: n(f.complement),
            district: n(f.district),
            city: n(f.city),
            city_ibge: n(f.city_ibge),
            uf: n(f.uf),
            cep: n(f.cep),
            phone: n(f.phone),
            provider: f.provider,
            environment: f.environment,
            serie: Number(f.serie) || 0,
            consumer_id_threshold: n(f.consumer_id_threshold.replace(/\./g, "").replace(",", ".")),
            cancel_window_minutes: Number(f.cancel_window_minutes) || 30,
            pix_tpag: f.pix_tpag,
            auto_send_whatsapp: f.auto_send_whatsapp,
            auto_send_email: false,
            whatsapp_template_name: n(f.whatsapp_template_name),
            whatsapp_template_lang: f.whatsapp_template_lang || "pt_BR",
            homolog_recipients: f.recipients
              .split(/[\n,;]+/)
              .map((x) => x.trim())
              .filter(Boolean)
              .slice(0, 10),
          },
        },
      });
      toast.success("Configuração fiscal salva.");
      await qc.invalidateQueries({ queryKey: ["fiscal-overview", store.id] });
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset disabled={!owner || busy} className="space-y-4">
      <Box title="Emitente">
        <div className="grid gap-4 sm:grid-cols-2">
          <Fld label="Razão social">
            <Input value={f.legal_name ?? ""} onChange={set("legal_name")} />
          </Fld>
          <Fld label="Nome fantasia">
            <Input value={f.trade_name ?? ""} onChange={set("trade_name")} />
          </Fld>
          <Fld label="CNPJ">
            <Input value={f.cnpj ?? ""} onChange={set("cnpj")} inputMode="numeric" />
          </Fld>
          <Fld label="Inscrição estadual">
            <Input value={f.ie ?? ""} onChange={set("ie")} />
          </Fld>
          <Fld label="Regime tributário (CRT)">
            <Select
              value={f.crt ? String(f.crt) : ""}
              onValueChange={(v) => setF({ ...f, crt: Number(v) })}
            >
              <SelectTrigger aria-label="CRT">
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(CRT_LABEL).map(([k, v]) => (
                  <SelectItem key={k} value={k}>
                    {k} — {v}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Fld>
          <Fld label="Telefone">
            <Input value={f.phone ?? ""} onChange={set("phone")} />
          </Fld>
          <Fld label="Logradouro">
            <Input value={f.street ?? ""} onChange={set("street")} />
          </Fld>
          <Fld label="Número">
            <Input value={f.street_number ?? ""} onChange={set("street_number")} />
          </Fld>
          <Fld label="Complemento">
            <Input value={f.complement ?? ""} onChange={set("complement")} />
          </Fld>
          <Fld label="Bairro">
            <Input value={f.district ?? ""} onChange={set("district")} />
          </Fld>
          <Fld label="Município">
            <Input value={f.city ?? ""} onChange={set("city")} />
          </Fld>
          <Fld label="Código IBGE do município" hint="7 dígitos (tabela do IBGE).">
            <Input
              value={f.city_ibge ?? ""}
              onChange={set("city_ibge")}
              inputMode="numeric"
              maxLength={7}
            />
          </Fld>
          <Fld label="UF">
            <Select value={f.uf ?? ""} onValueChange={(v) => setF({ ...f, uf: v })}>
              <SelectTrigger aria-label="UF">
                <SelectValue placeholder="UF" />
              </SelectTrigger>
              <SelectContent>
                {UFS.map((u) => (
                  <SelectItem key={u} value={u}>
                    {u}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Fld>
          <Fld label="CEP">
            <Input value={f.cep ?? ""} onChange={set("cep")} inputMode="numeric" />
          </Fld>
        </div>
      </Box>
      <Box title="Provedor, ambiente e numeração">
        <div className="grid gap-4 sm:grid-cols-2">
          <Fld
            label="Provedor fiscal"
            hint={
              providers.length
                ? undefined
                : "Nenhum provedor fiscal integrado ao Gestão MLI ainda (escolha pendente). A emissão fica bloqueada."
            }
          >
            <Select
              value={f.provider ?? ""}
              onValueChange={(v) => setF({ ...f, provider: v || null })}
              disabled={!providers.length}
            >
              <SelectTrigger aria-label="Provedor">
                <SelectValue placeholder={providers.length ? "Selecione" : "Nenhum disponível"} />
              </SelectTrigger>
              <SelectContent>
                {providers.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Fld>
          <Fld label="Ambiente">
            <Select
              value={f.environment}
              onValueChange={(v) => setF({ ...f, environment: v as FiscalEnvironment })}
            >
              <SelectTrigger aria-label="Ambiente">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(ENVIRONMENT_LABEL) as FiscalEnvironment[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {ENVIRONMENT_LABEL[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Fld>
          <Fld
            label="Série da NFC-e"
            hint="A numeração é controlada pelo provedor/Sefaz para esta série."
          >
            <Input
              type="number"
              min={0}
              max={999}
              value={f.serie}
              onChange={(e) => setF({ ...f, serie: Number(e.target.value) })}
            />
          </Fld>
          <Fld
            label="Identificar o consumidor a partir de (R$)"
            hint="Valor definido pela sua UF. Confirme com o contador ou a Sefaz; sem esse valor a emissão fica bloqueada."
          >
            <Input
              value={f.consumer_id_threshold}
              onChange={set("consumer_id_threshold")}
              inputMode="decimal"
              placeholder="ex.: 10.000,00"
            />
          </Fld>
          <Fld
            label="Prazo de cancelamento (minutos)"
            hint="Máximo nacional de 30 minutos; algumas UFs podem ter regra própria."
          >
            <Input
              type="number"
              min={1}
              max={30}
              value={f.cancel_window_minutes}
              onChange={(e) => setF({ ...f, cancel_window_minutes: Number(e.target.value) })}
            />
          </Fld>
          <Fld
            label="Forma de pagamento PIX na nota"
            hint="17 = PIX dinâmico (QR gerado por venda), 20 = PIX estático (chave/QR fixo)."
          >
            <Select
              value={f.pix_tpag ?? ""}
              onValueChange={(v) => setF({ ...f, pix_tpag: v as "17" | "20" })}
            >
              <SelectTrigger aria-label="PIX">
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="17">17 — PIX dinâmico</SelectItem>
                <SelectItem value="20">20 — PIX estático</SelectItem>
              </SelectContent>
            </Select>
          </Fld>
        </div>
      </Box>
      <Box title="Envio ao cliente">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={f.auto_send_whatsapp}
            onCheckedChange={(v) => setF({ ...f, auto_send_whatsapp: v === true })}
          />
          Enviar automaticamente por WhatsApp depois da autorização (só em produção e para clientes
          com WhatsApp no cadastro)
        </label>
        <p className="text-xs text-muted-foreground">
          E-mail: pendente — nenhum serviço de e-mail está integrado ao Gestão MLI.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Fld
            label="Modelo aprovado do WhatsApp (nome)"
            hint="Usado fora da janela de 24 h. Variáveis: {{1}} nome, {{2}} loja, {{3}} venda, {{4}} valor, {{5}} link."
          >
            <Input
              value={f.whatsapp_template_name ?? ""}
              onChange={set("whatsapp_template_name")}
            />
          </Fld>
          <Fld label="Idioma do modelo">
            <Input value={f.whatsapp_template_lang} onChange={set("whatsapp_template_lang")} />
          </Fld>
        </div>
        <Fld
          label="Destinatários de teste (homologação)"
          hint="Até 10 telefones ou e-mails, um por linha. Notas de homologação só podem ir para eles."
        >
          <Textarea
            rows={3}
            value={f.recipients}
            onChange={(e) => setF({ ...f, recipients: e.target.value })}
          />
        </Fld>
      </Box>
      {owner && (
        <Button onClick={() => void submit()} disabled={busy}>
          {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Salvar configuração fiscal
        </Button>
      )}
    </fieldset>
  );
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("Não foi possível ler o arquivo."));
    r.readAsDataURL(file);
  });
}

function CredentialsForm({
  owner,
  status,
  needs,
  current,
  encryptionReady,
}: {
  owner: boolean;
  status: Partial<
    Record<
      FiscalEnvironment,
      {
        has_token: boolean;
        token_last4: string | null;
        has_certificate: boolean;
        certificate_valid_until: string | null;
        has_csc: boolean;
        csc_id: string | null;
        has_webhook_secret: boolean;
      }
    >
  >;
  needs: { token: boolean; certificate: boolean; csc: boolean } | null;
  current: FiscalEnvironment;
  encryptionReady: boolean;
}) {
  const { store } = useStore();
  const qc = useQueryClient();
  const saveCred = useServerFn(fiscalSaveCredentials);
  const [env, setEnv] = useState<FiscalEnvironment>(current);
  const [token, setToken] = useState("");
  const [pfx, setPfx] = useState<File | null>(null);
  const [pfxPass, setPfxPass] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [cscId, setCscId] = useState("");
  const [csc, setCsc] = useState("");
  const [whSecret, setWhSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const st = status[env];

  async function submit(clear: Array<"token" | "certificate" | "csc" | "webhookSecret"> = []) {
    setBusy(true);
    try {
      const data: Parameters<typeof saveCred>[0]["data"] = {
        storeId: store.id,
        environment: env,
        clear,
      };
      if (token.trim()) data.token = token.trim();
      if (pfx) {
        if (!pfxPass || !validUntil)
          throw new Error("Informe a senha e a validade do certificado.");
        data.certificate = { pfxBase64: await readBase64(pfx), password: pfxPass, validUntil };
      }
      if (csc.trim() || cscId.trim()) data.csc = { id: cscId.trim(), value: csc.trim() };
      if (whSecret.trim()) data.webhookSecret = whSecret.trim();
      await saveCred({ data });
      setToken("");
      setPfx(null);
      setPfxPass("");
      setValidUntil("");
      setCsc("");
      setCscId("");
      setWhSecret("");
      toast.success("Credenciais salvas (cifradas). Elas não podem ser exibidas de novo.");
      await qc.invalidateQueries({ queryKey: ["fiscal-overview", store.id] });
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  const tag = (ok: boolean, extra?: string | null) => (
    <Badge variant={ok ? "default" : "outline"}>
      {ok ? `Cadastrado${extra ? ` · ${extra}` : ""}` : "Não cadastrado"}
    </Badge>
  );

  return (
    <Box title="Credenciais do provedor e da Sefaz">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>Ambiente:</span>
        {(["homologacao", "producao"] as const).map((e) => (
          <Button
            key={e}
            size="sm"
            variant={env === e ? "default" : "outline"}
            onClick={() => setEnv(e)}
            type="button"
          >
            {ENVIRONMENT_LABEL[e]}
          </Button>
        ))}
      </div>
      {!needs && (
        <p className="text-sm text-muted-foreground">
          Escolha um provedor integrado para saber quais credenciais ele exige.
        </p>
      )}
      <ul className="space-y-1 text-sm">
        <li>
          Token/chave do provedor {needs?.token === false ? "(não exigido)" : ""}:{" "}
          {tag(!!st?.has_token, st?.token_last4 ? `final ${st.token_last4}` : null)}
        </li>
        <li>
          Certificado A1 {needs?.certificate === false ? "(não exigido)" : ""}:{" "}
          {tag(
            !!st?.has_certificate,
            st?.certificate_valid_until
              ? `válido até ${st.certificate_valid_until.split("-").reverse().join("/")}`
              : null,
          )}
        </li>
        <li>
          CSC {needs?.csc === false ? "(não exigido)" : ""}:{" "}
          {tag(!!st?.has_csc, st?.csc_id ? `id ${st.csc_id}` : null)}
        </li>
        <li>Segredo do webhook: {tag(!!st?.has_webhook_secret)}</li>
      </ul>
      {owner && encryptionReady && (
        <fieldset disabled={busy} className="space-y-4">
          <p className="text-xs text-muted-foreground">
            Os valores são cifrados no servidor e nunca voltam para a tela. Para trocar, cadastre de
            novo.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Fld label="Token/chave do provedor">
              <Input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </Fld>
            <Fld label="Segredo do webhook do provedor">
              <Input
                type="password"
                autoComplete="off"
                value={whSecret}
                onChange={(e) => setWhSecret(e.target.value)}
              />
            </Fld>
            <Fld label="Certificado A1 (.pfx/.p12)">
              <Input
                type="file"
                accept=".pfx,.p12,application/x-pkcs12"
                onChange={(e) => setPfx(e.target.files?.[0] ?? null)}
              />
            </Fld>
            <Fld label="Senha do certificado">
              <Input
                type="password"
                autoComplete="off"
                value={pfxPass}
                onChange={(e) => setPfxPass(e.target.value)}
              />
            </Fld>
            <Fld
              label="Validade do certificado"
              hint="Como consta no certificado; o aviso de vencimento usa esta data."
            >
              <Input
                type="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
              />
            </Fld>
            <Fld label="Id do CSC (token)">
              <Input inputMode="numeric" value={cscId} onChange={(e) => setCscId(e.target.value)} />
            </Fld>
            <Fld label="CSC (código de segurança do contribuinte)">
              <Input
                type="password"
                autoComplete="off"
                value={csc}
                onChange={(e) => setCsc(e.target.value)}
              />
            </Fld>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void submit()}>
              {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Salvar credenciais
            </Button>
            {st?.has_token && (
              <Button type="button" variant="outline" onClick={() => void submit(["token"])}>
                Remover token
              </Button>
            )}
            {st?.has_certificate && (
              <Button type="button" variant="outline" onClick={() => void submit(["certificate"])}>
                Remover certificado
              </Button>
            )}
            {st?.has_csc && (
              <Button type="button" variant="outline" onClick={() => void submit(["csc"])}>
                Remover CSC
              </Button>
            )}
          </div>
        </fieldset>
      )}
    </Box>
  );
}

type RuleForm = Record<keyof Omit<FiscalRule, "validated_at" | "origem">, string> & {
  origem: string;
};
const toForm = (r: Partial<FiscalRule> | null | undefined): RuleForm => ({
  ncm: r?.ncm ?? "",
  cest: r?.cest ?? "",
  origem: r?.origem == null ? "" : String(r.origem),
  cfop: r?.cfop ?? "",
  cst_icms: r?.cst_icms ?? "",
  icms_aliquota: r?.icms_aliquota == null ? "" : String(r.icms_aliquota),
  pis_cst: r?.pis_cst ?? "",
  cofins_cst: r?.cofins_cst ?? "",
  ibscbs_cst: r?.ibscbs_cst ?? "",
  ibscbs_class: r?.ibscbs_class ?? "",
  unidade: r?.unidade ?? "UN",
  gtin: r?.gtin ?? "",
});
const fromForm = (f: RuleForm) => {
  const n = (v: string) => (v.trim() ? v.trim() : null);
  return {
    ncm: n(f.ncm),
    cest: n(f.cest),
    origem: f.origem.trim() === "" ? null : Number(f.origem),
    cfop: n(f.cfop),
    cst_icms: n(f.cst_icms),
    icms_aliquota: n(f.icms_aliquota.replace(",", ".")),
    pis_cst: n(f.pis_cst),
    cofins_cst: n(f.cofins_cst),
    ibscbs_cst: n(f.ibscbs_cst),
    ibscbs_class: n(f.ibscbs_class),
    unidade: n(f.unidade),
    gtin: n(f.gtin),
  };
};

function RuleFields({
  f,
  setF,
  crt,
  full,
}: {
  f: RuleForm;
  setF: (f: RuleForm) => void;
  crt: number | null;
  full: boolean;
}) {
  const set = (k: keyof RuleForm) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  const opts: string[] =
    crt === 3 ? CST_OPTIONS : crt ? CSOSN_OPTIONS : [...CSOSN_OPTIONS, ...CST_OPTIONS];
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Fld label="NCM">
        <Input value={f.ncm} onChange={set("ncm")} inputMode="numeric" maxLength={10} />
      </Fld>
      <Fld label="CEST">
        <Input value={f.cest} onChange={set("cest")} inputMode="numeric" maxLength={9} />
      </Fld>
      <Fld label="Origem (0–8)">
        <Input value={f.origem} onChange={set("origem")} inputMode="numeric" maxLength={1} />
      </Fld>
      <Fld label="CFOP">
        <Input value={f.cfop} onChange={set("cfop")} inputMode="numeric" maxLength={5} />
      </Fld>
      <Fld label={crt === 3 ? "CST ICMS" : "CSOSN"}>
        <Select value={f.cst_icms} onValueChange={(v) => setF({ ...f, cst_icms: v })}>
          <SelectTrigger aria-label="CST/CSOSN">
            <SelectValue placeholder="Selecione" />
          </SelectTrigger>
          <SelectContent>
            {opts.map((o) => (
              <SelectItem key={o} value={o}>
                {o}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Fld>
      <Fld label="Alíquota ICMS (%)">
        <Input value={f.icms_aliquota} onChange={set("icms_aliquota")} inputMode="decimal" />
      </Fld>
      <Fld label="GTIN/EAN" hint="Vazio = SEM GTIN.">
        <Input value={f.gtin} onChange={set("gtin")} inputMode="numeric" maxLength={14} />
      </Fld>
      <Fld label="Unidade">
        <Input value={f.unidade} onChange={set("unidade")} maxLength={6} />
      </Fld>
      {full && (
        <>
          <Fld label="CST PIS">
            <Input value={f.pis_cst} onChange={set("pis_cst")} maxLength={2} />
          </Fld>
          <Fld label="CST COFINS">
            <Input value={f.cofins_cst} onChange={set("cofins_cst")} maxLength={2} />
          </Fld>
          <Fld label="CST IBS/CBS">
            <Input value={f.ibscbs_cst} onChange={set("ibscbs_cst")} maxLength={3} />
          </Fld>
          <Fld label="Classificação tributária IBS/CBS">
            <Input value={f.ibscbs_class} onChange={set("ibscbs_class")} maxLength={6} />
          </Fld>
        </>
      )}
    </div>
  );
}

function RulesForm({
  owner,
  rules,
  crt,
}: {
  owner: boolean;
  rules: Partial<Record<ItemKind, FiscalRule>>;
  crt: number | null;
}) {
  const kinds = Object.keys(ITEM_KIND_LABEL) as ItemKind[];
  return (
    <Box title="Dados fiscais dos produtos">
      <p className="text-xs text-muted-foreground">
        Aparelhos novos, seminovos e acessórios podem ter tributação diferente. Nada é preenchido
        por padrão: informe o que o contador da loja indicar. O IMEI vai só nas informações
        adicionais do item.
      </p>
      {kinds.map((k) => (
        <RuleEditor key={k} kind={k} rule={rules[k] ?? null} owner={owner} crt={crt} />
      ))}
    </Box>
  );
}

function RuleEditor({
  kind,
  rule,
  owner,
  crt,
}: {
  kind: ItemKind;
  rule: FiscalRule | null;
  owner: boolean;
  crt: number | null;
}) {
  const { store } = useStore();
  const qc = useQueryClient();
  const save = useServerFn(fiscalSaveRule);
  const [f, setF] = useState<RuleForm>(toForm(rule));
  const [validated, setValidated] = useState(!!rule?.validated_at);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setF(toForm(rule));
    setValidated(!!rule?.validated_at);
  }, [rule]);
  async function submit() {
    setBusy(true);
    try {
      await save({ data: { storeId: store.id, kind, rule: fromForm(f), validated } });
      toast.success(`${ITEM_KIND_LABEL[kind]}: regra salva.`);
      await qc.invalidateQueries({ queryKey: ["fiscal-overview", store.id] });
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={!owner || busy} className="space-y-3 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{ITEM_KIND_LABEL[kind]}</p>
        <Badge variant={rule?.validated_at ? "default" : "outline"}>
          {rule
            ? rule.validated_at
              ? "Validada pelo contador"
              : "Não validada"
            : "Não configurada"}
        </Badge>
      </div>
      <RuleFields f={f} setF={setF} crt={crt} full />
      {owner && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={validated} onCheckedChange={(v) => setValidated(v === true)} />
            Conferida pelo contador (exigido para produção)
          </label>
          <Button type="button" size="sm" onClick={() => void submit()}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Salvar
          </Button>
        </div>
      )}
    </fieldset>
  );
}

function AccessoryRules({
  owner,
  overrides,
  crt,
}: {
  owner: boolean;
  overrides: Record<string, FiscalRule>;
  crt: number | null;
}) {
  const { store } = useStore();
  const qc = useQueryClient();
  const save = useServerFn(fiscalSaveAccessoryRule);
  const [search, setSearch] = useState("");
  const [pick, setPick] = useState<{ id: string; name: string } | null>(null);
  const [f, setF] = useState<RuleForm>(toForm(null));
  const [busy, setBusy] = useState(false);
  const list = useQuery({
    queryKey: ["fiscal-accessories", store.id, search],
    enabled: search.trim().length >= 2,
    queryFn: async () => {
      const term = search.trim().replace(/[%_,()]/g, " ");
      const r = await supabase
        .from("accessories")
        .select("id,name,sku")
        .eq("store_id", store.id)
        .ilike("name", `%${term}%`)
        .limit(20);
      if (r.error) throw r.error;
      return r.data;
    },
  });
  const ids = Object.keys(overrides);
  const names = useQuery({
    queryKey: ["fiscal-accessory-names", store.id, ids.join(",")],
    enabled: ids.length > 0,
    queryFn: async () => {
      const r = await supabase.from("accessories").select("id,name").in("id", ids);
      if (r.error) throw r.error;
      return Object.fromEntries(r.data.map((a) => [a.id, a.name]));
    },
  });
  async function submit(remove: boolean) {
    if (!pick) return;
    setBusy(true);
    try {
      await save({
        data: { storeId: store.id, accessoryId: pick.id, rule: remove ? null : fromForm(f) },
      });
      toast.success(remove ? "Exceção removida." : "Exceção salva.");
      setPick(null);
      await qc.invalidateQueries({ queryKey: ["fiscal-overview", store.id] });
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Box title="Exceções por produto (acessórios)">
      <p className="text-xs text-muted-foreground">
        Quando um produto tem NCM, CEST, CFOP ou tributação diferente da regra de acessórios. Campos
        vazios seguem a regra geral.
      </p>
      {ids.length > 0 && (
        <ul className="space-y-1 text-sm">
          {ids.map((id) => (
            <li key={id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {names.data?.[id] ?? "Produto"} · NCM {overrides[id]?.ncm ?? "—"} · CFOP{" "}
                {overrides[id]?.cfop ?? "—"}
              </span>
              {owner && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setPick({ id, name: names.data?.[id] ?? "Produto" });
                    setF(toForm(overrides[id]));
                  }}
                >
                  Editar
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {owner && !pick && (
        <div className="space-y-2">
          <Input
            placeholder="Buscar produto pelo nome"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {list.data?.map((a) => (
            <button
              key={a.id}
              type="button"
              className="block w-full rounded px-2 py-1 text-left text-sm hover:bg-muted"
              onClick={() => {
                setPick({ id: a.id, name: a.name });
                setF(toForm(overrides[a.id]));
              }}
            >
              {a.name}
              {a.sku ? ` · ${a.sku}` : ""}
            </button>
          ))}
        </div>
      )}
      {owner && pick && (
        <fieldset disabled={busy} className="space-y-3">
          <p className="font-medium">{pick.name}</p>
          <RuleFields f={f} setF={setF} crt={crt} full={false} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => void submit(false)}>
              Salvar exceção
            </Button>
            {overrides[pick.id] && (
              <Button type="button" size="sm" variant="outline" onClick={() => void submit(true)}>
                Remover exceção
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={() => setPick(null)}>
              Voltar
            </Button>
          </div>
        </fieldset>
      )}
    </Box>
  );
}
