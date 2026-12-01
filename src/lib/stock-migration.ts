// Migração definitiva do estoque do Mercado Phone para o estoque nativo do Gestão MLI.
// Este módulo só PLANEJA: recebe o estoque lido da API e os cadastros locais e devolve a prévia
// (o que entra em Aparelhos, o que entra em Acessórios, o que já existe e o que vai para revisão).
// Quem grava é a função do banco stock_migration_apply, que confere tudo de novo linha a linha.

/** Item de estoque do Mercado Phone como o servidor já mapeia (mercado-phone.server.ts → mapInventoryItem). */
export type SourceItem = {
  id: number | null;
  codigoProduto: string | null;
  sku: string | null;
  nome: string | null;
  descricao: string | null;
  aparelhoDescricao: string | null;
  tipoProdutoDescricao: string | null;
  imei: string | null;
  imei2: string | null;
  serialNumber: string | null;
  quantidade: number | null;
  precoVenda: number | null;
  saudeBateria: number | string | null;
  dataEntrada: string | null;
  custo: number | null;
};

export type LocalDevice = {
  id: string;
  model: string;
  storage: string | null;
  imei1: string | null;
  imei2: string | null;
  serial_number: string | null;
  status: string;
  external_ref: string | null;
  sale_price: number | null;
};

export type LocalAccessory = {
  id: string;
  name: string;
  sku: string | null;
  quantity: number;
  sale_price: number | null;
  external_ref: string | null;
  archived: boolean;
};

export type DeviceData = {
  model: string;
  storage: string | null;
  color: string | null;
  condition: "novo" | "seminovo";
  battery_health: number | null;
  imei1: string | null;
  imei2: string | null;
  serial_number: string | null;
  category: string;
  cost: number | null;
  sale_price: number | null;
  acquired_at: string | null;
  external_ref: string;
  notes: string;
};

export type AccessoryData = {
  name: string;
  description: string | null;
  sku: string | null;
  category: string | null;
  quantity: number;
  cost: number | null;
  sale_price: number | null;
  external_ref: string;
};

export type DeviceLine = {
  key: string;
  kind: "aparelho";
  action: "criar" | "conciliar" | "revisao";
  units: number;
  sourceIds: number[];
  label: string;
  reason: string | null;
  data: DeviceData;
  localId: string | null;
  localLabel: string | null;
  localPrice: number | null;
};

export type AccessoryLine = {
  key: string;
  kind: "acessorio";
  action: "criar" | "existente" | "revisao";
  units: number;
  sourceIds: number[];
  label: string;
  reason: string | null;
  warnings: string[];
  /** Linhas do Mercado Phone somadas neste item (mesmo código). */
  groupedFrom: Array<{ id: number | null; name: string; quantity: number }>;
  data: AccessoryData;
  localId: string | null;
  localLabel: string | null;
  localQty: number | null;
  localPrice: number | null;
};

export type PlanLine = DeviceLine | AccessoryLine;

export type PlanSummary = {
  produtos: number;
  unidades: number;
  novosItens: number;
  novasUnidades: number;
  existentes: number;
  semPreco: number;
  conflitos: number;
  aparelhos: { linhas: number; unidades: number };
  acessorios: { linhas: number; unidades: number };
};

export type Plan = { lines: PlanLine[]; summary: PlanSummary };

/** Status do aparelho que ainda contam como estoque da loja (mesma lista de src/lib/devices.ts). */
const IN_STOCK = new Set([
  "em_transito",
  "em_conferencia",
  "disponivel",
  "reservado",
  "em_assistencia",
]);

