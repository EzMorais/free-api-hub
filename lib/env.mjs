import { readFile } from 'node:fs/promises'
import path from 'node:path'

// The CLI .env file: `<root>/.env`, or HUB_ENV_FILE when set (tests and other setups).
export function envFilePath(root) {
  return process.env.HUB_ENV_FILE || path.join(root, '.env')
}

// Reads key names and values from the .env file and overlays process.env
// (process environment always wins). Values are never printed by callers.
export async function readEnv(root) {
  const values = Object.create(null)
  try {
    const lines = (await readFile(envFilePath(root), 'utf8')).split(/\r?\n/)
    for (const line of lines) {
      const match = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/)
      if (!match) continue
      let value = match[2]
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
      else value = value.replace(/\s+#.*$/, '')
      values[match[1]] = value
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  return { ...values, ...process.env }
}
