import { describe, expect, it } from "vitest";
import {
  ATTENTION_MESSAGE,
  NEXT_STEP,
  STATUS_LABEL,
  canSend,
  classifyValidation,
  statusFromGraphError,
  type ValidationInput,
} from "./whatsapp-health";

const ok: ValidationInput = {
  tokenValid: true,
  reachable: true,
  phone: { ok: true, json: { id: "1", platform_type: "CLOUD_API", is_on_biz_app: true } },
  health: { can_send_message: "AVAILABLE", entities: [] },
};

describe("estado da conexão do WhatsApp", () => {
  it("só envia conectado", () => {
    expect(canSend("conectado")).toBe(true);
    for (const s of Object.keys(STATUS_LABEL).filter((s) => s !== "conectado"))
      expect(canSend(s)).toBe(false);
    expect(canSend(null)).toBe(false);
    expect(ATTENTION_MESSAGE).toContain("precisa de atenção");
    expect(NEXT_STEP.revalidar).toContain("Verificar conexão");
  });
  it("classifica códigos de erro da Graph API", () => {
    expect(statusFromGraphError(190)).toBe("token_invalido");
    expect(statusFromGraphError(0)).toBe("token_invalido");
    expect(statusFromGraphError(10)).toBe("sem_permissao");
    expect(statusFromGraphError(200)).toBe("sem_permissao");
    expect(statusFromGraphError(131005)).toBe("sem_permissao");
    expect(statusFromGraphError(368)).toBe("restrito");
    expect(statusFromGraphError(131031)).toBe("restrito");
    expect(statusFromGraphError(133010)).toBe("desconectado");
    expect(statusFromGraphError(100)).toBeNull();
    expect(statusFromGraphError(null)).toBeNull();
  });
  it("só confirma com token válido, acesso ao número e envio liberado pela Meta", () => {
    expect(classifyValidation(ok)).toMatchObject({ status: "conectado", warnings: [] });
    expect(classifyValidation({ ...ok, tokenValid: false }).status).toBe("token_invalido");
    expect(classifyValidation({ ...ok, reachable: false }).status).toBe("sem_permissao");
    expect(
      classifyValidation({ ...ok, phone: { ok: false, code: 190, message: "[400] expired" } })
        .status,
    ).toBe("token_invalido");
    // Erro não classificado: não conclui (nada muda no banco).
    expect(
      classifyValidation({ ...ok, phone: { ok: false, code: 1, message: "[500] x" } }),
    ).toMatchObject({ status: null, codes: [1] });
    expect(
      classifyValidation({
        ...ok,
        phone: { ok: true, json: { id: "1", platform_type: "ON_PREMISE" } },
      }).status,
    ).toBe("desconectado");
    // Sem health_status não dá para afirmar que envia.
    expect(classifyValidation({ ...ok, health: null }).status).toBeNull();
  });
  it("usa o health_status da Meta para bloqueio e limitação", () => {
    const blocked = classifyValidation({
      ...ok,
      health: {
        can_send_message: "BLOCKED",
        entities: [
          {
            entity_type: "WABA",
            can_send_message: "BLOCKED",
            errors: [
              {
                error_code: 368,
                error_description: "Conta restrita",
                possible_solution: "Recorra",
              },
            ],
          },
        ],
      },
    });
    expect(blocked).toMatchObject({ status: "restrito", codes: [368] });
    expect(blocked.message).toContain("Conta restrita — Recorra");
    const limited = classifyValidation({
      ...ok,
      health: {
        can_send_message: "LIMITED",
        entities: [{ entity_type: "PHONE_NUMBER", additional_info: ["Nome em análise"] }],
      },
    });
    expect(limited).toMatchObject({ status: "conectado", warnings: ["Nome em análise"] });
  });
});
