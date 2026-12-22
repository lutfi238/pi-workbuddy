// WorkBuddy AI server facet: auth flow, Secrets-backed credentials, catalog discovery, and ModelProvider serving.

import {
	BACKGROUND_CONTEXT,
	type Caller,
	type Ctx,
	defineFacet,
	EpochMs,
	invalid,
	type JsonValue,
	NO_TIME,
	type PersonId,
	type PiRoamPrincipal,
	PluginError,
	type Self,
} from "@earendil-works/pi-roam/v1";
import {
	DEFAULT_PROMPT_CACHE,
	type ModelCatalog,
	type ModelProviderInfo,
	type ModelsRefreshedAt,
	PromptCache,
} from "@earendil-works/pi-roam/v1/providers";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { CredentialFlows, saveSignInCredential } from "@earendil-works/pi-roam/v1/server/auth";
import {
	type ModelDefinitionSource,
	ModelDefinitions,
	ModelRows,
	modelRows,
	setPromptCache,
} from "@earendil-works/pi-roam/v1/server/providers";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { catalogCacheKey } from "../src/native-catalog-cache.js";
import { accountHeaders, BASE_URL, createNativeClient, ORIGIN } from "../src/native-client.js";
import { describeFailure, WorkbuddyError } from "../src/native-errors.js";
import { WorkbuddyAccountId, WorkbuddyAccountKind } from "./contract.ts";
import { WORKBUDDY_AUTH_FLOW } from "./auth-flow.ts";
import { messages } from "./messages.ts";
import { parseStoredModels, projectRemoteCatalog, serializeModels, toModelDefinition, toModelInfos } from "./models.ts";
import { REFRESH_SKEW_MS, WORKBUDDY_FLOW, WORKBUDDY_PROVIDER_NAME, WORKBUDDY_PROVIDER_TYPE } from "./own.ts";
import { workbuddyPlugin } from "./plugin.ts";
import { serveWorkbuddyStore, WorkbuddyStore } from "./store.ts";

type WorkbuddyCredential = {
	readonly type: "oauth";
	readonly origin: string;
	readonly access: string;
	readonly refresh: string;
	readonly expires: number;
	readonly domain: string;
	readonly userId: string;
	readonly enterpriseId?: string;
};

type By = { readonly kind: string; readonly person?: PersonId };

const LISTED: ModelCatalog = { kind: "listed" };

const PromptCacheValue = workbuddyPlugin.thingValue(WorkbuddyAccountKind, "prompt-cache", {
	version: 1,
	schema: PromptCache,
	empty: DEFAULT_PROMPT_CACHE,
});

function workbuddyError(code: string, messageKey: "notSignedIn" | "refreshFailed" | "invalidCredential", details = ""): PluginError {
	return new PluginError(workbuddyPlugin.id(code), details || messageKey, {
		message: messages.message(messageKey),
	});
}

function validateCredential(raw: unknown): { readonly value: WorkbuddyCredential; readonly metadata: null } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw workbuddyError("invalid-credential", "invalidCredential");
	}
	const candidate = raw as Partial<WorkbuddyCredential>;
	if (candidate.type !== "oauth" || candidate.origin !== ORIGIN) {
		throw workbuddyError("invalid-credential", "invalidCredential");
	}
	// Reuse native-client header validation without logging or echoing secrets.
	try {
		accountHeaders(candidate);
	} catch (error) {
		throw workbuddyError("invalid-credential", "invalidCredential", describeFailure(error));
	}
	if (
		typeof candidate.refresh !== "string" ||
		!Number.isSafeInteger(candidate.expires) ||
		candidate.expires <= 0
	) {
		throw workbuddyError("invalid-credential", "invalidCredential");
	}
	const value: WorkbuddyCredential = {
		type: "oauth",
		origin: ORIGIN,
		access: candidate.access!,
		refresh: candidate.refresh,
		expires: candidate.expires,
		domain: candidate.domain || "www.workbuddy.ai",
		userId: candidate.userId!,
		...(candidate.enterpriseId ? { enterpriseId: candidate.enterpriseId } : {}),
	};
	return { value, metadata: null };
}

function isPermanentAuthError(error: unknown): boolean {
	if (!(error instanceof WorkbuddyError)) return false;
	if (["credentials", "account-domain", "metadata", "endpoint"].includes(error.diagnosticCode)) return true;
	return error.diagnosticCode === "http" && (error.details?.status === 401 || error.details?.status === 403);
}

function personOf(actor: By | Caller): PersonId {
	if (actor.kind !== "person" || actor.person === undefined) {
		throw invalid("args", "workbuddy: a person signs in to WorkBuddy AI", {
			message: messages.message("noAttempt"),
		});
	}
	return actor.person;
}

