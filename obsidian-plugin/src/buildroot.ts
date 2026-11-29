/**
 * Where build output goes: OUTSIDE the vault (PLUGIN_GOAL 216 b). Mirrors
 * `domvec/buildroot.py`: `$DOMVEC_BUILD_DIR`, else `<vault>_build` beside
 * the vault. A `build/` inside the vault held 264k files and cost ~1 minute
 * of Obsidian's startup.
 */
export function buildRoot(vaultBase: string): string {
  const path = (window as any).require("path");
  const env = (window as any).process?.env?.DOMVEC_BUILD_DIR;
  if (env) return env;
  return path.join(path.dirname(vaultBase), path.basename(vaultBase) + "_build");
}
