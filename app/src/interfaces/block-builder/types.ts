import type { DeepPartial, Field } from '@directus/types';

/** One kind of block a block builder field offers, defined in the field's options */
export type BlockType = {
	/** Stored on each block as its `type` */
	type: string;
	name?: string;
	icon?: string;
	/** Label for a block in the list, like `{{ headline }}` */
	template?: string;
	fields?: DeepPartial<Field>[];
};

/** A block as stored in the field's JSON list */
export type Block = { id: string; type: string } & Record<string, unknown>;
