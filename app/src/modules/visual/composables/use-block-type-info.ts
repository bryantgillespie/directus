import { inject, type InjectionKey } from 'vue';
import { useCollectionsStore } from '@/stores/collections';

export type BlockTypeInfo = (collection: string) => { name: string; icon: string } | null;

/** Name and icon of a block type, which may be a block inside a JSON field rather than a collection */
export const BLOCK_TYPE_INFO: InjectionKey<BlockTypeInfo> = Symbol('block-type-info');

export function useBlockTypeInfo(): BlockTypeInfo {
	const collectionsStore = useCollectionsStore();

	return inject(BLOCK_TYPE_INFO, (collection) => {
		const info = collectionsStore.getCollection(collection);
		return info ? { name: info.name, icon: info.icon } : null;
	});
}