const clean = (v: unknown) => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
const norm = (v: unknown) => clean(v).normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
const digits = (v: unknown) => clean(v).replace(/\D/g, "");
const qtyOf = (i: SourceItem) => {
  const n = Number(i.quantidade);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
const cents = (v: number | null) => (v == null ? null : Math.round(v * 100));
const reais = (c: number | null) => (c == null ? null : Math.round(c) / 100);

const DEVICE_NAME = /^(IPHONE|IPAD|APPLE WATCH|MACBOOK|IMAC|MAC MINI|IP RECONDICIONADO)\b/;
const DEVICE_TYPE =
  /(CELULAR|IPHONE|IPAD|WATCH|MACBOOK|IMAC|APARELHO|RECONDICIONADO|SMARTPHONE|TABLET|NOTEBOOK)/;
const STORAGE_RE = /\b(\d{2,4})\s?GB\b|\b(\d)\s?TB\b/;
const COLORS = [
  "TITANIO NATURAL",
  "TITANIO PRETO",
  "TITANIO BRANCO",
  "TITANIO AZUL",
  "TITANIO DESERTO",
  "LARANJA COSMICO",
  "AZUL PROFUNDO",
  "MEIA-NOITE",
  "MEIA NOITE",
  "ESTELAR",
  "GRAFITE",
  "DOURADO",
  "PRATEADO",
  "PRATA",
  "PRETO",
  "BRANCO",
  "AZUL",
  "ROSA",
  "VERDE",
  "AMARELO",
  "ROXO",
  "VERMELHO",
  "LILAS",
  "CINZA",
  "ULTRAMARINO",
  "VERDE-ACINZENTADO",
];

const titleCase = (s: string) =>
  s
    .toLowerCase()
    .split(" ")
    .map(
      (w) =>
        ({
          iphone: "iPhone",
          ipad: "iPad",
          imac: "iMac",
          macbook: "MacBook",
          airpods: "AirPods",
          se: "SE",
          xr: "XR",
          xs: "XS",
        })[w] ?? (w ? w[0]!.toUpperCase() + w.slice(1) : w),
    )
    .join(" ");

/** Data de entrada "AAAA-MM-DD…" ou "dd/mm/aaaa" → "AAAA-MM-DD". */
export function entryDate(v: string | null): string | null {
  const s = clean(v);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(s);
  return br ? `${br[3]}-${br[2]}-${br[1]}` : null;
}

/** Separa modelo, capacidade e cor da descrição do Mercado Phone ("IPHONE 15 PRO MAX 256GB AZUL"). */
export function parseDeviceName(text: string): {
  model: string;
  storage: string | null;
  color: string | null;
} {
  let t = norm(text);
  let storage: string | null = null;
  const m = STORAGE_RE.exec(t);
  if (m) {
    storage = m[1] ? `${m[1]} GB` : `${m[2]} TB`;
    t = t.replace(m[0], " ");
  }
  let color: string | null = null;
  for (const c of COLORS) {
    const re = new RegExp(`\\b${c.replace("-", "[- ]")}\\b`);
    if (re.test(t)) {
      color = titleCase(c.replace("-", " "));
      t = t.replace(re, " ");
      break;
    }
  }
  // Condição não faz parte do modelo (vai para o campo próprio).
  t = t.replace(/\b(SEMI ?NOVO|NOVO|LACRADO|VITRINE|USADO)\b/g, " ");
  const model =
    titleCase(
      t
        .replace(/[-–(),]+/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    ) || "Aparelho";
  return { model, storage, color };
}

const deviceCategory = (text: string) =>
  /IPAD/.test(text)
    ? "iPad"
    : /WATCH/.test(text)
      ? "Apple Watch"
      : /MAC/.test(text)
        ? "Mac"
        : "iPhone";

const isNew = (text: string) =>
  /\b(NOVO|LACRADO)\b/.test(text) && !/SEMINOVO|SEMI NOVO|RECONDICIONADO/.test(text);

export function isDeviceItem(i: SourceItem): boolean {
  if (/^\d{15}$/.test(digits(i.imei)) || clean(i.serialNumber)) return true;
  const name = norm(i.aparelhoDescricao || i.nome || i.descricao);
  return (
    DEVICE_NAME.test(name) &&
    (DEVICE_TYPE.test(norm(i.tipoProdutoDescricao)) || !clean(i.tipoProdutoDescricao))
  );
}

function deviceLine(i: SourceItem, index: number): DeviceLine {
  const text = clean(i.aparelhoDescricao || i.nome || i.descricao) || "Aparelho sem descrição";
  const all = norm(
    [i.aparelhoDescricao, i.nome, i.descricao, i.tipoProdutoDescricao].filter(Boolean).join(" "),
  );
  const { model, storage, color } = parseDeviceName(text);
  const imeiD = digits(i.imei);
  const imei2D = digits(i.imei2);
  const battery = Number(i.saudeBateria);
  const ref = i.id != null ? `mp:${i.id}` : `mp:x${index}`;
  return {
    key: `ap:${ref}`,
    kind: "aparelho",
    action: "criar",
    units: Math.max(1, qtyOf(i)),
    sourceIds: i.id != null ? [i.id] : [],
    label: text,
    reason: null,
    data: {
      model,
      storage,
      color,
      condition: isNew(all) ? "novo" : "seminovo",
      battery_health: Number.isInteger(battery) && battery > 0 && battery <= 100 ? battery : null,
      imei1: /^\d{15}$/.test(imeiD) ? imeiD : null,
      imei2: /^\d{15}$/.test(imei2D) && imei2D !== imeiD ? imei2D : null,
      serial_number: clean(i.serialNumber) || null,
      category: deviceCategory(all),
      cost: i.custo,
      sale_price: i.precoVenda,
      acquired_at: entryDate(i.dataEntrada),
      external_ref: ref,
      notes: `Migrado do Mercado Phone (produto ${i.id ?? "sem id"}): ${text}`.slice(0, 500),
    },
    localId: null,
    localLabel: null,
    localPrice: null,
  };
}

function planDevices(items: SourceItem[], locals: LocalDevice[], offset: number): DeviceLine[] {
  const byRef = new Map(locals.filter((d) => d.external_ref).map((d) => [d.external_ref!, d]));
  const byImei = new Map<string, LocalDevice[]>();
  const bySerial = new Map<string, LocalDevice[]>();
  for (const d of locals) {
    for (const x of [d.imei1, d.imei2]) if (x) byImei.set(x, [...(byImei.get(x) ?? []), d]);
    if (d.serial_number)
      bySerial.set(norm(d.serial_number), [...(bySerial.get(norm(d.serial_number)) ?? []), d]);
  }
  const lines = items.map((i, n) => deviceLine(i, offset + n));
  const seen = new Map<string, number>();
  for (const l of lines)
    for (const x of [
      l.data.imei1,
      l.data.imei2,
      l.data.serial_number && `S:${norm(l.data.serial_number)}`,
    ])
      if (x) seen.set(x, (seen.get(x) ?? 0) + 1);

  return lines.map((l, n) => {
    const i = items[n]!;
    const review = (reason: string): DeviceLine => ({ ...l, action: "revisao", reason });
    const rawImei = digits(i.imei);
    if (rawImei && !/^\d{15}$/.test(rawImei) && !l.data.serial_number)
      return review(`IMEI com formato inválido (${rawImei.length} dígitos).`);
    if (qtyOf(i) > 1)
      return review(
        `${qtyOf(i)} unidades na mesma linha sem identificação individual de cada uma.`,
      );
    if (!l.data.imei1 && !l.data.serial_number)
      return review("Aparelho sem IMEI e sem número de série.");
    const dupe = [
      l.data.imei1,
      l.data.imei2,
      l.data.serial_number && `S:${norm(l.data.serial_number)}`,
    ].some((x) => x && (seen.get(x) ?? 0) > 1);
    if (dupe)
      return review(
        "O mesmo IMEI ou número de série aparece em mais de uma linha do Mercado Phone.",
      );

    const matches = new Set<LocalDevice>();
    const refHit = byRef.get(l.data.external_ref);
    if (refHit) matches.add(refHit);
    for (const x of [l.data.imei1, l.data.imei2])
      for (const d of x ? (byImei.get(x) ?? []) : []) matches.add(d);
    if (l.data.serial_number)
      for (const d of bySerial.get(norm(l.data.serial_number)) ?? []) matches.add(d);
    if (matches.size > 1)
      return review("IMEI ou número de série em conflito com mais de um aparelho já cadastrado.");
    const local = [...matches][0];
    if (!local) return l;
    const withLocal = {
      ...l,
      localId: local.id,
      localLabel: [local.model, local.storage].filter(Boolean).join(" "),
      localPrice: local.sale_price,
    };
    if (!IN_STOCK.has(local.status))
      return {
        ...withLocal,
        action: "revisao",
        reason:
          "Aparelho já vendido ou devolvido no Gestão MLI, mas ainda em estoque no Mercado Phone.",
      };
    return { ...withLocal, action: "conciliar" };
  });
}

function planAccessories(
  items: SourceItem[],
  locals: LocalAccessory[],
  offset: number,
): AccessoryLine[] {
  // Agrupa só pelo código (codigoProduto ou SKU). Sem código, cada linha do Mercado Phone vira um item.
  const groups = new Map<string, SourceItem[]>();
  items.forEach((i, n) => {
    const code = clean(i.codigoProduto || i.sku);
    const key = code ? `cod:${norm(code)}` : i.id != null ? `id:${i.id}` : `x:${offset + n}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const nameOf = (i: SourceItem) =>
    clean(i.nome || i.descricao || i.aparelhoDescricao) || "Produto sem nome";
  const nameCount = new Map<string, number>();
  for (const g of groups.values())
    nameCount.set(norm(nameOf(g[0]!)), (nameCount.get(norm(nameOf(g[0]!))) ?? 0) + 1);

  const activeLocals = locals.filter((a) => !a.archived);
  const byRef = new Map(locals.filter((a) => a.external_ref).map((a) => [a.external_ref!, a]));
  const bySku = new Map<string, LocalAccessory[]>();
  const byName = new Map<string, LocalAccessory[]>();
  for (const a of activeLocals) {
    if (a.sku) bySku.set(norm(a.sku), [...(bySku.get(norm(a.sku)) ?? []), a]);
    byName.set(norm(a.name), [...(byName.get(norm(a.name)) ?? []), a]);
  }

  return [...groups.entries()].map(([gkey, g]) => {
    const first = g[0]!;
    const name = nameOf(first);
    const code = clean(first.codigoProduto || first.sku) || null;
    const warnings: string[] = [];
    const quantity = g.reduce((a, i) => a + Math.max(0, qtyOf(i)), 0);
    const names = [...new Set(g.map((i) => norm(nameOf(i))))];
    if (g.length > 1)
      warnings.push(
        `${g.length} linhas do Mercado Phone com o código ${code} somadas em um item: ${quantity} unidade(s).`,
      );
    if (names.length > 1)
      warnings.push("O mesmo código aparece com nomes diferentes; confira antes de aplicar.");
    if ((nameCount.get(norm(name)) ?? 0) > 1)
      warnings.push(
        code
          ? `Nome repetido no Mercado Phone: este item é separado pelo código ${code}.`
          : "Nome repetido no Mercado Phone e sem código: será um item separado.",
      );

    const withCost = g.filter((i) => i.custo != null && qtyOf(i) > 0);
    const costUnits = withCost.reduce((a, i) => a + qtyOf(i), 0);
    const cost = costUnits
      ? reais(withCost.reduce((a, i) => a + cents(i.custo)! * qtyOf(i), 0) / costUnits)
      : null;
    if (withCost.length && withCost.length < g.length)
      warnings.push("Parte das linhas não tem custo; o custo usa só as que têm.");
    const prices = [...new Set(g.map((i) => i.precoVenda).filter((p): p is number => p != null))];
    if (prices.length > 1)
      warnings.push(`Preços diferentes entre as linhas agrupadas; usado ${prices[0]!.toFixed(2)}.`);
    const descr =
      clean(first.descricao) && norm(first.descricao) !== norm(name)
        ? clean(first.descricao)
        : null;
    const ref = `mp:${gkey}`;

    const line: AccessoryLine = {
      key: `ac:${gkey}`,
      kind: "acessorio",
      action: "criar",
      units: quantity,
      sourceIds: g.map((i) => i.id).filter((x): x is number => x != null),
      label: name,
      reason: null,
      warnings,
      groupedFrom: g.map((i) => ({ id: i.id, name: nameOf(i), quantity: qtyOf(i) })),
      data: {
        name: name.slice(0, 200),
        description: descr,
        sku: code,
        category: clean(first.tipoProdutoDescricao) || null,
        quantity,
        cost,
        sale_price: prices[0] ?? null,
        external_ref: ref,
      },
      localId: null,
      localLabel: null,
      localQty: null,
      localPrice: null,
    };
    if (names.length > 1)
      return {
        ...line,
        action: "revisao",
        reason: "O mesmo código aparece com nomes diferentes no Mercado Phone.",
      };

    const local =
      byRef.get(ref) ??
      (code && bySku.get(norm(code))?.length === 1 ? bySku.get(norm(code))![0] : undefined) ??
      (!code && byName.get(norm(name))?.length === 1 && (nameCount.get(norm(name)) ?? 0) === 1
        ? byName.get(norm(name))![0]
        : undefined);
    if (!local) {
      if (code && (bySku.get(norm(code))?.length ?? 0) > 1)
        return {
          ...line,
          action: "revisao",
          reason: `Mais de um acessório do Gestão MLI com o código ${code}.`,
        };
      return line;
    }
    return {
      ...line,
      action: "existente",
      localId: local.id,
      localLabel: local.name,
      localQty: local.quantity,
      localPrice: local.sale_price,
    };
  });
}

/** Monta a prévia completa. Itens com saldo zero ou negativo ficam de fora (não são estoque). */
export function buildStockMigrationPlan(
  source: SourceItem[],
  devices: LocalDevice[],
  accessories: LocalAccessory[],
): Plan {
  const inStock = source.filter((i) => qtyOf(i) > 0);
  const devItems = inStock.filter(isDeviceItem);
  const accItems = inStock.filter((i) => !isDeviceItem(i));
  const lines: PlanLine[] = [
    ...planDevices(devItems, devices, 0),
    ...planAccessories(accItems, accessories, devItems.length),
  ];
  const units = (ls: PlanLine[]) => ls.reduce((a, l) => a + l.units, 0);
  const dev = lines.filter((l) => l.kind === "aparelho");
  const acc = lines.filter((l) => l.kind === "acessorio");
  const novos = lines.filter((l) => l.action === "criar");
  return {
    lines,
    summary: {
      produtos: inStock.length,
      unidades: inStock.reduce((a, i) => a + qtyOf(i), 0),
      novosItens: novos.length,
      novasUnidades: units(novos),
      existentes: lines.filter((l) => l.action === "conciliar" || l.action === "existente").length,
      semPreco: inStock.filter((i) => i.precoVenda == null).length,
      conflitos: lines.filter((l) => l.action === "revisao").length,
      aparelhos: { linhas: dev.length, unidades: units(dev) },
      acessorios: { linhas: acc.length, unidades: units(acc) },
    },
  };
}

/** Assinatura do estoque lido: muda quando qualquer quantidade, identificador, preço ou custo muda. */
export async function sourceHash(source: SourceItem[]): Promise<string> {
  const rows = source
    .map((i) =>
      [
        i.id,
        qtyOf(i),
        digits(i.imei),
        digits(i.imei2),
        clean(i.serialNumber),
        clean(i.codigoProduto || i.sku),
        clean(i.nome || i.aparelhoDescricao),
        i.precoVenda,
        i.custo,
      ].join("|"),
    )
    .sort();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rows.join("\n")));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type SourceDiff = {
  added: Array<{ id: number | null; name: string; quantity: number }>;
  removed: Array<{ id: number | null; name: string; quantity: number }>;
  changed: Array<{
    id: number | null;
    name: string;
    before: number;
    after: number;
    detail: string;
  }>;
};

/** O que mudou no Mercado Phone entre a prévia aprovada e a leitura da virada. */
export function diffSources(before: SourceItem[], after: SourceItem[]): SourceDiff {
  const key = (i: SourceItem) =>
    i.id != null ? `id:${i.id}` : `x:${digits(i.imei)}|${clean(i.serialNumber)}|${clean(i.nome)}`;
  const name = (i: SourceItem) =>
    clean(i.aparelhoDescricao || i.nome || i.descricao) || "Produto sem nome";
  const a = new Map(before.filter((i) => qtyOf(i) > 0).map((i) => [key(i), i]));
  const b = new Map(after.filter((i) => qtyOf(i) > 0).map((i) => [key(i), i]));
  const diff: SourceDiff = { added: [], removed: [], changed: [] };
  for (const [k, i] of b)
    if (!a.has(k)) diff.added.push({ id: i.id, name: name(i), quantity: qtyOf(i) });
  for (const [k, i] of a) {
    const j = b.get(k);
    if (!j) {
      diff.removed.push({ id: i.id, name: name(i), quantity: qtyOf(i) });
      continue;
    }
    const parts: string[] = [];
    if (qtyOf(i) !== qtyOf(j)) parts.push(`quantidade ${qtyOf(i)} → ${qtyOf(j)}`);
    if (i.precoVenda !== j.precoVenda) parts.push("preço de venda");
    if (i.custo !== j.custo) parts.push("custo");
    if (digits(i.imei) !== digits(j.imei) || clean(i.serialNumber) !== clean(j.serialNumber))
      parts.push("IMEI ou série");
    if (parts.length)
      diff.changed.push({
        id: i.id,
        name: name(i),
        before: qtyOf(i),
        after: qtyOf(j),
        detail: parts.join(", "),
      });
  }
  return diff;
}

/** Referência de conferência registrada pelo dono na captura de 01/12/2026 (a leitura do dia manda). */
export const REFERENCE_01_12_2026 = { produtos: 123, unidades: 828, semPreco: 123 } as const;
