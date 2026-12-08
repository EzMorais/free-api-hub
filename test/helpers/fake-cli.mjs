// Builds a fake home (credential files) and a fake PATH holding a `gh` that answers
// `gh auth status` (exit 0) and `gh auth token` (prints a fake token). No real CLI runs.
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { freshDir } from './isolate.mjs'

export const FAKE_GH_TOKEN = 'fake-gh-token-0123456789'
export const FAKE_OPENROUTER_KEY = 'fake-openrouter-key-9876543210'

export async function fakeMachine() {
  const root = freshDir('machine')
  const home = path.join(root, 'home')
  const bin = path.join(root, 'bin')
  await mkdir(bin, { recursive: true })
  if (process.platform === 'win32') {
    await writeFile(path.join(bin, 'gh.cmd'), [
      '@echo off',
      `if "%~1 %~2"=="auth token" (echo ${FAKE_GH_TOKEN}& exit /b 0)`,
      'if "%~1 %~2"=="auth status" exit /b 0',
      'exit /b 1', ''
    ].join('\r\n'))
  } else {
    const file = path.join(bin, 'gh')
    await writeFile(file, `#!/bin/sh\nif [ "$1 $2" = "auth token" ]; then echo ${FAKE_GH_TOKEN}; exit 0; fi\nif [ "$1 $2" = "auth status" ]; then exit 0; fi\nexit 1\n`)
    await chmod(file, 0o755)
  }
  // OpenCode keeps provider keys in auth.json; Claude keeps a sign-in token (detect only).
  await mkdir(path.join(home, '.local', 'share', 'opencode'), { recursive: true })
  await writeFile(path.join(home, '.local', 'share', 'opencode', 'auth.json'), JSON.stringify({ openrouter: { type: 'api', key: FAKE_OPENROUTER_KEY } }))
  await mkdir(path.join(home, '.claude'), { recursive: true })
  await writeFile(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake-claude-session-token-1234' } }))
  const env = {
    ...process.env,
    PATH: bin,
    Path: bin,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share')
  }
  return { root, home, bin, env }
}
