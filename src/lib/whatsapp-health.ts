// Estado da conexão do WhatsApp: regras puras usadas pelo servidor (verificação) e pela interface.
// O status é gravado no banco por wa_apply_account_update (eventos da Meta) e wa_connection_set_validation
// (verificação no servidor). Só "conectado" libera envios.

export type ConnectionStatus =
  | "conectado"
  | "revalidar"
  | "desconectado"
  | "sem_permissao"
  | "token_invalido"
  | "restrito"
  | "conta_excluida";

export const ATTENTION_MESSAGE =
  "A conexão do WhatsApp precisa de atenção. Verifique o status ou reconecte sua conta para continuar enviando mensagens.";

export const STATUS_LABEL: Record<ConnectionStatus, string> = {
  conectado: "Conectado",
  revalidar: "Aguardando verificação",
  desconectado: "Desconectado",
  sem_permissao: "Sem permissão",
  token_invalido: "Token inválido",
  restrito: "Conta restrita",
  conta_excluida: "Conta excluída",
};

/** O que falta fazer em cada estado. Só ações documentadas pela Meta; nada é feito automaticamente. */
export const NEXT_STEP: Record<ConnectionStatus, string> = {
  conectado: "",
  revalidar:
    "A Meta avisou que a conta foi reconectada ou reativada. Toque em “Verificar conexão” para liberar os envios.",
  desconectado:
    "A Meta desligou a conta da API (troca de aparelho ou novo registro do número). Abra o WhatsApp Business no celular da loja e confira a conexão com a plataforma em Configurações > Conta > Business Platform. Se a conexão foi desfeita, ela precisa ser refeita pelo fluxo de cadastro da Meta. Depois, toque em “Verificar conexão”.",
  sem_permissao:
    "O acesso do aplicativo a esta conta foi removido. No Gerenciador de Negócios da Meta, dê novamente ao usuário do sistema acesso à conta do WhatsApp deste número e toque em “Reconectar WhatsApp”.",
  token_invalido:
    "O token de acesso da Meta expirou ou foi invalidado. Gere um novo token do usuário do sistema, atualize a variável WHATSAPP_ACCESS_TOKEN no servidor e toque em “Verificar conexão”.",
  restrito:
    "A Meta restringiu ou desativou a conta por política da plataforma. Veja o motivo e o que fazer no WhatsApp Manager (Qualidade da conta) e, depois de resolvido, toque em “Verificar conexão”.",
  conta_excluida:
    "A conta do WhatsApp foi excluída na Meta. Será preciso conectar um número novamente em “Reconectar WhatsApp”.",
};

export const canSend = (status: string | null | undefined) => status === "conectado";

export const isConnectionStatus = (v: unknown): v is ConnectionStatus =>
  typeof v === "string" && v in STATUS_LABEL;

/** Erro da Graph API pelo código (página oficial de códigos de erro da Cloud API). null = não classificado. */
export function statusFromGraphError(code: number | null | undefined): ConnectionStatus | null {
  if (code == null) return null;
  if (code === 190 || code === 0) return "token_invalido";
  if (code === 10 || code === 3 || code === 131005 || (code >= 200 && code <= 299))
    return "sem_permissao";
  if (code === 368 || code === 131031) return "restrito";
  if (code === 133010 || code === 33) return "desconectado";
  return null;
}

export type HealthStatus = {
  can_send_message?: string;
  entities?: Array<{
    entity_type?: string;
    id?: string;
    can_send_message?: string;
    additional_info?: string[];
    errors?: Array<{ error_code?: number; error_description?: string; possible_solution?: string }>;
  }>;
};

export type ValidationInput = {
  tokenValid: boolean;
  /** O token alcança a conta e o número desta loja (debug_token + /phone_numbers da conta). */
  reachable: boolean;
  phone:
    | { ok: true; json: Record<string, unknown> }
    | { ok: false; code: number | null; message: string };
  health: HealthStatus | null;
};

export type ValidationResult = {
  status: ConnectionStatus | null;
  message: string;
  warnings: string[];
  codes: number[];
};

/**
 * Decide o estado a partir de leituras reais na Meta. status null = não foi possível concluir (nada muda no banco).
 * Ordem: token → acesso ao número → leitura do número → plataforma → saúde de envio.
 */
export function classifyValidation(i: ValidationInput): ValidationResult {
  const fail = (status: ConnectionStatus | null, message: string, codes: number[] = []) => ({
    status,
    message,
    warnings: [],
    codes,
  });
  if (!i.tokenValid) return fail("token_invalido", "O token da Meta não é válido.");
  if (!i.reachable)
    return fail("sem_permissao", "O token da Meta não alcança a conta ou o número desta loja.");
  if (!i.phone.ok) {
    const s = statusFromGraphError(i.phone.code);
    return fail(
      s,
      s ? i.phone.message : `Não foi possível ler o número na Meta: ${i.phone.message}`,
      i.phone.code == null ? [] : [i.phone.code],
    );
  }
  const platform = i.phone.json["platform_type"];
  if (typeof platform === "string" && platform !== "CLOUD_API")
    return fail("desconectado", `O número não está na Cloud API (plataforma: ${platform}).`);
  const h = i.health;
  const errors = (h?.entities ?? []).flatMap((e) => e.errors ?? []);
  const codes = errors.map((e) => e.error_code).filter((c): c is number => typeof c === "number");
  if (h?.can_send_message === "BLOCKED") {
    const why = errors
      .map((e) => [e.error_description, e.possible_solution].filter(Boolean).join(" — "))
      .filter(Boolean);
    return fail("restrito", why.join(" | ") || "A Meta bloqueou o envio de mensagens.", codes);
  }
  if (!h?.can_send_message)
    return fail(null, "A Meta não informou se o número pode enviar mensagens.", codes);
  const warnings =
    h.can_send_message === "LIMITED"
      ? (h.entities ?? []).flatMap((e) => e.additional_info ?? [])
      : [];
  return {
    status: "conectado",
    message: "Conexão verificada na Meta.",
    warnings,
    codes,
  };
}
