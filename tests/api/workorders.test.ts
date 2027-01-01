import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { CALIDAD_OK, day, otFixtures, startApp, type App } from '../helpers/server'

let app: App
let fx: Awaited<ReturnType<typeof otFixtures>>
beforeAll(async () => { app = await startApp(); fx = await otFixtures(app) })
afterAll(() => app?.stop())

const ver = async (id: number) => (await app.admin.get(`/api/workorders/${id}`)).body

describe('alta de OT', () => {
  test('nace Recepcionado, con número autoincremental', async () => {
    const a = await fx.crearOt()
    const b = await fx.crearOt()
    expect(b).toBe(a + 1)
    expect((await ver(a)).estado).toBe('Recepcionado')
  })

  test.each(['cliente_id', 'descripcion', 'fecha_ingreso', 'operario_id'])('exige %s', async (campo) => {
    const body = { cliente_id: fx.clienteId, operario_id: fx.operarioId, descripcion: 'Eje', fecha_ingreso: day(), [campo]: undefined }
    expect((await app.admin.post('/api/workorders', body)).status).toBe(400)
  })

  test('guarda las máquinas sin duplicarlas', async () => {
    const m = (await app.admin.post('/api/machines', { nombre: 'Torno' })).body.id
    const id = await fx.crearOt({ maquina_ids: [m, m] })
    expect((await ver(id)).maquinas).toEqual([{ id: m, nombre: 'Torno' }])
  })

  test('un operario inexistente no deja una OT a medio crear', async () => {
    const antes = (await app.admin.get('/api/workorders')).body.length
    const r = await app.admin.post('/api/workorders', { cliente_id: fx.clienteId, operario_id: 9999, descripcion: 'Huérfana', fecha_ingreso: day() })
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect((await app.admin.get('/api/workorders')).body.length).toBe(antes)
  })
})

describe('edición', () => {
  test('el número de OT no se puede editar', async () => {
    const id = await fx.crearOt()
    await app.admin.patch(`/api/workorders/${id}`, { nro_ot: 5000, descripcion: 'Editada' })
    expect(await ver(id)).toMatchObject({ nroOt: id, descripcion: 'Editada' })
    expect((await app.admin.get('/api/workorders/5000')).status).toBe(404)
  })

  test('rechaza un estado que no existe', async () => {
    const id = await fx.crearOt()
    expect((await fx.estado(id, 'Inventado')).status).toBe(400)
  })
})

describe('cambio de estado e historial', () => {
  test('exige operario', async () => {
    const id = await fx.crearOt()
    expect((await app.admin.patch(`/api/workorders/${id}`, { estado: 'En proceso' })).status).toBe(400)
    expect((await ver(id)).estado).toBe('Recepcionado')
  })

  test('registra quién hizo cada cambio, del más nuevo al más viejo', async () => {
    const id = await fx.crearOt()
    await fx.estado(id, 'En proceso')
    const h = (await app.admin.get(`/api/workorders/${id}/historial`)).body
    expect(h).toHaveLength(2)
    expect(h[0]).toMatchObject({ estadoAnterior: 'Recepcionado', estadoNuevo: 'En proceso', operarioNombre: 'Operario Test', usuario: 'tito' })
    expect(h[1]).toMatchObject({ estadoAnterior: null, estadoNuevo: 'Recepcionado' })
  })

  test('editar sin cambiar el estado no agrega historial', async () => {
    const id = await fx.crearOt()
    await app.admin.patch(`/api/workorders/${id}`, { estado: 'Recepcionado', descripcion: 'Otra' })
    expect((await app.admin.get(`/api/workorders/${id}/historial`)).body).toHaveLength(1)
  })

  test('finalizar completa la fecha de hoy, pero respeta la que se indique', async () => {
    const a = await fx.crearOt()
    await fx.estado(a, 'Finalizado')
    expect((await ver(a)).fechaFinalizacion).toBe(day())
    const b = await fx.crearOt()
    await fx.estado(b, 'Finalizado', { fecha_finalizacion: day(-3) })
    expect((await ver(b)).fechaFinalizacion).toBe(day(-3))
  })
})

describe('motivo de retraso (MDD regla 2)', () => {
  test('obligatorio si se finaliza después de lo prometido', async () => {
    const id = await fx.crearOt({ fecha_prometida: day(-5) })
    expect((await app.admin.patch(`/api/workorders/${id}`, { fecha_finalizacion: day(-4) })).status).toBe(400)
    expect((await app.admin.patch(`/api/workorders/${id}`, { fecha_finalizacion: day(-4), motivo_retraso: 'Faltó material' })).status).toBe(200)
  })

  test('no se pide si se finaliza el mismo día prometido, aunque se retire tarde', async () => {
    const id = await fx.crearOt({ fecha_prometida: day(-5) })
    expect((await app.admin.patch(`/api/workorders/${id}`, { fecha_finalizacion: day(-5), fecha_entrega: day() })).status).toBe(200)
  })

  test('también se exige cuando la fecha de finalización se completa sola', async () => {
    const id = await fx.crearOt({ fecha_prometida: day(-5) })
    expect((await fx.estado(id, 'Finalizado')).status).toBe(400)
    expect((await fx.estado(id, 'Finalizado', { motivo_retraso: 'Faltó material' })).status).toBe(200)
  })

  test('no se puede borrar el motivo de una OT atrasada', async () => {
    const id = await fx.crearOt({ fecha_prometida: day(-5) })
    await app.admin.patch(`/api/workorders/${id}`, { fecha_finalizacion: day(-4), motivo_retraso: 'Faltó material' })
    expect((await app.admin.patch(`/api/workorders/${id}`, { motivo_retraso: null })).status).toBe(400)
  })
})

