export function safeLoginReturn(value) {
  return typeof value === 'string' && /^\/library(?:\/(?:borrow|return|records|catalog))?\/?$/.test(value) ? value : '/'
}

export function loginDestination(location, resolveReturn = safeLoginReturn) {
  const target = resolveReturn(`${location.pathname || ''}${location.search || ''}`)
  return target === '/' ? '/login' : `/login?redirect=${encodeURIComponent(target)}`
}
