// Constants shared only among this plugin's own facets.

import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import type { ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { WorkbuddyAccountKind } from "./contract.ts";

export const WORKBUDDY_PROVIDER_TYPE = "workbuddy-ai" as ProviderTypeId;
export const WORKBUDDY_PROVIDER_NAME = "WorkBuddy AI";
export const WORKBUDDY_FLOW = flowOf(WorkbuddyAccountKind);
export const REFRESH_SKEW_MS = 60_000;
