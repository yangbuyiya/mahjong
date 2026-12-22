export async function request(path, {body,signal} = {}) {
  let response
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timeout = setTimeout(cancel,20000)
  signal?.addEventListener('abort',cancel)
  let result
  try {
    response = await fetch('/api/account/'+path, {
      cache:'no-store', signal:controller.signal,
      ...(body && {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)}),
    })
    result = await response.json().catch(() => null)
  } catch {
    throw new Error('无法连接服务器，请检查网络后重试')
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort',cancel)
  }
  if (!response.ok || !result || (body && result.ok!==true)) {
    const error = new Error(result?.error || '服务暂时不可用，请稍后再试')
    error.status = response.status
    throw error
  }
  return result
}
