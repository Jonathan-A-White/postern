// src/cockpit/FilterBar.tsx — the one filter the map and search share (plans/0021
// decisions 9 and 13): words, the board's columns, rigs and hosts, and a name to
// save it under for next time.
import { useCallback, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button, Icon, cx, useAlive } from '../ui';
import { focusOnMount, focusQuietly } from '../ui/focus';
import { BUCKETS, type Bucket } from '../model/tree';
import { isEmptyFilter, type BeadFilter } from '../model/filter';
import { saveFilter, useSavedFilters } from './savedFilters';
import { toast } from '../ui/toastStore';
import { sayWriteFailed } from '../ui/writeFailed';

function Toggle({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cx(
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-medium transition-colors',
        active ? 'border-accent/60 bg-accent/15 text-fg' : 'border-line text-muted hover:text-fg',
      )}
    >
      {children}
    </button>
  );
}

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

export function FilterBar({
  filter,
  onChange,
  rigs,
  hosts,
  placeholder = 'Filter by words, id, rig…',
}: {
  filter: BeadFilter;
  onChange: (filter: BeadFilter) => void;
  rigs: string[];
  hosts: string[];
  placeholder?: string;
}) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [failed, setFailed] = useState<string>();
  // While the filter is being saved its name box and Save are disabled, so success cannot clear words typed meanwhile (mw-06ggew.133).
  const [saving, setSaving] = useState(false);
  const nameBox = useRef<HTMLInputElement | null>(null);
  const mountNameBox = useCallback((el: HTMLInputElement | null) => {
    nameBox.current = el;
    focusOnMount(el);
  }, []);
  const saved = useSavedFilters();
  const alive = useAlive();

  async function save() {
    const trimmed = name.trim();
    if (!trimmed) return;
    setFailed(undefined);
    setSaving(true);
    try {
      await saveFilter({ name: trimmed, filter });
    } catch (err) {
      sayWriteFailed(alive(), `Could not save the filter: ${err instanceof Error ? err.message : String(err)}`, setFailed, `“${trimmed}”`);
      if (!alive()) return;
      // a phone closes the keyboard on a disabled box: enable it first, then put the cursor back
      flushSync(() => setSaving(false));
      focusQuietly(nameBox.current);
      return;
    }
    toast(`Saved “${trimmed}”`);
    if (!alive()) return;
    setSaving(false);
    setNaming(false);
    setName('');
  }

  return (
    <div className="flex flex-col gap-2.5" data-testid="filter-bar">
      <label className="relative block">
        <span className="sr-only">Filter</span>
        <Icon name="filter" size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
        <input
          type="search"
          value={filter.text}
          onChange={(event) => onChange({ ...filter, text: event.target.value })}
          placeholder={placeholder}
          className="h-10 w-full pl-9"
        />
      </label>
      <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4 lg:mx-0 lg:flex-wrap lg:px-0">
        {saved.map((entry) => (
          <Toggle key={entry.name} active={false} onClick={() => onChange(entry.filter)}>
            <Icon name="flag" size={13} />
            {entry.name}
          </Toggle>
        ))}
        {filter.landedToday && (
          <Toggle active onClick={() => onChange({ ...filter, landedToday: false })}>
            Landed today
          </Toggle>
        )}
        {BUCKETS.map(({ bucket, label }) => (
          <Toggle key={bucket} active={filter.buckets.includes(bucket)} onClick={() => onChange({ ...filter, buckets: toggle<Bucket>(filter.buckets, bucket) })}>
            {label}
          </Toggle>
        ))}
        {rigs.map((rig) => (
          <Toggle key={`rig-${rig}`} active={filter.rigs.includes(rig)} onClick={() => onChange({ ...filter, rigs: toggle(filter.rigs, rig) })}>
            {rig}
          </Toggle>
        ))}
        {hosts.map((host) => (
          <Toggle key={`host-${host}`} active={filter.hosts.includes(host)} onClick={() => onChange({ ...filter, hosts: toggle(filter.hosts, host) })}>
            <Icon name="host" size={13} />
            {host}
          </Toggle>
        ))}
      </div>
      {!isEmptyFilter(filter) && (
        <div className="flex items-center gap-2">
          {naming ? (
            <>
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name this filter" aria-label="Filter name" className="h-8 flex-1 text-sm disabled:opacity-45" ref={mountNameBox} disabled={saving} />
              <Button size="sm" variant="primary" onClick={() => void save()} disabled={saving || !name.trim()}>
                Save
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setFailed(undefined);
                  setNaming(false);
                }}
              >
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" icon="flag" onClick={() => setNaming(true)}>
                Save filter
              </Button>
              <Button size="sm" variant="ghost" icon="x" onClick={() => onChange({ text: '', buckets: [], rigs: [], hosts: [], types: [] })}>
                Clear
              </Button>
            </>
          )}
        </div>
      )}
      {failed && (
        <p role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">
          {failed}
        </p>
      )}
    </div>
  );
}
