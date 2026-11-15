function utcIso(date: Date): string {
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid time value')
  const pad = (value: number, width = 2) => String(value).padStart(width, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.${pad(date.getUTCMilliseconds(), 3)}Z`
}

/** A git commit time: whole Unix seconds. Not the vault millisecond clock (STORE-10). */
export type GitTime = { readonly kind: 'git'; readonly seconds: number }

export function gitTime(seconds: number): GitTime {
  return { kind: 'git', seconds: Number.isFinite(seconds) ? Math.trunc(seconds) : seconds }
}

/** The string `new Date(seconds * 1000).toISOString()` wrote for a whole second (`.000Z`). */
export function gitTimeIso(time: GitTime): string {
  return utcIso(new Date(time.seconds * 1000))
}

/** An OS file time. Not the vault millisecond clock (STORE-10). Keeps the file's real milliseconds. */
export type OsTime = { readonly kind: 'os'; readonly date: Date }

export function osTime(date: Date): OsTime {
  return { kind: 'os', date }
}

export function osTimeIso(time: OsTime): string {
  return utcIso(time.date)
}
