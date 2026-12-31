import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IMEI_LOOKUP_URL } from "@/lib/imei-lookup";
import { ConsultaImei } from "./consulta-imei";

function click(desktop: boolean, init = {}) {
  const open = vi.fn();
  vi.stubGlobal("open", open);
  vi.stubGlobal("matchMedia", () => ({ matches: desktop }));
  render(<ConsultaImei />);
  const link = screen.getByRole("link", { name: "Abrir site de consulta" });
  const event = createEvent.click(link, init);
  fireEvent(link, event);
  return { open, prevented: event.defaultPrevented };
}

describe("Consulta IMEI", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("no computador abre uma janela menor, sem acesso ao Gestão MLI", () => {
    const { open, prevented } = click(true);
    expect(prevented).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      IMEI_LOOKUP_URL,
      "_blank",
      expect.stringMatching(/^popup,noopener,noreferrer,width=900,/),
    );
  });
  it("no celular e com Cmd/Ctrl segue o link normal", () => {
    expect(click(false).open).not.toHaveBeenCalled();
    document.body.innerHTML = "";
    const { open, prevented } = click(true, { metaKey: true });
    expect(open).not.toHaveBeenCalled();
    expect(prevented).toBe(false);
  });

  it("abre o site original em nova aba, sem repassar referência, e não usa iframe", () => {
    const { container } = render(<ConsultaImei />);
    const link = screen.getByRole("link", { name: "Abrir site de consulta" });
    expect(link).toHaveAttribute("href", IMEI_LOOKUP_URL);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(IMEI_LOOKUP_URL).toMatch(/^https:\/\//);
    expect(container.querySelector("iframe, input")).toBeNull();
  });
});
