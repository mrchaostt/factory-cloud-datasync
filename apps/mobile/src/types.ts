import type { Direction } from '@factory-cloud-datasnyc/shared';

export type PageKey = 'home' | 'movements' | 'stock' | 'workers' | 'manage';

export type SearchDirection = Direction | '';

export interface SearchValues {
  keyword: string;
  direction: SearchDirection;
  from: string;
  to: string;
}
