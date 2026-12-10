export const PW_KEY = 'jv-maker-checker-password'
let onAuthRequired = () => {}
export const setAuthHandler = (fn) => { onAuthRequired = fn }

export const api = async (path, opts = {}) => {
  const headers = { ...(opts.headers || {}), 'X-App-Password': localStorage.getItem(PW_KEY) || '' }
  const res = await fetch(`/api${path}`, { ...opts, headers })
  const body = await res.json().catch(() => ({}))
  if (res.status === 401) {
    onAuthRequired()
    throw new Error('Password required.')
  }
  if (res.status === 413) throw new Error('File is too large to upload (limit is about 4.5 MB per file).')
  if (!res.ok) throw new Error(body.detail || `Request failed (${res.status})`)
  return body
}

export const json = (method, data) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
})

export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
