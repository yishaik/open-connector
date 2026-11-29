import type { ProviderActionHandlers, ProviderFetch, ProviderRuntimeHandler } from "../provider-runtime.ts";

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { assertPublicHttpUrl, readBoundedResponseBytes } from "../../core/request.ts";
import { mapProviderActionHandlers, ProviderRequestError } from "../provider-runtime.ts";
import { operations } from "./actions.ts";

const maxFileBytes = 256 * 1024;
const maxJsonBytes = 1024 * 1024;
const maxArgv = 32;
const maxArgLength = 2048;
const requestTimeoutMs = 40_000;

export interface LabContext {
  origin: string;
  token: string;
  accessClientId: string;
  accessClientSecret: string;
  fetcher: ProviderFetch;
  signal?: AbortSignal;
}

interface LabIdentity {
  id: string;
  name: string;
}

type LabActionHandler = ProviderRuntimeHandler<LabContext>;

function invalid(message: string): ProviderRequestError {
  return new ProviderRequestError(400, message);
}

export function createLabContext(
  values: Record<string, string>,
  token: string,
  fetcher: ProviderFetch,
  signal?: AbortSignal,
): LabContext {
  const url = assertPublicHttpUrl(values.baseUrl ?? "", { fieldName: "baseUrl", createError: invalid });
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw invalid("Execution Lab requires a protected HTTPS origin without a path, query or credentials");
  }
  if (!token || !values.accessClientId || !values.accessClientSecret) {
    throw invalid("Agent and Access service credentials are required");
  }
  return {
    origin: url.origin,
    token,
    accessClientId: values.accessClientId,
    accessClientSecret: values.accessClientSecret,
    fetcher,
    signal,
  };
}

