import { describe, expect, it } from "vitest";
import {
  igAuthorizeUrl,
  igErrorMessage,
  igWindowOpen,
  parseInstagramWebhook,
  signIgState,
  verifyIgState,
} from "./instagram";

const body = (messaging: unknown[], object = "instagram") => ({
  object,
  entry: [{ id: "17841400000000001", time: 1, messaging }],
});

describe("Instagram webhook", () => {
  it("reads an incoming DM with the customer IGSID and a stable delivery id", () => {
    const [e] = parseInstagramWebhook(
      body([
        {
          sender: { id: "IGSID-1" },
          recipient: { id: "17841400000000001" },
          timestamp: 1764590000000,
          message: { mid: "m_1", text: "Oi, tem iPhone 15?" },
        },
      ]),
      "h",
    );
    expect(e).toMatchObject({
      delivery_id: "h:0:0",
      ig_user_id: "17841400000000001",
      kind: "message",
      igsid: "IGSID-1",
      mid: "m_1",
      text: "Oi, tem iPhone 15?",
      type: "text",
    });
    expect(e!.timestamp).toBe(new Date(1764590000000).toISOString());
  });

  it("reads an echo (reply sent from the Instagram app) with the customer as recipient", () => {
    const [e] = parseInstagramWebhook(
      body([
        {
          sender: { id: "17841400000000001" },
          recipient: { id: "IGSID-1" },
          timestamp: 1,
          message: { mid: "m_2", text: "Temos sim", is_echo: true },
        },
      ]),
      "h",
    );
    expect(e).toMatchObject({ kind: "echo", igsid: "IGSID-1", mid: "m_2" });
  });

  it("reads attachments and edits, and ignores other objects", () => {
    const [img, edit] = parseInstagramWebhook(
      body([
        {
          sender: { id: "IGSID-1" },
          recipient: { id: "x" },
          timestamp: 1,
          message: { mid: "m_3", attachments: [{ type: "image", payload: { url: "https://x" } }] },
        },
        {
          sender: { id: "IGSID-1" },
          recipient: { id: "x" },
          timestamp: 1,
          message_edit: { mid: "m_1", text: "Oi, tem iPhone 16?", num_edit: 1 },
        },
      ]),
      "h",
    );
    expect(img).toMatchObject({ kind: "message", type: "image", text: null });
    expect(edit).toMatchObject({ kind: "edit", mid: "m_1", text: "Oi, tem iPhone 16?" });
    expect(parseInstagramWebhook(body([], "page"), "h")).toEqual([]);
  });

  it("gives the same delivery ids to a redelivered body", () => {
    const b = body([
      {
        sender: { id: "a" },
        recipient: { id: "b" },
        timestamp: 1,
        message: { mid: "m", text: "x" },
      },
    ]);
    expect(parseInstagramWebhook(b, "abc").map((e) => e.delivery_id)).toEqual(
      parseInstagramWebhook(b, "abc").map((e) => e.delivery_id),
    );
  });
});

describe("Instagram rules", () => {
  it("allows replies only inside 24 hours after the customer's last message", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");
    expect(igWindowOpen("2026-11-30T13:00:00Z", now)).toBe(true);
    expect(igWindowOpen("2026-11-30T11:00:00Z", now)).toBe(false);
    expect(igWindowOpen(null, now)).toBe(false);
  });

  it("explains Meta errors and flags expired connections", () => {
    expect(igErrorMessage({ code: 190, message: "Error validating access token" })).toMatchObject({
      expired: true,
    });
    expect(
      igErrorMessage({ code: 10, error_subcode: 2534022, message: "outside of allowed window" })
        .message,
    ).toContain("24 horas");
    expect(igErrorMessage({ code: 200, message: "Requires permission" }).message).toContain(
      "permissão",
    );
    expect(igErrorMessage({ code: 1, message: "Something" }).message).toBe(
      "A Meta recusou a mensagem: Something",
    );
  });

  it("signs the connection state and rejects tampering or expiry", async () => {
    const t = await signIgState({ s: "store", u: "user" }, "secret", 1000);
    expect(await verifyIgState(t, "secret", 2000)).toMatchObject({ s: "store", u: "user" });
    expect(await verifyIgState(t, "other", 2000)).toBeNull();
    expect(await verifyIgState(t.replace(/^./, "x"), "secret", 2000)).toBeNull();
    expect(await verifyIgState(t, "secret", 1000 + 16 * 60_000)).toBeNull();
  });

  it("builds the Instagram Login authorize URL with the messaging scopes", () => {
    const u = new URL(
      igAuthorizeUrl("123", "https://app.example/api/public/instagram/callback", "st"),
    );
    expect(u.origin + u.pathname).toBe("https://www.instagram.com/oauth/authorize");
    expect(u.searchParams.get("scope")).toBe(
      "instagram_business_basic,instagram_business_manage_messages",
    );
    expect(u.searchParams.get("response_type")).toBe("code");
  });
});
