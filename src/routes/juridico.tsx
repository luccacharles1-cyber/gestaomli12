import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { BrandMark } from "@/components/app/BrandLogo";

/** Central Jurídica pública (sem login): Termos, Privacidade e demais políticas publicadas. */
export const Route = createFileRoute("/juridico")({
  component: JuridicoLayout,
});

function JuridicoLayout() {
  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b bg-card/90">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between gap-3 px-4">
          <Link to="/juridico" className="flex items-center gap-2.5">
            <BrandMark className="h-7 w-7" />
            <span className="font-display text-base font-semibold tracking-tight">Gestão MLI</span>
            <span className="hidden text-sm text-muted-foreground sm:inline">· Central Jurídica</span>
          </Link>
          <Link to="/auth" className="text-sm underline-offset-4 hover:underline">Entrar</Link>
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-4 py-8">
        <Outlet />
      </main>
      <footer className="mx-auto max-w-4xl px-4 pb-10 text-xs text-muted-foreground">
        <Link to="/juridico" className="underline-offset-4 hover:underline">Central Jurídica</Link>
        {" · "}
        <Link to="/juridico/$slug" params={{ slug: "termos-de-uso" }} className="underline-offset-4 hover:underline">Termos de Uso</Link>
        {" · "}
        <Link to="/juridico/$slug" params={{ slug: "politica-de-privacidade" }} className="underline-offset-4 hover:underline">Política de Privacidade</Link>
      </footer>
    </div>
  );
}
