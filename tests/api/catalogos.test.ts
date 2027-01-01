import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { day, otFixtures, startApp, type App } from '../helpers/server'

let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

test('clientes: limpia contactos y filtra los inactivos', async () => {
  const c = (await app.admin.post('/api/clientes', { nombre: ' Ríos ', telefonos: [' 123 ', '', 4], emails: 'no-array' })).body
  expect(c).toMatchObject({ nombre: 'Ríos', telefonos: ['123'], emails: [], activo: true })
  await app.admin.patch(`/api/clientes/${c.id}`, { activo: false })
  expect((await app.admin.get('/api/clientes?activo=true')).body).toEqual([])
  expect((await app.admin.get('/api/clientes?activo=false')).body).toHaveLength(1)
})

test.each(['clientes', 'operarios', 'machines'])('%s: el nombre es obligatorio', async (recurso) => {
  expect((await app.admin.post(`/api/${recurso}`, { nombre: '  ' })).status).toBe(400)
  const { id } = (await app.admin.post(`/api/${recurso}`, { nombre: 'Ok' })).body
  expect((await app.admin.patch(`/api/${recurso}/${id}`, { nombre: ' ' })).status).toBe(400)
  expect((await app.admin.patch(`/api/${recurso}/99999`, { nombre: 'X' })).status).toBe(404)
})

test('mantenimiento: valida tipo, y una máquina inactiva conserva su historial', async () => {
  const m = (await app.admin.post('/api/machines', { nombre: 'Fresadora' })).body.id
  const reg = { maquina_id: m, fecha: day(), tipo: 'Correctivo', descripcion: 'Rodamiento' }
  expect((await app.admin.post('/api/mantenimiento', { ...reg, tipo: 'Otro' })).status).toBe(400)
  const r = (await app.admin.post('/api/mantenimiento', reg)).body
  expect((await app.admin.patch(`/api/mantenimiento/${r.id}`, { tipo: 'Preventivo' })).body.tipo).toBe('Preventivo')
  await app.admin.patch(`/api/machines/${m}`, { activo: false })
  expect((await app.admin.get('/api/machines')).body.map((x: { id: number }) => x.id)).not.toContain(m)
  expect((await app.admin.get(`/api/machines/${m}`)).body.registros).toHaveLength(1)
})

describe('biblioteca', () => {
  const subir = (nombre: string, tipo: string, contenido: string | Uint8Array<ArrayBuffer> = 'contenido', archivo = 'plano 1.pdf') => {
    const f = new FormData()
    f.set('nombre', nombre)
    f.set('archivo', new File([contenido], archivo, { type: tipo }))
    return app.admin.post('/api/biblioteca', f)
  }

  test('sube, descarga, y no borra un archivo asociado a una OT', async () => {
    const a = (await subir('Plano', 'application/pdf')).body
    expect(a.tipo).toBe('pdf')
    expect((await app.admin.get(`/api/archivos/${a.archivo}`)).body).toBe('contenido')

    const id = await (await otFixtures(app)).crearOt()
    const url = `/api/workorders/${id}/archivos`
    await app.admin.post(url, { biblioteca_ids: [a.id] })
    const links = (await app.admin.post(url, { biblioteca_ids: [a.id] })).body
    expect(links).toHaveLength(1)

    expect((await app.admin.delete(`/api/biblioteca/${a.id}`)).status).toBe(409)
    await app.admin.delete(`${url}/${links[0].id}`)
    expect((await app.admin.delete(`/api/biblioteca/${a.id}`)).status).toBe(200)
    expect(existsSync(join(app.dir, 'uploads/library', a.archivo))).toBe(false)
  })

  test('un archivo con ".." en el nombre se puede abrir después de subirlo', async () => {
    const a = (await subir('Plano', 'application/pdf', 'contenido', 'plano..v2.pdf')).body
    expect((await app.admin.get(`/api/archivos/${a.archivo}`)).status).toBe(200)
  })

  test('rechaza tipos no permitidos y acepta archivos de más de 10 MB', async () => {
    expect((await subir('Script', 'text/html')).status).toBe(400)
    expect((await subir('Grande', 'image/png', new Uint8Array(11 * 1024 * 1024))).status).toBe(200)
  })
})

describe('sistema', () => {
  const control = (f: string) => join(app.dir, 'control', f)

  test('pedir un backup deja el request para el host', async () => {
    expect((await app.admin.post('/api/admin/sistema/backup')).status).toBe(200)
    expect(JSON.parse(readFileSync(control('backup.request.json'), 'utf8')).requestedBy).toBe('tito')
  })

  test.each([
    ['status.json', 'building'], ['backup-status.json', 'running'], ['port-status.json', 'applying'], ['restore-status.json', 'restoring']
  ])('con %s en curso bloquea las demás operaciones', async (archivo, phase) => {
    mkdirSync(join(app.dir, 'control'), { recursive: true })
    writeFileSync(control(archivo), JSON.stringify({ phase }))
    expect((await app.admin.post('/api/admin/sistema/update')).status).toBe(409)
    expect((await app.admin.post('/api/admin/sistema/backup')).status).toBe(409)
    expect((await app.admin.post('/api/admin/sistema/port', { port: 8080 })).status).toBe(409)
    writeFileSync(control(archivo), JSON.stringify({ phase: 'done' }))
    expect((await app.admin.post('/api/admin/sistema/update')).status).toBe(200)
  })

  test('valida el puerto y la confirmación del restore', async () => {
    for (const port of [0, 70000, 'abc', 3000]) {
      expect((await app.admin.post('/api/admin/sistema/port', { port })).status, String(port)).toBe(400)
    }
    expect((await app.admin.post('/api/admin/sistema/restore', { confirm: 'si' })).status).toBe(400)
    expect((await app.admin.post('/api/admin/sistema/restore', { confirm: 'RESTAURAR' })).status).toBe(400)
  })
})
