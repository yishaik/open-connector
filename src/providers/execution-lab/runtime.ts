import { assertPublicHttpUrl, readBoundedResponseBytes } from "../../core/request.ts";
import { ProviderRequestError } from "../provider-runtime.ts";

export interface LabContext {
  origin: string;
  token: string;
  accessClientId: string;
  accessClientSecret: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
}

function invalid(message: string): ProviderRequestError {
  return new ProviderRequestError(400, message);
}

export function createLabContext(values: Record<string, string>, token: string, fetcher: typeof fetch, signal?: AbortSignal): LabContext {
  const url = assertPublicHttpUrl(values.baseUrl ?? "", { fieldName: "baseUrl", createError: invalid });
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw invalid("Execution Lab requires a protected HTTPS origin without a path, query or credentials");
  }
  if (!token || !values.accessClientId || !values.accessClientSecret) throw invalid("Agent and Access service credentials are required");
  return { origin: url.origin, token, accessClientId: values.accessClientId, accessClientSecret: values.accessClientSecret, fetcher, signal };
}

async function request(ctx: LabContext, path: string, method = "GET", body?: Record<string, unknown>, key?: string): Promise<Record<string, unknown>> {
  const headers = new Headers({
    accept: "application/json",
    authorization: "Bearer " + ctx.token,
    "CF-Access-Client-Id": ctx.accessClientId,
    "CF-Access-Client-Secret": ctx.accessClientSecret,
  });
  if (body !== undefined) headers.set("content-type", "application/json");
  if (key) headers.set("idempotency-key", key);
  const timeout = AbortSignal.timeout(40_000);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  const response = await ctx.fetcher(ctx.origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual", signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderRequestError(response.status >= 400 && response.status < 600 ? response.status : 502, "Execution Lab request rejected (HTTP " + response.status + ")");
  }
  const bytes = await readBoundedResponseBytes(response, { maxBytes: 1024 * 1024, fieldName: "Execution Lab response", createError: (message) => new ProviderRequestError(502, message) });
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new ProviderRequestError(502, "Execution Lab returned invalid JSON"); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new ProviderRequestError(502, "Execution Lab returned an unexpected response");
  return payload as Record<string, unknown>;
}

export async function verifyAgent(ctx: LabContext): Promise<{ id: string; name: string }> {
  const identity = await request(ctx, "/api/v1/session");
  if (identity.kind !== "agent" || typeof identity.id !== "string" || typeof identity.name !== "string") {
    throw new ProviderRequestError(403, "Only a scoped Execution Lab agent credential is permitted");
  }
  return { id: identity.id, name: identity.name };
}

function checkedId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw invalid("Invalid resource ID");
  return encodeURIComponent(value);
}
function checkedKey(value: unknown): string {
  if (typeof value !== "string" || !/^[\x21-\x7e]{1,128}$/.test(value)) throw invalid("A valid idempotency key is required");
  return value;
}
function checkedPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 256 || !value.startsWith("/mnt/share/") || value.includes("\\") || value.includes("\0") || value.split("/").slice(3).some(part => !part || part === "." || part === "..")) throw invalid("File must be under /mnt/share/");
  return value;
}

export async function executeLabAction(name: string, input: Record<string, unknown>, ctx: LabContext): Promise<unknown> {
  // Enforce agent identity even if a saved connection bypassed credential validation.
  await verifyAgent(ctx);
  const api = "/api/v1";
  const sb = () => api + "/sandboxes/" + checkedId(input.sandboxId);
  const job = () => api + "/jobs/" + checkedId(input.jobId);
  switch (name) {
    case "health": return request(ctx, "/health");
    case "list": return request(ctx, api + "/sandboxes");
    case "create": {
      const memoryMiB = input.memoryMiB ?? 192;
      if (typeof memoryMiB !== "number" || !Number.isInteger(memoryMiB) || memoryMiB < 128 || memoryMiB > 384) throw invalid("Invalid sandbox memory");
      return request(ctx, api + "/sandboxes", "POST", { trust: "trusted-dev", networkPolicy: "deny", memoryMiB }, checkedKey(input.idempotencyKey));
    }
    case "exec": {
      const argv = input.argv;
      const timeoutMs = input.timeoutMs ?? 15000;
      if (!Array.isArray(argv) || argv.length < 1 || argv.length > 64 || !argv.every(arg => typeof arg === "string" && arg.length <= 4096) || !argv[0]) throw invalid("Invalid argv");
      if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15000) throw invalid("Invalid timeout");
      return request(ctx, sb() + "/exec", "POST", { argv, timeoutMs, wait: false }, checkedKey(input.idempotencyKey));
    }
    case "sandbox_status": return request(ctx, sb());
    case "job_status": return request(ctx, job());
    case "logs": return request(ctx, job() + "/logs");
    case "cancel": return request(ctx, job() + "/cancel", "POST", {});
    case "upload": {
      const contentBase64 = input.contentBase64;
      if (typeof contentBase64 !== "string" || contentBase64.length > 349528 || !/^[A-Za-z0-9+/]*={0,2}$/.test(contentBase64)) throw invalid("Invalid or oversized file");
      return request(ctx, sb() + "/upload", "POST", { path: checkedPath(input.path), contentBase64 });
    }
    case "download": return request(ctx, sb() + "/download", "POST", { path: checkedPath(input.path) });
    case "artifacts": return request(ctx, api + "/artifacts");
    case "destroy": return request(ctx, sb(), "DELETE");
    default: throw invalid("Unknown Execution Lab action");
  }
}
