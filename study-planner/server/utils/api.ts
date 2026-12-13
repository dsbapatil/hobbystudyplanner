import type { H3Event } from 'h3'
import { z, ZodError } from 'zod'
import type { ApiResponse } from '#shared/types/planner'
import { isIsoDate } from '#shared/utils/dates'

/** Throw from anywhere inside a handler to answer with a stable error code. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string
  ) {
    super(code)
  }
}

export function ok<T>(data: T): ApiResponse<T> {
  return { ok: true, data }
}

/** `error` is a stable code the UI translates (day_full, homework_fixed, bad_pin, not_found, validation, ...). */
export function fail(event: H3Event, status: number, code: string, details?: unknown): ApiResponse<never> {
  setResponseStatus(event, status)
  if (details !== undefined) console.warn(`[api] ${code}`, details)
  return { ok: false, error: code }
}

/** Like `fail`, for batch endpoints: also says which change (0-based) was rejected. */
export function failAt(event: H3Event, status: number, code: string, index: number): ApiResponse<never> {
  setResponseStatus(event, status)
  return { ok: false, error: code, index }
}

/** Wraps a handler: always answers with the { ok, data | error } envelope. */
export function defineApiHandler<T>(handler: (event: H3Event) => Promise<ApiResponse<T>> | ApiResponse<T>) {
  return defineEventHandler(async (event): Promise<ApiResponse<T>> => {
    const log = (status: number, code: string, message?: string) => {
      const ctx = event.context as { errorLogged?: boolean; profileId?: number; logProfileId?: number }
      if (ctx.errorLogged) return
      void logError(
        {
          source: 'api',
          route: event.path.split('?')[0],
          method: event.method,
          status,
          code,
          message,
          profileId: ctx.profileId ?? ctx.logProfileId ?? null
        },
        { event }
      )
    }
    try {
      const res = await handler(event)
      const status = getResponseStatus(event)
      if (status >= 500) log(status, (res as { error?: string }).error ?? 'server_error')
      return res
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status >= 500 || err.code === 'bad_pin' || err.code === 'pin_locked') log(err.status, err.code)
        return fail(event, err.status, err.code)
      }
      if (err instanceof ZodError) return fail(event, 400, 'validation', err.issues)
      const status = (err as { statusCode?: number })?.statusCode
      if (typeof status === 'number' && status >= 400 && status < 500) return fail(event, status, 'bad_request')
      console.error('[api] unexpected error', err)
      log(500, 'server_error', err instanceof Error ? `${err.name}: ${err.message}` : String(err))
      return fail(event, 500, 'server_error')
    }
  })
}

export const isoDateSchema = z.string().refine(isIsoDate, { message: 'invalid_date' })

export async function parseBody<S extends z.ZodType>(event: H3Event, schema: S): Promise<z.infer<S>> {
  return schema.parse(await readBody(event))
}

export function parseQuery<S extends z.ZodType>(event: H3Event, schema: S): z.infer<S> {
  return schema.parse(getQuery(event))
}

export function parseId(event: H3Event): number {
  return z.coerce.number().int().positive().parse(getRouterParam(event, 'id'))
}
