import kindsJson from '../../kinds/kinds.generated.json' with { type: 'json' }

type Policies = Record<string, { markdown?: boolean }>
const kinds = (kindsJson as { kinds: Record<string, { fieldPolicy: Policies }> }).kinds

/** The fields a kind's descriptor marks `markdown = true`: the text whose file links the path-link index scans (KIND-2). */
export function markdownFieldsOf(kind: string): readonly string[] {
  const policy = kinds[kind]?.fieldPolicy ?? {}
  return Object.keys(policy).filter((key) => policy[key]?.markdown === true)
}

/** Every kind that marks a field, with its fields. */
export const markdownFieldsByKind: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  Object.keys(kinds).map((kind) => [kind, markdownFieldsOf(kind)] as const).filter(([, fields]) => fields.length > 0),
)
