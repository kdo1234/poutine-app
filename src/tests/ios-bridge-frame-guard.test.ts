// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { swiftWithoutComments } from './swiftSourceText'

// SC2 (SEC-1: iOS plugins serve only the top-level app frame). WebKit gives every frame the
// app's script message handlers, and Capacitor's `bridge` handler never reads `frameInfo`.
// The unit behaviour of the wrapper is FrameCheckedScriptMessageHandlerSuite (Swift); the
// ratchet `unwrapped-script-message-handlers` keeps every registration in ios/ on it. This guard
// covers the place those can't see: the app re-registers Capacitor's own handler behind
// the wrapper.

const root = process.cwd()
const bridgeSource = () => swiftWithoutComments(readFileSync(join(root, 'ios/App/App/App/PoutineBridgeViewController.swift'), 'utf8'))
describe('iOS bridge frame check (SC2)', () => {
  it("re-registers Capacitor's bridge handler behind the frame check when Capacitor loads", () => {
    const source = bridgeSource()
    const didLoad = source.slice(source.indexOf('override open func capacitorDidLoad()'), source.indexOf('private static let capacitorBridgeHandlerName'))
    expect(didLoad).toMatch(/^\s+installFrameCheckedBridgeHandler\(\)$/mu)
    const install = source.slice(source.indexOf('private func installFrameCheckedBridgeHandler()'))
    expect(install).toMatch(/removeScriptMessageHandler\(forName: Self\.capacitorBridgeHandlerName\)[\s\S]*controller\.add\(\s*FrameCheckedScriptMessageHandler\(delegationHandler, appOrigins: bridge\.poutineAppOrigins\)/u)
    expect(source).toContain('private static let capacitorBridgeHandlerName = "bridge"')
  })
})

// A fresh install's first launch: WebKit holds the first paint until its Safe Browsing check answers, and
// with no Safe Browsing database on the device yet the window stayed blank white for 60 s. The web view
// only loads the bundled app page (WebViewNavigationPolicy), so it runs no check.
describe('iOS web view first paint', () => {
  it('turns off the Safe Browsing check in every scene web view configuration', () => {
    const source = bridgeSource()
    const configure = source.slice(source.indexOf('override open func webViewConfiguration('), source.indexOf('override open func webView(with frame:'))
    expect(configure).toMatch(/^\s+configuration\.preferences\.isFraudulentWebsiteWarningEnabled = false$/mu)
  })
})
