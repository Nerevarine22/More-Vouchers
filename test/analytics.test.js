import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const read = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8')
const site = 'https://more-vouchers.vercel.app'

function load(url) {
  const scripts = []
  const window = { location: new URL(url) }
  const document = {
    createElement: tag => ({ tag }),
    head: { appendChild: script => scripts.push(script) },
  }
  runInNewContext(read('analytics.js'), { window, document })
  return { scripts, queue: window.vaq }
}

test('production pages send only clean page views', () => {
  for (const path of ['/', '/index.html', '/reports/agents-1643395.html', '/reports/payers-1641708.html']) {
    const html = read(path === '/' ? 'index.html' : path.slice(1))
    assert.equal(html.split('src="/analytics.js"').length, 2)
    const url = site + path + '?wallet=private#result'
    const { scripts, queue } = load(url)
    assert.equal(scripts.length, 1)
    assert.equal(scripts[0].src, '/_vercel/insights/script.js')
    const [[name, filter]] = queue
    assert.equal(name, 'beforeSend')
    const view = filter({ type: 'pageview', url, wallet: 'private' })
    assert.deepEqual({ ...view }, { type: 'pageview', url: site + (path === '/index.html' ? '/' : path) })
    assert.equal(filter({ type: 'event', url }), null)
  }
})

test('local, preview and unsupported paths skip analytics entirely', () => {
  for (const url of ['http://localhost:4173/', 'https://preview.vercel.app/', site + '/wallet/private']) {
    assert.deepEqual(load(url), { scripts: [], queue: undefined })
  }
})
