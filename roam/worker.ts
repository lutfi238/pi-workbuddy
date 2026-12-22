// WorkBuddy AI worker facet: registers custom gzip/SSE chat streaming for `lutfi238.workbuddy.account`.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { type Api, type Model, openAICompletionsApi, type Provider, type ProviderStreams } from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { BASE_URL } from "../src/native-client.js";
import { capPayloadOutput, resolveOutputLimit } from "../src/native-limits.js";
import { createChatFetch } from "../src/native-transport.js";
import { WorkbuddyAccountKind } from "./contract.ts";
import { WORKBUDDY_PROVIDER_NAME, WORKBUDDY_PROVIDER_TYPE } from "./own.ts";

function prepareRequest<O extends Record<string, unknown>>(model: Model<Api>, options: O = {} as O) {
	let outputLimit = resolveOutputLimit(model, options.maxTokens as number | undefined);
	const modelSampling = model.samplingParams ? { ...model.samplingParams } : undefined;
	const requestSampling =
		options.samplingParams && typeof options.samplingParams === "object"
			? { ...(options.samplingParams as Record<string, unknown>) }
			: undefined;
	for (const params of [modelSampling, requestSampling]) {
		if (!params) continue;
		for (const key of ["max_tokens", "max_completion_tokens"]) {
			if (params[key] !== undefined) {
				outputLimit = resolveOutputLimit({ ...model, maxTokens: outputLimit }, params[key] as number);
			}
			delete params[key];
		}
	}
	const callerOnPayload = options.onPayload as ((payload: unknown, wireModel: unknown) => unknown) | undefined;
	return {
		model: { ...model, baseUrl: BASE_URL, samplingParams: modelSampling },
		options: {
			...options,
			maxTokens: outputLimit,
			samplingParams: requestSampling,
			maxRetries: (options.maxRetries as number | undefined) ?? 2,
			timeoutMs: (options.timeoutMs as number | undefined) ?? 120_000,
			fetch: createChatFetch({
				fetch: options.fetch as typeof globalThis.fetch | undefined,
				gzip: true,
				sessionId: options.sessionId as string | undefined,
				signal: options.signal as AbortSignal | undefined,
			}),
			async onPayload(payload: unknown, wireModel: unknown) {
				const bounded = capPayloadOutput(payload, outputLimit);
				const ceiling = bounded.max_tokens;
				const replacement = await callerOnPayload?.(bounded, wireModel);
				return capPayloadOutput(replacement === undefined ? bounded : replacement, ceiling);
			},
		},
	};
}

function createWorkbuddyWorkerProvider(api: ProviderStreams): Provider {
	return {
		id: WORKBUDDY_PROVIDER_TYPE,
		name: WORKBUDDY_PROVIDER_NAME,
		auth: { apiKey: { name: WORKBUDDY_PROVIDER_NAME, resolve: async () => undefined } },
		chatApis: ["openai-completions"],
		getModels: () => [],
		stream: (model, context, options) => {
			const request = prepareRequest(model, options);
			return api.stream(request.model, context, request.options);
		},
		streamSimple: (model, context, options) => {
			const request = prepareRequest(model, options);
			return api.streamSimple(request.model, context, request.options);
		},
	};
}

export default defineFacet((_host, self) => {
	thingHarness(self, WorkbuddyAccountKind);
	let cached: Provider | undefined;
	self.contribute(ModelProviderCode, [
		{
			kind: WorkbuddyAccountKind.name,
			load: async () => {
				cached ??= createWorkbuddyWorkerProvider(openAICompletionsApi());
				return cached;
			},
		},
	]);
});
