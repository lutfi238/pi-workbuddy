// Bridges WorkBuddy's native browser-polling login flow into Pi Roam's Auth `CredentialFlows`.

import type { JsonValue } from "@earendil-works/pi-roam/v1";
import type { CredentialFlow } from "@earendil-works/pi-roam/v1/server/auth";
import { createNativeClient } from "../src/native-client.js";
import { describeFailure } from "../src/native-errors.js";
import { messages } from "./messages.ts";
import { WORKBUDDY_FLOW } from "./own.ts";

/** Sign-in flow contributed to Pi Roam's Auth plugin (`SignInForm` + `CredentialSignIns`). */
export const WORKBUDDY_AUTH_FLOW: CredentialFlow = {
	flow: WORKBUDDY_FLOW,
	methods: [{ method: "oauth", label: messages.message("signInMethod"), browser: true }],
	// Failures come from describeFailure() / native-client validation, never raw upstream bodies or tokens.
	failures: "own",
	run: async (interaction) => {
		const client = createNativeClient();
		try {
			const credential = await client.login({
				signal: interaction.signal,
				notify(event) {
					if (event.type === "auth_url") {
						interaction.notify({ type: "auth_url", url: event.url, instructions: event.instructions });
					} else if (event.type === "progress" || event.type === "info") {
						interaction.notify({ type: event.type, message: event.message });
					}
				},
			});
			return credential as JsonValue;
		} catch (error) {
			if (interaction.signal.aborted) throw error;
			throw new Error(describeFailure(error));
		}
	},
};
