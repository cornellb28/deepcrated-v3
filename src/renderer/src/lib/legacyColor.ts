// ── Legacy brand colors ──────────────────────────────────────────────────
// The brand moved from purple (#7f77dd) to the green of the dot in the logo
// (#4ed58a). Crates, tags and stages store their own color in the database,
// and existing rows were saved with the old purple defaults. Those rows are
// deliberately left as saved (no data migration): this maps the old defaults
// to their green equivalents at render time only, so nothing here should be
// used for a value that gets written back.
//
// TODO: if stored colors are ever rewritten (e.g. as part of cloud sync's
// first upload), this map can go.

const LEGACY_TO_BRAND: Record<string, string> = {
  '#7f77dd': '#4ed58a', // old brand purple: crate default, seeded genre tags, Gig ready
  '#534ab7': '#2f9e62', // old dark purple: seeded "Dubstep" tag
  '#9b8ed4': '#7fe3ab' // old light purple, still saved on some tags
}

export function displayColor(color: string): string
export function displayColor(color: string | null | undefined): string | undefined
export function displayColor(color: string | null | undefined): string | undefined {
  if (!color) return color ?? undefined
  return LEGACY_TO_BRAND[color.toLowerCase()] ?? color
}
