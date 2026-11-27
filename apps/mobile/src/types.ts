import type { Direction } from '@factory-cloud-datasnyc/shared';

export type PageKey = 'home' | 'movements' | 'stock';

export type SearchDirection = Direction | '';

export interface SearchValues {
  keyword: string;
  direction: SearchDirection;
}