import { afterAll, beforeAll, expect, test } from 'vitest'
import { CALIDAD_OK, day, otFixtures, startApp, type App } from '../helpers/server'

let app: App
beforeAll(async () => {
  app = await startApp()
  const fx = await otFixtures(app)
  // A tiempo, con reproceso. Estimado 4, real 6.
  const a = await fx.crearOt({ fecha_prometida: day(-2), tiempo_estimado_hs: 4 })
  await fx.estado(a, 'Finalizado', { fecha_finalizacion: day(-2), tiempo_real_hs: 6 })
  await app.admin.post(`/api/workorders/${a}/calidad`, { ...CALIDAD_OK, hubo_reproceso: true })
  // Tarde, con dos NC.
  const b = await fx.crearOt({ fecha_prometida: day(-5) })
  await fx.estado(b, 'Finalizado', { fecha_finalizacion: day(-4), motivo_retraso: 'x' })
  for (const problema of ['1', '2']) await app.admin.post(`/api/workorders/${b}/nc`, { fecha: day(), problema })
  // Abierta y vencida.
  await fx.crearOt({ fecha_prometida: day(-1) })
  // Anulada, con una NC y fecha vencida: no debería contar en nada.
  const d = await fx.crearOt({ fecha_prometida: day(-1) })
  await app.admin.post(`/api/workorders/${d}/nc`, { fecha: day(), problema: '3' })
  await fx.estado(d, 'Anulada', { motivo_anulacion: 'x' })
})
afterAll(() => app?.stop())

test('dashboard: KPIs y alertas ignoran las anuladas', async () => {
  const r = (await app.admin.get('/api/dashboard/resumen')).body
  expect(r.kpis).toMatchObject({ otsActivas: 3, otsTotal: 3, entregasPorcentaje: 50, entregasATiempo: 1, entregasTotal: 2, reprocesosTotal: 1 })
  expect(r.alertas.otsVencidas).toBe(3)
  expect(r.otsEnCurso).toHaveLength(3)
})

test.each(['30d', '90d', '12m', 'todo'])('indicadores (%s): entregas, reprocesos y desvío de horas', async (periodo) => {
  const r = (await app.admin.get(`/api/indicadores?periodo=${periodo}`)).body
  expect(r).toMatchObject({ entregas: { porcentaje: 50, aTiempo: 1, total: 2 }, reprocesos: 1, desviacionHoras: 2 })
  expect(r.otsPorEstado).toContainEqual({ estado: 'Finalizado', cantidad: 2 })
})

test('indicadores: % de NC cuenta OTs, no NCs, e ignora las anuladas', async () => {
  const r = (await app.admin.get('/api/indicadores')).body
  expect(r.noConformidades).toMatchObject({ conNc: 1, totalOts: 3, porcentaje: 33 })
})
