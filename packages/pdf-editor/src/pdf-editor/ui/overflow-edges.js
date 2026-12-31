import { useEffect, useState } from 'react';

/**
 * Which sides of a row that scrolls sideways hide more of it: `{ start, end }`. `key` changes when the row's own
 * children do; `deep` also follows controls that something else renders into the row (a portal's host).
 */
export function useOverflowEdges(ref, key, { active = true, deep = false } = {}) {
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const node = ref.current;
    if (!node || !active) return undefined;
    const update = () => {
      const start = node.scrollLeft > 1;
      const end = node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
      setEdges(previous => (previous.start === start && previous.end === end ? previous : { start, end }));
    };
    update();
    node.addEventListener('scroll', update, { passive: true });
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    sizes?.observe(node);
    for (const child of node.children) sizes?.observe(child);
    const tree = deep && typeof MutationObserver === 'function' ? new MutationObserver(update) : null;
    tree?.observe(node, { childList: true, subtree: true });
    return () => { node.removeEventListener('scroll', update); sizes?.disconnect(); tree?.disconnect(); };
  }, [ref, key, active, deep]);
  return edges;
}
