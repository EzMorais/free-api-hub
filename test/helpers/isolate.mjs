// Imported first by tests: every account store, .env write and URL open goes to a throwaway
// folder, so tests never read or change ~/.free-api-hub, free-api-hub/.env or open a browser.
// Child processes inherit these variables.
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const sandbox = mkdtempSync(path.join(os.tmpdir(), 'free-api-hub-test-'))
process.env.FREEEAPI_HOME = path.join(sandbox, 'home')
process.env.HUB_ENV_FILE = path.join(sandbox, 'test.env')
process.env.HUB_NO_OPEN = '1'
delete process.env.HUB_HOME
process.on('exit', () => { try { rmSync(sandbox, { recursive: true, force: true }) } catch { /* best effort */ } })

// A fresh, empty folder for one test.
export function freshDir(name) {
  return mkdtempSync(path.join(sandbox, `${name}-`))
}
