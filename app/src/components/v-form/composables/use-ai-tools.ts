import type { Field } from '@directus/types';
import type { ComputedRef } from 'vue';
import { computed, getCurrentInstance, Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { z } from 'zod';
import type { FieldValues } from '../types';
import { useInputSchema } from './use-input-schema';
import { defineTool } from '@/ai/composables/define-tool';
import { CollabContext } from '@/composables/use-collab';

interface UseAiToolsOptions {
	finalFields: Ref<Field[]>;
	fieldNames: Ref<string[]>;
	setValue: (key: string, value: unknown) => void;
	collabContext?: CollabContext;
	values: ComputedRef<FieldValues>;
}

export const useAiTools = (options: UseAiToolsOptions) => {
	const { t } = useI18n();
	const { inputSchema: writeInputSchema } = useInputSchema(options.finalFields);

	const componentUid = getCurrentInstance()!.uid;

	defineTool({
		name: `read-form-values-${componentUid}`,
		displayName: t('ai_tools.read_form_values'),
		description:
			'Read values from the form currently open in the UI. Returns only field values visible in the current form view. Does NOT query the database — use the items tool for that. IMPORTANT: This tool ONLY reads from the page currently open in the editor, NOT from user-attached context items.',
		inputSchema: computed(() => {
			return z.object({
				fields: options.fieldNames.value.length > 0 ? z.array(z.enum(options.fieldNames.value)) : z.array(z.string()),
			});
		}),
		execute: ({ fields }) => {
			const output: Record<string, unknown> = {};

			for (const field of fields) {
				output[field] = options.values.value[field];
			}

			return output;
		},
	});

	defineTool({
		name: `set-form-values-${componentUid}`,
		displayName: t('ai_tools.update_form_values'),
		description:
			"Update field values in the form currently open in the UI. List the fields you are changing in `fields`; only those are set, every other field keeps its current value. Changes are local until the user saves. Does NOT update the database — use the items tool with action: 'update' for that. IMPORTANT: This tool ONLY affects the page currently open in the editor. To modify user-attached context items, use the items tool instead.",
		// Models tend to resend the whole form from memory, so only the listed fields are applied
		inputSchema: computed(() =>
			z.object({
				fields: options.fieldNames.value.length > 0 ? z.array(z.enum(options.fieldNames.value)) : z.array(z.string()),
				values: writeInputSchema.value,
			}),
		),
		execute: ({ fields, values }) => {
			const output: string[] = [];
			const changes: Record<string, unknown> = {};

			for (const key of fields) {
				if (!(key in values)) continue;

				const value = values[key];

				if (options.collabContext?.focusedFields.includes(key)) {
					output.push(`Field ${key} could not be set to ${value} because it is focused by another user`);
					continue;
				}

				options.setValue(key, value);
				changes[key] = value;
				output.push(`Successfully set form field ${key} to value ${value}`);
			}

			options.collabContext?.update?.(changes);

			return output;
		},
	});
};
