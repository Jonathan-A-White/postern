// src/cockpit/savedFilters.ts — filters he saved under a name (plans/0021 decision
// 13), kept in Dexie settings and offered on the map and in Search.
import { settingsRepo } from '../data/repositories';
import type { SavedFilter } from '../model/filter';
import { useLiveQuery } from './hooks';

const SAVED_KEY = 'saved-filters';

const listOf = (value: unknown): SavedFilter[] => (Array.isArray(value) ? (value as SavedFilter[]) : []);
const without = (value: unknown, name: string): SavedFilter[] => listOf(value).filter((existing) => existing.name !== name);

export async function loadSavedFilters(): Promise<SavedFilter[]> {
  return listOf(await settingsRepo.get(SAVED_KEY));
}

export async function saveFilter(saved: SavedFilter): Promise<void> {
  await settingsRepo.update(SAVED_KEY, (value) => [...without(value, saved.name), saved]);
}

export async function deleteFilter(name: string): Promise<void> {
  await settingsRepo.update(SAVED_KEY, (value) => without(value, name));
}

export function useSavedFilters(): SavedFilter[] {
  return useLiveQuery(
    () => loadSavedFilters(),
    [],
    [] as SavedFilter[],
  );
}
