/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular-dependencies',
      // Warn, not error: PART F pins today's cycles on the import-cycles ratchet.
      // An error here would fail the build while the count is still above zero.
      // Type-only edges are excluded so the pin is the runtime cycle count.
      severity: 'warn',
      comment: 'Circular imports make initialization order harder to reason about and are a common source of state races.',
      from: {},
      to: { circular: true, dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'no-orphan-modules',
      severity: 'warn',
      comment: 'Potential dead code. Keep only if the module is an entry point, fixture, generated artifact, or intentionally loaded dynamically. testFixtures are spawned by path (a stdio server must not be imported).',
      from: {
        orphan: true,
        pathNot: [
          '(^|/)[.][^/]+[.](?:js|cjs|mjs|ts|cts|mts|json)$',
          '[.]d[.]ts$',
          '(^|/)tsconfig[^/]*[.]json$',
          '(^|/)(?:vite|vitest|playwright|electron[.]vite|eslint|knip)[.]config[.](?:js|cjs|mjs|ts|json)$',
          '(^|/)scripts/',
          '(^|/)tests/',
          '(^|/)testFixtures/',
          '[.](?:spec|test)[.](?:js|mjs|cjs|jsx|ts|mts|cts|tsx)$',
        ],
      },
      to: {},
    },
    {
      name: 'no-unresolvable-imports',
      severity: 'error',
      comment: 'Imports must resolve. Broken imports usually hide dead paths or stale generated code.',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'no-unknown-npm-packages',
      severity: 'error',
      comment: 'External imports must be declared in package.json. The pathNot list is packages already imported from the installed tree (transitive). A package outside that list still errors.',
      from: {},
      to: {
        dependencyTypes: ['npm-no-pkg', 'npm-unknown'],
        pathNot: '(?:^|/)node_modules/(?:@types/mdast|lexical|@lexical/(?:history|link|list|rich-text)|@mdxeditor/gurx|playwright|@electron/asar)/',
      },
    },
    {
      name: 'menu-surface-modules-stand-alone',
      severity: 'error',
      comment: 'HUB4 (items 77, 80): each menu surface imports only its own generated module (src/menu/<surface>.gen.ts). A generated surface module never imports another one, and no barrel or index re-exports them.',
      from: { path: '^src/menu/[^/]+[.]gen[.]ts$' },
      to: { path: '^src/menu/[^/]+[.]gen[.]ts$' },
    },
    {
      name: 'no-menu-barrel',
      severity: 'error',
      comment: 'HUB4: no barrel or index re-exporting the menu surface modules; a surface imports its module directly.',
      from: {},
      to: { path: '^src/menu/index[.]tsx?$' },
    },
    {
      name: 'only-the-settings-reader-imports-the-table',
      severity: 'error',
      comment: 'settings/settings.generated.json is read only by src/domain/settings/settingsTable.ts. Everyone else uses that module.',
      from: { pathNot: '^src/domain/settings/settingsTable\\.ts$' },
      to: { path: 'settings/settings\\.generated\\.json$' },
    },
    {
      name: 'domain-not-above',
      severity: 'warn',
      comment: 'src/domain sits under services, platform, app and components. The layer-violations ratchet shrinks these edges.',
      from: { path: '^src/domain/' },
      to: { path: '^src/(?:app|components|services|platform)/' },
    },
    {
      name: 'services-not-ui',
      severity: 'warn',
      comment: 'src/services must not import src/app or src/components.',
      from: { path: '^src/services/' },
      to: { path: '^src/(?:app|components)/' },
    },
    {
      name: 'platform-not-app',
      severity: 'warn',
      comment: 'src/platform must not import src/app.',
      from: { path: '^src/platform/' },
      to: { path: '^src/app/' },
    },
    {
      name: 'platform-contract-not-app',
      severity: 'error',
      comment: 'The platform API contract (platformApi.ts and the type modules split out of it) must not import src/app: an app edit would re-run every platform test (item 9.01). windowSessionTypes.ts is guarded separately and imports none of src/app.',
      from: { path: '^src/platform/(?:platformApi|platformApiTypes|agentPlatformTypes|appCommandTypes|browserPanelTypes|desktopSpeechTypes|gitPlatformTypes|hostIntegrationTypes|lanBackgroundSyncTypes|syncBridgeTypes|syncConflictTypes|vaultPlatformTypes)[.]ts$' },
      to: { path: '^src/app/' },
    },
    {
      name: 'window-session-types-only-tab-layout',
      severity: 'error',
      comment: 'windowSessionTypes.ts must not import src/app. Workspace panel types live in src/platform/workspacePanel.ts.',
      from: { path: '^src/platform/windowSessionTypes[.]ts$' },
      to: { path: '^src/app/' },
    },
    {
      name: 'platform-types-not-reexported',
      severity: 'error',
      comment: 'Import the platform type modules where they are used; a re-export (a barrel) brings the test fan-out of platformApi.ts back (item 9.01).',
      from: {},
      to: {
        path: '^src/platform/(?:platformApi|platformApiTypes|agentPlatformTypes|appCommandTypes|browserPanelTypes|desktopSpeechTypes|gitPlatformTypes|hostIntegrationTypes|lanBackgroundSyncTypes|syncBridgeTypes|syncConflictTypes|vaultPlatformTypes|windowSessionTypes)[.]ts$',
        dependencyTypes: ['export'],
      },
    },
    {
      name: 'error-text-not-reexported',
      severity: 'error',
      comment: 'Import the errorText core or one area table where it is used; a barrel re-exporting the parts fans every error-text edit out to every consumer test (HUB1, item 58).',
      from: {},
      to: {
        path: '^src/domain/errorText/(?:errorCodes|errorCore|errorTextFill|http|ipc|model|sync|vault)[.]ts$',
        dependencyTypes: ['export'],
      },
    },
  ],
  options: {
    doNotFollow: { path: ['node_modules'] },
    exclude: {
      path: [
        '^dist/',
        '^out/',
        '^coverage/',
        '^build/',
        '/[.]build/',
        '^[.]codex/run/',
        '^ios/.*/build/',
        '^ios/.*/DerivedData/',
        '^ios/App/App/public/',
        '^mac/.*/[.]build/',
      ],
    },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json'],
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'browser', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
      dot: { collapsePattern: 'node_modules/(?:@[^/]+/[^/]+|[^/]+)' },
      archi: { collapsePattern: '^(src|electron|scripts|tests)/[^/]+|node_modules/(?:@[^/]+/[^/]+|[^/]+)' },
    },
  },
}
