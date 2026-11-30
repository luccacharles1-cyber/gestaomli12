import { type Device } from "./devices";
import { formatBRL } from "./money";

type CommercialDevice = Pick<Device, "model" | "storage" | "color" | "condition" | "battery_health" | "sale_price">;

const MORE_PHOTOS = "Quer que eu mande mais fotos dele?";
const ASK_PRICE = "Quer saber o valor e as formas de pagamento?";

/** Uma frase com os dados do cadastro, na grafia cadastrada. */
function descriptionLine(device: CommercialDevice) {
  const name = [device.model, device.storage, device.color].map((v) => (v ?? "").trim()).filter(Boolean).join(" ");
  const condition = device.condition === "novo" ? "novo" : "seminovo";
  const battery = device.battery_health != null ? `, com saúde da bateria em ${device.battery_health}%` : "";
  return `${name}, ${condition}${battery}.`;
}

/** Allowlist commercial fields; never serialize the full device into a share. */
export function deviceShareText(device: CommercialDevice, includeDescription: boolean, includePrice: boolean) {
  const blocks: string[] = [];
  const omitted: string[] = [];
  let hasPrice = false;
  if (includeDescription) {
    if (device.model.trim()) blocks.push(descriptionLine(device));
    else omitted.push("Descrição comercial não cadastrada; será omitida.");
  }
  if (includePrice) {
    if (device.sale_price != null && String(device.sale_price).trim() !== "") {
      blocks.push(`Valor: *${formatBRL(device.sale_price)}*`);
      hasPrice = true;
    } else omitted.push("Preço de venda não cadastrado; será omitido.");
  }
  if (blocks.length === 0) return { text: "", omitted };
  blocks.push(hasPrice ? MORE_PHOTOS : ASK_PRICE);
  return { text: blocks.join("\n\n"), omitted };
}
