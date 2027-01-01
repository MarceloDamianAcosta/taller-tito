import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { startApp, type App } from '../helpers/server'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

const crear = (username: string, role = 'technician') =>
  app.admin.post('/api/admin/usuarios', { username, name: username, password: 'clave', role })

// Todos los endpoints del repo, sacados de los archivos: uno nuevo sin control de
// sesión hace fallar el test sin que haya que acordarse de agregarlo.
const PUBLICAS = ['GET /api/health', 'GET /api/brand', 'GET /api/branding/1', 'POST /api/auth/login', 'POST /api/auth/logout']
const API = resolve(import.meta.dirname, '../../server/api')
const rutas = readdirSync(API, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts')).map((f) => {
  const m = f.match(/^(.*)\.(get|post|patch|put|delete)\.ts$/)
  if (!m) throw new Error(`Endpoint sin método en el nombre: ${f}`)
  return `${m[2]!.toUpperCase()} ${join('/api', m[1]!.replace(/\/index$/, '').replace(/\[\w+\]/g, '1'))}`
})

describe('acceso', () => {
  test.each(rutas.filter(r => !PUBLICAS.includes(r)))('%s exige sesión', async (ruta) => {
    const [metodo, path] = ruta.split(' ') as [string, string]
    expect((await app.newClient().request(metodo, path, metodo === 'GET' ? undefined : {})).status).toBe(401)
  })

  test('un técnico no entra a nada de /api/admin', async () => {
    await crear('tecnico')
    const c = app.newClient()
    await c.login('tecnico', 'clave')
    for (const ruta of rutas.filter(r => r.includes('/api/admin/'))) {
      const [metodo, path] = ruta.split(' ') as [string, string]
      expect((await c.request(metodo, path, metodo === 'GET' ? undefined : {})).status, ruta).toBe(403)
    }
  })
})

describe('login', () => {
  test('devuelve la sesión sin el hash, y logout la cierra', async () => {
    const c = app.newClient()
    expect((await c.login('tito', 'bigboss')).body).toEqual({ ok: true, mustChangePassword: false })
    const me = (await c.get('/api/auth/me')).body
    expect(me).toMatchObject({ username: 'tito', role: 'admin' })
    expect(JSON.stringify(me)).not.toContain('$2')
    await c.post('/api/auth/logout')
    expect((await c.get('/api/auth/me')).status).toBe(401)
  })

  test('mismo error para usuario inexistente y clave incorrecta', async () => {
    const a = await app.newClient().login('tito', 'mala')
    const b = await app.newClient().login('nadie', 'mala')
    expect([a.status, b.status]).toEqual([401, 401])
    expect(a.body.message).toBe(b.body.message)
    expect((await app.newClient().login('tito', '')).status).toBe(400)
  })

  test('un usuario desactivado no puede loguearse', async () => {
    const id = (await crear('baja')).body.id
    await app.admin.patch(`/api/admin/usuarios/${id}`, { active: false })
    expect((await app.newClient().login('baja', 'clave')).status).toBe(401)
  })

  test('desactivar un usuario corta la sesión que ya tenía abierta', async () => {
    const id = (await crear('abierta')).body.id
    const c = app.newClient()
    await c.login('abierta', 'clave')
    await app.admin.patch(`/api/admin/usuarios/${id}`, { active: false })
    expect((await c.get('/api/workorders')).status).toBe(401)
    await app.admin.patch(`/api/admin/usuarios/${id}`, { active: true })
    expect((await c.login('abierta', 'clave')).status).toBe(200)
  })
})

describe('usuarios', () => {
  test('cambiar la clave exige la actual', async () => {
    await crear('cambia')
    const c = app.newClient()
    await c.login('cambia', 'clave')
    expect((await c.patch('/api/auth/me/password', { currentPassword: 'mala', newPassword: 'nueva' })).status).toBe(401)
    expect((await c.patch('/api/auth/me/password', { currentPassword: 'clave', newPassword: 'nueva' })).status).toBe(200)
    expect((await app.newClient().login('cambia', 'clave')).status).toBe(401)
    expect((await app.newClient().login('cambia', 'nueva')).status).toBe(200)
  })

  test('valida nombre, rol y duplicados; el listado no expone hashes', async () => {
    expect((await crear('AB')).status).toBe(400)
    expect((await crear('valido', 'jefe')).status).toBe(400)
    expect((await crear('tito')).status).toBe(409)
    expect(JSON.stringify((await app.admin.get('/api/admin/usuarios')).body)).not.toContain('$2')
  })

  test('el admin no puede desactivarse a sí mismo', async () => {
    const yo = (await app.admin.get('/api/auth/me')).body.id
    expect((await app.admin.patch(`/api/admin/usuarios/${yo}`, { active: false })).status).toBe(400)
  })
})
