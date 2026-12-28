import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PURCHASE_TERM, WARRANTY_TERMS, pickTerm, storeHasReceiptTerms } from "./receipt-terms";

// SHA-256 (6 dígitos) de cada parágrafo lido no Mercado Phone em 28/12/2026.
const ORIGINAL = {
  lacrado:
    "2baaec 8dee99 92a587 594ae8 800087 6c9da3 6b26a9 6481ae 5fcdf1 6fe9a0 a0cff2 18ab25 f8da91 9699b1 0b272a f8826d ee09ba c0cf71 af4eea 94edd2 8df4d5 a16c7a 2aaefb 6982fd 49309c 1209e2 8b82cd 0b127c 715336 206d6d 1ad6fe 2f4fef 0b5c93 cd5c54",
  seminovo:
    "8298f0 c0a1a3 8c0c26 2e4c9a 800087 5e3c06 e1f788 6481ae 096402 09b57e 7a9db0 a75960 18ab25 81e9a3 c2b1d0 0b272a f8826d ee09ba c0cf71 af4eea 94edd2 8df4d5 a16c7a 2aaefb 6982fd 8ca4c1 1595ce f0fc7b 0b127c f6f45f 2af553 157426 f53c4d 0b5c93 cd5c54",
  seminovo_90:
    "8298f0 c0a1a3 8c0c26 2e4c9a 800087 5e3c06 e1f788 6481ae 096402 09b57e 7a9db0 a75960 18ab25 5f58c1 c2b1d0 0b272a f8826d ee09ba c0cf71 af4eea 94edd2 8df4d5 a16c7a 2aaefb 6982fd 8ca4c1 1595ce f0fc7b 0b127c f6f45f 2af553 157426 f53c4d 0b5c93 cd5c54",
  seminovo_entrada:
    "8dee99 488d99 6226f2 cefcca 800087 814ecb e9ecbe 6481ae b3cd50 c6ca82 3d488f 91155c 18ab25 96fd4d 9bfbb7 ddf38d f8826d ee09ba c0cf71 af4eea 94edd2 8df4d5 a16c7a 2aaefb 6982fd 8ca4c1 ff1ea6 3ca247 0c1514 5f452a 7e2f0d a5fd43 c9a94b e93359 0b127c ce6519 4caac7 d96f72 517dce",
  lacrado_entrada:
    "8dee99 c7a8fb 6dd4a1 800087 d46f76 9f1823 6481ae db6c27 3892f0 558aa2 18ab25 7d8ee8 3b67df 0b272a f8826d d13641 c0cf71 af4eea 002497 8df4d5 a16c7a 2aaefb 6982fd 49309c b89b55 95769c 0c1514 179722 ee84bd 53b371 263fa7 fe9252 0b127c 124471 929bdb 49d5b6 436df4",
} as const;
const PURCHASE = "61939e 9a0958 fe2f4a 9be055 1de56f 04306e 3634cf";
const digest = (p: string) =>
  createHash("sha256").update(p.normalize("NFC")).digest("hex").slice(0, 6);

describe("termos iguais aos do Mercado Phone", () => {
  for (const [id, hashes] of Object.entries(ORIGINAL)) {
    it(id, () => {
      const paragraphs = WARRANTY_TERMS[id as keyof typeof ORIGINAL].paragraphs.map((p) =>
        // A única diferença proposital: o original cita "Storz Imports" na cláusula 20ª.
        id === "lacrado_entrada" && p.startsWith("Cláusula 20ª")
          ? p.replace("é a Delucca", "é a Storz Imports")
          : p,
      );
      expect(paragraphs.map((p) => `${digest(p)} ${p}`)).toEqual(
        hashes.split(" ").map((h, i) => `${h} ${paragraphs[i]}`),
      );
    });
  }
  it("termo de compra", () => expect(PURCHASE_TERM.map(digest).join(" ")).toBe(PURCHASE));
  it("nenhum termo cita outra empresa", () =>
    expect(JSON.stringify(WARRANTY_TERMS)).not.toContain("Storz"));
});

describe("escolha do termo", () => {
  it.each([
    [["NOVO"], false, "lacrado"],
    [["NOVO"], true, "lacrado_entrada"],
    [["SEMINOVO"], false, "seminovo"],
    [["seminovo"], true, "seminovo_entrada"],
    [["NOVO", "SEMINOVO"], false, "seminovo"],
    [[], false, null],
    [[], true, null],
  ] as const)("%j, entrada %s: %s", (conditions, tradeIn, expected) =>
    expect(pickTerm([...conditions], tradeIn)).toBe(expected),
  );
  it("vale só para o CNPJ da DeLucca", () => {
    expect(storeHasReceiptTerms("58.942.726/0001-23")).toBe(true);
    expect(storeHasReceiptTerms("00.000.000/0001-00")).toBe(false);
    expect(storeHasReceiptTerms(null)).toBe(false);
  });
});
