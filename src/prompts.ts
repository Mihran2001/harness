import { readFileSync } from 'node:fs';

/** Fills in the {{name}} placeholders of a file in prompts/. */
export function renderPrompt(file: string, values: Record<string, string>): string {
  const template = readFileSync(new URL(`../prompts/${file}`, import.meta.url), 'utf8');
  return template
    .replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
      const value = values[name];
      if (value === undefined) throw new Error(`${file} needs a value for ${name}`);
      return value;
    })
    .trim();
}
