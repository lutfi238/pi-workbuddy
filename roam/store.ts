// Server-only store for WorkBuddy AI accounts: opaque Secrets tokens and projected public catalogs.

import {
	EpochMs,
	eq,
	type FacetHost,
	method,
	NO_TIME,
	nul,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { WorkbuddyAccountId } from "./contract.ts";
import { workbuddyPlugin } from "./plugin.ts";

export const CredentialStatus = obj({ failedAt: EpochMs, updatedAt: EpochMs });
export const CatalogRow = obj({ modelsJson: str(), refreshedAt: EpochMs });

/** Server-only storage local for WorkBuddy accounts; never exposes plaintext tokens. */
export const WorkbuddyStore = workbuddyPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		status: queries(CredentialStatus, { one: obj({ thing: WorkbuddyAccountId }) }),
		catalog: queries(CatalogRow, { one: obj({ thing: WorkbuddyAccountId }) }),
		getToken: method(obj({ thing: WorkbuddyAccountId }), union([str(), nul()])),
		setCredential: method(obj({ thing: WorkbuddyAccountId, token: str(), updatedAt: EpochMs }), union([str(), nul()])),
		markFailed: method(obj({ thing: WorkbuddyAccountId, token: str(), failedAt: EpochMs }), union([str(), nul()])),
		clearFailed: method(obj({ thing: WorkbuddyAccountId, token: str() }), union([str(), nul()])),
		setCatalog: method(obj({ thing: WorkbuddyAccountId, modelsJson: str(), refreshedAt: EpochMs })),
		getCatalog: method(obj({ thing: WorkbuddyAccountId }), union([CatalogRow, nul()])),
		remove: method(obj({ thing: WorkbuddyAccountId }), union([str(), nul()])),
	},
});

const Credentials = workbuddyPlugin.table("credentials", {
	version: 1,
	columns: { thing: WorkbuddyAccountId, token: str(), failedAt: EpochMs, updatedAt: EpochMs },
	key: ["thing"],
});

const Catalogs = workbuddyPlugin.table("catalogs", {
	version: 1,
	columns: { thing: WorkbuddyAccountId, modelsJson: str(), refreshedAt: EpochMs },
	key: ["thing"],
});

/** Serves `WorkbuddyStore` on the server host. */
export function serveWorkbuddyStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(WorkbuddyStore, (_params, self) => {
		const credentials = self.table(Credentials);
		const catalogs = self.table(Catalogs);
		return {
			status: self.queries(
				credentials,
				{ map: ({ failedAt, updatedAt }) => ({ failedAt, updatedAt }), reads: ["failedAt", "updatedAt"] },
				{ one: ({ thing }: { thing: WorkbuddyAccountId }) => query(Credentials).where((row) => eq(row.thing, thing)) },
			),
			catalog: self.queries(
				catalogs,
				{ map: ({ modelsJson, refreshedAt }) => ({ modelsJson, refreshedAt }), reads: ["modelsJson", "refreshedAt"] },
				{ one: ({ thing }: { thing: WorkbuddyAccountId }) => query(Catalogs).where((row) => eq(row.thing, thing)) },
			),
			getToken: ({ thing }, ctx) =>
				self.tx(async (tx) => (await tx.get(credentials, { thing }))?.token ?? null, ctx),
			setCredential: ({ thing, token, updatedAt }, ctx) =>
				self.tx(async (tx) => {
					const previous = await tx.get(credentials, { thing });
					if (previous === undefined) tx.put(credentials, { thing, token, failedAt: NO_TIME, updatedAt });
					else tx.update(credentials, { thing }, { token, failedAt: NO_TIME, updatedAt });
					return previous?.token ?? null;
				}, ctx),
			markFailed: ({ thing, token, failedAt }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(credentials, { thing });
					if (row === undefined || row.token !== token) return null;
					tx.update(credentials, { thing }, { failedAt });
					return row.token;
				}, ctx),
			clearFailed: ({ thing, token }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(credentials, { thing });
					if (row === undefined || row.token !== token || row.failedAt === NO_TIME) return null;
					tx.update(credentials, { thing }, { failedAt: NO_TIME });
					return row.token;
				}, ctx),
			setCatalog: ({ thing, modelsJson, refreshedAt }, ctx) =>
				self.tx(async (tx) => {
					const previous = await tx.get(catalogs, { thing });
					if (previous === undefined) tx.put(catalogs, { thing, modelsJson, refreshedAt });
					else tx.update(catalogs, { thing }, { modelsJson, refreshedAt });
					return null;
				}, ctx),
			getCatalog: ({ thing }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(catalogs, { thing });
					return row === undefined ? null : { modelsJson: row.modelsJson, refreshedAt: row.refreshedAt };
				}, ctx),
			remove: ({ thing }, ctx) =>
				self.tx(async (tx) => {
					const previous = await tx.get(credentials, { thing });
					tx.delete(credentials, { thing });
					tx.delete(catalogs, { thing });
					return previous?.token ?? null;
				}, ctx),
		};
	});
}
