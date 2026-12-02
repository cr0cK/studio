import { JOIN_SET } from './compose.js';
import { type Model, walkPage } from './model.js';
import { own } from './own.js';
import type { DataFile, DataRecord, Page } from './schema/files.js';

/** The stress sets a state that uses `typical` is also rendered with (FND §4.2). */
export const STRESS_SETS = ['long', 'many', 'sparse', 'i18n'] as const;

/** A state's binding that reads the `typical` set, by name or by record. */
const usesTypical = (value: string) => value === 'typical' || value.startsWith('typical/');

/** Whether a state of a page reads the `typical` set. */
export function usesTypicalSet(page: Page, stateIndex: number): boolean {
  const state = page.states[stateIndex];
  return state !== undefined && Object.values(state.data).some(usesTypical);
}

/**
 * The model as the critic draws it with a stress set in place of `typical` (FND §2.7): the
 * `typical` set of every entity holds the stress set's records, and a `typical/<record id>` binding,
 * or an `open` flag naming a record, becomes the record at the same index modulo the stress set's
 * length; with an empty set, no record. `when` still reads `typical`.
 */
export function withStressSet(model: Model, set: string): Model {
  const data: Model['data'] = Object.create(null);
  for (const [entity, file] of Object.entries(model.data)) {
    const stress = own(file.sets, set);
    const sets: DataFile = { ...file.sets };
    if (stress && sets.typical) {
      sets[JOIN_SET] = sets.typical;
      sets.typical = stress;
    }
    data[entity] = { file: file.file, sets };
  }
  const stressId = (entity: string, id: string): string => {
    const typical = own(model.data, entity)?.sets.typical ?? [];
    const stress = own(own(model.data, entity)?.sets, set) ?? [];
    const index = typical.findIndex((r) => r.id === id);
    if (index < 0 || stress.length === 0) return `${id}\u0000none`;
    return String((stress[index % stress.length] as DataRecord).id);
  };
  const pages = model.pages.map((entry) => {
    // The flags that name a record: the `open` prop of a Collection, with the entity it draws.
    const openFlags = new Map<string, { entity: string; bind: string }[]>();
    walkPage(entry.page, (node) => {
      const flag = node.props?.open;
      const bind = node.props?.bind;
      if (node.type !== 'Collection' || typeof flag !== 'string' || typeof bind !== 'string')
        return;
      const binding = own(entry.page.data, bind);
      if (binding)
        openFlags.set(flag, [...(openFlags.get(flag) ?? []), { entity: binding.entity, bind }]);
    });
    const states = entry.page.states.map((state) => {
      const next = { ...state, data: { ...state.data } };
      for (const [name, value] of Object.entries(state.data)) {
        const [setName, id] = value.split('/') as [string, string | undefined];
        const binding = own(entry.page.data, name);
        if (setName === 'typical' && id !== undefined && binding) {
          next.data[name] = `typical/${stressId(binding.entity, id)}`;
        }
      }
      if (state.flags) {
        next.flags = { ...state.flags };
        for (const [flag, readers] of openFlags) {
          const value = state.flags[flag];
          // Only a collection whose binding was substituted has its record remapped; a flag two
          // collections share follows the first of them that reads `typical`.
          if (typeof value !== 'string') continue;
          const readsTypical = readers.filter(({ bind }) => {
            const reads = own(state.data, bind);
            return reads !== undefined && usesTypical(reads);
          });
          if (readsTypical.length === 0) continue;
          const holder = readsTypical.find(({ entity }) =>
            (own(model.data, entity)?.sets.typical ?? []).some((r) => r.id === value),
          );
          // A flag that a collection on another set holds a record for is left alone.
          const heldElsewhere = readers.some(({ bind, entity }) => {
            const reads = own(state.data, bind);
            if (reads === undefined || usesTypical(reads)) return false;
            const set = own(own(model.data, entity)?.sets, reads.split('/')[0] as string) ?? [];
            return set.some((r) => r.id === value);
          });
          if (!holder && heldElsewhere) continue;
          if (holder) {
            next.flags[flag] = stressId(holder.entity, value);
            continue;
          }
          // A record no collection held stays as it was, unless the stress set happens to generate
          // that id: then it is closed, so no row opens that the original state did not open.
          const collides = readsTypical.some(({ entity }) =>
            (own(own(model.data, entity)?.sets, set) ?? []).some((r) => r.id === value),
          );
          if (collides) next.flags[flag] = `${value}\u0000none`;
        }
      }
      return next;
    });
    return { ...entry, page: { ...entry.page, states } };
  });
  return { ...model, data, pages };
}
