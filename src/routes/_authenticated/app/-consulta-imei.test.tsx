import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IMEI_LOOKUP_URL } from "@/lib/imei-lookup";
import { ConsultaImei } from "./consulta-imei";

describe("Consulta IMEI", () => {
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
