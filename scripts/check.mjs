// 静态自检：所有 JS 语法检查 + manifest.json 校验（引用的文件/图标都要存在）。
// 用法：node scripts/check.mjs（或 npm run check）
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git'])
const jsFiles = []

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else if (name.endsWith('.js') || name.endsWith('.mjs')) jsFiles.push(p)
  }
}
walk(root)

let failed = 0
for (const f of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' })
  } catch (e) {
    failed++
    console.error(`✗ 语法错误：${relative(root, f)}`)
    console.error(String(e.stderr || e.message).trim())
  }
}
console.log(`JS 语法检查：${jsFiles.length - failed}/${jsFiles.length} 通过`)

/* manifest：JSON 合法 + 引用的文件都在 */
const manifestPath = join(root, 'manifest.json')
let manifest
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
} catch (e) {
  console.error('✗ manifest.json 不是合法 JSON：' + e.message)
  process.exit(1)
}

const refs = []
if (manifest.background?.service_worker) refs.push(manifest.background.service_worker)
if (manifest.side_panel?.default_path) refs.push(manifest.side_panel.default_path)
for (const cs of manifest.content_scripts || []) {
  for (const f of [...(cs.js || []), ...(cs.css || [])]) refs.push(f)
}
for (const icon of Object.values(manifest.icons || {})) refs.push(icon)
for (const icon of Object.values(manifest.action?.default_icon || {})) refs.push(icon)

const missing = refs.filter((r) => !existsSync(join(root, r)))
if (missing.length) {
  failed++
  console.error('✗ manifest 引用了不存在的文件：' + missing.join(', '))
} else {
  console.log(`manifest.json：OK（${manifest.name} v${manifest.version}，引用 ${refs.length} 个文件均存在）`)
}

process.exit(failed ? 1 : 0)
