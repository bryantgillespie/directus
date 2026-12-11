import { defineInterface } from '@directus/extensions';
import { ComponentOptions } from 'vue';
import PreviewSVG from '../list/preview.svg?raw';
import InterfaceBlockBuilder from './block-builder.vue';
import BlockBuilderOptions from './options.vue';

export default defineInterface({
	id: 'block-builder',
	name: '$t:interfaces.block-builder.block-builder',
	description: '$t:interfaces.block-builder.description',
	icon: 'view_agenda',
	component: InterfaceBlockBuilder,
	types: ['json'],
	group: 'selection',
	options: BlockBuilderOptions as ComponentOptions,
	preview: PreviewSVG,
});
