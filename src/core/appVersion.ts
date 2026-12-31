export interface AppBuildInfo {
  isRelease: boolean;
  commit: string | null;
}

export function formatAppVersion(version: string, build: AppBuildInfo): string {
  const base = `v${version}`;
  if (build.isRelease) {
    return base;
  }
  const commit = build.commit?.trim();
  return commit ? `${base}-dev (${commit})` : `${base}-dev`;
}
