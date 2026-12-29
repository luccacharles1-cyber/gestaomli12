import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConcludeButton } from "./Dashboard";

describe("Concluir contratação", () => {
  it("fica travado sem termos publicados e abre com eles", () => {
    expect(renderToStaticMarkup(<ConcludeButton termsOk={false} onClick={() => {}} />)).toMatch(/ disabled=""/);
    expect(renderToStaticMarkup(<ConcludeButton termsOk onClick={() => {}} />)).not.toMatch(/ disabled=""/);
  });
});
