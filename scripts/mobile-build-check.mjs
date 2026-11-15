#!/usr/bin/env node
import { runMobileBuildCheck } from './lib/mobile-build-check-runner.mjs'

await runMobileBuildCheck({
  destination: 'generic/platform=iOS',
  derivedDataPath: 'ios/App/DerivedData/build-check',
})
