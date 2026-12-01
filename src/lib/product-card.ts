// Cartão do produto para compartilhar (imagem PNG gerada no navegador, sem serviço externo).
// Só campos comerciais: modelo, capacidade, cor, condição, bateria, preço e nome da loja. Nunca custo.
import { formatBRL } from "./money";

export type CardDevice = {
  model: string;
  storage: string | null;
  color: string | null;
  condition: string;
  battery_health: number | null;
  sale_price: number | string | null;
};

/** Linhas de texto do cartão (função pura, testável). */
export function productCardLines(d: CardDevice) {
  const title = [d.model, d.storage].filter(Boolean).join(" ").trim();
  const details = [
    d.color,
    d.condition === "novo" ? "Novo" : "Seminovo",
    d.battery_health != null ? `Bateria ${d.battery_health}%` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const price =
    d.sale_price != null && String(d.sale_price).trim() !== "" && Number(d.sale_price) > 0
      ? formatBRL(d.sale_price)
      : null;
  return { title, details, price };
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

/** Monta o cartão 1080×1350 (formato de post/status). Usa a foto, se houver. */
export async function renderProductCard(
  d: CardDevice,
  storeName: string,
  photo: Blob | null,
): Promise<File> {
  const W = 1080;
  const H = 1350;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const { title, details, price } = productCardLines(d);
  const font = (weight: number, size: number) =>
    `${weight} ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;

  ctx.fillStyle = "#0f0f10";
  ctx.fillRect(0, 0, W, H);

  // Área da imagem (foto do aparelho ou faixa com o nome).
  const imgH = 820;
  if (photo) {
    const bmp = await createImageBitmap(photo);
    const scale = Math.max(W / bmp.width, imgH / bmp.height);
    const w = bmp.width * scale;
    const h = bmp.height * scale;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, imgH);
    ctx.clip();
    ctx.drawImage(bmp, (W - w) / 2, (imgH - h) / 2, w, h);
    ctx.restore();
  } else {
    const g = ctx.createLinearGradient(0, 0, W, imgH);
    g.addColorStop(0, "#26221a");
    g.addColorStop(1, "#0f0f10");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, imgH);
    ctx.fillStyle = "#c9a227";
    ctx.font = font(800, 120);
    ctx.textAlign = "center";
    const big = wrap(ctx, (d.model || "Aparelho").toUpperCase(), W - 160).slice(0, 3);
    big.forEach((l, i) =>
      ctx.fillText(l, W / 2, imgH / 2 - ((big.length - 1) * 130) / 2 + i * 130 + 40),
    );
    ctx.textAlign = "left";
  }

  // Texto comercial.
  let y = imgH + 90;
  ctx.fillStyle = "#ffffff";
  ctx.font = font(800, 64);
  for (const l of wrap(ctx, title, W - 120).slice(0, 2)) {
    ctx.fillText(l, 60, y);
    y += 74;
  }
  if (details) {
    ctx.fillStyle = "#b8b8b8";
    ctx.font = font(500, 40);
    ctx.fillText(details, 60, y + 6);
    y += 70;
  }
  if (price) {
    ctx.fillStyle = "#c9a227";
    ctx.font = font(900, 96);
    ctx.fillText(price, 60, Math.min(y + 90, H - 110));
  }
  ctx.fillStyle = "#8a8a8a";
  ctx.font = font(600, 34);
  ctx.fillText(storeName, 60, H - 50);

  const blob: Blob = await new Promise((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error("Falha ao gerar a imagem."))), "image/png"),
  );
  return new File([blob], `${(d.model || "aparelho").replace(/\s+/g, "-")}-cartao.png`, {
    type: "image/png",
  });
}
