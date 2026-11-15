/** Fill `{name}` holes in an area table's sentence. Missing names become empty. */
export function fillErrorText(template: string, params: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (_match, name: string) => params[name] ?? '')
}
