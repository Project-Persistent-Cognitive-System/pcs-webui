import { useMemo, useSyncExternalStore } from "react";
import paths from "../workspace-paths.json";

export { paths };
const destinations = new Set(Object.values(paths));
const routeChange = "pcs:navigate";

// Replace the old bookmark in place so Back does not revisit the same workspace.
export function migrateBookmark() {
  const { pathname, hash, search } = window.location;
  if (pathname !== "/" || !hash) return;
  const key = hash.slice(1);
  const path = key === "controls" ? paths.arenas : key === "telemetry/settings" ? paths.settings :
    Object.hasOwn(paths, key) ? paths[key as keyof typeof paths] : undefined;
  if (path) history.replaceState(history.state, "", path + search);
}

export function navigate(href: string) {
  const url = new URL(href, window.location.href);
  if (url.origin !== window.location.origin || !destinations.has(url.pathname)) return;
  if (url.href === window.location.href) return;
  history.pushState({ pcsTheme: history.state?.pcsTheme }, "", url);
  window.dispatchEvent(new Event(routeChange));
  window.scrollTo(0, 0);
}

function subscribe(notify: () => void) {
  function sync() { migrateBookmark(); notify(); }
  const events = ["popstate", "hashchange", routeChange];
  for (const event of events) window.addEventListener(event, sync);
  return () => { for (const event of events) window.removeEventListener(event, sync); };
}

export function useWorkspacePath() {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

export function useWorkspaceSearch() {
  const search = useSyncExternalStore(subscribe, () => window.location.search);
  return useMemo(() => new URLSearchParams(search), [search]);
}
