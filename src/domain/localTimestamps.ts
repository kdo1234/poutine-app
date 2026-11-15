import { pad2 } from './dateKeys'

function dateFromInput(value: Date | string) {
  return value instanceof Date ? value : new Date(value)
}

export function localCompactDateTime(value: Date | string, separator: '_' | '-' = '_') {
  const date = dateFromInput(value)
  return [
    String(date.getFullYear()).slice(-2),
    pad2(date.getMonth() + 1),
    pad2(date.getDate()),
  ].join('') + separator + [
    pad2(date.getHours()),
    pad2(date.getMinutes()),
    pad2(date.getSeconds()),
  ].join('')
}
