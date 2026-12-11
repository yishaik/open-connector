import { describe, expect, it, vi } from "vitest";
import { credentialValidators } from "./executors.ts";

const input = {
  apiKey: "synthetic-bearer",
  values: {
    apiKey: "synthetic-bearer",
    baseUrl: "https://bridge.example.com",
    cfAccessClientId: "synthetic-client",
    cfAccessClientSecret: "synthetic-secret",
  },
};

describe("WhatsApp Workers credential validation", () => {
  it("uses manual redirect mode supported by Workers", async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.redirect !== "manual") throw new TypeError("Invalid redirect value");
      return Response.json({ connected: true, archiveReady: true });
    });
    await expect(credentialValidators.apiKey!(input, { fetcher })).resolves.toMatchObject({
      profile: { displayName: "WhatsApp Personal Bridge" },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({
      authorization: "Bearer synthetic-bearer",
      "CF-Access-Client-Id": "synthetic-client",
      "CF-Access-Client-Secret": "synthetic-secret",
    });
  });

  it("refuses an unfollowed redirect without forwarding credentials", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://other.example.com/" },
        }),
    );
    await expect(credentialValidators.apiKey!(input, { fetcher })).rejects.toThrow("WhatsApp bridge rejected request");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    [302, "upstream_redirect"],
    [401, "upstream_auth_rejected"],
    [403, "upstream_auth_rejected"],
    [429, "upstream_rate_limited"],
    [502, "upstream_unavailable"],
    [522, "upstream_edge_error"],
    [409, "upstream_rejected"],
  ])("classifies HTTP %i without reading the response body", async (status, reason) => {
    const response = new Response("synthetic-private-text", { status });
    const reader = vi.spyOn(response.body!, "getReader");
    const fetcher = vi.fn(async () => response);
    await expect(credentialValidators.apiKey!(input, { fetcher })).rejects.toMatchObject({
      message: "WhatsApp bridge rejected request",
      status,
      details: { reason },
    });
    expect(reader).not.toHaveBeenCalled();
    expect(response.bodyUsed).toBe(false);
  });

  it("classifies invalid JSON without copying provider body text", async () => {
    const fetcher = vi.fn(async () => new Response("synthetic-private-text"));
    await expect(credentialValidators.apiKey!(input, { fetcher })).rejects.toMatchObject({
      message: "WhatsApp bridge returned invalid JSON",
      status: 502,
      details: { reason: "upstream_invalid_json" },
    });
  });

  it("classifies an oversized success response", async () => {
    const fetcher = vi.fn(async () => new Response("{}", { headers: { "content-length": "6291457" } }));
    await expect(credentialValidators.apiKey!(input, { fetcher })).rejects.toMatchObject({
      status: 502,
      details: { reason: "upstream_response_limit" },
    });
  });
});
