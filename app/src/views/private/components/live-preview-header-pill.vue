<script setup lang="ts">
import VIcon from '@/components/v-icon/v-icon.vue';

/** A live preview header toggle with a label, for the main modes (editing, the builder), so they stand out */
defineProps<{
	icon: string;
	label: string;
	active?: boolean;
	disabled?: boolean;
}>();

defineEmits<{ click: [event: MouseEvent] }>();
</script>

<template>
	<button
		type="button"
		class="header-pill"
		:class="{ active }"
		:aria-pressed="active"
		:disabled
		@click="$emit('click', $event)"
	>
		<VIcon :name="icon" small :outline="!active" />
		<span class="label">{{ label }}</span>
	</button>
</template>

<style lang="scss" scoped>
.header-pill {
	display: inline-flex;
	flex-shrink: 0;
	align-items: center;
	gap: 0.375rem;
	block-size: 1.75rem;
	padding-inline: 0.625rem 0.75rem;
	border: var(--theme--border-width) solid
		color-mix(in srgb, var(--theme--navigation--modules--button--foreground) 35%, transparent);
	border-radius: 999px;
	color: var(--theme--navigation--modules--button--foreground-hover);
	font-size: 0.8125rem;
	font-weight: 600;
	white-space: nowrap;
	transition:
		background-color var(--fast) var(--transition),
		border-color var(--fast) var(--transition),
		color var(--fast) var(--transition);

	&:hover:not(:disabled) {
		border-color: var(--theme--navigation--modules--button--foreground-hover);
		background-color: color-mix(in srgb, var(--theme--navigation--modules--button--foreground-hover) 12%, transparent);
	}

	&.active {
		border-color: var(--theme--primary);
		background-color: var(--theme--primary);
		color: var(--foreground-inverted, #fff);
	}

	&:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
}

/* Narrow headers keep just the icons */
@container (max-width: 36rem) {
	.header-pill {
		padding-inline: 0.375rem;

		.label {
			display: none;
		}
	}
}
</style>
