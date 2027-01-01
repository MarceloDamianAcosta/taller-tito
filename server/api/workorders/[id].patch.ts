import { db } from '../../db/index'
import { ordenTrabajo, controlCalidad, otMaquinas, otHistorial, operarios } from '../../db/schema'
import { eq } from 'drizzle-orm'

export default defineEventHandler(async (event) => {
  const session = await getUserSession(event)
  if (!session.user) throw createError({ statusCode: 401, message: 'No autenticado' })

  const id = Number(getRouterParam(event, 'id'))
  if (!id) throw createError({ statusCode: 400, message: 'ID inválido' })

  const existing = db.select().from(ordenTrabajo).where(eq(ordenTrabajo.nroOt, id)).get()
  if (!existing) throw createError({ statusCode: 404, message: 'Orden de trabajo no encontrada' })

  const body = await readBody(event)
  const { nro_ot, created_at, operario_id, ...fields } = body

  if (fields.estado !== undefined && !ordenTrabajo.estado.enumValues.includes(fields.estado)) {
    throw createError({ statusCode: 400, message: 'Estado inválido' })
  }

  // Cualquier cambio de estado (incluido anular y reactivar) requiere operario.
  const estadoChanged = fields.estado !== undefined && fields.estado !== existing.estado
  const operarioId = operario_id != null ? Number(operario_id) : null
  if (estadoChanged && !operarioId) {
    throw createError({ statusCode: 400, message: 'Indicá el operario que hizo el trabajo' })
  }
  if (estadoChanged && !db.select().from(operarios).where(eq(operarios.id, operarioId!)).get()) {
    throw createError({ statusCode: 400, message: 'El operario no existe' })
  }

  // MDD regla 3: sin excepciones, no se entrega sin control de calidad.
  if (estadoChanged && fields.estado === 'Entregado') {
    const cc = db.select().from(controlCalidad).where(eq(controlCalidad.otId, id)).get()
    if (!cc) {
      throw createError({ statusCode: 409, message: 'Completá el control de calidad antes de entregar la OT' })
    }
  }

  if (fields.estado === 'Anulada' && !fields.motivo_anulacion?.trim()) {
    throw createError({ statusCode: 400, message: 'Indicá el motivo de anulación' })
  }

  if (fields.estado !== undefined && fields.estado !== 'Anulada' && existing.estado === 'Anulada' && fields.motivo_anulacion === undefined) {
    fields.motivo_anulacion = null
  }

  const updateData: Partial<typeof ordenTrabajo.$inferInsert> = {}
  if (fields.cliente_id !== undefined) updateData.clienteId = Number(fields.cliente_id)
  if (fields.descripcion !== undefined) updateData.descripcion = fields.descripcion
  if (fields.que_se_controla !== undefined) updateData.queSeControla = fields.que_se_controla?.trim() || null
  if (fields.fecha_ingreso !== undefined) updateData.fechaIngreso = fields.fecha_ingreso
  if (fields.fecha_prometida !== undefined) updateData.fechaPrometida = fields.fecha_prometida || null
  if (fields.fecha_inicio !== undefined) updateData.fechaInicio = fields.fecha_inicio || null
  if (fields.fecha_finalizacion !== undefined) updateData.fechaFinalizacion = fields.fecha_finalizacion || null
  if (fields.fecha_entrega !== undefined) updateData.fechaEntrega = fields.fecha_entrega || null
  if (fields.tiempo_estimado_hs !== undefined) updateData.tiempoEstimadoHs = fields.tiempo_estimado_hs ? Number(fields.tiempo_estimado_hs) : null
  if (fields.tiempo_real_hs !== undefined) updateData.tiempoRealHs = fields.tiempo_real_hs ? Number(fields.tiempo_real_hs) : null
  if (fields.motivo_retraso !== undefined) updateData.motivoRetraso = fields.motivo_retraso || null
  if (fields.estado !== undefined) updateData.estado = fields.estado
  if (fields.motivo_anulacion !== undefined) updateData.motivoAnulacion = fields.motivo_anulacion?.trim() || null
  if (fields.observaciones !== undefined) updateData.observaciones = fields.observaciones || null
  if (fields.cliente_conforme !== undefined) updateData.clienteConforme = fields.cliente_conforme

  const cambiaAFinalizado = fields.estado === 'Finalizado' && existing.estado !== 'Finalizado'
  if (cambiaAFinalizado) {
    const fechaResultante = updateData.fechaFinalizacion !== undefined ? updateData.fechaFinalizacion : existing.fechaFinalizacion
    if (!fechaResultante) {
      updateData.fechaFinalizacion = new Date().toISOString().slice(0, 10)
    }
  }

  // MDD regla 2. Se valida sobre cómo va a quedar la OT: incluye la fecha que se
  // completa sola al finalizar y los campos que se están borrando.
  const final = { ...existing, ...updateData }
  if (final.estado !== 'Anulada' && final.fechaFinalizacion && final.fechaPrometida
    && final.fechaFinalizacion > final.fechaPrometida && !final.motivoRetraso?.trim()) {
    throw createError({ statusCode: 400, message: 'Se requiere motivo de retraso cuando la fecha de finalización supera la fecha prometida' })
  }

  db.transaction((tx) => {
    if (Array.isArray(fields.maquina_ids)) {
      const uniqueIds: number[] = Array.from(new Set(
        (fields.maquina_ids as unknown[])
          .map(v => Number(v))
          .filter((n): n is number => Number.isInteger(n) && n > 0)
      ))
      tx.delete(otMaquinas).where(eq(otMaquinas.otId, id)).run()
      if (uniqueIds.length > 0) {
        tx.insert(otMaquinas).values(uniqueIds.map(mid => ({ otId: id, maquinaId: mid }))).run()
      }
    }

    if (Object.keys(updateData).length > 0) {
      tx.update(ordenTrabajo).set(updateData).where(eq(ordenTrabajo.nroOt, id)).run()
    }

    if (estadoChanged) {
      tx.insert(otHistorial).values({
        otId: id,
        userId: session.user!.id,
        operarioId,
        estadoAnterior: existing.estado,
        estadoNuevo: fields.estado,
        fecha: new Date().toISOString()
      }).run()
    }
  })

  return db.select().from(ordenTrabajo).where(eq(ordenTrabajo.nroOt, id)).get()
})
