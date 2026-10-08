<script setup lang="ts">
import VButton from '@/components/v-button.vue';
import VCardActions from '@/components/v-card-actions.vue';
import VCardText from '@/components/v-card-text.vue';
import VCardTitle from '@/components/v-card-title.vue';
import VCard from '@/components/v-card.vue';
import VDialog from '@/components/v-dialog.vue';

const { label } = defineProps<{ label: string | null }>();

const active = defineModel<boolean>({ required: true });

const emit = defineEmits<{ confirm: [] }>();
</script>

<template>
	<VDialog v-model="active" @esc="active = false" @apply="emit('confirm')">
		<VCard>
			<VCardTitle>{{ $t('visual_editor_delete_block') }}</VCardTitle>
			<VCardText>{{ $t('visual_editor_delete_block_copy', { block: label ?? $t('item') }) }}</VCardText>
			<VCardActions>
				<VButton secondary @click="active = false">{{ $t('cancel') }}</VButton>
				<VButton kind="danger" @click="emit('confirm')">{{ $t('delete_label') }}</VButton>
			</VCardActions>
		</VCard>
	</VDialog>
</template>
