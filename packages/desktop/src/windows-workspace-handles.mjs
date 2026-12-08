import { join } from "node:path";
import { pathToFileURL } from "node:url";

const source = process.resourcesPath && !process.defaultApp
  ? pathToFileURL(join(process.resourcesPath, "windows-workspace-handles.cjs"))
  : new URL("../../daemon/windows-workspace-handles.cjs", import.meta.url);
export const { withWindowsWorkspaceHandles } = await import(source.href);
