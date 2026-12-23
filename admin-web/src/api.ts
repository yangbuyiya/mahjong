import { inject, type InjectionKey } from 'vue'

export class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
export const errorText = (error: unknown) =>
  error instanceof RequestError ? error.message : '网络连接异常，请稍后重试。'

type Request = {
  body?: Record<string, string>
  csrf?: string
  activity?: boolean
  signal?: AbortSignal
  download?: boolean
}

// Each authenticated identity has one request lifetime. A previous response
// cannot repopulate a page after logout, role changes or a new login.
export function createClient(onExpired: () => void) {
  let csrf = ''
  let lifetime = new AbortController()
  function reset(token = '') {
    lifetime.abort()
    lifetime = new AbortController()
    csrf = token
  }
  async function request<T>(path: string, options: Request = {}): Promise<T> {
    const generation = lifetime.signal
    const controller = new AbortController()
    const abort = () => controller.abort()
    generation.addEventListener('abort', abort)
    options.signal?.addEventListener('abort', abort)
    const timeout = setTimeout(abort, options.download ? 90000 : 15000)
    try {
      const headers = new Headers()
      if (options.body) {
        headers.set('Content-Type','application/json')
        headers.set('X-Admin-Request','1')
      }
      if (options.activity) headers.set('X-Admin-Activity','1')
      const token = options.csrf ?? csrf
      if (token && (options.activity || options.body)) headers.set('X-CSRF-Token', token)
      const response = await fetch('/api/admin/' + path, {
        method: options.body ? 'POST' : 'GET',
        body: options.body ? JSON.stringify(options.body) : undefined,
        headers, cache: 'no-store', credentials: 'same-origin', mode: 'same-origin',
        signal: controller.signal, redirect: 'error',
      })
      if (options.download && response.ok && response.headers.get('Content-Type')?.startsWith('text/csv')) {
        const file = await response.blob()
        if (controller.signal.aborted) throw new DOMException('已取消', 'AbortError')
        return file as T
      }
      const data = await response.json().catch(() => null)
      if (controller.signal.aborted) throw new DOMException('已取消', 'AbortError')
      if (!response.ok || !data || options.download) {
        if (csrf && (response.status === 401 || response.status === 403)) onExpired()
        const retry = response.status === 429 ? Number(data?.retryAfter ?? response.headers.get('Retry-After')) : 0
        const hint = retry > 0 ? ' ' + Math.ceil(retry) + ' 秒后可重试。' : ''
        throw new RequestError(response.status, (data?.error || '服务暂不可用，请稍后重试。') + hint)
      }
      return data
    } finally {
      clearTimeout(timeout)
      generation.removeEventListener('abort', abort)
      options.signal?.removeEventListener('abort', abort)
    }
  }
  return { request, reset }
}
export const apiKey: InjectionKey<ReturnType<typeof createClient>['request']> = Symbol('admin-api')
export function useRequest() {
  const request = inject(apiKey)
  if (!request) throw Error('缺少后台请求服务')
  return request
}
