import observeRect from '@reach/observe-rect';
import { EditableStore } from './editable-store.ts';
import { ListStore } from './list-store.ts';
import { OverlayManager } from './overlay-manager.ts';
import type { PresenceData, PresenceMessage, PresenceUser } from './types/index.ts';

type Observer = { observe(): void; unobserve(): void };

/**
 * Shows who else is editing the page: a frame in their color around the block they're on, a tag with
 * their name, and an outline on the field they're editing. Rebuilt whenever presence or the page changes.
 */
export class PresenceOverlay {
	private static readonly STYLE_ID = 'directus-visual-editing-presence-style';
	private static readonly PREFIX = 'directus-visual-editing-presence';
	/** Material Symbols "person", the editor's fallback for users without a name */
	private static readonly PERSON_ICON =
		'<svg viewBox="0 -960 960 960" width="14" height="14" fill="currentColor"><path d="M480-480q-66 0-113-47t-47-113q0-66 47-113t113-47q66 0 113 47t47 113q0 66-47 113t-113 47ZM160-160v-112q0-34 17.5-62.5T224-378q62-31 126-46.5T480-440q66 0 130 15.5T736-378q29 15 46.5 43.5T800-272v112H160Z"/></svg>';

	private static data: PresenceData = {};
	private static scale = 1;
	private static container: HTMLElement | null = null;
	private static observers: Observer[] = [];

	static set(message: PresenceMessage) {
		PresenceOverlay.data = message?.blocks ?? {};
		PresenceOverlay.scale = message?.scale || 1;
		PresenceOverlay.render();
	}

	static render() {
		PresenceOverlay.clear();

		const entries = Object.entries(PresenceOverlay.data).flatMap(([key, rows]) =>
			Object.entries(rows).map(([row, users]) => ({ key, row, users })),
		);

		if (!entries.some(({ users }) => users.length)) return;

		const container = PresenceOverlay.getContainer();

		for (const { key, row, users } of entries) {
			const element = ListStore.getItemByKey(key)?.getRow(row);
			if (!element || !users.length) continue;

			const first = users[0]!;
			const frame = PresenceOverlay.make('div', 'frame', first.color);
			const tag = PresenceOverlay.make('div', 'tag', first.color);
			const avatars = document.createElement('div');
			avatars.className = `${PresenceOverlay.PREFIX}-avatars`;
			avatars.append(...users.map(PresenceOverlay.renderAvatar));
			tag.append(avatars, PresenceOverlay.renderLabel(first, users.length - 1));
			container.append(frame, tag);

			const size = 1 / PresenceOverlay.scale;

			PresenceOverlay.follow(element, (rect) => {
				PresenceOverlay.place(frame, rect);
				tag.style.transform = `translate(${rect.left + 4 * size}px, ${Math.max(0, rect.top - 26 * size)}px) scale(${size})`;
			});

			for (const user of users) {
				if (!user.field) continue;

				const field = PresenceOverlay.findField(element, user.field);
				if (!field) continue;

				const outline = PresenceOverlay.make('div', 'field', user.color);
				container.append(outline);
				PresenceOverlay.follow(field, (rect) => PresenceOverlay.place(outline, rect));
			}
		}
	}

	static stop() {
		PresenceOverlay.clear();
		PresenceOverlay.container?.remove();
		PresenceOverlay.container = null;
		document.getElementById(PresenceOverlay.STYLE_ID)?.remove();
		PresenceOverlay.data = {};
	}

	/** Matches the editor's collab avatar: x-small, round, bordered in the user's color */
	private static renderAvatar({ color, avatar }: PresenceUser, index: number, users: PresenceUser[]) {
		const element = PresenceOverlay.make('div', 'avatar', color);
		element.style.zIndex = String(users.length - index);
		element.style.background = avatar.background;
		element.style.color = avatar.foreground;
		if (avatar.font) element.style.fontFamily = avatar.font;

		if (avatar.image) {
			const image = document.createElement('img');
			image.src = avatar.image;
			image.alt = '';
			element.append(image);
		} else if (avatar.initial) {
			element.textContent = avatar.initial;
		} else {
			element.innerHTML = PresenceOverlay.PERSON_ICON;
		}

		return element;
	}

