import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('both agent skill downloads link to the static Markdown planner', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  const skill = readFileSync(new URL('../public/SKILL.md', import.meta.url), 'utf8')
  assert.match(skill, /^---\r?\nname: flop-voucher-workload-planner\r?\n/)
  assert.match(skill, /^# FLOP Voucher Workload Planner\r?$/m)
  assert.doesNotMatch(skill, /<(?:!doctype|html|body)\b/i)
  for (const id of ['skill', 'offer']) {
    const link = html.match(new RegExp('<span id="' + id + '">([\\s\\S]*?)</span>'))?.[1]
    assert.match(link, /<a\b[^>]*href="\/SKILL\.md"[^>]*download="SKILL\.md"/)
    assert.match(link, /Download agent skill/)
  }
})