describe('entrega y control de calidad (MDD regla 3)', () => {
  test('sin control de calidad no entrega, ni siquiera forzando', async () => {
    const id = await fx.crearOt()
    const r = await fx.estado(id, 'Entregado', { force: true })
    expect(r.status).toBe(409)
    expect(r.body.message).toContain('control de calidad')
    expect((await ver(id)).estado).toBe('Recepcionado')
  })

  test('con control de calidad entrega', async () => {
    const a = await fx.crearOt()
    await app.admin.post(`/api/workorders/${a}/calidad`, CALIDAD_OK)
    expect((await fx.estado(a, 'Entregado')).status).toBe(200)
  })

  test('volver a cargar el control lo actualiza en vez de duplicarlo', async () => {
    const id = await fx.crearOt()
    const a = (await app.admin.post(`/api/workorders/${id}/calidad`, CALIDAD_OK)).body
    const b = (await app.admin.post(`/api/workorders/${id}/calidad`, { ...CALIDAD_OK, resultado: 'NO OK' })).body
    expect(b).toMatchObject({ id: a.id, resultado: 'NO OK' })
  })

  test.each(['que_se_controla', 'cumple_funcion', 'hubo_reproceso', 'fecha_control'])('el control exige %s', async (campo) => {
    const id = await fx.crearOt()
    expect((await app.admin.post(`/api/workorders/${id}/calidad`, { ...CALIDAD_OK, [campo]: undefined })).status).toBe(400)
  })
})

describe('anulación', () => {
  test('exige motivo y lo limpia al reactivar', async () => {
    const id = await fx.crearOt()
    expect((await fx.estado(id, 'Anulada', { motivo_anulacion: '  ' })).status).toBe(400)
    await fx.estado(id, 'Anulada', { motivo_anulacion: 'Desistió' })
    expect(await ver(id)).toMatchObject({ estado: 'Anulada', motivoAnulacion: 'Desistió' })
    await fx.estado(id, 'Recepcionado')
    expect(await ver(id)).toMatchObject({ estado: 'Recepcionado', motivoAnulacion: null })
  })

  test('las OTs no se pueden eliminar', async () => {
    const id = await fx.crearOt()
    await app.admin.delete(`/api/workorders/${id}`)
    expect((await ver(id)).nroOt).toBe(id)
  })
})

describe('listado', () => {
  const fila = async (id: number) => (await app.admin.get('/api/workorders')).body.find((o: { nroOt: number }) => o.nroOt === id)

  test('ordena por número, las más nuevas primero', async () => {
    const ids = (await app.admin.get('/api/workorders')).body.map((o: { nroOt: number }) => o.nroOt)
    expect(ids).toEqual([...ids].sort((a, b) => b - a))
  })

  test('filtra por estado, texto y cliente', async () => {
    const otro = (await app.admin.post('/api/clientes', { nombre: 'Otro' })).body.id
    const id = await fx.crearOt({ descripcion: 'Polea única', cliente_id: otro })
    for (const q of ['q=Polea', `cliente_id=${otro}`, `q=Polea&estado=Recepcionado&cliente_id=${otro}`]) {
      expect((await app.admin.get(`/api/workorders?${q}`)).body.map((o: { nroOt: number }) => o.nroOt)).toEqual([id])
    }
    expect((await app.admin.get('/api/workorders?q=Polea&estado=Entregado')).body).toEqual([])
  })

  test('marca vencida una OT abierta con fecha pasada, no si ya se entregó', async () => {
    const id = await fx.crearOt({ fecha_prometida: day(-1) })
    expect((await fila(id)).isOverdue).toBe(true)
    await app.admin.post(`/api/workorders/${id}/calidad`, CALIDAD_OK)
    await fx.estado(id, 'Entregado')
    expect((await fila(id)).isOverdue).toBe(false)
  })

  test('una OT anulada no figura como vencida', async () => {
    const id = await fx.crearOt({ fecha_prometida: day(-1) })
    await fx.estado(id, 'Anulada', { motivo_anulacion: 'Desistió' })
    expect((await fila(id)).isOverdue).toBe(false)
  })
})

describe('no conformidades', () => {
  test('alta, edición y validación', async () => {
    const id = await fx.crearOt()
    const url = `/api/workorders/${id}/nc`
    expect((await app.admin.post(url, { fecha: day() })).status).toBe(400)
    const nc = (await app.admin.post(url, { fecha: day(), problema: 'Medida' })).body
    await app.admin.patch(`${url}/${nc.id}`, { causa: 'Plano' })
    expect((await app.admin.get(url)).body).toMatchObject([{ problema: 'Medida', causa: 'Plano' }])
  })

  test('no se puede editar desde otra OT', async () => {
    const [a, b] = [await fx.crearOt(), await fx.crearOt()]
    const nc = (await app.admin.post(`/api/workorders/${a}/nc`, { fecha: day(), problema: 'X' })).body
    expect((await app.admin.patch(`/api/workorders/${b}/nc/${nc.id}`, { causa: 'Y' })).status).toBe(404)
  })
})
