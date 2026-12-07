export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  try {
    return new URL(path).hostname === 'expo-sharing' ? '/incoming-share' : path;
  } catch {
    return path;
  }
}
