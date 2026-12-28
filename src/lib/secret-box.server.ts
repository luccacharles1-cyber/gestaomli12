// Cofre de segredos (SOMENTE SERVIDOR): AES-256-GCM com chave derivada de uma variável de ambiente e a loja
// como dado autenticado (um segredo copiado para outra loja não abre). Formato "v1.iv.tag.corpo" em base64.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export type SecretBox = {
  encrypt(text: string, storeId: string): string;
  decrypt(enc: string, storeId: string): string;
};

/** missing: mensagem quando a variável não está configurada; unreadable: quando o segredo não abre. */
export function secretBox(envName: string, missing: string, unreadable: string): SecretBox {
  const key = (): Buffer => {
    const s = process.env[envName]?.trim() ?? "";
    if (s.length < 32) throw new Error(missing);
    return createHash("sha256").update(s).digest();
  };
  return {
    encrypt(text, storeId) {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key(), iv).setAAD(Buffer.from(storeId));
      const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
      return [
        "v1",
        iv.toString("base64"),
        c.getAuthTag().toString("base64"),
        body.toString("base64"),
      ].join(".");
    },
    decrypt(enc, storeId) {
      const [v, iv, tag, body] = enc.split(".");
      if (v !== "v1" || !iv || !tag || !body) throw new Error(unreadable);
      const k = key();
      try {
        const d = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64"))
          .setAAD(Buffer.from(storeId))
          .setAuthTag(Buffer.from(tag, "base64"));
        return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
      } catch {
        throw new Error(unreadable);
      }
    },
  };
}
