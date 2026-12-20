// 打包可上传/分发的 zip：dist/ezbrowser-v<version>.zip
// 纯 Node 实现（zlib.deflateRawSync + 自写 ZIP 结构），不依赖任何第三方包。
// 用法：node scripts/pack.mjs（或 npm run pack）
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))

/* 扩展包只带运行需要的文件（dev/、scripts/、docs/ 不进包） */
const INCLUDE_FILES = ['manifest.json', 'background.js', 'sidepanel.html', 'sidepanel.js', 'LICENSE', 'README.md']
const INCLUDE_DIRS = ['icons', 'shared', 'content']

const files = []
for (const f of INCLUDE_FILES) files.push(f)
for (const d of INCLUDE_DIRS) {
  const walk = (rel) => {
    for (const name of readdirSync(join(root, rel))) {
      const p = `${rel}/${name}`
      if (statSync(join(root, p)).isDirectory()) walk(p)
      else files.push(p)
    }
  }
  walk(d)
}

/* ── ZIP 写入 ── */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dosDateTime(d) {
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() / 2) & 0x1f)
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f)
  return { time, date }
}

const chunks = []
const central = []
let offset = 0
const now = new Date()
const { time, date } = dosDateTime(now)

for (const rel of files) {
  const data = readFileSync(join(root, rel))
  const name = Buffer.from(rel, 'utf8')
  const deflated = zlib.deflateRawSync(data, { level: 9 })
  const useDeflate = deflated.length < data.length
  const body = useDeflate ? deflated : data
  const crc = crc32(data)

  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0) // signature
  local.writeUInt16LE(20, 4) // version needed
  local.writeUInt16LE(0x0800, 6) // flags: UTF-8 文件名
  local.writeUInt16LE(useDeflate ? 8 : 0, 8) // method
  local.writeUInt16LE(time, 10)
  local.writeUInt16LE(date, 12)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(name.length, 26)
  local.writeUInt16LE(0, 28) // extra len

  chunks.push(local, name, body)

  const cd = Buffer.alloc(46)
  cd.writeUInt32LE(0x02014b50, 0)
  cd.writeUInt16LE(20, 4)
  cd.writeUInt16LE(20, 6)
  cd.writeUInt16LE(0x0800, 8)
  cd.writeUInt16LE(useDeflate ? 8 : 0, 10)
  cd.writeUInt16LE(time, 12)
  cd.writeUInt16LE(date, 14)
  cd.writeUInt32LE(crc, 16)
  cd.writeUInt32LE(body.length, 20)
  cd.writeUInt32LE(data.length, 24)
  cd.writeUInt16LE(name.length, 28)
  cd.writeUInt16LE(0, 30) // extra
  cd.writeUInt16LE(0, 32) // comment
  cd.writeUInt16LE(0, 34) // disk
  cd.writeUInt16LE(0, 36) // internal attrs
  cd.writeUInt32LE(0, 38) // external attrs
  cd.writeUInt32LE(offset, 42)
  central.push(cd, name)

  offset += local.length + name.length + body.length
}

const cdBuf = Buffer.concat(central)
const eocd = Buffer.alloc(22)
eocd.writeUInt32LE(0x06054b50, 0)
eocd.writeUInt16LE(0, 4)
eocd.writeUInt16LE(0, 6)
eocd.writeUInt16LE(files.length, 8)
eocd.writeUInt16LE(files.length, 10)
eocd.writeUInt32LE(cdBuf.length, 12)
eocd.writeUInt32LE(offset, 16)
eocd.writeUInt16LE(0, 20)

mkdirSync(join(root, 'dist'), { recursive: true })
const out = join(root, 'dist', `ezbrowser-v${manifest.version}.zip`)
writeFileSync(out, Buffer.concat([...chunks, cdBuf, eocd]))
console.log(`已生成 ${relative(root, out)}（${files.length} 个文件，${(statSync(out).size / 1024).toFixed(1)} KB）`)
