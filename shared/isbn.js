function checkDigit(digits) {
  const sum = [...digits].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0)
  return String((10 - sum % 10) % 10)
}

export function normalizeIsbn(value) {
  if (typeof value !== 'string') return null
  const isbn = value.trim().toUpperCase().replace(/^ISBN(?:-1[03])?\s*[:：]?\s*/, '').replace(/[\s-]/g, '')
  if (/^97[89]\d{10}$/.test(isbn)) return checkDigit(isbn.slice(0, -1)) === isbn.at(-1) ? isbn : null
  if (!/^\d{9}[\dX]$/.test(isbn)) return null
  const sum = [...isbn].reduce((total, digit, index) => total + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0)
  if (sum % 11) return null
  const digits = `978${isbn.slice(0, -1)}`
  return `${digits}${checkDigit(digits)}`
}
