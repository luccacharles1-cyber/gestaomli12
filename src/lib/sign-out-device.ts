import { supabase } from "@/integrations/supabase/client";
import {
  deviceOwner,
  existingSubscription,
  forgetThisDevice,
  markSessionUser,
  nativeRegister,
} from "./push-client";
import { isNativeApp } from "./native-app";
import { pushRegisterNative, pushUnsubscribe } from "./sale-push.functions";

/**
 * Sai da conta neste aparelho. Antes, tira o aparelho das notificações de vendas (servidor + navegador), para que
 * ninguém que use o aparelho depois receba as vendas da conta anterior. Falha nessa etapa não impede a saída.
 */
export async function forgetPushBeforeSignOut() {
  await forgetThisDevice((endpoint) => pushUnsubscribe({ data: { endpoint } })).catch(
    () => undefined,
  );
}
export async function signOutThisDevice() {
  await forgetPushBeforeSignOut();
  return supabase.auth.signOut({ scope: "local" });
}

/**
 * Ao abrir o app: diz ao service worker qual conta está aberta (ele só mostra o conteúdo da venda para essa conta) e,
 * se este aparelho estava inscrito por outra conta, tira a inscrição — o novo usuário ativa de novo se quiser.
 */
export async function syncPushDevice(userId: string) {
  try {
    await markSessionUser(userId);
    const owner = deviceOwner();
    const sub = await existingSubscription();
    if (owner && owner !== userId && sub) {
      await forgetPushBeforeSignOut().then(() => markSessionUser(userId));
      return;
    }
    // App: o sistema pode trocar o token (reinstalação, restauração); renova em silêncio, sem pedir permissão.
    if (isNativeApp() && sub && owner === userId) {
      const r = await nativeRegister(
        (platform, token) => pushRegisterNative({ data: { platform, token, label: platform === "ios" ? "iPhone (app)" : "Android (app)" } }),
        { ask: false },
      );
      // Token trocado: o endereço antigo sai do servidor (não fica recebendo nem tentando envios).
      if (r.ok && r.endpoint !== sub.endpoint) await pushUnsubscribe({ data: { endpoint: sub.endpoint } }).catch(() => undefined);
    }
  } catch {
    /* sem suporte a push ou cache: nada a fazer */
  }
}
