import { scanExcludeGlobs } from './scripts/lib/scanExcludes.mjs'

// The shared scan excludes (GH8, scripts/lib/scanExcludes.mjs), then eslint's own extras.
export const generatedArtifactIgnores = [
  ...scanExcludeGlobs,
  'dist/',
  'out/',
  'coverage/',
  'build/',
  '**/.build/',
  '.claude/',
  '.codex/',
  '.codex/run/',
  '.stryker-tmp/',
  'reports/',
  'ios/**/build/',
  'ios/**/DerivedData/',
  'ios/App/App/public/',
  'mac/**/.build/',
]