const WorkbuddyModels = workbuddyPlugin.local("models", {
	version: 1,
	params: { thing: WorkbuddyAccountId },
	members: {
		rows: ModelRows,
	},
});

const WORKBUDDY_MODEL_DEFINITIONS: ModelDefinitionSource = {
	kind: WorkbuddyAccountKind.name,
	definition: async (provider, model, ctx) => {
		const store = await ctx.get(WorkbuddyStore, {});
		const row = await store.getCatalog({ thing: provider as WorkbuddyAccountId }, ctx);
		if (row === null) return undefined;
		const models = parseStoredModels(row.modelsJson);
		const found = models.find((item) => item.id === model);
		return found === undefined ? undefined : toModelDefinition(found);
	},
};

export default defineFacet((host, self) => {
	const client = createNativeClient();
	const refreshes = new Map<string, Promise<WorkbuddyCredential>>();
	const catalogErrors = new Map<string, string>();
	const catalogVersion = new Map<string, number>();

	async function readCredential(
		thing: WorkbuddyAccountId,
		token: string,
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<WorkbuddyCredential> {
		const secrets = await ctx.get(Secrets, {});
		try {
			return await withSecret(
				secrets,
				{ thing, token },
				(bytes) => {
					const parsed: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
					return validateCredential(parsed).value;
				},
				ctx,
			);
		} catch (error) {
			if (valueUnavailable(error)) {
				const store = await ctx.get(WorkbuddyStore, {});
				await store.markFailed({ thing, token, failedAt: Date.now() as EpochMs }, ctx);
				throw workbuddyError("not-signed-in", "notSignedIn");
			}
			throw error;
		}
	}

	async function ensureFreshCredential(
		thing: WorkbuddyAccountId,
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<WorkbuddyCredential> {
		const store = await ctx.get(WorkbuddyStore, {});
		const token = await store.getToken({ thing }, ctx);
		if (token === null) throw workbuddyError("not-signed-in", "notSignedIn");
		const current = await readCredential(thing, token, ctx);
		if (current.expires > Date.now() + REFRESH_SKEW_MS) return current;

		const existing = refreshes.get(thing);
		if (existing !== undefined) return existing;

		const job = (async () => {
			try {
				const rotated = validateCredential(await client.refresh(current, ctx.abortSignal)).value;
				const secrets = await ctx.get(Secrets, {});
				const bytes = Buffer.from(JSON.stringify(rotated), "utf8");
				let nextToken: string;
				try {
					nextToken = await secrets.put({ thing, value: bytes }, BACKGROUND_CONTEXT);
				} finally {
					bytes.fill(0);
				}
				const previousToken = await store.setCredential(
					{ thing, token: nextToken, updatedAt: Date.now() as EpochMs },
					BACKGROUND_CONTEXT,
				);
				if (previousToken !== null && previousToken !== nextToken) {
					await secrets.remove({ thing, token: previousToken }, BACKGROUND_CONTEXT).catch(() => {});
				}
				return rotated;
			} catch (error) {
				if (isPermanentAuthError(error) || !current.refresh) {
					await store.markFailed({ thing, token, failedAt: Date.now() as EpochMs }, BACKGROUND_CONTEXT).catch(() => {});
				}
				throw workbuddyError("refresh-auth", "notSignedIn", describeFailure(error));
			}
		})();

		refreshes.set(thing, job);
		try {
			return await job;
		} finally {
			if (refreshes.get(thing) === job) refreshes.delete(thing);
		}
	}

	async function refreshCatalog(thing: WorkbuddyAccountId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const version = (catalogVersion.get(thing) ?? 0) + 1;
		catalogVersion.set(thing, version);
		try {
			const credential = await ensureFreshCredential(thing, ctx);
			const raw = await client.catalog(credential, ctx.abortSignal);
			const models = projectRemoteCatalog(raw);
			const key = catalogCacheKey(credential) ?? "workbuddy-roam-v1";
			const store = await ctx.get(WorkbuddyStore, {});
			await store.setCatalog(
				{ thing, modelsJson: serializeModels(models, key), refreshedAt: Date.now() as EpochMs },
				BACKGROUND_CONTEXT,
			);
			if (catalogVersion.get(thing) === version) catalogErrors.delete(thing);
		} catch (error) {
			const safe = describeFailure(error);
			if (catalogVersion.get(thing) === version) catalogErrors.set(thing, safe);
			throw new PluginError(workbuddyPlugin.id("catalog-failed"), safe, {
				message: messages.message("refreshFailed"),
			});
		}
	}

	serveWorkbuddyStore(host);
	host.serve(WorkbuddyModels, ({ thing }, objectSelf) => {
		const store = objectSelf.get(WorkbuddyStore, {});
		const catalogRow = objectSelf.liveQuery(store.catalog.one, { thing }, { first: 1 });
		return {
			rows: modelRows(
				objectSelf,
				objectSelf.derive([catalogRow], ([{ rows }]) => {
					const row = rows[0];
					return row === undefined ? [] : toModelInfos(parseStoredModels(row.modelsJson));
				}),
			),
		};
	});
	self.contribute(CredentialFlows, [WORKBUDDY_AUTH_FLOW]);
	self.contribute(ModelDefinitions, [WORKBUDDY_MODEL_DEFINITIONS]);

	thingServer(host, WorkbuddyAccountKind, {
		policy: { restrict: {} },
		values: [PromptCacheValue],
		implement: ({ thing, caller, self: objectSelf }: { thing: WorkbuddyAccountId; caller: Caller; self: Self<PiRoamPrincipal> }) => {
			const store = objectSelf.get(WorkbuddyStore, {});
			const accountModels = objectSelf.get(WorkbuddyModels, { thing });
			const statusRow = objectSelf.liveQuery(store.status.one, { thing }, { first: 1 });
			const catalogRow = objectSelf.liveQuery(store.catalog.one, { thing }, { first: 1 });
			const promptCache = PromptCacheValue.at(objectSelf, thing);
			return {
				info: objectSelf.derive([statusRow, catalogRow], ([statusResult, catalogResult]): ModelProviderInfo => {
					const row = statusResult.rows[0];
					const signedIn = row !== undefined && row.failedAt === NO_TIME;
					const hasCatalog = catalogResult.rows.length > 0;
					const failure = catalogErrors.get(thing);
					const catalog: ModelCatalog =
						!hasCatalog && failure !== undefined
							? { kind: "failed", message: messages.message("catalogFailed"), details: failure }
							: LISTED;
					return {
						providerType: WORKBUDDY_PROVIDER_TYPE,
						providerName: WORKBUDDY_PROVIDER_NAME,
						method: "oauth",
						status: signedIn ? "signedIn" : "signInAgain",
						catalog,
					};
				}),
				models: objectSelf.list("models", accountModels.rows).value,
				modelsRefreshedAt: objectSelf.derive([catalogRow], ([{ rows }]): ModelsRefreshedAt => {
					const row = rows[0];
					return row === undefined || row.refreshedAt === NO_TIME
						? { kind: "never" }
						: { kind: "refreshed", at: row.refreshedAt };
				}),
				promptCache: promptCache.value,
				setPromptCache: (change, ctx) => setPromptCache(promptCache, change, ctx),
				authorize: async (_args, ctx) => {
					const credential = await ensureFreshCredential(thing, ctx);
					return {
						auth: {
							apiKey: credential.access,
							headers: accountHeaders(credential),
							baseUrl: BASE_URL,
						},
						source: "OAuth",
					};
				},
				signInAgain: async ({ attempt }, ctx) => {
					const person = personOf(caller);
					const saved = await saveSignInCredential(
						{ person, attempt, flow: WORKBUDDY_FLOW, thing, binding: "unbound" },
						validateCredential,
						ctx,
					);
					const previousToken = await store.setCredential(
						{ thing, token: saved.token, updatedAt: Date.now() as EpochMs },
						ctx,
					);
					if (previousToken !== null && previousToken !== saved.token) {
						const secrets = await ctx.get(Secrets, {});
						await secrets.remove({ thing, token: previousToken }, BACKGROUND_CONTEXT).catch(() => {});
					}
					await refreshCatalog(thing, ctx).catch(() => {});
					return null;
				},
				refreshModels: async (_args, ctx) => {
					await refreshCatalog(thing, ctx);
					return null;
				},
			};
		},
		making: async ({ thing, input, by }, ctx) => {
			const person = personOf(by);
			if (input.attempt === undefined) {
				throw invalid("args", "workbuddy: complete WorkBuddy sign-in first", {
					message: messages.message("noAttempt"),
				});
			}
			const saved = await saveSignInCredential(
				{ person, attempt: input.attempt, flow: WORKBUDDY_FLOW, thing, binding: "unbound" },
				validateCredential,
				ctx,
			);
			const store = await ctx.get(WorkbuddyStore, {});
			await store.setCredential({ thing, token: saved.token, updatedAt: Date.now() as EpochMs }, ctx);
		},
		made: async ({ thing }, ctx) => {
			await refreshCatalog(thing, ctx).catch(() => {});
		},
		deleted: async (thing, ctx) => {
			refreshes.delete(thing);
			catalogErrors.delete(thing);
			catalogVersion.delete(thing);
			const store = await ctx.get(WorkbuddyStore, {});
			const previousToken = await store.remove({ thing }, ctx);
			if (previousToken !== null) {
				const secrets = await ctx.get(Secrets, {});
				await secrets.remove({ thing, token: previousToken }, BACKGROUND_CONTEXT).catch(() => {});
			}
		},
	});
});
