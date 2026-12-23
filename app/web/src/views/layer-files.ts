/** Ebenen-Dateien, die der Server im Projektordner sicher hat. Jedes Sichern löscht dort, was sein Stand nicht nennt, und Rückgängig
 *  holt solche Verweise zurück: beim Verlassen gehen sie darum als Pixel mit, sonst bliebe die Ebene leer (→ P-01). */
export function serverFiles() {
  const has = new Set<string>();
  return {
    /** Hochgeladen oder geladen. */
    add: (id: string) => void has.add(id),
    /** Ein Stand mit diesen Verweisen geht zum Server (oder es wurde neu geladen): was er nicht nennt, ist danach weg. */
    only(named: Iterable<string>) {
      const keep = new Set(named);
      for (const f of [...has]) if (!keep.has(f)) has.delete(f);
    },
    drop: (ids: readonly string[]) => ids.forEach((i) => has.delete(i)),
    /** Verweis für den Stand beim Verlassen; null = die Pixel mitschicken. */
    ref<R extends { kind: string; id: string }>(r: R | null | undefined): R | null {
      return r && (r.kind !== 'project' || has.has(r.id)) ? r : null;
    },
  };
}
