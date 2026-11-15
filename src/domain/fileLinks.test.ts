import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import contract from '../../shared/contracts/file-links/cases.json' with { type: 'json' };
import { pathCompareKey } from './textFold';
import { extractFileLinks, normalizeFileTarget, resolveVaultPath, scanFileLinks } from './fileLinks';

describe('fileLinks shared cases', () => {
  it.each(contract.normalize)('normalize: $name', (c) => {
    const got = normalizeFileTarget(c.raw, c.from);
    expect(got?.path ?? null).toBe(c.path);
    if ('key' in c) expect(got?.key).toBe(c.key);
  });

  it.each(contract.sameKey)('same key: $name', (c) => {
    expect(normalizeFileTarget(c.a, c.from)?.key).toBe(normalizeFileTarget(c.b, c.from)?.key);
    expect(normalizeFileTarget(c.a, c.from)?.key).toBeTruthy();
  });

  it.each(contract.scan)('scan: $name', (c) => {
    expect(scanFileLinks(c.markdown).map((l) => [l.form, l.target])).toEqual(c.links);
  });

  it('extract drops non-file links and normalizes the rest', () => {
    const md = '[u](https://x.com) [h](#top) [o](../../x.md) ![i](../Img/P.png?w=2)';
    expect(extractFileLinks(md, 'Docs').map((l) => l.key)).toEqual(['img/p.png']);
  });

  it('property: normalizing a normalized path changes nothing', () => {
    const seg = fc.oneof(fc.constantFrom('.', '..', '', 'A', 'b c', 'é', 'é', 'Ünï'), fc.string({ maxLength: 6 }));
    fc.assert(
      fc.property(fc.array(seg, { maxLength: 6 }), fc.array(seg, { maxLength: 3 }), (parts, folder) => {
        const once = resolveVaultPath(parts.join('/').normalize('NFC'), folder.join('/'));
        if (once === null) return;
        expect(resolveVaultPath(once, '')).toBe(once);
        const norm = normalizeFileTarget(once.replace(/[%?#]/g, '_'), '');
        if (norm) {
          // A path is fed back as the destination a link writes for it: edge whitespace is link syntax, so it is percent-encoded.
          const destination = norm.path.replace(/^\s+|\s+$/gu, (edge) => [...edge].map((c) => encodeURIComponent(c)).join(''));
          expect(normalizeFileTarget(destination, '')).toEqual(norm);
          expect(norm.key).toBe(pathCompareKey(norm.key));
        }
      }),
    );
  });
});
