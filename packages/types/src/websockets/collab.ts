import { type UUID } from 'node:crypto';
import z from 'zod';
import type { Item, PrimaryKey } from '../items.js';
import { TYPE } from './type.js';

export const COLLAB_BUS = 'collab';
export const COLORS = ['purple', 'pink', 'blue', 'green', 'yellow', 'orange', 'red'] as const;
/** Focus on the item as a whole rather than one of its fields, e.g. a block selected in the visual editor */
export const ITEM_FOCUS = '$item';

/** A focus on one entry of a list inside a JSON field, like a page's block: `<field>.<entry id>` */
export function getPartFocus(field: string, id: string | number) {
	return `${field}.${id}`;
}

/** The field a focus is on, for a focus on one entry of a JSON list too */
export function getFocusField(focus: string) {
	const dot = focus.indexOf('.');
	return dot === -1 ? focus : focus.slice(0, dot);
}

/**
 * Two focuses can't be held at once by different people when they're on the same field, or one is on a whole JSON
 * field and the other on an entry in it. Any number of people can be on the item as a whole.
 */
export function focusesConflict(a: string, b: string) {
	if (a === ITEM_FOCUS || b === ITEM_FOCUS) return false;
	return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

export const ACTION = {
	CLIENT: {
		JOIN: 'join',
		LEAVE: 'leave',
		UPDATE: 'update',
		UPDATE_ALL: 'updateAll',
		FOCUS: 'focus',
		DISCARD: 'discard',
	},
	SERVER: {
		INIT: 'init',
		JOIN: 'join',
		LEAVE: 'leave',
		SAVE: 'save',
		DELETE: 'delete',
		UPDATE: 'update',
		FOCUS: 'focus',
		DISCARD: 'discard',
		ERROR: 'error',
	},
} as const;

export type Color = (typeof COLORS)[number];

const BaseClientMessage = z.object({
	type: z.literal(TYPE.COLLAB),
	room: z.string(),
});

// Messages from client to server
export const ClientMessage = z.discriminatedUnion('action', [
	z.object({
		type: z.literal(TYPE.COLLAB),
		action: z.literal(ACTION.CLIENT.JOIN),
		collection: z.string(),
		item: z.union([z.string(), z.number()]).nullable(),
		version: z.string().nullable(),
		/** A draft the item is edited in as part of another item, which gets the item its own room */
		scope: z.string().nullable().optional(),
		color: z.enum(COLORS).nullable().optional(),
		initialChanges: z.record(z.string(), z.any()).optional(),
	}),
	BaseClientMessage.extend({
		action: z.literal(ACTION.CLIENT.LEAVE),
	}),
	BaseClientMessage.extend({
		action: z.literal(ACTION.CLIENT.UPDATE),
		field: z.string(),
		changes: z.unknown().optional(),
		/**
		 * A change to the list in a JSON field, like `{ update: [{ id, ... }] }`, that `changes` is the result of.
		 * The room applies it to the list it holds, so people changing different entries keep each other's edits.
		 */
		patch: z.unknown().optional(),
	}),
	BaseClientMessage.extend({
		action: z.literal(ACTION.CLIENT.UPDATE_ALL),
		changes: z.record(z.string(), z.any()).optional(),
	}),
	BaseClientMessage.extend({
		action: z.literal(ACTION.CLIENT.FOCUS),
		field: z.string().nullable(),
	}),
	BaseClientMessage.extend({
		action: z.literal(ACTION.CLIENT.DISCARD),
	}),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

// Broadcast Messages
export type BroadcastMessage =
	| {
			type: 'send';
			client: ClientID;
			message: ServerMessage;
	  }
	| {
			type: 'room';
			action: 'close';
			room: string;
	  }
	| {
			type: 'error';
			client: ClientID;
			message: ServerError;
	  }
	| {
			type: 'terminate';
			client: ClientID;
	  }
	| {
			type: 'ping';
			instance: UUID;
	  }
	| {
			type: 'pong';
			instance: UUID;
	  };

// Messages from server to client
export type ServerMessage = {
	type: typeof TYPE.COLLAB;
	room: string;
	order: number;
} & BaseServerMessage;

export type ServerError = {
	type: typeof TYPE.COLLAB;
	action: typeof ACTION.SERVER.ERROR;
	trigger?: (typeof ACTION.CLIENT)[keyof typeof ACTION.CLIENT] | undefined;
	code: string;
	message: string;
};

export type UserID = string;
export type ClientID = string | number;

export type BaseServerMessage =
	| {
			action: typeof ACTION.SERVER.INIT;
			collection: string;
			item: PrimaryKey | null;
			version: string | null;
			/** The draft a scoped room's item is edited in; older servers leave it out */
			scope?: string | null;
			changes: Item;
			connection: ClientID;
			focuses: Record<ClientID, string>;
			users: { user: UserID; connection: ClientID; color: Color }[];
	  }
	| {
			action: typeof ACTION.SERVER.JOIN;
			user: UserID;
			color: Color;
			connection: ClientID;
	  }
	| {
			action: typeof ACTION.SERVER.LEAVE;
			connection: ClientID;
	  }
	| {
			action: typeof ACTION.SERVER.SAVE;
	  }
	| {
			action: typeof ACTION.SERVER.DELETE;
	  }
	| {
			action: typeof ACTION.SERVER.UPDATE;
			field: string;
			changes: unknown;
			/** The list change `changes` came from, for clients to apply to their own list instead of replacing it */
			patch?: unknown;
	  }
	| {
			action: typeof ACTION.SERVER.FOCUS;
			connection: ClientID;
			field: string | null;
	  }
	| {
			action: typeof ACTION.SERVER.DISCARD;
			fields: string[];
	  };
