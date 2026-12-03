import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

// All renderer code: feature UI also lives in src/learn, src/eval and src/platform.
const roots = ['src']
const allowedFiles = new Set([
  'src/components/AnchoredPopover.tsx',
  'src/components/CenteredPopup.tsx',
  // The one panel-scoped dialog primitive: portals into its panel, as CenteredPopup does into the app shell.
  'src/components/PanelScopedPopup.tsx',
  'src/components/BottomSheet.tsx',
  'src/components/Motion.tsx',
  'src/components/overlayPortal.ts',
])
const ignoredPatterns = [
  /\.test\.[cm]?[tj]sx?$/,
  /\.d\.ts$/,
  /^src\/test\//,
]

const forbidden = [
  {
    label: 'MotionPopover',
    pattern: /\bMotionPopover\b/,
    message: 'Use AnchoredPopover for feature-owned anchored desktop popovers.',
  },
  {
    label: 'createPortal',
    pattern: /\bcreatePortal\b/,
    message: 'Feature code should not own anchored popover portal target lookup.',
  },
  {
    label: 'viewportLayerPortalTarget',
    pattern: /\bviewportLayerPortalTarget\b/,
    message: 'Portal target lookup belongs to AnchoredPopover.',
  },
  {
    label: 'viewportClampedPosition',
    pattern: /\bviewportClampedPosition\b/,
    message: 'Viewport clamp math belongs to the shared anchored popover helper.',
  },
]

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      walk(path, files)
      continue
    }
    if (!/\.[cm]?[tj]sx?$/.test(path)) continue
    files.push(path)
  }
  return files
}

const failures = []
let scanned = 0
for (const root of roots) {
  for (const file of walk(root)) {
    // relative() uses backslashes on Windows. The allowlist and ignore patterns are POSIX.
    const normalized = relative(process.cwd(), file).replace(/\\/gu, '/')
    if (allowedFiles.has(normalized)) {
      scanned += 1
      continue
    }
    if (ignoredPatterns.some((pattern) => pattern.test(normalized))) continue
    scanned += 1
    const source = readFileSync(file, 'utf8')
    for (const rule of forbidden) {
      if (rule.pattern.test(source)) {
        failures.push(`${normalized}: ${rule.label} is not allowed. ${rule.message}`)
      }
    }
  }
}

// A scan of nothing passes anything (a moved root, a run from the wrong directory).
if (scanned < 500) failures.push(`scanned only ${scanned} files under ${roots.join(', ')}: run from the repo root and check the roots.`)
const missingAllowed = [...allowedFiles].filter((file) => !existsSync(file))
for (const file of missingAllowed) failures.push(`${file} is allowed but does not exist: drop it from allowedFiles.`)

if (failures.length > 0) {
  console.error('Anchored popover surface audit failed:')
  for (const failure of failures) console.error(`- ${failure}`)
  process.exit(1)
}

console.log(`Anchored popover surface audit passed (${scanned} files).`)
