// Projects and restores WorkBuddy model catalogs for Pi Roam's ModelProvider interface.

import type { Api, JsonValue, Model } from "@earendil-works/pi-roam/v1";
import type { ModelInfo } from "@earendil-works/pi-roam/v1/providers";
import { modelDefinition, modelInfo } from "@earendil-works/pi-roam/v1/server/providers";
import { catalogCacheEntry, restoreCatalog } from "../src/native-catalog-cache.js";
import { fallbackModels, projectModels } from "../src/native-models.js";

/** Re-validated chat model definitions projected from WorkBuddy's `/v3/config` response. */
export type ProjectedModel = Model<Api>;

export function parseStoredModels(modelsJson: string, cacheKey?: string): readonly ProjectedModel[] {
	try {
		const parsed = JSON.parse(modelsJson) as { etag?: string; models?: unknown };
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
		const key = cacheKey ?? (typeof parsed.etag === "string" ? parsed.etag : undefined);
		const restored = restoreCatalog(parsed, key);
		return restored ? (restored as readonly ProjectedModel[]) : [];
	} catch {
		return [];
	}
}

export function serializeModels(models: readonly ProjectedModel[], cacheKey: string): string {
	return JSON.stringify(catalogCacheEntry(models, cacheKey));
}

export function projectRemoteCatalog(raw: unknown): readonly ProjectedModel[] {
	return projectModels(raw) as readonly ProjectedModel[];
}

export function fallbackCatalogModels(): readonly ProjectedModel[] {
	return fallbackModels() as readonly ProjectedModel[];
}

export function toModelInfos(models: readonly ProjectedModel[]): ModelInfo[] {
	return models.map((model) => modelInfo(model));
}

export function toModelDefinition(model: ProjectedModel): JsonValue {
	return modelDefinition(model);
}
