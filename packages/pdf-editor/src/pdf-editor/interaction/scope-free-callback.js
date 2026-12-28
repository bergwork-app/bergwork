// Pendel (heap, 2026-11-22): callbacks that do not keep an older render alive.
//
// V8 keeps one scope object per call of a component for all closures made in it. A callback memoized with
// `useCallback` is the closure of the render in which its dependencies last changed, so as long as it is held (by the
// hook, by a child's props, by a listener, by a later render that reads it) that whole render stays alive: every
// page-sized list and map it computed. On a dense page each such render is a full set of the page's derived values
// (interne Notiz pinned-page-renders-heap).
//
// `useScopeFreeCallback(callback, deps)` keeps `useCallback`'s identity rule (a new function exactly when a dependency
// changes, so effects and memoized children behave as before) but the function it returns only holds a ref to the
// callback of the latest render. With complete dependencies the latest callback computes what the memoized one did;
// it differs only in values that are not dependencies (refs, state setters), which are the same objects.
import { useMemo, useRef } from 'react';

/** A function that calls `ref.current`; made here so it holds the ref only, not the scope of its caller. */
export function forwardToRef(ref) {
  return (...args) => ref.current?.(...args);
}

export function useScopeFreeCallback(callback, deps) {
  const ref = useRef(callback);
  // Assigned in render (no transitions or deferred renders in the editor): a child rendered after this calls it.
  ref.current = callback;
  // The factory closes over `ref` only; `callback` is not captured here, so this hook's scope does not hold it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => forwardToRef(ref), deps);
}
