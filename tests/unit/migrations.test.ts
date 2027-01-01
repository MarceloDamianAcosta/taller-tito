import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { afterAll, expect, test } from 'vitest'

const DIR = resolve(import.meta.dirname, '../../server/db/migrations')
const journal = JSON.parse(readFileSync(join(DIR, 'meta/_journal.json'), 'utf8')) as { entries: { when: number, tag: string }[] }
const tmp = mkdtempSync(join(tmpdir(), 'taller-mig-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

function abrir() {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = OFF')
  return db
}
function columnas(db: Database.Database) {
  return db.prepare(`SELECT m.name || '.' || c.name AS col FROM sqlite_master m, pragma_table_info(m.name) c
    WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' ORDER BY col`).pluck().all()
}

// Ver ERRORES-CI.md (2026-06-03): un `when` fuera de orden salteó una migración en el taller.
test('los `when` del journal son estrictamente crecientes', () => {
  const whens = journal.entries.map(e => e.when)
  expect(whens).toEqual([...new Set(whens)].sort((a, b) => a - b))
})

test('cada .sql está en el journal y viceversa', () => {
  const sql = readdirSync(DIR).filter(f => f.endsWith('.sql')).map(f => f.slice(0, -4)).sort()
  expect(sql).toEqual(journal.entries.map(e => e.tag).sort())
})

test('actualizar desde cualquier versión da el mismo esquema que una base nueva', () => {
  const nueva = abrir()
  migrate(drizzle(nueva), { migrationsFolder: DIR })
  const esperado = columnas(nueva)
  expect(esperado).toContain('orden_trabajo.que_se_controla')

  for (let n = 1; n < journal.entries.length; n++) {
    const parcial = join(tmp, String(n))
    cpSync(DIR, parcial, { recursive: true })
    writeFileSync(join(parcial, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, n) }))
    const db = abrir()
    migrate(drizzle(db), { migrationsFolder: parcial })
    migrate(drizzle(db), { migrationsFolder: DIR })
    expect(columnas(db), `desde ${journal.entries[n - 1]!.tag}`).toEqual(esperado)
  }
})
