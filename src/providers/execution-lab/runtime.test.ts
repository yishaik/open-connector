import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createLabContext, executeLabAction } from "./runtime.ts";

const values = {
  baseUrl: "https://execution.example.com",
  accessClientId: "test-client",
  accessClientSecret: "test-secret",
};
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const agent = () => response({ id: "agent-a", name: "Test", kind: "agent" });

describe("Execution Lab provider", () => {
  it("forces trusted-dev network deny and preserves idempotency", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(agent())
      .mockResolvedValueOnce(response({ id: "sbx_a" }, 201));
    await executeLabAction(
      "create",
      { memoryMiB: 192, idempotencyKey: "create-a", trust: "untrusted", networkPolicy: "allow" },
      createLabContext(values, "test-agent", fetcher),
    );
    const [, init] = fetcher.mock.calls[1]!;
    const headers = new Headers(init?.headers);
    expect(JSON.parse(String(init?.body))).toEqual({ trust: "trusted-dev", networkPolicy: "deny", memoryMiB: 192 });
    expect(headers.get("idempotency-key")).toBe("create-a");
    expect(headers.get("authorization")).toBe("Bearer test-agent");
    expect(headers.get("cf-access-client-id")).toBe("test-client");
    expect(headers.get("cf-access-client-secret")).toBe("test-secret");
    expect(init?.redirect).toBe("manual");
  });

  it("rejects an admin before any execution", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ id: "admin", name: "Admin", kind: "admin" }));
    await expect(
      executeLabAction("destroy", { sandboxId: "sbx_a" }, createLabContext(values, "test-admin", fetcher)),
    ).rejects.toThrow("Only a scoped");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects a redirect without following it", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://other.example.com" } }));
    await expect(executeLabAction("list", {}, createLabContext(values, "test-agent", fetcher))).rejects.toThrow(
      "HTTP 302",
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects traversal and invalid IDs", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => agent());
    const ctx = createLabContext(values, "test-agent", fetcher);
    await expect(
      executeLabAction("upload", { sandboxId: "sbx_a", path: "/mnt/share/../secret", contentBase64: "YQ==" }, ctx),
    ).rejects.toThrow("File must");
    await expect(executeLabAction("destroy", { sandboxId: "../admin" }, ctx)).rejects.toThrow("Invalid resource ID");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects insecure origin", () => {
    expect(() =>
      createLabContext({ ...values, baseUrl: "http://execution.example.com" }, "test-agent", vi.fn<typeof fetch>()),
    ).toThrow();
  });

  it("rejects argv outside the lab limits before exec", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => agent());
    const argv = Array.from({ length: 33 }, () => "echo");
    await expect(
      executeLabAction(
        "exec",
        { sandboxId: "sbx_a", argv, idempotencyKey: "exec-a" },
        createLabContext(values, "test-agent", fetcher),
      ),
    ).rejects.toThrow("Invalid argv");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("returns checksum-verified artifact bytes", async () => {
    const bytes = new TextEncoder().encode("hello-bytes");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(agent())
      .mockResolvedValueOnce(
        response({
          job: { id: "job_a", state: "COMPLETED" },
          artifact: { id: "art_a", sha256, size: bytes.byteLength, name: "note.txt" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(bytes, {
          status: 200,
          headers: { "content-type": "application/octet-stream", "x-checksum-sha256": sha256 },
        }),
      );
    const result = await executeLabAction(
      "download",
      { sandboxId: "sbx_a", path: "/mnt/share/note.txt" },
      createLabContext(values, "test-agent", fetcher),
    );
    expect(result).toMatchObject({ contentBase64: Buffer.from(bytes).toString("base64"), sha256 });
    expect(String(fetcher.mock.calls[2]?.[0])).toBe("https://execution.example.com/api/v1/artifacts/art_a");
  });
});
