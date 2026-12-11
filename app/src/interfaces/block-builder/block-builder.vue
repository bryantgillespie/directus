<script setup lang="ts">
import type { Field } from '@directus/types';
import type { JsonListChange } from '@directus/utils';
import { AccordionContent, AccordionItem, AccordionRoot, AccordionTrigger } from 'reka-ui';
import { computed, inject, onMounted, ref, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';
import Draggable from 'vuedraggable';
import { resolveFieldName } from '../list/resolve-field-name';
import { copyBlock } from './copy-block';
import type { Block, BlockType } from './types';
import TransitionExpand from '@/components/transition/expand.vue';
import VButton from '@/components/v-button.vue';
import VForm from '@/components/v-form/v-form.vue';
import VIcon from '@/components/v-icon/v-icon.vue';
import VListItemIcon from '@/components/v-list-item-icon.vue';
import VListItem from '@/components/v-list-item.vue';
import VList from '@/components/v-list.vue';
import VMenu from '@/components/v-menu.vue';
import VNotice from '@/components/v-notice.vue';
import VRemove from '@/components/v-remove.vue';
import VTextOverflow from '@/components/v-text-overflow.vue';
import { COLLAB_PARTS } from '@/composables/use-collab';
import CollabIndicatorField from '@/views/private/components/collab/CollabIndicatorField.vue';
import RenderTemplate from '@/views/private/components/render-template.vue';

const props = withDefaults(
	defineProps<{
		value: Block[] | null;
		blocks?: BlockType[];
		disabled?: boolean;
		nonEditable?: boolean;
		direction?: string;
	}>(),
	{ blocks: () => [] },
);

const emit = defineEmits<{ (e: 'input', value: Block[] | null): void }>();

const { locale } = useI18n();

// Lets people edit different blocks at once: the field stops locking as a whole and each open block locks itself
const parts = inject(COLLAB_PARTS, null);
onMounted(() => parts?.enable());

const root = useTemplateRef<HTMLElement>('root');
const expanded = ref<string[]>([]);
const addOpen = ref(false);
const isDragging = ref(false);

const list = computed<Block[]>(() => (Array.isArray(props.value) ? props.value : []));
const incompatible = computed(() => props.value != null && !Array.isArray(props.value));

const types = computed(() => {
	const result = new Map<string, { type: BlockType; fields: Field[] }>();

	for (const type of props.blocks ?? []) {
		if (!type?.type) continue;

		const fields = (type.fields ?? [])
			.filter((field) => field?.field)
			.map((field) => ({ ...field, name: resolveFieldName(field, locale.value) })) as Field[];

		result.set(type.type, { type, fields });
	}

	return result;
});

const focusedBy = computed(() => parts?.focusedBy.value ?? {});

function typeName(type: BlockType | undefined, key: string) {
	return type?.name || key;
}

function template(entry: { type: BlockType; fields: Field[] } | undefined) {
	if (!entry) return '';
	return entry.type.template || (entry.fields[0]?.field ? `{{${entry.fields[0].field}}}` : '');
}

function isLocked(block: Block) {
	return !!focusedBy.value[block.id];
}

function commit(next: Block[], change: JsonListChange) {
	parts?.patch(change);
	emit('input', next.length ? next : null);
}

function add(typeKey: string) {
	const entry = types.value.get(typeKey);
	const block: Block = { id: crypto.randomUUID(), type: typeKey };

	for (const field of entry?.fields ?? []) {
		const fallback = field.schema?.default_value;
		if (fallback !== undefined && fallback !== null) block[field.field] = fallback;
	}

	commit([...list.value, block], { create: [block] });
	addOpen.value = false;
	expanded.value = [...expanded.value, block.id];
	parts?.focus(block.id);
}

function update(block: Block, values: Record<string, unknown>) {
	const next = { ...values, id: block.id, type: block.type } as Block;

	commit(
		list.value.map((entry) => (entry.id === block.id ? next : entry)),
		{ update: [next] },
	);
}

function remove(block: Block) {
	expanded.value = expanded.value.filter((id) => id !== block.id);

	commit(
		list.value.filter((entry) => entry.id !== block.id),
		{ delete: [block.id] },
	);
}

function duplicate(block: Block, index: number) {
	const copy = copyBlock(block);
	const next = [...list.value];
	next.splice(index + 1, 0, copy);
	commit(next, { create: [{ ...copy, sort: index + 2 }] });
}

function reorder(next: Block[]) {
	// Positions only, so a reorder doesn't count as editing a block someone else has open
	commit(next, { update: next.map((block, index) => ({ id: block.id, sort: index + 1 })) });
}

function onFocusIn(block: Block) {
	if (!isLocked(block)) parts?.focus(block.id);
}

function onFocusOut(event: FocusEvent) {
	const target = event.relatedTarget;
	if (target instanceof Node && root.value?.contains(target)) return;
	parts?.focus(null);
}
</script>

<template>
	<div ref="root" class="block-builder" @focusout="onFocusOut">
		<VNotice v-if="incompatible" type="warning">
			{{ $t('interfaces.block-builder.incompatible_data') }}
		</VNotice>
		<VNotice v-else-if="types.size === 0" type="warning">
			{{ $t('interfaces.block-builder.no_block_types') }}
		</VNotice>
		<VNotice v-else-if="list.length === 0">
			{{ $t('interfaces.block-builder.no_blocks') }}
		</VNotice>

		<AccordionRoot v-if="!incompatible && list.length > 0" v-model="expanded" type="multiple">
			<Draggable
				tag="v-list"
				:model-value="list"
				:disabled="disabled || nonEditable"
				item-key="id"
				handle=".drag-handle"
				v-bind="{ 'force-fallback': true }"
				class="v-list"
				:class="{ dragging: isDragging }"
				@start="isDragging = true"
				@end="isDragging = false"
				@update:model-value="reorder"
			>
				<template #item="{ element: block, index }">
					<AccordionItem :value="block.id" as-child>
						<VListItem
							block
							clickable
							activator
							grow
							class="block"
							:class="{ locked: isLocked(block) }"
							:data-block-id="block.id"
						>
							<div class="block-content" @focusin="onFocusIn(block)">
								<div class="block-header" :class="{ 'border-bottom': expanded.includes(block.id) }">
									<AccordionTrigger as="div" class="block-trigger">
										<VIcon v-if="!disabled && !nonEditable" name="drag_handle" class="drag-handle" @click.stop />
										<VIcon :name="expanded.includes(block.id) ? 'expand_more' : 'chevron_right'" />
										<VIcon :name="types.get(block.type)?.type.icon || 'crop_square'" small class="type-icon" />
										<span class="type-name">{{ typeName(types.get(block.type)?.type, block.type) }}</span>
										<RenderTemplate
											v-if="types.has(block.type)"
											:fields="types.get(block.type)!.fields"
											:item="block"
											:direction="direction"
											:template="template(types.get(block.type))"
											class="block-label"
										/>
									</AccordionTrigger>

									<CollabIndicatorField v-if="focusedBy[block.id]" :model-value="focusedBy[block.id]" />

									<div v-if="!nonEditable" class="block-actions">
										<VIcon
											v-tooltip="$t('duplicate')"
											name="content_copy"
											small
											clickable
											:disabled="disabled"
											@click.stop="duplicate(block, index)"
										/>
										<VRemove confirm :disabled="disabled || isLocked(block)" @action="remove(block)" />
									</div>
								</div>

								<TransitionExpand>
									<AccordionContent as-child>
										<div class="block-form">
											<VNotice v-if="!types.has(block.type)" type="warning">
												{{ $t('interfaces.block-builder.unknown_type', { type: block.type }) }}
											</VNotice>
											<VForm
												v-else
												:disabled="disabled || isLocked(block)"
												:non-editable="nonEditable"
												:fields="types.get(block.type)!.fields"
												:model-value="block"
												:direction="direction"
												primary-key="+"
												@update:model-value="update(block, $event)"
											/>
										</div>
									</AccordionContent>
								</TransitionExpand>
							</div>
						</VListItem>
					</AccordionItem>
				</template>
			</Draggable>
		</AccordionRoot>

		<VMenu v-if="!nonEditable && types.size > 0" v-model="addOpen" :disabled="disabled" show-arrow>
			<template #activator="{ toggle }">
				<VButton class="add" :disabled="disabled" @click="toggle">
					{{ $t('interfaces.block-builder.add_block') }}
					<VIcon name="arrow_drop_down" right />
				</VButton>
			</template>

			<VList>
				<VListItem v-for="[key, entry] of types" :key="key" clickable @click="add(key)">
					<VListItemIcon>
						<VIcon :name="entry.type.icon || 'crop_square'" />
					</VListItemIcon>
					<VTextOverflow :text="typeName(entry.type, key)" />
				</VListItem>
			</VList>
		</VMenu>
	</div>
</template>

<style lang="scss" scoped>
@use '@/styles/mixins';

.v-list {
	@include mixins.list-interface;

	--v-list-padding: 0 0 0.25rem;

	&.dragging {
		user-select: none;
	}
}

.block {
	--v-list-item-padding: 0;

	inline-size: 100%;
	margin-block-end: 0.5rem;

	&.locked .block-header {
		opacity: 0.7;
	}
}

.block-content {
	inline-size: 100%;
}

.block-header {
	position: relative;
	display: flex;
	align-items: center;
	gap: 0.5rem;
	box-sizing: border-box;
	inline-size: 100%;
	block-size: var(--theme--form--field--input--height);
	padding-inline: var(--theme--form--field--input--padding);
}

.block-trigger {
	display: flex;
	flex: 1;
	align-items: center;
	align-self: stretch;
	gap: 0.5rem;
	min-inline-size: 0;
	cursor: pointer;
}

.type-icon {
	color: var(--theme--foreground-subdued);
}

.type-name {
	flex-shrink: 0;
	font-weight: 600;
}

.block-label {
	flex: 1;
	min-inline-size: 0;
	color: var(--theme--foreground-subdued);
}

.block-actions {
	@include mixins.list-interface-item-actions;

	display: flex;
	flex-shrink: 0;
	align-items: center;
	gap: 0.25rem;
}

.block-form {
	padding: var(--theme--form--field--input--padding);
	inline-size: 100%;
}

.border-bottom::after {
	position: absolute;
	inset-inline: 0;
	inset-block-end: 0;
	border-block-end: var(--theme--border-width) solid var(--theme--border-color);
	content: '';
}

.drag-handle {
	cursor: grab;

	&:active {
		cursor: grabbing;
	}
}

.add {
	margin-block-start: 0.5rem;
}
</style>
