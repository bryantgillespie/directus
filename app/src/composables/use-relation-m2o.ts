import { DeepPartial, Field, Relation } from '@directus/types';
import { computed, inject, InjectionKey, Ref } from 'vue';
import { useCollectionsStore } from '@/stores/collections';
import { useFieldsStore } from '@/stores/fields';
import { useRelationsStore } from '@/stores/relations';
import { Collection } from '@/types/collections';

export type RelationM2O = {
	relation: Relation;
	relatedCollection: Collection;
	relatedPrimaryKeyField: Field;
	type: 'm2o';
	/** A link from inside a JSON value, which only stores the linked item's primary key, see `linkInJson` */
	inJson?: boolean;
};

/*
One                  Many: relatedCollection
┌──────────┐         ┌───────────────────┐
│id        │    ┌────┤id: relatedPKField │
│many_id   │◄───┘    │                   │
└──────────┘         └───────────────────┘
 */

/** The field a form is rendering, provided to its interface */
export const FORM_FIELD: InjectionKey<Ref<DeepPartial<Field>>> = Symbol('form-field');

export function useRelationM2O(collection: Ref<string>, field: Ref<string>) {
	const relationsStore = useRelationsStore();
	const collectionsStore = useCollectionsStore();
	const fieldsStore = useFieldsStore();
	const definition = inject(FORM_FIELD, null);

	const relationInfo = computed<RelationM2O | undefined>(() => {
		const relation = (relationsStore.getRelationsForField(collection.value, field.value)[0] ?? linkInJson()) as
			| Relation
			| undefined;

		if (!relation) return undefined;

		return {
			relation,
			relatedCollection: collectionsStore.getCollection(relation.related_collection!),
			relatedPrimaryKeyField: fieldsStore.getPrimaryKeyFieldForCollection(relation.related_collection!),
			type: 'm2o',
			inJson: !relation.meta && !relation.schema,
		} as RelationM2O;
	});

	return { relationInfo };

	/**
	 * A field inside a JSON value, like an image in a block builder's block, has no relation. Its definition names
	 * the collection it links to instead, e.g. `schema: { foreign_key_table: 'directus_files' }`.
	 */
	function linkInJson(): Relation | undefined {
		const related = definition?.value.schema?.foreign_key_table;
		if (!related || definition.value.field !== field.value) return undefined;

		return { collection: collection.value, field: field.value, related_collection: related, schema: null, meta: null };
	}
}
