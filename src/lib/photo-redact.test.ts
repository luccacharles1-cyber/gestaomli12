import { describe, expect, it } from "vitest";
import { barcodeBoxes, isSensitiveToken, padBox, sensitiveWordBoxes } from "./photo-redact";

describe("ocultar IMEI, serial e código de barras na foto do cartão", () => {
  it("reconhece IMEI, códigos e seriais, mas não textos comerciais da etiqueta", () => {
    for (const t of ["353501800070781", "35-350180-007078-1", "C3F6W7Q107", "K6LT2PR62T", "7891234567895"]) expect(isSensitiveToken(t), t).toBe(true);
    for (const t of ["256GB", "PRO", "MAX", "85%", "NATURAL", "AMERICAN", "A2849", "BATERIA:"]) expect(isSensitiveToken(t), t).toBe(false);
  });

  it("oculta o número e o valor à direita de IMEI/Serial na mesma linha", () => {
    const w = (text: string, x0: number, y0 = 100) => ({ text, confidence: 90, bbox: { x0, y0, x1: x0 + text.length * 10, y1: y0 + 20 } });
    const boxes = sensitiveWordBoxes([w("15", 0), w("PRO", 40), w("IMEI:", 0, 200), w("3535", 70, 200), w("0180", 120, 200), w("GRADE:", 0, 300), w("AB", 80, 300)]);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ x: 0, y: 200, w: 160, h: 20 });
  });

  it("acha um código de barras (listras verticais) e ignora fundo liso e texto comum", () => {
    const W = 320, H = 160;
    const g = new Uint8Array(W * H).fill(200);
    // Código de barras: barras de 2–4 px entre x 64..224, y 48..96.
    let x = 64, black = true, k = 0;
    while (x < 224) {
      const bw = [2, 3, 2, 4, 2][k++ % 5]!;
      for (let y = 48; y < 96; y++) for (let i = 0; i < bw; i++) g[y * W + x + i] = black ? 20 : 235;
      x += bw;
      black = !black;
    }
    // Uma borda vertical isolada (prateleira) não conta.
    for (let y = 110; y < 160; y++) for (let i = 0; i < 40; i++) g[y * W + 260 + i] = 30;
    const boxes = barcodeBoxes(g, W, H);
    expect(boxes).toHaveLength(1);
    const b = boxes[0]!;
    expect(b.x).toBeLessThanOrEqual(64);
    expect(b.x + b.w).toBeGreaterThanOrEqual(208);
    expect(b.y).toBeLessThanOrEqual(48);
    expect(barcodeBoxes(new Uint8Array(W * H).fill(120), W, H)).toEqual([]);
  });

  it("a margem cobre os dígitos abaixo do código e não sai da imagem", () => {
    const p = padBox({ x: 10, y: 10, w: 100, h: 40 }, 120, 200, 0.6);
    expect(p.x).toBe(4);
    expect(p.y).toBe(0);
    expect(p.x + p.w).toBeLessThanOrEqual(120);
    expect(p.y + p.h).toBeGreaterThanOrEqual(10 + 40 + 24);
  });
});