	private static renderLabel(user: PresenceUser, others: number) {
		const label = document.createElement('span');
		label.className = `${PresenceOverlay.PREFIX}-label`;
		label.style.background = user.color;
		const name = user.fieldName ? `${user.name} · ${user.fieldName}` : user.name;
		label.textContent = others ? `${name} +${others}` : name;
		return label;
	}

	/** The field's element in this block, not in a block nested inside it */
	private static findField(row: HTMLElement, field: string) {
		for (const element of [row, ...Array.from(row.querySelectorAll('[data-directus]'))]) {
			const item = EditableStore.getItem(element);
			if (item?.editConfig.fields?.[0] !== field) continue;
			if (ListStore.rowElementFromTarget(element)?.row === row) return element as HTMLElement;
		}

		return null;
	}

	private static follow(element: Element, update: (rect: DOMRect) => void) {
		// @ts-expect-error
		const observer = observeRect(element, update) as Observer;
		observer.observe();
		PresenceOverlay.observers.push(observer);
		update(element.getBoundingClientRect());
	}

	private static clear() {
		PresenceOverlay.observers.forEach((observer) => observer.unobserve());
		PresenceOverlay.observers = [];
		PresenceOverlay.container?.replaceChildren();
	}

	private static make(tag: 'div', part: string, color: string) {
		const element = document.createElement(tag);
		element.className = `${PresenceOverlay.PREFIX}-${part}`;
		element.style.setProperty('--presence-color', color);
		return element;
	}

	private static place(element: HTMLElement, rect: DOMRect) {
		element.style.width = `${rect.width}px`;
		element.style.height = `${rect.height}px`;
		element.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
	}

	private static getContainer() {
		if (PresenceOverlay.container?.isConnected) return PresenceOverlay.container;

		PresenceOverlay.addStyles();
		const container = document.createElement('div');
		container.className = `${PresenceOverlay.PREFIX}-container`;
		OverlayManager.getGlobalOverlay().appendChild(container);
		PresenceOverlay.container = container;
		return container;
	}

	private static addStyles() {
		if (document.getElementById(PresenceOverlay.STYLE_ID)) return;

		const p = PresenceOverlay.PREFIX;
		const style = document.createElement('style');
		style.id = PresenceOverlay.STYLE_ID;

		style.textContent = `
			.${p}-container {
				pointer-events: none;
				position: fixed;
				inset: 0;
				z-index: var(--directus-visual-editing--overlay--z-index, 999999999);
			}
			.${p}-frame,
			.${p}-field,
			.${p}-tag {
				position: absolute;
				top: 0;
				left: 0;
				box-sizing: border-box;
			}
			.${p}-frame {
				outline: 2px dashed var(--presence-color);
				outline-offset: -1px;
				background: color-mix(in srgb, var(--presence-color) 6%, transparent);
			}
			.${p}-field {
				outline: 2px solid var(--presence-color);
				outline-offset: 2px;
				border-radius: 2px;
			}
			.${p}-tag {
				display: flex;
				align-items: center;
				gap: 6px;
				transform-origin: top left;
			}
			.${p}-avatars {
				display: flex;
			}
			.${p}-avatar {
				position: relative;
				display: flex;
				align-items: center;
				justify-content: center;
				box-sizing: border-box;
				width: 22px;
				height: 22px;
				overflow: hidden;
				border: 2px solid var(--presence-color);
				border-radius: 50%;
				font-size: 11px;
				line-height: 1;
				white-space: nowrap;
			}
			.${p}-avatar + .${p}-avatar {
				margin-inline-start: -4px;
			}
			.${p}-avatar img {
				width: 100%;
				height: 100%;
				object-fit: cover;
			}
			.${p}-label {
				height: 20px;
				padding: 0 8px;
				border-radius: 4px;
				color: #fff;
				font: 600 11px/20px system-ui, -apple-system, sans-serif;
				white-space: nowrap;
			}
		`;

		document.head.appendChild(style);
	}
}
