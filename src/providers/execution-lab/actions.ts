import type { JsonSchema } from "../../core/types.ts";
import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const id = s.string({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_-]+$" });
const path = s.string({ minLength: 12, maxLength: 256, pattern: "^/mnt/share/" });
const key = s.string({ minLength: 1, maxLength: 128 });
const empty = s.object({});
const sandbox = s.object({ sandboxId: id }, { required: ["sandboxId"] });
const job = s.object({ jobId: id }, { required: ["jobId"] });

interface Operation {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

export const operations: Operation[] = [
  { name: "health", description: "Read Execution Lab health using an authorized agent connection.", inputSchema: empty },
  { name: "list", description: "List sandboxes owned by this agent connection.", inputSchema: empty },
  { name: "create", description: "Create a trusted-dev Linux sandbox with network access denied.", inputSchema: s.object({ memoryMiB: s.integer({ minimum: 128, maximum: 384 }), idempotencyKey: key }, { required: ["idempotencyKey"] }) },
  { name: "exec", description: "Run a bounded argv command inside the owned Linux guest, not the host. Poll status for completion.", inputSchema: s.object({ sandboxId: id, argv: s.array(s.string({ maxLength: 4096 }), { minItems: 1, maxItems: 64 }), timeoutMs: s.integer({ minimum: 100, maximum: 15000 }), idempotencyKey: key }, { required: ["sandboxId", "argv", "idempotencyKey"] }) },
  { name: "sandbox_status", description: "Read status of an owned sandbox.", inputSchema: sandbox },
  { name: "job_status", description: "Read status of an owned job.", inputSchema: job },
  { name: "logs", description: "Read bounded logs for an owned job.", inputSchema: job },
  { name: "cancel", description: "Cancel an owned job.", inputSchema: job },
  { name: "upload", description: "Upload a small base64 file to /mnt/share in an owned sandbox.", inputSchema: s.object({ sandboxId: id, path, contentBase64: s.string({ maxLength: 349528 }) }, { required: ["sandboxId", "path", "contentBase64"] }) },
  { name: "download", description: "Retrieve file metadata and artifact from an owned sandbox.", inputSchema: s.object({ sandboxId: id, path }, { required: ["sandboxId", "path"] }) },
  { name: "artifacts", description: "List authorized artifacts.", inputSchema: empty },
  { name: "destroy", description: "Destroy an owned sandbox; poll sandbox_status to verify cleanup.", inputSchema: sandbox },
];

export const executionLabActions = operations.map((operation) => defineProviderAction("execution-lab", {
  ...operation,
  outputSchema: s.object({}, { additionalProperties: true }),
}));
