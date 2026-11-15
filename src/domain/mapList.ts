/**
 * PF8: adds `value` to the list kept under `key`, creating the list on first use. A get and a push,
 * so building an index is linear; copying the old list into a new one on every add was quadratic.
 */
export function pushToMapList<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}
