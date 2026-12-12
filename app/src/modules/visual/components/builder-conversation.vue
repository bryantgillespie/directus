<script setup lang="ts">
import AiConversation from '@/ai/components/ai-conversation.vue';
</script>

<template>
	<aside class="ai-sidebar">
		<AiConversation />
	</aside>
</template>

<style scoped>
.ai-sidebar {
	block-size: 100%;
	inline-size: 100%;
	padding: var(--sidebar-section-content-padding);
	background-color: var(--theme--sidebar--background);
	font-family: var(--theme--sidebar--font-family);
	display: flex;
	flex-direction: column;
}
</style>
