// Dates as the home screen says them: "Today, 7:19 PM", "Yesterday, 10:42 PM",
// then a plain date once it stops being recent enough for that to help.

const time = d => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

export function scanTime(iso) {
  if (!iso) return 'Never'
  const then = new Date(iso)
  if (Number.isNaN(then.getTime())) return 'Never'

  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const days = Math.floor((midnight - then) / 86_400_000)

  if (days < 0) return `Today, ${time(then)}`
  if (days < 1) return `Yesterday, ${time(then)}`
  const sameYear = then.getFullYear() === new Date().getFullYear()
  return `${then.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }),
  })}, ${time(then)}`
}

export const count = n => (n == null ? '—' : Number(n).toLocaleString())
