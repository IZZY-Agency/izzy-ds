import type { Adapter } from '../core/adapter.js';
import { androidAdapter } from './android/index.js';
import { iosAdapter } from './ios/index.js';
import { webAdapter } from './web/index.js';

// Plans 4-6 each add one entry here.
export const adapters: Adapter[] = [webAdapter, iosAdapter, androidAdapter];
