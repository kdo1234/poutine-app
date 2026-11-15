import { describe, expect, it } from 'vitest'
import {
  credentialTransportAllowed,
  isLoopbackHostname,
  isLoopbackSocketAddress,
  isPrivateNetworkHostname,
  isStrictLoopbackHostname,
  isStrictLoopbackUrl,
  urlHost,
} from './loopbackUrl'

describe('loopback host policy', () => {
  it('lenient loopback covers *.localhost and mapped addresses; strict loopback does not', () => {
    for (const host of ['localhost', 'LOCALHOST', '127.0.0.1', '127.1.2.3', '[::1]', '::1']) {
      expect(isLoopbackHostname(host), host).toBe(true)
      expect(isStrictLoopbackHostname(host), host).toBe(true)
    }
    for (const host of ['app.localhost', '[::ffff:7f00:1]', '::ffff:127.0.0.1']) {
      expect(isLoopbackHostname(host), host).toBe(true)
      expect(isStrictLoopbackHostname(host), host).toBe(false)
    }
    for (const host of ['localhost.example.com', '127.0.0.1.nip.io', '10.0.0.1', 'example.com', '0.0.0.0', '']) {
      expect(isLoopbackHostname(host), host).toBe(false)
      expect(isStrictLoopbackHostname(host), host).toBe(false)
    }
  })

  it('strict loopback URLs are http(s) only and never unparseable input', () => {
    expect(isStrictLoopbackUrl('http://127.0.0.1:11434/api')).toBe(true)
    expect(isStrictLoopbackUrl('https://[::1]:3000')).toBe(true)
    expect(isStrictLoopbackUrl('http://app.localhost:3000')).toBe(false)
    expect(isStrictLoopbackUrl('file:///etc/passwd')).toBe(false)
    expect(isStrictLoopbackUrl('not a url')).toBe(false)
    expect(urlHost('not a url').loopback).toBe(false)
  })

  it('recognizes loopback socket addresses only', () => {
    for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.0.0.2']) expect(isLoopbackSocketAddress(address), address).toBe(true)
    for (const address of ['192.168.1.2', '::ffff:192.168.1.2', '', undefined]) expect(isLoopbackSocketAddress(address), String(address)).toBe(false)
  })

  it('private LAN excludes loopback and public hosts', () => {
    for (const host of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.10', '169.254.1.1', '100.64.0.1', 'mac.local', '[fd00::1]', '[fe80::1]']) {
      expect(isPrivateNetworkHostname(host), host).toBe(true)
    }
    for (const host of ['172.32.0.1', '8.8.8.8', '127.0.0.1', 'localhost', 'example.com', '[2001:db8::1]']) {
      expect(isPrivateNetworkHostname(host), host).toBe(false)
    }
  })

  it('credentials travel over https anywhere, http only to strict loopback or the LAN', () => {
    expect(credentialTransportAllowed('https://api.example.com')).toBe(true)
    expect(credentialTransportAllowed('http://127.0.0.1:4000')).toBe(true)
    expect(credentialTransportAllowed('http://192.168.1.20:4000')).toBe(true)
    expect(credentialTransportAllowed('http://api.example.com')).toBe(false)
    expect(credentialTransportAllowed('http://evil.localhost')).toBe(false)
    expect(credentialTransportAllowed('ftp://127.0.0.1')).toBe(false)
    expect(credentialTransportAllowed('garbage')).toBe(false)
  })
})
