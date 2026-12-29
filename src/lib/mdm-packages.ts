// Pacotes de certificados do MDM (pagamento único por 12 ou 24 meses) — cálculo da tela. O total que vale é o do banco (mdm_package_price).
import type { MdmPlan } from "@/lib/mdm";
import { formatBRL, toCents } from "@/lib/money";

export const MAX_QUANTITY = 1000;
export type PayMethod = "pix" | "cartao";

export const isPackage = (p: MdmPlan) => !p.is_custom && p.term_months != null && (p.device_limit ?? 0) > 0 && Number(p.monthly_price) > 0;
/** Pacotes de um prazo, do menor para o maior. */
export const packagesFor = (plans: MdmPlan[], term: number) =>
  plans.filter((p) => isPackage(p) && p.term_months === term).sort((a, b) => a.device_limit! - b.device_limit!);
export const packageTerms = (plans: MdmPlan[]) => [...new Set(plans.filter(isPackage).map((p) => p.term_months!))].sort((a, b) => a - b);
export const unitCents = (p: MdmPlan) => Math.round(toCents(p.monthly_price) / p.device_limit!);

/** Parcelas no cartão: 3 a cada 10 certificados, até o máximo. */
export const packageInstallments = (qty: number, max: number) => Math.min(max, Math.max(1, Math.floor((qty * 3) / 10)));

export type Quote = { unit: number; total: number; savings: number; card: number; installments: number; installment: number };
/** Preço de uma quantidade: unitário do maior pacote que cabe nela. Economia = diferença para o preço avulso. */
export function quote(packs: MdmPlan[], qty: number, feePct: number, maxInstallments: number): Quote | null {
  const p = packs.filter((x) => x.device_limit! <= qty).at(-1);
  if (!p || !Number.isInteger(qty) || qty < 1 || qty > MAX_QUANTITY) return null;
  const unit = unitCents(p);
  const total = unit * qty;
  const card = Math.round((total * Math.round(10000 + feePct * 100)) / 10000);
  const installments = packageInstallments(qty, maxInstallments);
  return { unit, total, savings: Math.max(0, unitCents(packs[0]!) * qty - total), card, installments, installment: Math.round(card / installments) };
}

/** Faixas de preço ("1 a 9", "10 ou mais"): junta pacotes seguidos com o mesmo unitário. */
export function tiers(packs: MdmPlan[]): Array<{ label: string; unit: number }> {
  const starts = packs.filter((p, i) => i === 0 || unitCents(p) !== unitCents(packs[i - 1]!));
  return starts.map((p, i) => ({ label: starts[i + 1] ? `${p.device_limit} a ${starts[i + 1]!.device_limit! - 1}` : `${p.device_limit} ou mais`, unit: unitCents(p) }));
}

/** Preço contratado com o período certo: pacote é valor único, plano antigo é por mês. */
export const priceLabel = (price: number | string | null, term: number | null | undefined) => `${formatBRL(price)}${term ? ` por ${term} meses` : "/mês"}`;
