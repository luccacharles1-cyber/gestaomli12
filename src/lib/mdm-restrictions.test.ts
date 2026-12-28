import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DELAY_KEY, RESTRICTIONS, RESTRICTION_GROUPS, lockedPayload, restrictionState, restrictionsPayload, searchRestrictions } from "./mdm-restrictions";

const base = { update_delay_days: 45, profile_uuid: "11111111-1111-4111-8111-111111111111", payload_uuid: "22222222-2222-4222-8222-222222222222" };

describe("catálogo", () => {
  it("chaves únicas e iguais às aceitas pelo banco (0069)", () => {
    const sql = readFileSync("drizzle/migrations/0069_mdm_restricoes.sql", "utf8");
    const arr = sql.match(/SELECT ARRAY\[([\s\S]*?)\]::text\[\]/)![1]!;
    const db = [...arr.matchAll(/'(\w+)'/g)].map((m) => m[1]!).sort();
    const ui = RESTRICTIONS.map((i) => i.key).sort();
    expect(new Set(ui).size).toBe(ui.length);
    expect(ui).toEqual(db);
  });
  it("busca sem acento e sem diferenciar maiúsculas", () => {
    expect(searchRestrictions("CAMERA").flatMap((g) => g.items).some((i) => i.key === "allowCamera")).toBe(true);
    expect(searchRestrictions("zzz")).toEqual([]);
    expect(searchRestrictions(" ")).toBe(RESTRICTION_GROUPS);
  });
});

describe("perfil para a NinjaOne", () => {
  it("allow* sai false, force* sai true, e só entram as ligadas", () => {
    const x = restrictionsPayload({ ...base, keys: ["allowEraseContentAndSettings", "forceWiFiPowerOn"] });
    expect(x).toMatch(/<key>allowEraseContentAndSettings<\/key>\s*<false\/>/);
    expect(x).toMatch(/<key>forceWiFiPowerOn<\/key>\s*<true\/>/);
    expect(x).not.toContain("allowCamera");
    expect(x).not.toContain("enforcedSoftwareUpdateDelay");
  });
  it("o prazo acompanha o adiamento de atualizações", () => {
    expect(restrictionsPayload({ ...base, keys: [DELAY_KEY] })).toMatch(/<key>enforcedSoftwareUpdateDelay<\/key>\s*<integer>45<\/integer>/);
  });
  it("identificadores não mudam quando as restrições mudam", () => {
    const ids = (s: string) => [...s.matchAll(/<key>Payload(?:Identifier|UUID)<\/key>\s*<string>(.*?)<\/string>/g)].map((m) => m[1]);
    const a = ids(restrictionsPayload({ ...base, keys: ["allowCamera"] }));
    expect(a).toHaveLength(4);
    expect(ids(restrictionsPayload({ ...base, keys: ["allowSafari", DELAY_KEY] }))).toEqual(a);
  });
  it("ignora chave desconhecida", () => {
    expect(restrictionsPayload({ ...base, keys: ["<x>"] })).not.toContain("<x>");
  });
});

describe("perfil de bloqueio", () => {
  const ids = (s: string) => [...s.matchAll(/<key>Payload(?:Identifier|UUID)<\/key>\s*<string>(.*?)<\/string>/g)].map((m) => m[1]!);
  const input = { ...base, keys: ["allowEraseContentAndSettings"] };
  it("mantém as restrições e deixa só Telefone e Ajustes", () => {
    const x = lockedPayload(input);
    expect(x).toMatch(/<key>allowEraseContentAndSettings<\/key>\s*<false\/>/);
    expect(x).toMatch(/<key>allowListedAppBundleIDs<\/key>\s*<array>\s*<string>com\.apple\.mobilephone<\/string>\s*<string>com\.apple\.Preferences<\/string>\s*<\/array>/);
    expect(restrictionsPayload(input)).not.toContain("allowListedAppBundleIDs");
  });
  it("identificadores próprios, válidos e fixos", () => {
    const a = ids(lockedPayload(input));
    expect(ids(lockedPayload({ ...base, keys: [] }))).toEqual(a);
    expect(a.some((i) => ids(restrictionsPayload(input)).includes(i))).toBe(false);
    expect(a.filter((i) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(i))).toHaveLength(2);
  });
  it("não muda os identificadores do perfil normal já colado na NinjaOne", () => {
    expect(ids(restrictionsPayload(input))).toEqual([`GestaoMLI.Restricoes.${base.payload_uuid}`, base.payload_uuid, `GestaoMLI.Perfil.${base.profile_uuid}`, base.profile_uuid]);
  });
});

describe("situação", () => {
  it("só é aplicado quando a versão confirmada é a atual", () => {
    expect(restrictionState(null)).toBe("vazio");
    expect(restrictionState({ keys: ["allowCamera"], revision: 2, applied_revision: null })).toBe("pendente");
    expect(restrictionState({ keys: ["allowCamera"], revision: 2, applied_revision: 1 })).toBe("pendente");
    expect(restrictionState({ keys: ["allowCamera"], revision: 2, applied_revision: 2 })).toBe("aplicado");
  });
  it("desligar tudo depois de aplicar ainda exige apagar na NinjaOne", () => {
    expect(restrictionState({ keys: [], revision: 3, applied_revision: 2 })).toBe("pendente");
  });
});
