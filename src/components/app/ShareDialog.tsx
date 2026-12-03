import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Copy, Download, MessageCircle, Share2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store-context";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { type Device } from "@/lib/devices";
import { deviceShareText } from "@/lib/device-share";
import { renderProductCard, type CardImage } from "@/lib/product-card";
import { preparePhoto, type PreparedPhoto } from "@/lib/photo-redact";
import { signedUrls } from "@/lib/storage";
import { centsToDecimal, centsToInput, parseBRLToCents, toCents } from "@/lib/money";

type Photo = { id: string; url: string; path: string };

/** iPhone/iPad (inclui iPad que se apresenta como Mac). */
function isAppleMobile() {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/**
 * Compartilha o aparelho: cartão do produto (imagem com preço), fotos reais e texto comercial.
 * Nunca envia custo, fornecedor ou observações internas.
 */
export function ShareDialog({ device, photos, onChanged }: { device: Device; photos: Photo[]; onChanged?: () => void }) {
  const { store, perms } = useStore();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>(() => photos.map((p) => p.id));
  const [withText, setWithText] = useState(true);
  const [withPrice, setWithPrice] = useState(true);
  const [withCard, setWithCard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState("");
  const [priceInput, setPriceInput] = useState(device.sale_price != null ? centsToInput(toCents(device.sale_price)) : "");
  const [cardUrl, setCardUrl] = useState<string | null>(null);

  useEffect(() => setSelected(photos.map((p) => p.id)), [photos]);
  const priceCents = parseBRLToCents(priceInput);
  const shareDevice = { ...device, sale_price: withPrice && priceCents && priceCents > 0 ? centsToDecimal(priceCents) : null } as Device;
  const { text, omitted } = deviceShareText(shareDevice, withText, withPrice);
  const pricePending = device.sale_price == null || toCents(device.sale_price) <= 0;

  async function photoBlob(p: Photo): Promise<Blob> {
    const res = await fetch(p.url);
    if (!res.ok) throw new Error("Não foi possível carregar uma das fotos. Tente novamente.");
    return res.blob();
  }

  // Foto do cartão tratada (IMEI/serial/código de barras ocultos) e logo da loja, preparadas uma vez.
  const treated = useRef(new Map<string, Promise<PreparedPhoto>>());
  const [hiddenCount, setHiddenCount] = useState(0);
  const logo = useRef<{ path: string | null; img: Promise<CardImage | null> } | null>(null);
  const priceRef = useRef<HTMLInputElement>(null);

  function storeLogo(): Promise<CardImage | null> {
    const path = store.logo_path ?? null;
    if (logo.current?.path === path) return logo.current.img;
    const img = (async () => {
      if (!path) return null;
      try {
        const url = (await signedUrls([path]))[path];
        if (!url) return null;
        const res = await fetch(url);
        return res.ok ? await createImageBitmap(await res.blob()) : null;
      } catch {
        return null;
      }
    })();
    logo.current = { path, img };
    return img;
  }

  function cardPhoto(p: Photo): Promise<PreparedPhoto> {
    let job = treated.current.get(p.path);
    if (!job) {
      job = photoBlob(p).then((b) => preparePhoto(b));
      job.catch(() => treated.current.delete(p.path));
      treated.current.set(p.path, job);
    }
    return job;
  }

  async function makeCard(): Promise<File> {
    const first = photos.find((p) => selected.includes(p.id));
    const [img, photo] = await Promise.all([storeLogo(), first ? cardPhoto(first) : Promise.resolve(null)]);
    return renderProductCard(shareDevice, { name: store.name, logo: img }, photo?.canvas ?? null);
  }

  /** O cartão leva o preço: sem preço válido, pede para informar antes de exportar. */
  const needsPrice = withCard && withPrice && !(priceCents && priceCents > 0);
  function askPrice(): boolean {
    if (!needsPrice) return false;
    toast.error("Informe o preço de venda para gerar o cartão.");
    priceRef.current?.focus();
    return true;
  }

  // O iPhone só deixa compartilhar/salvar logo após o toque: o cartão e as fotos ficam prontos
  // assim que a janela abre (e quando mudam as opções), para o clique não esperar nada.
  const filesKey = [withCard, withPrice, priceInput, selected.join(",")].join("|");
  const [prepared, setPrepared] = useState<{ key: string; files: File[] } | null>(null);
  useEffect(() => {
    if (!open) return;
    let url: string | null = null;
    let cancelled = false;
    const t = setTimeout(() => {
      loadFiles()
        .then(async (files) => {
          if (cancelled) return;
          setPrepared({ key: filesKey, files });
          // Prévia do cartão sempre que a opção estiver marcada, mesmo sem preço (aí só não exporta).
          const card = !withCard ? null : files[0]?.type === "image/png" ? files[0] : await makeCard();
          if (cancelled) return;
          if (card) {
            url = URL.createObjectURL(card);
            setCardUrl(url);
          } else setCardUrl(null);
        })
        .catch(() => { if (!cancelled) { setPrepared(null); setCardUrl(null); } });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
      if (url) URL.revokeObjectURL(url);
    };
  }, [open, filesKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Fotos reais selecionadas (cópias com IMEI/serial/código de barras ocultos) e, se marcado, o cartão. */
  async function loadFiles(): Promise<File[]> {
    const chosen = photos.filter((p) => selected.includes(p.id));
    const name = device.model.trim().replace(/\s+/g, "-") || "aparelho";
    const treatedPhotos = await Promise.all(chosen.map((p) => cardPhoto(p)));
    setHiddenCount(treatedPhotos.reduce((n, t) => n + t.hidden, 0));
    const files = await Promise.all(
      treatedPhotos.map(async (t, i) => {
        const blob: Blob = await new Promise((res, rej) => t.canvas.toBlob((b) => (b ? res(b) : rej(new Error("Falha ao preparar a foto."))), "image/jpeg", 0.92));
        return new File([blob], `${name}-${i + 1}.jpg`, { type: "image/jpeg" });
      }),
    );
    return withCard && !needsPrice ? [await makeCard(), ...files] : files;
  }

  /** Arquivos já prontos para as opções atuais; senão monta agora. */
  async function currentFiles(): Promise<File[]> {
    return prepared && prepared.key === filesKey ? prepared.files : loadFiles();
  }

  async function share() {
    if (!withCard && !selected.length && !text) { toast.error("Escolha uma foto, o cartão ou a descrição."); return; }
    if (askPrice()) return;
    setBusy(true);
    try {
      const files = await currentFiles();
      const data: ShareData = files.length ? { files, ...(text ? { text } : {}) } : { text };
      if (typeof navigator.share === "function" && (!navigator.canShare || navigator.canShare(data))) {
        await navigator.share(data);
      } else if (files.length) {
        toast.info("Este navegador não compartilha imagens. Baixando as fotos para você anexar.");
        download(files);
      } else {
        await navigator.clipboard.writeText(text);
        toast.success("Descrição copiada. Cole no WhatsApp.");
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) toast.error("Não foi possível compartilhar. Use Baixar e Copiar descrição e preço.");
    } finally {
      setBusy(false);
    }
  }

  /** "Baixar" salva as fotos selecionadas (e o cartão, se marcado), direto, sem pedir pasta. */
  async function downloadAll() {
    if (askPrice()) return;
    if (!withCard && !selected.length) { toast.error("Marque ao menos uma foto para baixar."); return; }
    setBusy(true);
    try {
      const files = await currentFiles();
      // iPhone/iPad não baixam arquivo por link: abre a folha do sistema com "Salvar imagem".
      if (isAppleMobile() && typeof navigator.share === "function" && (!navigator.canShare || navigator.canShare({ files }))) {
        try {
          await navigator.share({ files });
        } catch (e) {
          if (e instanceof DOMException && e.name === "AbortError") return;
          toast.info("Toque e segure a foto e escolha \"Salvar na Fotos\".");
        }
        return;
      }
      download(files);
    } catch {
      toast.error("Não foi possível baixar. Clique com o botão direito na foto e escolha \"Salvar imagem como\".");
    } finally {
      setBusy(false);
    }
  }

  async function savePrice() {
    if (!priceCents || priceCents <= 0) { toast.error("Informe o preço de venda."); return; }
    const { error } = await supabase.from("devices").update({ sale_price: Number(centsToDecimal(priceCents)) }).eq("id", device.id).eq("store_id", store.id);
    if (error) { toast.error(error.message); return; }
    toast.success("Preço salvo no cadastro do aparelho.");
    onChanged?.();
  }

  /** Abre o WhatsApp com a descrição e o preço; com número, abre a conversa do cliente. */
  /**
   * Abre o WhatsApp com texto, preço e o link do produto. O link mostra a prévia com a imagem do cartão
   * (o WhatsApp não aceita imagem direto pelo link). Com número, abre a conversa do cliente.
   */
  async function openWhatsapp() {
    const digits = phone.replace(/\D/g, "");
    const to = digits ? (digits.length <= 11 ? `55${digits}` : digits) : "";
    if (digits && (to.length < 12 || to.length > 13)) { toast.error("Número inválido. Use DDD + número, por exemplo 31 99999-0000."); return; }
    // A prévia do link usa o cartão, que precisa de preço; sem preço vai só o texto.
    const noLinkCard = withPrice && !(priceCents && priceCents > 0);
    // Abre a aba já no clique (senão o navegador bloqueia) e preenche quando o link estiver pronto.
    const win = window.open("about:blank", "_blank");
    setBusy(true);
    let link = "";
    try {
      if (noLinkCard) throw new Error("sem preço para a imagem do link");
      const card = await makeCard();
      const path = `${store.id}/${crypto.randomUUID()}.png`;
      const up = await supabase.storage.from("share-cards").upload(path, card, { contentType: "image/png", upsert: false });
      if (up.error) throw up.error;
      const { data: token, error } = await supabase.rpc("create_device_share", {
        _device_id: device.id,
        _price: withPrice && priceCents && priceCents > 0 ? Number(centsToDecimal(priceCents)) : null,
        _image_path: path,
      });
      if (error) throw error;
      const base = (import.meta.env["VITE_PUBLIC_APP_URL"] as string | undefined)?.replace(/\/+$/, "") || window.location.origin;
      link = `${base}/p/${token as string}`;
      if (/localhost|127\.0\.0\.1/.test(base)) toast.info("Link gerado no computador local: a prévia com imagem só aparece no WhatsApp com o site publicado.");
    } catch (e) {
      toast.error(`Não foi possível gerar o link com imagem (${e instanceof Error ? e.message : "erro"}). Enviando só o texto.`);
    } finally {
      setBusy(false);
    }
    const message = [text, link].filter(Boolean).join("\n\n");
    const url = `https://wa.me/${to}${message ? `?text=${encodeURIComponent(message)}` : ""}`;
    if (win) win.location.href = url;
    else window.open(url, "_blank", "noopener,noreferrer");
  }

  async function copyText() {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Texto copiado.");
    } catch {
      toast.error("Não foi possível copiar. Selecione e copie o texto da prévia.");
    }
  }

  function download(files: File[]) {
    for (const f of files) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(f);
      a.download = f.name;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    }
  }


  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline"><Share2 className="mr-1 h-4 w-4" />Compartilhar</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Compartilhar aparelho</DialogTitle>
          <DialogDescription>Vão as fotos selecionadas e a descrição com o preço. Custos e dados internos nunca saem.</DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="share-price">Preço de venda {pricePending && <span className="text-amber-700 dark:text-amber-300">(pendente no cadastro)</span>}</Label>
          <div className="flex gap-2">
            <Input ref={priceRef} id="share-price" inputMode="decimal" aria-invalid={needsPrice || undefined} placeholder="R$ 0,00" value={priceInput} onChange={(e) => setPriceInput(e.target.value)} />
            {perms.manageInventory && pricePending && (
              <Button type="button" variant="outline" className="shrink-0" onClick={() => void savePrice()}>Salvar no cadastro</Button>
            )}
          </div>
          {needsPrice && <p className="text-xs text-destructive">Informe o preço de venda para exportar o cartão.</p>}
        </div>

        <label className="flex items-center gap-2 text-sm"><Checkbox checked={withCard} onCheckedChange={(v) => setWithCard(v === true)} />Incluir também o cartão do produto (imagem com o preço)</label>
        {withCard && cardUrl && <img src={cardUrl} alt="Cartão do produto" className="mx-auto max-h-80 rounded-md border" />}
        {hiddenCount > 0 && <p className="text-center text-xs text-muted-foreground">IMEI, serial ou código de barras visível nas fotos foi ocultado no envio ({hiddenCount} {hiddenCount === 1 ? "trecho" : "trechos"}). As fotos cadastradas não mudam.</p>}

        {photos.length > 0 ? (
          <div className="grid grid-cols-3 gap-2">
            {photos.map((p, i) => {
              const on = selected.includes(p.id);
              return (
                <Button
                  key={p.id}
                  type="button"
                  variant="ghost"
                  aria-label={`Foto ${i + 1}`}
                  aria-pressed={on}
                  onClick={() => setSelected((s) => (on ? s.filter((x) => x !== p.id) : [...s, p.id]))}
                  className={`relative aspect-square h-auto w-full overflow-hidden rounded-md border-2 p-0 ${on ? "border-gold" : "border-transparent opacity-50"}`}
                >
                  <img src={p.url} alt="" className="h-full w-full object-cover" />
                </Button>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Este aparelho ainda não tem fotos: o cartão sai com o nome do modelo. Adicione fotos na página do aparelho para elas aparecerem no cartão.</p>
        )}

        <label className="flex items-center gap-2 text-sm"><Checkbox checked={withText} onCheckedChange={(v) => setWithText(v === true)} />Incluir descrição comercial</label>
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={withPrice} onCheckedChange={(v) => setWithPrice(v === true)} />Incluir preço de venda</label>
        <div className="space-y-2" aria-live="polite">
          <p className="text-sm font-medium">Prévia do texto</p>
          <p className="select-text whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-sm" data-testid="share-text-preview">{text || "Nenhum texto será compartilhado."}</p>
          {omitted.map((notice) => <p key={notice} className="text-xs text-muted-foreground">{notice}</p>)}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="share-phone">WhatsApp do cliente (opcional)</Label>
          <div className="flex gap-2">
            <Input id="share-phone" inputMode="tel" placeholder="DDD + número" value={phone} onChange={(e) => setPhone(e.target.value)} />
            <Button type="button" className="shrink-0 bg-[#25D366] text-white hover:bg-[#1ebe5b]" onClick={() => void openWhatsapp()} disabled={busy}><MessageCircle className="mr-1 h-4 w-4" />Enviar no WhatsApp</Button>
          </div>
          <p className="text-xs text-muted-foreground">Sem número, o WhatsApp abre para você escolher o contato.</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={copyText} disabled={busy || !text}><Copy className="mr-1 h-4 w-4" />Copiar descrição e preço</Button>
          <Button type="button" variant="outline" onClick={() => void downloadAll()} disabled={busy}><Download className="mr-1 h-4 w-4" />Baixar fotos</Button>
          <Button type="button" onClick={share} disabled={busy}><Share2 className="mr-1 h-4 w-4" />{busy ? "Preparando…" : "Compartilhar"}</Button>
        </div>
        <p className="text-xs text-muted-foreground">No celular, "Compartilhar" abre a lista de apps (WhatsApp incluso) com as fotos e o texto.</p>
      </DialogContent>
    </Dialog>
  );
}
