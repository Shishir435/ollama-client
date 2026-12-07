import type { ServerResponse } from "node:http"
import { sendJson } from "./http.js"
import { QueueOverloadedError, QueueStalledError } from "./queue.js"

export interface RouteFailure {
  message: string
  type: string
  status: number
  retryAfterSeconds?: number
  code?: string
}

export const queueRefusal = (error: unknown): RouteFailure | undefined => {
  if (
    !(
      error instanceof QueueOverloadedError ||
      error instanceof QueueStalledError
    )
  ) {
    return undefined
  }
  return {
    status: 503,
    message: error.message,
    type: "ServiceUnavailable",
    ...(error instanceof QueueOverloadedError
      ? { retryAfterSeconds: error.retryAfterSeconds }
      : {})
  }
}

export const failureBody = (failure: RouteFailure) => ({
  message: failure.message,
  type: failure.type,
  ...(failure.code !== undefined ? { code: failure.code } : {}),
  ...(failure.retryAfterSeconds !== undefined
    ? { retry_after: failure.retryAfterSeconds }
    : {})
})

export const sendFailure = (
  response: ServerResponse,
  failure: RouteFailure
) => {
  if (failure.retryAfterSeconds !== undefined && !response.headersSent) {
    response.setHeader("Retry-After", String(failure.retryAfterSeconds))
  }
  sendJson(response, failure.status, { error: failureBody(failure) })
}
