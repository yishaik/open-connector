import type { ProviderDefinition } from "../../core/types.ts";

import { executionLabActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "execution-lab",
  displayName: "Execution Lab",
  description:
    "Run bounded trusted-development tasks in isolated Linux guest sessions. Creation is fixed to trusted-dev with network denied. Requires a separately authorized, protected Execution Lab deployment.",
  categories: ["Developer Tools", "Infrastructure"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "Scoped Execution Lab agent token",
      description: "Use a distinct agent token for each connection. Admin and node tokens are not accepted.",
      extraFields: [
        {
          key: "baseUrl",
          label: "Protected HTTPS origin",
          inputType: "text",
          required: true,
          secret: false,
          placeholder: "https://execution.example.com",
        },
        {
          key: "accessClientId",
          label: "Cloudflare Access service client ID",
          inputType: "text",
          required: true,
          secret: true,
        },
        {
          key: "accessClientSecret",
          label: "Cloudflare Access service client secret",
          inputType: "password",
          required: true,
          secret: true,
        },
      ],
    },
  ],
  actions: executionLabActions,
};
