// Every recursive CTE over index rows is cycle-safe at read: it uses UNION (never
// UNION ALL) and carries a "depth" column capped at this many levels, so a parent
// field that points at itself, or two objects that point at each other (a hand edit,
// another tool, a sync merge), ends the walk instead of freezing the index
// (src/tests/principleRatchets.test.ts counts the unguarded ones, READ-4).
export const recursiveCteDepthCap = 256
