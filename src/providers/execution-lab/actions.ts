import type { ProviderActionDefinition } from "../../core/provider-definition.ts";
import type { JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const id = s.string({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_-]+$" });
const guestPath = s.string({
  minLength: 12,
  maxLength: 180,
  pattern: "^/mnt/share/",
  description: "Guest file path under /mnt/share/. Traversal and host paths are rejected.",
});
const idempotencyKey = s.string({
  minLength: 1,
  maxLength: 128,
  description: "Caller-generated key. Reuse returns the original sandbox or job.",
});
const empty = s.object({});
const sandboxInput = s.object({ sandboxId: id }, { required: ["sandboxId"] });
const jobInput = s.object({ jobId: id }, { required: ["jobId"] });

const sandbox = s.looseObject("Owned sandbox.", {
  id,
  state: s.string({ description: "CREATING, READY, STOPPING, DESTROYING, DESTROYED, or FAILED." }),
  trust: s.string(),
  networkPolicy: s.string(),
  memoryMiB: s.integer({ minimum: 128, maximum: 384 }),
});
const job = s.looseObject("Owned job.", {
  id,
  sandboxId: id,
  state: s.string(),
  kind: s.string(),
  exitCode: s.nullableInteger("Process exit code when the job has finished."),
  stdout: s.string(),
  stderr: s.string(),
});
const artifact = s.looseObject("Artifact metadata. File bytes are returned separately as contentBase64.", {
  id,
  sha256: s.string(),
  size: s.integer({ minimum: 1, maximum: 262144 }),
  name: s.string(),
});

interface Operation {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
}

export const operations: Operation[] = [
  {
    name: "health",
    description: "Read Execution Lab health using an authorized agent connection.",
    inputSchema: empty,
    outputSchema: s.looseObject({ ok: s.boolean(), service: s.string() }),
  },
  {
    name: "list",
    description: "List sandboxes owned by this agent connection.",
    inputSchema: empty,
    outputSchema: s.looseObject({ sandboxes: s.array(sandbox) }),
  },
  {
    name: "create",
    description:
      "Create a trusted-dev Linux sandbox. Network access stays denied and untrusted execution cannot be requested.",
    inputSchema: s.object(
      {
        memoryMiB: s.integer({ minimum: 128, maximum: 384, description: "Guest memory in MiB. Defaults to 192." }),
        idempotencyKey,
      },
      { required: ["idempotencyKey"] },
    ),
    outputSchema: s.looseObject({ sandbox, bootJobId: id }),
  },
  {
    name: "exec",
    description:
      "Run a bounded argv command inside the owned Linux guest, not the host. The call returns before the command finishes. Poll job_status for completion.",
    inputSchema: s.object(
      {
        sandboxId: id,
        argv: s.array(s.string({ minLength: 1, maxLength: 2048 }), { minItems: 1, maxItems: 32 }),
        timeoutMs: s.integer({ minimum: 100, maximum: 60000, description: "Wall clock limit. Defaults to 15000." }),
        idempotencyKey,
      },
      { required: ["sandboxId", "argv", "idempotencyKey"] },
    ),
    outputSchema: s.looseObject({ job }),
  },
  {
    name: "sandbox_status",
    description: "Read status of an owned sandbox.",
    inputSchema: sandboxInput,
    outputSchema: s.looseObject({ sandbox }),
  },
  {
    name: "job_status",
    description: "Read status of an owned job, including stdout and stderr when the job has finished.",
    inputSchema: jobInput,
    outputSchema: s.looseObject({ job }),
  },
  {
    name: "logs",
    description: "Read bounded logs for an owned job.",
    inputSchema: jobInput,
    outputSchema: s.looseObject({ jobId: id, stdout: s.string(), stderr: s.string() }),
  },
  {
    name: "cancel",
    description: "Cancel an owned job.",
    inputSchema: jobInput,
    outputSchema: s.looseObject({ job }),
  },
  {
    name: "upload",
    description: "Upload a file of at most 256 KiB to /mnt/share in an owned sandbox.",
    inputSchema: s.object(
      {
        sandboxId: id,
        path: guestPath,
        contentBase64: s.string({
          maxLength: 349528,
          description: "Standard base64 of the file. The decoded size must be 1 to 262144 bytes.",
        }),
      },
      { required: ["sandboxId", "path", "contentBase64"] },
    ),
    outputSchema: s.looseObject({
      job,
      sha256: s.string(),
      size: s.integer({ minimum: 1, maximum: 262144 }),
    }),
  },
  {
    name: "download",
    description:
      "Read a file from /mnt/share in an owned sandbox. A completed download includes artifact metadata and contentBase64.",
    inputSchema: s.object({ sandboxId: id, path: guestPath }, { required: ["sandboxId", "path"] }),
    outputSchema: s.looseObject({
      job,
      artifact: s.nullable(artifact),
      contentBase64: s.string({ description: "Present when the artifact bytes were retrieved." }),
      sha256: s.string(),
    }),
  },
  {
    name: "artifacts",
    description: "List artifacts owned by this agent connection.",
    inputSchema: empty,
    outputSchema: s.looseObject({ artifacts: s.array(artifact) }),
  },
  {
    name: "destroy",
    description: "Destroy an owned sandbox. Poll sandbox_status to verify cleanup.",
    inputSchema: sandboxInput,
    outputSchema: s.looseObject({ sandbox }),
  },
];

export const executionLabActions: ProviderActionDefinition[] = operations.map((operation) =>
  defineProviderAction("execution-lab", {
    name: operation.name,
    description: operation.description,
    inputSchema: operation.inputSchema,
    outputSchema: operation.outputSchema,
  }),
);
