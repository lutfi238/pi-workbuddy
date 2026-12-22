// WorkBuddy AI web facet: browser sign-in make form, Settings view, and status line.

import { Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import type { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import type { InputOf } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type MakeProps,
	RefreshIcon,
	RowList,
	SmartToyIcon,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm, SignInResume } from "@earendil-works/pi-roam/v1/web/auth";
import { ModelsRefreshedRow, ModelsRow, PromptCacheSettings } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import { WorkbuddyAccountKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { WORKBUDDY_FLOW, WORKBUDDY_PROVIDER_NAME } from "./own.ts";
import styles from "./settings.module.css";

const STATUS_READ = ["info"] as const;
const SETTINGS_READ = ["info", "models", "modelsRefreshedAt", "promptCache"] as const;

function WorkbuddyMake({ onState, blocked }: MakeProps<InputOf<typeof WorkbuddyAccountKind>>) {
	const { t } = useMessages(messages);
	const [done, setDone] = useState<AttemptId | undefined>(undefined);
	useMakeState(
		onState,
		() => (done === undefined ? { kind: "missing", line: t("finishSignIn") } : { kind: "ready", input: { attempt: done } }),
		[done, t],
	);
	return (
		<div data-workbuddy-make={blocked ? "blocked" : ""} inert={blocked}>
			<SignInResume value="started-here">
				<SignInForm
					flow={WORKBUDDY_FLOW}
					name={WORKBUDDY_PROVIDER_NAME}
					onDone={setDone}
					onUndone={() => setDone(undefined)}
					press="choices"
				/>
			</SignInResume>
		</div>
	);
}

function WorkbuddyStatus({ held }: ThingSettingsProps<typeof WorkbuddyAccountKind, typeof STATUS_READ>) {
	const { t } = useMessages(messages);
	const { status } = held.data.info;
	return (
		<Text data-workbuddy-status={status}>
			<span className={styles.dot} data-ok={status === "signedIn" ? "" : undefined} />
			{t(status === "signedIn" ? "signedIn" : "signInNeeded")}
		</Text>
	);
}

function WorkbuddySettings({
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof WorkbuddyAccountKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const { info, models, modelsRefreshedAt, promptCache } = held.data;
	const manage = readOnly ? undefined : held.can.manage;
	const refreshing = useAction(manage);
	const signingIn = useAction(manage);
	const refresh = modelsRefreshedAt.kind === "none" ? undefined : manage?.refreshModels;
	const signInAgain = manage?.signInAgain;
	return (
		<Stack align="stretch" gap="small">
			<RowList>
				<ModelsRow models={models.rows} providerName={info.providerName} />
				<ModelsRefreshedRow
					refresh={
						refresh === undefined
							? undefined
							: { run: () => void refreshing.run((ctx) => refresh({}, ctx)), pending: refreshing.pending }
					}
					refreshedAt={modelsRefreshedAt}
				/>
			</RowList>
			<ErrorLine text={refreshing.error} />
			{signInAgain === undefined ? null : (
				<div>
					<SignInForm
						flow={WORKBUDDY_FLOW}
						Icon={RefreshIcon}
						label={t("signInAgain")}
						name={info.providerName}
						onDone={(attempt) => void signingIn.run((ctx) => signInAgain({ attempt }, ctx))}
						press="row"
					/>
					<ErrorLine text={signingIn.error} />
				</div>
			)}
			<PromptCacheSettings promptCache={promptCache} provider={thing} set={manage?.setPromptCache} />
		</Stack>
	);
}

export default defineFacet((_host, self) => {
	thingPage(self, WorkbuddyAccountKind, {
		title: messages.message("title"),
		icon: SmartToyIcon,
		views: [],
		configuration: true,
		make: { component: WorkbuddyMake },
		status: { component: WorkbuddyStatus, read: STATUS_READ },
		settings: { component: WorkbuddySettings, read: SETTINGS_READ },
	});
	self.contribute(Translations, messages.translations);
});
