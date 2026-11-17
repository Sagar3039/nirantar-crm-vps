import { useCallback, useReducer, useRef } from "react";
import { emptyHistory, historyRecord, historyRedo, historyUndo, snapshotOf } from "./editorModel";

const SAME_KEYS = ["name", "kind", "blocks", "roles"];

/**
 * Undo / redo for the controlled editor value. Every change goes through `update(fn, { key })`, which builds the next
 * value from the LATEST one (so two changes in one event never overwrite each other), records the previous value as an
 * undo step (changes with the same `key` within a second share one step: typing), and calls onChange(next).
 */
export function useEditorHistory(value, onChange) {
  const latest = useRef(value);
  const seen = useRef(value);
  // A new value from the parent becomes the base for the next change. (Only when the prop itself changes, so a local
  // re-render before the parent has applied our last onChange does not throw that change away.)
  if (seen.current !== value) { seen.current = value; latest.current = value; }

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const history = useRef(emptyHistory());
  const [, bump] = useReducer((n) => n + 1, 0);

  const emit = useCallback((next) => {
    latest.current = next;
    onChangeRef.current?.(next);
    bump();
  }, []);

  /** update((latestValue) => nextValue, { key }) - returns false when nothing changed. */
  const update = useCallback((fn, { key = null } = {}) => {
    const prev = latest.current;
    const next = fn(prev);
    if (!next || next === prev || SAME_KEYS.every((k) => next[k] === prev?.[k])) return false;
    history.current = historyRecord(history.current, snapshotOf(prev), { key });
    emit(next);
    return true;
  }, [emit]);

  const undo = useCallback(() => {
    const res = historyUndo(history.current, snapshotOf(latest.current));
    if (!res) return false;
    history.current = res.history;
    emit({ ...latest.current, ...res.value });
    return true;
  }, [emit]);

  const redo = useCallback(() => {
    const res = historyRedo(history.current, snapshotOf(latest.current));
    if (!res) return false;
    history.current = res.history;
    emit({ ...latest.current, ...res.value });
    return true;
  }, [emit]);

  return {
    update,
    undo,
    redo,
    latest,
    canUndo: history.current.past.length > 0,
    canRedo: history.current.future.length > 0,
  };
}