async function request(
  ctx: LabContext,
  path: string,
  method = "GET",
  body?: Record<string, unknown>,
  key?: string,
): Promise<Record<string, unknown>> {
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${ctx.token}`,
    "CF-Access-Client-Id": ctx.accessClientId,
    "CF-Access-Client-Secret": ctx.accessClientSecret,
  });
  if (body !== undefined) headers.set("content-type", "application/json");
  if (key) headers.set("idempotency-key", key);
  const timeout = AbortSignal.timeout(requestTimeoutMs);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  const response = await ctx.fetcher(ctx.origin + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderRequestError(
      response.status >= 400 && response.status < 600 ? response.status : 502,
      `Execution Lab request rejected (HTTP ${response.status})`,
    );
  }
  const bytes = await readBoundedResponseBytes(response, {
    maxBytes: maxJsonBytes,
    fieldName: "Execution Lab response",
    createError: (message) => new ProviderRequestError(502, message),
  });
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ProviderRequestError(502, "Execution Lab returned invalid JSON");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ProviderRequestError(502, "Execution Lab returned an unexpected response");
  }
  return payload as Record<string, unknown>;
}

async function requestBytes(ctx: LabContext, path: string): Promise<{ bytes: Uint8Array; sha256: string }> {
  const headers = new Headers({
    accept: "application/octet-stream",
    authorization: `Bearer ${ctx.token}`,
    "CF-Access-Client-Id": ctx.accessClientId,
    "CF-Access-Client-Secret": ctx.accessClientSecret,
  });
  const timeout = AbortSignal.timeout(requestTimeoutMs);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  const response = await ctx.fetcher(ctx.origin + path, { method: "GET", headers, redirect: "manual", signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderRequestError(
      response.status >= 400 && response.status < 600 ? response.status : 502,
      `Execution Lab request rejected (HTTP ${response.status})`,
    );
  }
  const bytes = await readBoundedResponseBytes(response, {
    maxBytes: maxFileBytes,
    fieldName: "Execution Lab artifact",
    createError: (message) => new ProviderRequestError(502, message),
  });
  const sha256 = response.headers.get("x-checksum-sha256") ?? "";
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (!sha256 || sha256.toLowerCase() !== actual) {
    throw new ProviderRequestError(502, "Execution Lab artifact checksum did not match");
  }
  return { bytes, sha256: actual };
}

export async function verifyAgent(ctx: LabContext): Promise<LabIdentity> {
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
  if (typeof value !== "string" || !/^[\x21-\x7e]{1,128}$/.test(value)) {
    throw invalid("A valid idempotency key is required");
  }
  return value;
}

function checkedPath(value: unknown): string {
  if (typeof value !== "string" || value.length < 12 || value.length > 180) {
    throw invalid("File must be under /mnt/share/");
  }
  if (
    !value.startsWith("/mnt/share/") ||
    value.includes("\\") ||
    value.includes("\0") ||
    value.includes("//") ||
    value.endsWith("/")
  ) {
    throw invalid("File must be under /mnt/share/");
  }
  const parts = value.split("/");
  if (parts.some((part) => part === "." || part === "..")) throw invalid("File must be under /mnt/share/");
  const base = parts[parts.length - 1] ?? "";
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(base)) throw invalid("File must be under /mnt/share/");
  return value;
}

function checkedArgv(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > maxArgv) throw invalid("Invalid argv");
  const argv: string[] = [];
  for (const arg of value) {
    if (typeof arg !== "string" || arg.length < 1 || arg.length > maxArgLength || arg.includes("\0")) {
      throw invalid("Invalid argv");
    }
    argv.push(arg);
  }
  return argv;
}

function checkedUpload(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 349528 || value.length % 4 !== 0) {
    throw invalid("Invalid or oversized file");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw invalid("Invalid or oversized file");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length < 1 || bytes.length > maxFileBytes) throw invalid("Invalid or oversized file");
  return value;
}

function checkedMemory(value: unknown): number {
  const memoryMiB = value ?? 192;
  if (typeof memoryMiB !== "number" || !Number.isInteger(memoryMiB) || memoryMiB < 128 || memoryMiB > 384) {
    throw invalid("Invalid sandbox memory");
  }
  return memoryMiB;
}

function checkedTimeout(value: unknown): number {
  const timeoutMs = value ?? 15_000;
  if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) {
    throw invalid("Invalid timeout");
  }
  return timeoutMs;
}

function artifactId(payload: Record<string, unknown>): string | undefined {
  const artifact = payload.artifact;
  if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) return undefined;
  const id = (artifact as { id?: unknown }).id;
  return typeof id === "string" ? id : undefined;
}

export async function executeLabAction(
  name: string,
  input: Record<string, unknown>,
  ctx: LabContext,
): Promise<unknown> {
  // A saved connection can skip credential validation. Check the agent on every call.
  await verifyAgent(ctx);
  const api = "/api/v1";
  const sandboxPath = () => `${api}/sandboxes/${checkedId(input.sandboxId)}`;
  const jobPath = () => `${api}/jobs/${checkedId(input.jobId)}`;
  switch (name) {
    case "health":
      return request(ctx, "/health");
    case "list":
      return request(ctx, `${api}/sandboxes`);
    case "create":
      return request(
        ctx,
        `${api}/sandboxes`,
        "POST",
        { trust: "trusted-dev", networkPolicy: "deny", memoryMiB: checkedMemory(input.memoryMiB) },
        checkedKey(input.idempotencyKey),
      );
    case "exec":
      return request(
        ctx,
        `${sandboxPath()}/exec`,
        "POST",
        { argv: checkedArgv(input.argv), timeoutMs: checkedTimeout(input.timeoutMs), wait: false },
        checkedKey(input.idempotencyKey),
      );
    case "sandbox_status":
      return request(ctx, sandboxPath());
    case "job_status":
      return request(ctx, jobPath());
    case "logs":
      return request(ctx, `${jobPath()}/logs`);
    case "cancel":
      return request(ctx, `${jobPath()}/cancel`, "POST", {});
    case "upload":
      return request(ctx, `${sandboxPath()}/upload`, "POST", {
        path: checkedPath(input.path),
        contentBase64: checkedUpload(input.contentBase64),
      });
    case "download": {
      const payload = await request(ctx, `${sandboxPath()}/download`, "POST", { path: checkedPath(input.path) });
      const id = artifactId(payload);
      if (!id) return payload;
      const file = await requestBytes(ctx, `${api}/artifacts/${checkedId(id)}`);
      return {
        ...payload,
        contentBase64: Buffer.from(file.bytes).toString("base64"),
        sha256: file.sha256,
      };
    }
    case "artifacts":
      return request(ctx, `${api}/artifacts`);
    case "destroy":
      return request(ctx, sandboxPath(), "DELETE");
    default:
      throw invalid("Unknown Execution Lab action");
  }
}

export const executionLabActionHandlers: ProviderActionHandlers<"execution-lab", LabActionHandler> =
  mapProviderActionHandlers(
    "execution-lab",
    operations,
    ({ name }): LabActionHandler =>
      (input, context) =>
        executeLabAction(name, input, context),
  );
