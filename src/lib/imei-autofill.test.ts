import { afterEach, describe, expect, it, vi } from "vitest";
import { applyAutofill, fromMercadoPhone, fromProviderProperties, fromSameTac, parseAppleDesc } from "./imei-autofill";
import { checkImei } from "./imei-provider.server";

const IMEI = "356735111052198", IMEI2 = "490154203237518";

describe("leitura dos dados", () => {
  it("separa modelo, cor e capacidade da descrição da Apple", () => {
    expect(parseAppleDesc("IPHONE 13 PRO MAX SIERRA BLUE 256GB-USA")).toEqual({ model: "iPhone 13 Pro Max", color: "Azul Sierra", storage: "256 GB", category: "iPhone", brand: "Apple" });
    expect(parseAppleDesc("iPhone 14 Starlight 128GB-USA")).toMatchObject({ model: "iPhone 14", color: "Estelar", storage: "128 GB" });
    expect(parseAppleDesc("IPHONE 15 PRO BLACK TITANIUM 1TB-BRA")).toMatchObject({ model: "iPhone 15 Pro", color: "Titânio Preto", storage: "1 TB" });
    expect(parseAppleDesc("IPHONE 16E WHITE 128GB")).toMatchObject({ model: "iPhone 16e", color: "Branco" });
  });
  it("cor desconhecida ou texto estranho não é adivinhado", () => {
    expect(parseAppleDesc("IPHONE 13 PRO MAX GPH 128GB-USA")).not.toHaveProperty("color");
    expect(parseAppleDesc("")).toEqual({});
  });
  it("lê a resposta do serviço e recusa a de outro aparelho", () => {
    expect(fromProviderProperties(IMEI, { imei: IMEI, imei2: IMEI2, serial: "abcdefgh12", modelDesc: "IPHONE 13 PINK 128GB-SPA" })).toMatchObject({ imei2: IMEI2, serial_number: "ABCDEFGH12", model: "iPhone 13" });
    expect(fromProviderProperties(IMEI2, { imei: IMEI, imei2: IMEI2 })).toEqual({ imei2: IMEI });
    expect(fromProviderProperties(IMEI, { imei: IMEI2, modelDesc: "IPHONE 13 PINK 128GB" })).toEqual({});
    expect(fromProviderProperties(IMEI, { imei: IMEI, imei2: "123" })).not.toHaveProperty("imei2");
  });
  it("Mercado Phone só vale com o IMEI exato", () => {
    const item = { imei: IMEI, imei2: IMEI2, aparelhoDescricao: "IPHONE 15 PRO MAX 256GB AZUL", serialNumber: "S1" };
    expect(fromMercadoPhone(IMEI, [item])).toMatchObject({ imei2: IMEI2, storage: "256 GB", serial_number: "S1" });
    expect(fromMercadoPhone("111", [item])).toBeNull();
  });
  it("mesmo TAC só preenche quando todos têm o mesmo modelo", () => {
    const d = (model: string) => ({ model, category: "iPhone", brand: "Apple" });
    expect(fromSameTac([d("iPhone 13"), d("IPHONE 13")])).toMatchObject({ model: "iPhone 13" });
    expect(fromSameTac([d("iPhone 13"), d("iPhone 14")])).toBeNull();
    expect(fromSameTac([])).toBeNull();
  });
  it("marca padrão é trocada, valor digitado não", () => {
    const form = { imei2: "", model: "Digitado", storage: "", color: "", serial_number: "", category: "iPhone", brand: "Apple" };
    const r = applyAutofill(form, {}, { category: "iPhone", brand: "Apple" }, { model: "X", brand: "Outra", imei2: IMEI2 });
    expect(r.form).toMatchObject({ model: "Digitado", brand: "Outra", imei2: IMEI2, category: "iPhone" });
  });
});

describe("serviço externo", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const answer = (...list: Array<[number, unknown]>) => {
    vi.stubEnv("IMEICHECK_API_KEY", "segredo");
    const f = vi.fn();
    for (const [status, body] of list) f.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", f);
    return f;
  };
  it("compra uma vez e acompanha pelo id", async () => {
    const f = answer([201, { id: "a1", status: "processing" }], [200, { id: "a1", status: "successful", properties: { imei: IMEI } }]);
    expect(await checkImei(IMEI, null, 2000, 1)).toEqual({ kind: "ok", checkId: "a1", properties: { imei: IMEI } });
    expect(f.mock.calls.map((c) => [c[0], c[1].method])).toEqual([["https://api.imeicheck.net/v1/checks", "POST"], ["https://api.imeicheck.net/v1/checks/a1", undefined]]);
  });
  it("retoma a consulta pendente sem comprar outra", async () => {
    const f = answer([200, { id: "a1", status: "unsuccessful" }]);
    expect(await checkImei(IMEI, "a1", 2000, 1)).toEqual({ kind: "sem_dados", checkId: "a1" });
    expect(f.mock.calls[0]![1].method).toBeUndefined();
  });
  it("sem saldo vira erro, sem repetir", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = answer([402, { message: "x" }]);
    expect(await checkImei(IMEI, null, 2000, 1)).toEqual({ kind: "erro", checkId: null, status: 402 });
    expect(f).toHaveBeenCalledTimes(1);
  });
});
