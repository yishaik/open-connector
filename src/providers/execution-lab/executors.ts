import type {
  CredentialValidationResult,
  CredentialValidators,
  ExecutionContext,
  ProviderExecutors,
} from "../../core/types.ts";
import type { LabContext } from "./runtime.ts";

import { defineProviderExecutors, requireApiKeyCredential } from "../provider-runtime.ts";
import { createLabContext, executionLabActionHandlers, verifyAgent } from "./runtime.ts";

const service = "execution-lab";

export const executors: ProviderExecutors = defineProviderExecutors<LabContext>({
  service,
  handlers: executionLabActionHandlers,
  async createContext(context: ExecutionContext, fetcher: typeof fetch): Promise<LabContext> {
    const credential = await requireApiKeyCredential(context, service);
    return createLabContext(credential.values, credential.apiKey, fetcher, context.signal);
  },
  fallbackMessage: "Execution Lab request failed",
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }): Promise<CredentialValidationResult> {
    const ctx = createLabContext(input.values, input.apiKey, fetcher, signal);
    const identity = await verifyAgent(ctx);
    return {
      profile: { accountId: identity.id, displayName: identity.name },
      grantedScopes: [],
      metadata: { origin: ctx.origin },
    };
  },
};
