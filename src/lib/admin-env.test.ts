import { describe, expect, it } from "vitest";
import { serverEnvStatus } from "./admin-env";

describe("situação das integrações no servidor", () => {
  it("diz só se cada chave está configurada, sem devolver valores", () => {
    const status = serverEnvStatus({ WHATSAPP_ACCESS_TOKEN: "segredo-1", WHATSAPP_APP_SECRET: "  ", MERCADO_PHONE_API_KEY: "segredo-2" });
    expect(JSON.stringify(status)).not.toMatch(/segredo/);
    expect(status.find((s) => s.id === "whatsapp")).toEqual({ id: "whatsapp", label: "WhatsApp (Meta)", configured: 1, total: 3, missing: ["WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"] });
    expect(status.find((s) => s.id === "mercado_phone")).toMatchObject({ configured: 1, total: 1, missing: [] });
    expect(status.find((s) => s.id === "anthropic")).toMatchObject({ configured: 0, missing: ["ANTHROPIC_API_KEY"] });
  });
});
