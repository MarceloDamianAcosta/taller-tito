import { db } from '../db/index'
import { users } from '../db/schema'
import { eq } from 'drizzle-orm'

// La sesión viaja entera en la cookie, así que por sí sola sigue valiendo aunque
// se desactive al usuario. Acá se confirma contra la DB en cada request a la API.
// Las rutas públicas quedan afuera para poder volver a loguearse con una cookie vieja.
const PUBLICAS = ['/api/health', '/api/brand', '/api/branding/', '/api/auth/login', '/api/auth/logout']

export default defineEventHandler(async (event) => {
  const { pathname } = getRequestURL(event)
  if (!pathname.startsWith('/api/')) return
  if (PUBLICAS.some(p => p.endsWith('/') ? pathname.startsWith(p) : pathname === p)) return

  const session = await getUserSession(event)
  if (!session.user) return

  const user = db.select({ active: users.active }).from(users).where(eq(users.id, session.user.id)).get()
  if (!user?.active) {
    await clearUserSession(event)
    throw createError({ statusCode: 401, message: 'Tu usuario ya no está activo' })
  }
})
