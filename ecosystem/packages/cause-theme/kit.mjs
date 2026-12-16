import { existsSync } from "node:fs";
const bundled = new URL("./_theme-kit/", import.meta.url);
export const kitPath = existsSync(bundled) ? bundled : new URL("../_theme-kit/", import.meta.url);
export const kit = await import(new URL("index.mjs", kitPath));

export const { documentLanguage } = kit;
