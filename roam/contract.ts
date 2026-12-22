// Public contract for the WorkBuddy AI Pi Roam plugin.

import { editor, type IdOf, str } from "@earendil-works/pi-roam/v1";
import { ModelProvider, ModelProviderInput } from "@earendil-works/pi-roam/v1/providers";
import { workbuddyPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

/**
 * A signed-in WorkBuddy AI account exposed through Pi Roam's standard `ModelProvider` interface.
 * People create one by completing WorkBuddy's browser sign-in flow; credentials stay in Secrets.
 */
export const WorkbuddyAccountKind = workbuddyPlugin.thing("account", {
	implements: ModelProvider,
	version: 1,
	make: { atLeast: editor, for: "people" },
	ticks: {},
	input: ModelProviderInput,
});

export type WorkbuddyAccountId = IdOf<typeof WorkbuddyAccountKind>;
export const WorkbuddyAccountId = str<WorkbuddyAccountId>();
