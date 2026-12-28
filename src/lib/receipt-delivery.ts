import { useState } from "react";
import type { jsPDF as PDF } from "jspdf";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { whatsappUrl } from "./crm";
import type { Logo } from "./receipt-document";

/**
 * Logo da loja em PNG. "preto" pinta a logo de fundo transparente (padrão do recibo da DeLucca);
 * "original" mantém as cores e só escurece a logo clara demais para o papel branco.
 */
export async function loadReceiptLogo(
  path: string | null,
  color: "preto" | "original",
): Promise<Logo> {
  if (!path) return null;
  try {
    const signed = await supabase.storage.from("store-files").createSignedUrl(path, 300);
    if (signed.error) throw signed.error;
    const response = await fetch(signed.data.signedUrl);
    if (!response.ok) throw new Error("logo");
    const url = URL.createObjectURL(await response.blob());
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const k = Math.min(1, 700 / img.naturalWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      if (data[3] === 0) {
        let light = 0,
          count = 0;
        for (let i = 0; i < data.length; i += 16)
          if (data[i + 3]! > 128) {
            light += (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
            count++;
          }
        if (color === "preto" || (count > 0 && light / count > 215)) {
          ctx.globalCompositeOperation = "source-in";
          ctx.fillStyle = "#000";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      }
      return { data: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height };
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    toast.warning("A logo não carregou. O documento saiu sem ela.");
    return null;
  }
}

type Make = () => Promise<PDF>;
/** Ver, baixar e enviar um PDF. Nada é enviado sozinho: o usuário confirma no WhatsApp ou no e-mail. */
export function useReceiptDelivery() {
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError"))
        toast.error("Não foi possível gerar o documento.");
    } finally {
      setBusy(false);
    }
  }
  /** A janela abre no clique (senão o navegador bloqueia) e recebe o endereço depois do PDF pronto. */
  async function inNewTab(make: () => Promise<string>) {
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    await run(async () => {
      try {
        const url = await make();
        if (tab) tab.location.href = url;
        else toast.error("O navegador bloqueou a nova aba. Libere os pop-ups e tente de novo.");
      } catch (e) {
        tab?.close();
        throw e;
      }
    });
  }
  return {
    busy,
    view: (make: Make) => inNewTab(async () => String((await make()).output("bloburl"))),
    download: (make: Make, filename: string) =>
      run(async () => {
        (await make()).save(filename);
      }),
    async whatsapp(make: Make, filename: string, phone: string, message: string) {
      if (
        window.matchMedia("(pointer: coarse)").matches &&
        typeof navigator.canShare === "function"
      ) {
        await run(async () => {
          const file = new File([(await make()).output("blob")], filename, {
            type: "application/pdf",
          });
          if (!navigator.canShare({ files: [file] })) throw new Error("share");
          await navigator.share({ files: [file], text: message });
        });
        return;
      }
      const chat = whatsappUrl(phone);
      if (!chat) {
        toast.error("Informe o WhatsApp do cliente.");
        return;
      }
      await inNewTab(async () => {
        (await make()).save(filename);
        toast.info("PDF baixado. Anexe o arquivo na conversa que abriu.");
        return `${chat}?text=${encodeURIComponent(message)}`;
      });
    },
    email: (make: Make, filename: string, to: string, subject: string, message: string) =>
      run(async () => {
        (await make()).save(filename);
        toast.info("PDF baixado. Anexe o arquivo no e-mail que abriu.");
        window.location.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`;
      }),
  };
}
