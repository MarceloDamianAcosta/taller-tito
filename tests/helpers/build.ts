import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../..')
const OUTPUT = join(ROOT, '.output/nitro.json')
const SOURCES = ['app', 'server', 'public', 'auth.d.ts', 'nuxt.config.ts', 'package.json', 'pnpm-lock.yaml']

function newestMtime(path: string): number {
  if (!existsSync(path)) return 0
  const s = statSync(path)
  if (!s.isDirectory()) return s.mtimeMs
  return Math.max(s.mtimeMs, ...readdirSync(path).map(f => newestMtime(join(path, f))))
}

// Los tests corren contra el build real. Se recompila solo si cambió el código
// (tarda ~1 min); si no, se reusa .output.
export default function setup() {
  const newest = Math.max(...SOURCES.map(s => newestMtime(join(ROOT, s))))
  if (existsSync(OUTPUT) && statSync(OUTPUT).mtimeMs > newest) return

  console.log('[tests] Compilando la app...')
  const r = spawnSync('pnpm', ['build'], { cwd: ROOT, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`Falló el build:\n${r.stdout}\n${r.stderr}`)
}
