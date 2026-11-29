import { describe, expect, it, vi } from "vitest";
import { createLabContext, executeLabAction } from "./runtime.ts";

const values = { baseUrl: "https://execution.example.com", accessClientId: "test-client", accessClientSecret: "test-secret" };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const agent = () => response({ id: "agent-a", name: "Test", kind: "agent" });

describe("Execution Lab provider", () => {
  it("forces trusted-dev network deny and preserves idempotency", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(agent()).mockResolvedValueOnce(response({ id: "sbx_a" }, 201));
    await executeLabAction("create", { memoryMiB: 192, idempotencyKey: "create-a", trust: "untrusted", networkPolicy: "allow" }, createLabContext(values, "test-agent", fetcher));
    const [, init] = fetcher.mock.calls[1]!;
    expect(JSON.parse(String(init?.body))).toEqual({ trust: "trusted-dev", networkPolicy: "deny", memoryMiB: 192 });
    expect(new Headers(init?.headers).get("idempotency-key")).toBe("create-a");
    expect(init?.redirect).toBe("manual");
  });
  it("rejects an admin before any execution", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ id: "admin", name: "Admin", kind: "admin" }));
    await expect(executeLabAction("destroy", { sandboxId: "sbx_a" }, createLabContext(values, "test-admin", fetcher))).rejects.toThrow("Only a scoped");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("rejects a redirect without following it", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://other.example.com" } }));
    await expect(executeLabAction("list", {}, createLabContext(values, "test-agent", fetcher))).rejects.toThrow("HTTP 302");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("rejects traversal and invalid IDs", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => agent());
    const ctx = createLabContext(values, "test-agent", fetcher);
    await expect(executeLabAction("upload", { sandboxId: "sbx_a", path: "/mnt/share/../secret", contentBase64: "YQ==" }, ctx)).rejects.toThrow("File must");
    await expect(executeLabAction("destroy", { sandboxId: "../admin" }, ctx)).rejects.toThrow("Invalid resource ID");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("rejects insecure origin", () => {
    expect(() => createLabContext({ ...values, baseUrl: "http://execution.example.com" }, "test-agent", vi.fn<typeof fetch>())).toThrow();
  });
});
