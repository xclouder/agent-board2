export function withWindowsWorkspaceHandles<T>(
  path: string, read: (resolved: string) => Promise<T>, pinFileContents: boolean,
  checkLink: (path: string, isLink?: boolean) => void,
): Promise<T>;
