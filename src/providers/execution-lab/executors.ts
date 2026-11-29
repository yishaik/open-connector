import type { CredentialValidationResult, CredentialValidators, ExecutionContext, ProviderExecutors } from "../../core/types.ts";
import { defineProviderExecutors, requireApiKeyCredential } from "../provider-runtime.ts";
import { operations } from "./actions.ts";
import { createLabContext, executeLabAction, verifyAgent, type LabContext } from "./runtime.ts";

export const executors: ProviderExecutors = defineProviderExecutors<LabContext>({
  service: "execution-lab",
  handlers: Object.fromEntries(operations.map(({ name }) => [name, (input: Record<string, unknown>, context: LabContext) => executeLabAction(name, input, context)])),
  async createContext(context: ExecutionContext, fetcher: typeof fetch): Promise<LabContext> {
    const credential = await requireApiKeyCredential(context, "execution-lab");
    return createLabContext(credential.values, credential.apiKey, fetcher, context.signal);
  },
  fallbackMessage: "Execution Lab request failed",
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }): Promise<CredentialValidationResult> {
    const ctx = createLabContext(input.values, input.apiKey, fetcher, signal);
    const identity = await verifyAgent(ctx);
    return { profile: { accountId: identity.id, displayName: identity.name }, grantedScopes: [], metadata: { origin: ctx.origin } };
  },
};
