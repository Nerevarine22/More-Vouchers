// The optional download is only enabled when the original file has been supplied.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
const file = new URL('./public/SKILL.md', import.meta.url)
const page = new URL('./public/index.html', import.meta.url)
const html = readFileSync(page, 'utf8')
const source = existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
const available =
  /FLOP Voucher Workload Planner/i.test(source) && !/<(?:!doctype|html|body)\b/i.test(source)
const download =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg> Download agent skill'
const content = available
  ? '<a class="button" href="/SKILL.md" download="SKILL.md">' + download + '</a>'
  : '<button disabled title="The planner will be available soon">' +
    download +
    ' <small>Soon</small></button>'
const updated = html.replace(
  /<span id="(skill|offer)">[\s\S]*?<\/span>/g,
  (_, id) => '<span id="' + id + '">' + content + '</span>',
)
if (updated !== html) writeFileSync(page, updated)
