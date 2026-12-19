// Only public page views on the live site. Never forward query strings or fragments.
const pages = ['/', '/index.html', '/reports/agents-1643395.html', '/reports/payers-1641708.html']
const { origin, pathname } = window.location
if (origin === 'https://more-vouchers.vercel.app' && pages.includes(pathname)) {
  const url = origin + (pathname === '/index.html' ? '/' : pathname)
  window.va ||= (...args) => (window.vaq ||= []).push(args)
  window.va('beforeSend', ({ type }) => type === 'pageview' ? { type, url } : null)

  const script = document.createElement('script')
  script.src = '/_vercel/insights/script.js'
  document.head.appendChild(script)
}
