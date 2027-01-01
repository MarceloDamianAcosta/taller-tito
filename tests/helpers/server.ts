import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'

const ROOT = resolve(import.meta.dirname, '../..')

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface ApiResponse { status: number, body: any }
/* eslint-enable @typescript-eslint/no-explicit-any */

export class Client {
  private cookie = ''
  constructor(private baseUrl: string) {}

  async request(method: string, path: string, body?: unknown): Promise<ApiResponse> {
    const isForm = body instanceof FormData
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: {
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {})
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body)
    })
    const setCookie = res.headers.getSetCookie()[0]
    if (setCookie) this.cookie = setCookie.split(';')[0]!
    const text = await res.text()
    let parsed: unknown = text
    try { parsed = JSON.parse(text) } catch { /* no es JSON */ }
    return { status: res.status, body: parsed }
  }

  get(path: string) { return this.request('GET', path) }
  post(path: string, body: unknown = {}) { return this.request('POST', path, body) }
  patch(path: string, body: unknown) { return this.request('PATCH', path, body) }
  delete(path: string) { return this.request('DELETE', path) }
  login(username: string, password: string) { return this.post('/api/auth/login', { username, password }) }
}

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => ok(port))
    })
  })
}

// Levanta la app compilada en una carpeta temporal. La app resuelve data/,
// uploads/ y control/ contra el cwd, así que nunca toca los datos reales.
export async function startApp() {
  const dir = mkdtempSync(join(tmpdir(), 'taller-test-'))
  mkdirSync(join(dir, 'server/db'), { recursive: true })
  symlinkSync(join(ROOT, 'server/db/migrations'), join(dir, 'server/db/migrations'))

  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  let log = ''
  const proc = spawn(process.execPath, [join(ROOT, '.output/server/index.mjs')], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      NUXT_SESSION_PASSWORD: 'secreto-solo-para-tests-de-32-caracteres'
    }
  })
  proc.stdout.on('data', (d) => { log += d })
  proc.stderr.on('data', (d) => { log += d })
  const exited = new Promise<void>(ok => proc.once('exit', () => ok()))

  const stop = async () => {
    if (proc.exitCode === null) { proc.kill(); await exited }
    rmSync(dir, { recursive: true, force: true })
  }

  const admin = new Client(baseUrl)
  const deadline = Date.now() + 20_000
  for (;;) {
    // El login (no /api/health) confirma además que terminó el bootstrap de la DB.
    const r = await admin.login('tito', 'bigboss').catch(() => null)
    if (r?.status === 200) break
    if (proc.exitCode !== null || Date.now() > deadline) {
      await stop()
      throw new Error(`La app no levantó:\n${log}`)
    }
    await new Promise(ok => setTimeout(ok, 100))
  }

  return { dir, baseUrl, admin, stop, newClient: () => new Client(baseUrl), openDb: () => new Database(join(dir, 'data/taller.db')) }
}

export type App = Awaited<ReturnType<typeof startApp>>

// Fecha ISO relativa a hoy, en UTC igual que el server.
export function day(offset = 0): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
}

// Cliente, operario y alta de OTs: lo mínimo para probar cualquier regla de OT.
export async function otFixtures(app: App) {
  const clienteId = (await app.admin.post('/api/clientes', { nombre: 'Cliente Test' })).body.id as number
  const operarioId = (await app.admin.post('/api/operarios', { nombre: 'Operario Test' })).body.id as number
  const crearOt = async (extra: Record<string, unknown> = {}) => {
    const r = await app.admin.post('/api/workorders', {
      cliente_id: clienteId, operario_id: operarioId, descripcion: 'Eje', fecha_ingreso: day(-10), ...extra
    })
    if (r.status !== 200) throw new Error(`No se pudo crear la OT: ${JSON.stringify(r)}`)
    return r.body.nroOt as number
  }
  const estado = (id: number, nuevo: string, extra: Record<string, unknown> = {}) =>
    app.admin.patch(`/api/workorders/${id}`, { estado: nuevo, operario_id: operarioId, ...extra })
  return { clienteId, operarioId, crearOt, estado }
}

export const CALIDAD_OK = {
  que_se_controla: 'Diámetro', resultado: 'OK', cumple_funcion: true, hubo_reproceso: false, fecha_control: day()
}
