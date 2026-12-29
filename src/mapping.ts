import type { ModuleMapping } from './config.js';

/** Returns the mapping with the longest module prefix that contains the path (nearest ancestor). */
export function findModule(path: string, modules: ModuleMapping[]): ModuleMapping | undefined {
  let best: ModuleMapping | undefined;
  for (const mapping of modules) {
    const inside = mapping.module === '' || path.startsWith(`${mapping.module}/`);
    if (inside && (best === undefined || mapping.module.length > best.module.length)) {
      best = mapping;
    }
  }
  return best;
}
