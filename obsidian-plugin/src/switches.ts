/** What the reader last chose on the 3D graph's bar. It starts on their own defaults (2026-12-26, "let's keep these as default
 *  settings": sound off, umap, chunks, panels: fly-to) and lives on the window: a reload of the plugin keeps a choice, a new
 *  start of the app begins with the defaults. Only the reader's own click writes here, never a check's. */
export interface Switches { sound: boolean; atlas: boolean; chunks: boolean; rightclick: boolean; ego2d: boolean }

export const chosen = (): Switches =>
  ((globalThis as any).__domvecSwitches ||= { sound: false, atlas: false, chunks: true, rightclick: false, ego2d: false });
