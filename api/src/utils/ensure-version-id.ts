// versionsService.save requires a resolved version id, not a key.

import type { Item, PrimaryKey } from '@directus/types';
import type { VersionsService } from '../services/versions.js';

type VersionRef = { collection: string; item: PrimaryKey; versionKey: string };

/** The id of an item's version with this key, or null when the item has no such version yet */
export async function findVersionId(
	versionsService: Pick<VersionsService, 'readByQuery'>,
	ref: VersionRef,
): Promise<PrimaryKey | null> {
	const existing = ((await versionsService.readByQuery({
		filter: {
			collection: { _eq: ref.collection },
			item: { _eq: String(ref.item) },
			key: { _eq: ref.versionKey },
		},
		limit: 1,
		fields: ['id'],
	})) ?? []) as Item[];

	return (existing[0]?.['id'] as PrimaryKey | undefined) ?? null;
}

export async function ensureVersionId(
	versionsService: Pick<VersionsService, 'readByQuery' | 'createOne'>,
	ref: VersionRef,
): Promise<PrimaryKey> {
	const existing = await findVersionId(versionsService, ref);
	if (existing !== null) return existing;

	try {
		return await versionsService.createOne({
			key: ref.versionKey,
			collection: ref.collection,
			item: String(ref.item),
		});
	} catch (error) {
		// Another save created it in the meantime; creating refuses a second version with the same key
		const created = await findVersionId(versionsService, ref);
		if (created !== null) return created;

		throw error;
	}
}
