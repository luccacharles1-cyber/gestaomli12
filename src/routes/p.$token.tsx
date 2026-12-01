import { createFileRoute } from "@tanstack/react-router";
import { MessageCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { formatBRL } from "@/lib/money";
import { Button } from "@/components/ui/button";

type Share = {
  title: string;
  details: string | null;
  price: number | string | null;
  image_path: string | null;
  store_name: string;
  store_phone: string | null;
  available: boolean;
};

/** Página pública do produto (link enviado no WhatsApp). Só dados comerciais; a prévia usa og:image. */
export const Route = createFileRoute("/p/$token")({
  loader: async ({ params }) => {
    const { data } = await supabase.rpc("get_device_share", { _token: params.token });
    const share = (data ?? null) as Share | null;
    const image = share?.image_path ? supabase.storage.from("share-cards").getPublicUrl(share.image_path).data.publicUrl : null;
    return { share, image };
  },
  head: ({ loaderData }) => {
    const s = loaderData?.share;
    const title = s ? `${s.title}${s.price ? ` — ${formatBRL(s.price)}` : ""}` : "Produto — MLI Gestão";
    const description = s ? [s.details, s.available ? null : "Indisponível no momento", s.store_name].filter(Boolean).join(" · ") : "Link de produto";
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "product" },
        ...(loaderData?.image
          ? [
              { property: "og:image", content: loaderData.image },
              { property: "og:image:width", content: "1080" },
              { property: "og:image:height", content: "1350" },
              { name: "twitter:card", content: "summary_large_image" },
              { name: "twitter:image", content: loaderData.image },
            ]
          : [{ name: "twitter:card", content: "summary" }]),
        { name: "robots", content: "noindex" },
      ],
    };
  },
  component: ProductPage,
});

function ProductPage() {
  const { share: s, image } = Route.useLoaderData();
  if (!s) {
    return <main className="mx-auto grid min-h-dvh max-w-md place-items-center p-6 text-center text-sm text-muted-foreground">Este link de produto não existe mais.</main>;
  }
  const phone = (s.store_phone ?? "").replace(/\D/g, "");
  const to = phone ? (phone.length <= 11 ? `55${phone}` : phone) : "";
  const msg = encodeURIComponent(`Olá! Tenho interesse no ${s.title}${s.price ? ` (${formatBRL(s.price)})` : ""}.`);
  return (
    <main className="mx-auto min-h-dvh max-w-md space-y-4 p-4">
      {image && <img src={image} alt={s.title} className="w-full rounded-xl border" />}
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">{s.title}</h1>
        {s.details && <p className="text-sm text-muted-foreground">{s.details}</p>}
        {s.price != null && <p className="font-display text-3xl font-semibold">{formatBRL(s.price)}</p>}
        {!s.available && <p className="rounded-md border p-2 text-sm">Este aparelho não está mais disponível. Fale com a loja para ver outras opções.</p>}
      </div>
      {to && (
        <Button asChild className="w-full bg-[#25D366] text-white hover:bg-[#1ebe5b]">
          <a href={`https://wa.me/${to}?text=${msg}`} target="_blank" rel="noopener noreferrer"><MessageCircle className="mr-1 h-4 w-4" />Falar com {s.store_name} no WhatsApp</a>
        </Button>
      )}
      <p className="text-center text-xs text-muted-foreground">{s.store_name}</p>
    </main>
  );
}
