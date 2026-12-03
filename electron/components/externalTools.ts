/**
 * External tools (COMPONENTS SPEC CMP1 steps 1 and 7): installed by the user,
 * never by Poutine. Each gets a read-only registry row: found on a fixed path,
 * version read through the ONE probe function (componentInstaller.probeToolVersion),
 * and a sentence saying how to install it. Poutine never runs brew, never installs
 * Docker or Ollama and never starts or stops them.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { probeToolVersion } from './componentInstaller'

export type ExternalToolId = 'ollama-app' | 'ffmpeg' | 'whisper-cpp' | 'git'

export type ExternalTool = {
  id: ExternalToolId
  label: string
  purpose: string
  /** Fixed paths, first found wins. No shell PATH lookup. */
  paths: readonly string[]
  howToInstall: string
}

const home = homedir()
/**
 * Where a user without admin rights installs a tool (docs/user-guide.md "Locked-down Macs"):
 * a binary dropped in ~/.local/bin or ~/bin, or Homebrew unpacked into the home folder. They
 * come before the admin locations, so a user's own copy wins.
 */
const userBinDirs = ['.local/bin', 'bin', 'homebrew/bin', '.homebrew/bin'].map((dir) => join(home, dir))
const brewPrefixes = [...userBinDirs, '/opt/homebrew/bin', '/usr/local/bin']
const noAdminHint = 'Without admin rights, put the binary in ~/.local/bin.'

export const externalTools: readonly ExternalTool[] = [
  {
    id: 'ollama-app',
    label: 'Ollama',
    purpose: 'Serves the Ollama chat and embedding models on this device.',
    paths: [join(home, 'Applications/Ollama.app/Contents/Resources/ollama'), '/Applications/Ollama.app/Contents/Resources/ollama', ...brewPrefixes.map((dir) => join(dir, 'ollama'))],
    howToInstall: 'Download the Ollama app from ollama.com and open it once. Without admin rights, drag it into the Applications folder in your home folder.',
  },
  {
    id: 'ffmpeg',
    label: 'ffmpeg',
    purpose: 'Converts recordings for the Whisper transcription engines.',
    paths: brewPrefixes.map((dir) => join(dir, 'ffmpeg')),
    howToInstall: `Run \`brew install ffmpeg\`. ${noAdminHint}`,
  },
  {
    id: 'whisper-cpp',
    label: 'whisper.cpp',
    purpose: 'Runs the whisper.cpp transcription engine.',
    paths: brewPrefixes.flatMap((dir) => [join(dir, 'whisper-cli'), join(dir, 'whisper-cpp')]),
    howToInstall: `Run \`brew install whisper-cpp\`. ${noAdminHint}`,
  },
  {
    id: 'git',
    label: 'git',
    purpose: 'Backs up and syncs vaults with git.',
    // Xcode from the App Store or a company's Self Service app carries git too.
    paths: [...brewPrefixes.map((dir) => join(dir, 'git')), '/Applications/Xcode.app/Contents/Developer/usr/bin/git', '/usr/bin/git'],
    howToInstall: 'Run `xcode-select --install` to add the Xcode Command Line Tools, or install Xcode.',
  },
]

export function externalTool(id: ExternalToolId): ExternalTool {
  return externalTools.find((tool) => tool.id === id)!
}

/** Where the tool is, or null. */
export function externalToolPath(id: ExternalToolId, exists: (path: string) => boolean = existsSync): string | null {
  return externalTool(id).paths.find((path) => exists(path)) ?? null
}

/** Every path the tool is found at (whisper.cpp ships two binary names). */
export function externalToolPaths(id: ExternalToolId, exists: (path: string) => boolean = existsSync): string[] {
  return externalTool(id).paths.filter((path) => exists(path))
}

export type ExternalToolStatus = { id: ExternalToolId; path: string | null; version: string | null }

/** The read-only row: path and version, through the one probe. */
export async function externalToolStatus(
  id: ExternalToolId,
  deps: { exists?: (path: string) => boolean; probe?: (file: string) => Promise<string | null> } = {},
): Promise<ExternalToolStatus> {
  const path = externalToolPath(id, deps.exists)
  if (!path) return { id, path: null, version: null }
  const args = id === 'ffmpeg' ? ['-version'] : ['--version']
  const version = deps.probe ? await deps.probe(path) : await probeToolVersion(path, args)
  return { id, path, version }
}
