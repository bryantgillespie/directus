import { useLocalStorage } from '@vueuse/core';
import { computed, type Ref, ref } from 'vue';
import { useI18n } from 'vue-i18n';

export type BuilderTab = 'blocks' | 'outline' | 'ai';

export const BUILDER_PANEL_DEFAULT_WIDTH = 280;
export const BUILDER_PANEL_MIN_WIDTH = 220;
export const BUILDER_PANEL_MAX_WIDTH = 520;

/**
 * The page builder's left rail: which tabs it has (blocks, outline, AI), the open one, and the panel's width.
 * Shared by the visual editor and the item page's full-width preview, so both remember the same choices.
 */
export function useBuilderTabs({ hasBlocks, aiEnabled }: { hasBlocks: Ref<boolean>; aiEnabled: Ref<boolean> }) {
	const { t } = useI18n();

	const chosen = ref<BuilderTab | null>(null);
	const collapsed = useLocalStorage('visual-editor-left-panel-collapsed', false);
	const width = useLocalStorage('visual-editor-left-panel-width', BUILDER_PANEL_DEFAULT_WIDTH);

	const tabs = computed(() => {
		const list: { value: BuilderTab; icon: string; label: string }[] = [];

		if (hasBlocks.value) {
			list.push({ value: 'blocks', icon: 'add_box', label: t('visual_editor_blocks') });
			list.push({ value: 'outline', icon: 'account_tree', label: t('visual_editor_outline') });
		}

		if (aiEnabled.value) list.push({ value: 'ai', icon: 'magic_button', label: t('ai_assistant') });

		return list;
	});

	const active = computed(() => {
		const available = tabs.value.map((tab) => tab.value);
		if (chosen.value && available.includes(chosen.value)) return chosen.value;
		return available[0] === 'blocks' ? 'outline' : (available[0] ?? null);
	});

	return { tabs, active, collapsed, width, open, toggle, isOpen, setWidth };

	function isOpen(tab: BuilderTab) {
		return !collapsed.value && active.value === tab;
	}

	function setWidth(value: number) {
		width.value = Math.round(Math.min(BUILDER_PANEL_MAX_WIDTH, Math.max(BUILDER_PANEL_MIN_WIDTH, value)));
	}

	function open(tab: BuilderTab) {
		chosen.value = tab;
		collapsed.value = false;
	}

	function toggle(tab: BuilderTab) {
		if (isOpen(tab)) collapsed.value = true;
		else open(tab);
	}
}
