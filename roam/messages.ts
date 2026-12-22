// User-facing texts for the WorkBuddy AI Pi Roam plugin.

import { workbuddyPlugin } from "./plugin.ts";

export const messages = workbuddyPlugin.messages({
	en: {
		title: "WorkBuddy AI",
		signInMethod: "Sign in with WorkBuddy browser login",
		finishSignIn: "Complete WorkBuddy sign-in in the browser, then press Make.",
		signedIn: "Signed in · WorkBuddy subscription",
		signInNeeded: "Sign in again required",
		signInAgain: "Sign in again",
		noAttempt: "Sign in with a WorkBuddy account first.",
		notSignedIn: "WorkBuddy account is not signed in. Sign in again from Settings.",
		catalogFailed: "Could not load WorkBuddy models.",
		refreshFailed: "Could not refresh WorkBuddy models.",
		invalidCredential: "WorkBuddy returned unsupported account credentials.",
	},
});
