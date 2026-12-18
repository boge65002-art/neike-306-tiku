#!/usr/bin/env node
// 本地题库编辑器：在浏览器里直接修改 src/data/*.json 的题目内容
// 零依赖，仅使用 Node 内置模块。运行：node scripts/question-editor/server.mjs
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { exec, spawn } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..')

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const eq = arg.indexOf('=')
    const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq)
    if (eq !== -1) out[key] = arg.slice(eq + 1)
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out[key] = argv[++i]
    else out[key] = true
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  console.log(`题库编辑器

用法: node scripts/question-editor/server.mjs [选项]

选项:
  --port <端口>    监听端口（默认 43110，端口被占用时自动顺延）
  --host <地址>    监听地址（默认 127.0.0.1，仅本机可访问；局域网访问用 0.0.0.0）
  --data <目录>    数据目录（默认 <仓库>/src/data）
  --backup <目录>  备份目录（默认 <仓库>/.editor-backups）
  --open           启动后自动打开浏览器
  --help           显示本帮助
`)
  process.exit(0)
}

process.on('SIGINT', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))

const DATA_DIR = path.resolve(args.data || path.join(REPO_ROOT, 'src', 'data'))
const BACKUP_DIR = path.resolve(args.backup || path.join(REPO_ROOT, '.editor-backups'))
const HOST = String(args.host || process.env.HOST || '127.0.0.1')
const START_PORT = Number(args.port || process.env.PORT || 43110)
const UI_PATH = path.join(__dirname, 'editor.html')
const MAX_BODY = 4 * 1024 * 1024
const UPLOAD_DIR = path.join(REPO_ROOT, '.editor-upload')
const UPLOAD_CONFIG_PATH = path.join(UPLOAD_DIR, 'config.json')
const UPLOAD_STATE_PATH = path.join(UPLOAD_DIR, 'state.json')
const UPLOAD_STAGE_DIR = path.join(UPLOAD_DIR, 'repo')
const GIT_AUTHOR = { name: 'question-editor', email: 'question-editor@users.noreply.github.com' }

const SUBJECT_LABELS = {
  med: '内科',
  surgery: '外科',
  pathology: '病理',
  physiology: '生理',
  biochemistry: '生化',
  politics: '政治',
}
const SUBJECT_ORDER = ['med', 'surgery', 'pathology', 'physiology', 'biochemistry', 'politics']
const OS_LABELS = {
  'four-focus': '四套卷重点',
  'xuecheng-37': '学成37选择题',
  'easy-review-2027': '2027易错回顾',
  'foundation-mock-exam': '基础模考',
  'practitioner-upper': '执业上卷',
  'practitioner-lower': '执业下卷',
  'sprint-exam': '冲刺卷',
  'stage-exam': '阶段考试',
  'teacher-supplement': '老师补充',
  'metabolism-sites': '代谢部位',
  fracture: '骨折',
  deformity: '畸形',
  'chronic-injury': '慢性损伤',
  'ortho-mixed': '骨科混合',
  'ortho-infection': '骨科感染',
  'nonpurulent-arthritis': '非化脓性关节炎',
  'bone-tumor': '骨肿瘤',
  'trunk-spine': '躯干脊柱',
  'degenerative-spine': '退行性脊柱',
  'limb-fracture': '四肢骨折',
  general: '外科总论',
  'endocrine-summary': '内分泌总结',
  selftest: '自测',
  technique: '技巧班',
  'selftest-completion': '自测（含答案）',
  'technique-completion': '技巧班（含答案）',
  'daily-selftest': '每日自测',
}
const SUBJECT_TAB_ORDER = ['med', 'pathology', 'surgery', 'physiology', 'biochemistry', 'politics']
const SUBJECT_SECTION_LABELS = {
  med: '内科章节',
  pathology: '病理章节',
  surgery: '外科章节',
  physiology: '生理章节',
  biochemistry: '生化知识目录',
  politics: '政治专题',
}
const MNEMONIC_SUBJECT_ORDER = ['med', 'surgery', 'pathology', 'physiology', 'biochemistry']
const NUMERIC_SUBJECT_ORDER = ['med', 'surgery']
const MNEMONICS_FILE = 'mnemonics-data.json'
const NUMERIC_FILE = 'numeric-memory-data.json'
const TEST_CATALOG_FILES = ['supplement-tests-catalog.json', 'foundation-mock-exam-catalog.json']

function subjectOf(file) {
  const prefix = file.split('-')[0]
  return SUBJECT_LABELS[prefix] ? prefix : 'other'
}

function labelOf(file) {
  const base = file.replace(/\.json$/i, '')
  const subject = base.split('-')[0]
  let rest = base.slice(subject.length).replace(/^-/, '')
  rest = rest.replace(/-?data$/, '')
  if (!rest) return '主题库'
  const lecture = rest.match(/^lecture(\d+)$/)
  if (lecture) return `第${lecture[1]}讲`
  return OS_LABELS[rest] || rest.replace(/-/g, ' ')
}

// ---------- 数据读取与缓存 ----------

const isGroupLike = g => g && typeof g === 'object' && !Array.isArray(g) && Array.isArray(g.stems)

function getGroups(parsed) {
  return Array.isArray(parsed) ? parsed : parsed.groups
}

function isEditableParsed(parsed) {
  if (Array.isArray(parsed)) return parsed.length > 0 && parsed.every(isGroupLike)
  return Boolean(parsed) && typeof parsed === 'object' && Array.isArray(parsed.groups) && parsed.groups.length > 0 && parsed.groups.every(isGroupLike)
}

const fileCache = new Map()

function statSig(abs) {
  const s = fs.statSync(abs)
  return `${s.mtimeMs}:${s.size}`
}

function readDataFile(file) {
  const abs = path.join(DATA_DIR, file)
  const sig = statSig(abs)
  const hit = fileCache.get(file)
  if (hit && hit.sig === sig) return hit
  const raw = fs.readFileSync(abs, 'utf8')
  const parsed = JSON.parse(raw)
  const entry = { file, abs, sig, raw, parsed }
  fileCache.set(file, entry)
  return entry
}

function isSafeFileName(file) {
  return typeof file === 'string' && /^[a-z0-9][a-z0-9._-]*\.json$/i.test(file) && !file.includes('..')
}

function editableFiles() {
  let names = []
  try {
    names = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.json'))
  } catch {
    return []
  }
  const out = []
  for (const file of names) {
    if (!isSafeFileName(file)) continue
    try {
      const entry = readDataFile(file)
      if (!isEditableParsed(entry.parsed)) continue
      const groups = getGroups(entry.parsed)
      out.push({
        file,
        subject: subjectOf(file),
        subjectLabel: SUBJECT_LABELS[subjectOf(file)] || '其他',
        label: labelOf(file),
        groups: groups.length,
        stems: groups.reduce((n, g) => n + g.stems.length, 0),
      })
    } catch {
      // 解析失败或不可读的文件直接跳过
    }
  }
  const subjIndex = s => {
    const i = SUBJECT_ORDER.indexOf(s)
    return i === -1 ? SUBJECT_ORDER.length : i
  }
  out.sort((a, b) => subjIndex(a.subject) - subjIndex(b.subject) || a.file.localeCompare(b.file))
  return out
}

function requireEditableFile(file) {
  if (!isSafeFileName(file)) throw httpError(400, '非法文件名')
  let entry
  try {
    entry = readDataFile(file)
  } catch {
    throw httpError(404, '文件不存在或无法读取：' + file)
  }
  if (!isEditableParsed(entry.parsed)) throw httpError(400, '该文件不是可编辑的题库文件：' + file)
  return entry
}

function httpError(status, message) {
  const err = new Error(message)
  err.status = status
  return err
}

// ---------- 精准替换：只重写被修改的题组片段 ----------

function skipWs(raw, i) {
  while (i < raw.length) {
    const c = raw.charCodeAt(i)
    if (c === 32 || c === 10 || c === 13 || c === 9) i++
    else break
  }
  return i
}

function skipString(raw, i) {
  i++
  while (i < raw.length) {
    const ch = raw[i]
    if (ch === '\\') { i += 2; continue }
    if (ch === '"') return i + 1
    i++
  }
  throw new Error('unterminated string')
}

function skipValue(raw, i) {
  const ch = raw[i]
  if (ch === '"') return skipString(raw, i)
  if (ch === '{' || ch === '[') {
    let depth = 0
    while (i < raw.length) {
      const c = raw[i]
      if (c === '"') { i = skipString(raw, i); continue }
      if (c === '{' || c === '[') depth++
      else if (c === '}' || c === ']') {
        depth--
        if (depth === 0) return i + 1
      }
      i++
    }
    throw new Error('unterminated container')
  }
  while (i < raw.length) {
    const c = raw[i]
    if (c === ',' || c === '}' || c === ']' || c === ' ' || c === '\n' || c === '\r' || c === '\t') break
    i++
  }
  return i
}

function findArrayElementSpans(raw, arrayStart) {
  let i = skipWs(raw, arrayStart)
  if (raw[i] !== '[') throw new Error('not an array')
  i++
  const spans = []
  while (true) {
    i = skipWs(raw, i)
    if (raw[i] === ']') break
    const start = i
    i = skipValue(raw, i)
    spans.push({ start, end: i })
    i = skipWs(raw, i)
    if (raw[i] === ',') { i++; continue }
    if (raw[i] === ']') break
    throw new Error('unexpected character in array')
  }
  return spans
}

function findKeyArraySpans(raw, targetKey) {
  let i = skipWs(raw, 0)
  if (raw[i] !== '{') throw new Error('root is not an object')
  i++
  while (i < raw.length) {
    i = skipWs(raw, i)
    if (raw[i] === '}') break
    if (raw[i] !== '"') throw new Error('expected key')
    const keyEnd = skipString(raw, i)
    const key = JSON.parse(raw.slice(i, keyEnd))
    i = skipWs(raw, keyEnd)
    if (raw[i] !== ':') throw new Error('expected colon')
    i = skipWs(raw, i + 1)
    if (key === targetKey && raw[i] === '[') return findArrayElementSpans(raw, i)
    i = skipValue(raw, i)
    i = skipWs(raw, i)
    if (raw[i] === ',') { i++; continue }
    if (raw[i] === '}') break
    throw new Error('unexpected character in object')
  }
  throw new Error('array not found: ' + targetKey)
}

function findGroupsSpans(raw, isArrayRoot) {
  if (isArrayRoot) return findArrayElementSpans(raw, 0)
  return findKeyArraySpans(raw, 'groups')
}

// 与 Python json.dumps(ensure_ascii=False) 默认分隔符一致的紧凑输出
function pyDump(v) {
  if (v === null) return 'null'
  if (Array.isArray(v)) return '[' + v.map(pyDump).join(', ') + ']'
  if (typeof v === 'object') return '{' + Object.keys(v).map(k => JSON.stringify(k) + ': ' + pyDump(v[k])).join(', ') + '}'
  return JSON.stringify(v)
}

function serializeGroupLikeOriginal(raw, start, end, group) {
  const original = raw.slice(start, end)
  if (original.includes('\n')) {
    const lineStart = raw.lastIndexOf('\n', start - 1) + 1
    const indent = raw.slice(lineStart, start)
    const prefix = /^[ \t]*$/.test(indent) ? indent : ''
    return JSON.stringify(group, null, 2).replace(/\n/g, '\n' + prefix)
  }
  return pyDump(group)
}

// ---------- 校验 ----------

const KEY_MODES = new Set(['单选', '多选', '排序', '判断'])

function validateGroup(group, original) {
  if (!group || typeof group !== 'object' || Array.isArray(group)) return '题组必须是一个 JSON 对象'
  if (typeof group.id !== 'string' || !group.id) return '题组缺少 id'
  if (group.id !== original.id) return '不允许修改题组 id'
  if (group.title !== undefined && typeof group.title !== 'string') return '标题必须是字符串'
  if (group.topic !== undefined && typeof group.topic !== 'string') return '主题必须是字符串'

  let keys = null
  if (group.options !== undefined) {
    if (!Array.isArray(group.options)) return 'options 必须是数组'
    keys = new Set()
    for (let i = 0; i < group.options.length; i++) {
      const opt = group.options[i]
      if (!opt || typeof opt !== 'object' || Array.isArray(opt)) return `第 ${i + 1} 个选项格式错误`
      if (typeof opt.key !== 'string' || !opt.key.trim()) return `第 ${i + 1} 个选项缺少 key`
      const key = opt.key.trim()
      if (keys.has(key)) return `选项 key 重复：${key}`
      keys.add(key)
      if (typeof opt.label !== 'string') return `选项 ${key} 的 label 必须是字符串`
    }
  }

  if (!Array.isArray(group.stems) || group.stems.length === 0) return '至少需要保留一个小题'
  for (let i = 0; i < group.stems.length; i++) {
    const stem = group.stems[i]
    const no = `第 ${i + 1} 题`
    if (!stem || typeof stem !== 'object' || Array.isArray(stem)) return `${no}格式错误`
    if (typeof stem.text !== 'string') return `${no}的题干必须是字符串`
    if (!Array.isArray(stem.answer)) return `${no}的 answer 必须是数组`
    for (const a of stem.answer) {
      if (typeof a !== 'string') return `${no}的答案项必须是字符串`
    }
    if (stem.answerMode !== undefined && typeof stem.answerMode !== 'string') return `${no}的 answerMode 必须是字符串`
    const mode = stem.answerMode || ''
    if (keys && keys.size > 0 && KEY_MODES.has(mode)) {
      for (const a of stem.answer) {
        const key = a.trim()
        if (!keys.has(key)) return `${no}的答案 "${a}" 不在选项 key（${[...keys].join(' / ')}）中`
      }
    }
    if (mode === '单选' && stem.answer.length > 1) return `${no}是单选题，但填写了多个答案`
  }
  return null
}

// ---------- 备份 ----------

function timestamp() {
  const d = new Date()
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
}

function writeBackup(file, raw) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true })
  const name = `${file.replace(/\.json$/i, '')}.${timestamp()}.json`
  fs.writeFileSync(path.join(BACKUP_DIR, name), raw, 'utf8')
  return name
}

// ---------- 搜索 ----------

const searchCache = new Map()

function searchDocs(entry) {
  const sig = entry.sig
  const hit = searchCache.get(entry.file)
  if (hit && hit.sig === sig) return hit.docs
  const groups = getGroups(entry.parsed)
  const docs = groups.map((g, i) => {
    const stems = Array.isArray(g.stems) ? g.stems : []
    const options = Array.isArray(g.options) ? g.options : []
    const fields = {
      title: String(g.title || ''),
      id: String(g.id || ''),
      topic: String(g.topic || ''),
      stems: stems.map(s => String(s && s.text || '')),
      options: options.map(o => String(o && o.label || '')),
      explanations: stems.map(s => String(s && s.explanation || '')).filter(Boolean),
    }
    const hay = [fields.title, fields.id, fields.topic, ...fields.stems, ...fields.options, ...fields.explanations].join('\n').toLowerCase()
    return { index: i, id: fields.id, title: fields.title, topic: fields.topic, kindLabel: String(g.kindLabel || ''), fields, hay }
  })
  searchCache.set(entry.file, { sig, docs })
  return docs
}

function snippetAround(text, term) {
  const lower = text.toLowerCase()
  const pos = lower.indexOf(term)
  if (pos === -1) return ''
  const from = Math.max(0, pos - 28)
  const to = Math.min(text.length, pos + term.length + 42)
  return (from > 0 ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ') + (to < text.length ? '…' : '')
}

const WHERE_LABELS = { stems: '题干', options: '选项', explanations: '解析', title: '标题', topic: '主题', id: 'ID' }

function searchFile(entry, terms, fileMeta) {
  const results = []
  for (const doc of searchDocs(entry)) {
    if (!terms.every(t => doc.hay.includes(t))) continue
    let where = ''
    let snippet = ''
    let hitTerm = terms[0]
    for (const [field, label] of [['stems', '题干'], ['options', '选项'], ['explanations', '解析'], ['title', '标题'], ['topic', '主题'], ['id', 'ID']]) {
      const values = Array.isArray(doc.fields[field]) ? doc.fields[field] : [doc.fields[field]]
      for (const value of values) {
        const lower = value.toLowerCase()
        const term = terms.find(t => lower.includes(t))
        if (term) {
          where = label
          snippet = snippetAround(value, term)
          hitTerm = term
          break
        }
      }
      if (where) break
    }
    results.push({
      kind: 'question',
      file: entry.file,
      fileLabel: fileMeta.label,
      subject: fileMeta.subject,
      subjectLabel: fileMeta.subjectLabel,
      index: doc.index,
      id: doc.id,
      title: doc.title,
      topic: doc.topic,
      kindLabel: doc.kindLabel,
      where,
      snippet,
      term: hitTerm,
      stemCount: doc.fields.stems.length,
      optionCount: doc.fields.options.length,
    })
  }
  return results
}

// ---------- 上传修改到另一个 GitHub 仓库 ----------

function readUploadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(UPLOAD_CONFIG_PATH, 'utf8'))
    return {
      repoUrl: typeof raw.repoUrl === 'string' ? raw.repoUrl.trim() : '',
      branch: typeof raw.branch === 'string' && raw.branch.trim() ? raw.branch.trim() : 'main',
    }
  } catch {
    return { repoUrl: '', branch: 'main' }
  }
}

function saveUploadConfig(config) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })
  fs.writeFileSync(UPLOAD_CONFIG_PATH, JSON.stringify(config, null, 2) + '\n', 'utf8')
}

function readUploadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(UPLOAD_STATE_PATH, 'utf8'))
    return raw && typeof raw === 'object' ? raw : null
  } catch {
    return null
  }
}

function saveUploadState(state) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })
  fs.writeFileSync(UPLOAD_STATE_PATH, JSON.stringify(state, null, 2) + '\n', 'utf8')
}

function validateBranch(branch) {
  const value = typeof branch === 'string' ? branch.trim() : ''
  if (!value || value.length > 100 || !/^[A-Za-z0-9._/-]+$/.test(value) || value.startsWith('-') || value.startsWith('/') || value.endsWith('/') || value.includes('..') || value.endsWith('.lock') || value.endsWith('.') || value.includes('//')) {
    throw httpError(400, '分支名不合法：' + (value || '（空）'))
  }
  return value
}

function parseGithubRepo(repoUrl) {
  const raw = typeof repoUrl === 'string' ? repoUrl.trim() : ''
  if (!raw) throw httpError(400, '请填写目标仓库地址')
  // 仅测试/离线场景：允许本地路径作为目标仓库
  if (process.env.QUESTION_EDITOR_ALLOW_LOCAL_REPO === '1' && /^(?:[A-Za-z]:[\\/]|\/)/.test(raw)) {
    const p = path.resolve(raw)
    return { owner: '', name: path.basename(p).replace(/\.git$/i, ''), cloneUrl: p, webUrl: p }
  }
  let value = raw.replace(/\/+$/, '')
  value = value.replace(/^git@github\.com:/i, 'https://github.com/')
  value = value.replace(/^http:\/\//i, 'https://')
  const m = value.match(/^https:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)$/i)
  if (!m) throw httpError(400, '目标仓库地址不合法，请填写 https://github.com/用户名/仓库名.git 形式的地址')
  const owner = m[1]
  let name = m[2]
  if (name.toLowerCase().endsWith('.git')) name = name.slice(0, -4)
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(name) || name === '.' || name === '..') {
    throw httpError(400, '目标仓库地址不合法：' + raw)
  }
  return {
    owner,
    name,
    cloneUrl: `https://github.com/${owner}/${name}.git`,
    webUrl: `https://github.com/${owner}/${name}`,
  }
}

function runBin(bin, args, opts = {}) {
  return new Promise(resolve => {
    let child
    try {
      child = spawn(bin, args, {
        cwd: opts.cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env || {}) },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: err.message, timedOut: false })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let done = false
    const finish = result => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill() } catch { /* ignore */ }
    }, opts.timeoutMs || 60000)
    child.stdout.on('data', d => { if (stdout.length < 1024 * 1024) stdout += d })
    child.stderr.on('data', d => { if (stderr.length < 1024 * 1024) stderr += d })
    child.on('error', err => finish({ code: -1, stdout, stderr: stderr || err.message, timedOut: false }))
    child.on('close', code => finish({ code: timedOut || code == null ? -1 : code, stdout, stderr, timedOut }))
  })
}

let gitBin = null
async function resolveGit() {
  if (gitBin) return gitBin
  const candidates = [process.env.GIT_BIN, 'git'].filter(Boolean)
  if (process.platform === 'win32') {
    const home = process.env.USERPROFILE || ''
    const local = process.env.LOCALAPPDATA || ''
    if (home) candidates.push(path.join(home, '.qoder-cn', 'bin', 'git', 'mingw64', 'bin', 'git.exe'))
    if (local) candidates.push(path.join(local, 'Programs', 'Git', 'cmd', 'git.exe'))
    candidates.push('C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Program Files\\Git\\bin\\git.exe')
  }
  for (const bin of candidates) {
    const r = await runBin(bin, ['--version'], { timeoutMs: 8000 })
    if (r.code === 0) { gitBin = bin; return bin }
  }
  throw httpError(500, '未找到可用的 git 命令，无法上传到 GitHub')
}

async function git(args, opts = {}) {
  const bin = await resolveGit()
  return runBin(bin, ['-c', 'core.quotepath=false', ...args], opts)
}

function cleanGitOutput(text) {
  return String(text || '')
    .replace(/:\/\/[^/\s@]+@/g, '://')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .slice(-8)
    .join('\n')
}

async function gitOrThrow(args, opts, action) {
  const r = await git(args, opts)
  if (r.code !== 0) {
    const detail = cleanGitOutput(r.stderr || r.stdout) || (r.timedOut ? '操作超时' : `退出码 ${r.code}`)
    throw httpError(502, `${action}失败：${detail}`)
  }
  return r
}

// 列出 src/data 下相对本地 git HEAD 有改动（修改 / 新增 / 删除）的题目文件
async function listModifiedDataFiles() {
  const r = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', 'src/data'], { cwd: REPO_ROOT, timeoutMs: 20000 })
  if (r.code !== 0) {
    throw httpError(500, '无法读取 git 状态：' + (cleanGitOutput(r.stderr) || `退出码 ${r.code}`))
  }
  const parts = r.stdout.split('\0').filter(Boolean)
  const files = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (entry.length < 4) continue
    const x = entry[0]
    const y = entry[1]
    const rel = entry.slice(3)
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++ // -z 格式下重命名/复制的原路径紧跟在后面
    if (!rel.startsWith('src/data/') || !rel.endsWith('.json')) continue
    const name = rel.slice('src/data/'.length)
    if (!isSafeFileName(name)) continue
    let status
    if (x === '?' && y === '?') status = 'added'
    else if (x === 'D' || y === 'D') status = 'deleted'
    else if (x === 'A' || y === 'A' || x === 'R' || y === 'R' || x === 'C' || y === 'C') status = 'added'
    else if (x === 'U' || y === 'U' || x === '!' || y === '!') continue
    else status = 'modified'
    files.push({ file: rel, name, status })
  }
  files.sort((a, b) => a.name.localeCompare(b.name))
  return files
}

let githubUploadBusy = false

async function ensureStageRepo(repo, branch) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })
  if (!fs.existsSync(path.join(UPLOAD_STAGE_DIR, '.git'))) {
    fs.rmSync(UPLOAD_STAGE_DIR, { recursive: true, force: true })
    fs.mkdirSync(UPLOAD_STAGE_DIR, { recursive: true })
    await gitOrThrow(['init', '-b', branch], { cwd: UPLOAD_STAGE_DIR }, '初始化上传暂存仓库')
  }
  const cwd = UPLOAD_STAGE_DIR
  await git(['config', 'user.name', GIT_AUTHOR.name], { cwd })
  await git(['config', 'user.email', GIT_AUTHOR.email], { cwd })
  await gitOrThrow(['config', 'core.autocrlf', 'false'], { cwd }, '配置上传暂存仓库')
  const cur = await git(['remote', 'get-url', 'origin'], { cwd })
  if (cur.code !== 0) await gitOrThrow(['remote', 'add', 'origin', repo.cloneUrl], { cwd }, '设置目标仓库')
  else if (cur.stdout.trim() !== repo.cloneUrl) await gitOrThrow(['remote', 'set-url', 'origin', repo.cloneUrl], { cwd }, '设置目标仓库')
}

// 让上传暂存仓库与目标仓库的分支保持一致，返回远端是否已存在该分支
async function syncStageWithRemote(branch) {
  const cwd = UPLOAD_STAGE_DIR
  const ls = await gitOrThrow(['ls-remote', '--heads', 'origin'], { cwd, timeoutMs: 60000 }, '连接目标仓库')
  const line = ls.stdout.split(/\r?\n/).map(l => l.trim()).find(l => l.endsWith(`refs/heads/${branch}`))
  if (!line) {
    const head = await git(['symbolic-ref', '--short', '-q', 'HEAD'], { cwd })
    if (head.code !== 0 || head.stdout.trim() !== branch) {
      await gitOrThrow(['checkout', '-B', branch], { cwd }, '切换上传分支')
    }
    return false
  }
  const remoteSha = line.split(/\s+/)[0]
  // 本地已有远端提交时无需再拉取（整站仓库较大，避免每次上传都下载整库）
  const have = /^[0-9a-f]{40}$/i.test(remoteSha) ? await git(['cat-file', '-e', `${remoteSha}^{commit}`], { cwd }) : { code: 1 }
  if (have.code !== 0) {
    await gitOrThrow(['fetch', '--depth', '1', 'origin', `refs/heads/${branch}`], { cwd, timeoutMs: 300000 }, '获取目标仓库内容')
  }
  await git(['clean', '-fd'], { cwd })
  await gitOrThrow(['checkout', '-f', '-B', branch, remoteSha], { cwd, timeoutMs: 60000 }, '同步目标仓库内容')
  await git(['clean', '-fd'], { cwd })
  return true
}

async function stageModifiedFiles(modified) {
  const cwd = UPLOAD_STAGE_DIR
  for (const item of modified) {
    const dest = path.join(cwd, 'src', 'data', item.name)
    if (item.status === 'deleted') {
      fs.rmSync(dest, { force: true })
      continue
    }
    const src = path.join(DATA_DIR, item.name)
    if (!fs.existsSync(src)) continue
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(src, dest)
  }
  await gitOrThrow(['add', '-A', '--', 'src/data'], { cwd }, '暂存题目文件')
  const diff = await git(['diff', '--cached', '--name-only', '-z', '--', 'src/data'], { cwd })
  return diff.stdout.split('\0').filter(Boolean)
}

function localStamp() {
  const d = new Date()
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

async function uploadModifiedToGithub() {
  if (githubUploadBusy) throw httpError(409, '正在上传中，请稍候再试')
  const config = readUploadConfig()
  if (!config.repoUrl) throw httpError(400, '请先填写目标仓库地址')
  const repo = parseGithubRepo(config.repoUrl)
  const branch = validateBranch(config.branch)

  githubUploadBusy = true
  try {
    const modified = await listModifiedDataFiles()
    if (!modified.length) throw httpError(400, '没有修改过的题目文件可上传，请先在编辑器里修改并保存题目')

    await ensureStageRepo(repo, branch)
    await syncStageWithRemote(branch)
    const changed = await stageModifiedFiles(modified)

    if (!changed.length) {
      return {
        ok: true,
        changed: false,
        webUrl: repo.webUrl,
        branch,
        commit: '',
        files: [],
        message: '目标仓库已是最新，没有新的改动需要上传',
        lastUpload: readUploadState(),
      }
    }

    const cwd = UPLOAD_STAGE_DIR
    const names = changed.map(p => p.replace(/^src\/data\//, ''))
    const atText = localStamp()
    const message = `更新题目数据（${names.length} 个文件） ${atText}\n\n${names.join('\n')}`
    await gitOrThrow(['-c', `user.name=${GIT_AUTHOR.name}`, '-c', `user.email=${GIT_AUTHOR.email}`, 'commit', '-m', message], { cwd }, '创建提交')
    const push = await git(['push', 'origin', `HEAD:refs/heads/${branch}`], { cwd, timeoutMs: 300000 })
    if (push.code !== 0) {
      const raw = cleanGitOutput(push.stderr || push.stdout) || (push.timedOut ? '操作超时' : `退出码 ${push.code}`)
      const hint = /Authentication failed|could not read (Username|Password)|terminal prompts disabled|Invalid username or token|Repository not found|403|401/i.test(raw)
        ? '推送被拒绝：请确认仓库地址正确、当前 GitHub 账号对该仓库有写入权限，且仓库未归档。\n'
        : ''
      throw httpError(502, `推送失败：${hint}${raw}`)
    }
    const sha = await git(['rev-parse', '--short', 'HEAD'], { cwd })
    const lastUpload = {
      at: new Date().toISOString(),
      atText,
      owner: repo.owner,
      name: repo.name,
      webUrl: repo.webUrl,
      branch,
      commit: sha.stdout.trim(),
      files: names,
    }
    saveUploadState(lastUpload)
    console.log(`[已上传] ${repo.owner ? repo.owner + '/' : ''}${repo.name}@${branch} ${lastUpload.commit}（${names.length} 个文件：${names.join(', ')}）`)
    return {
      ok: true,
      changed: true,
      webUrl: repo.webUrl,
      branch,
      commit: lastUpload.commit,
      files: names,
      message: `已上传 ${names.length} 个文件到 ${repo.owner ? repo.owner + '/' : ''}${repo.name}（分支 ${branch}，提交 ${lastUpload.commit}）`,
      lastUpload,
    }
  } finally {
    githubUploadBusy = false
  }
}

// ---------- 分类浏览：学科 / 类型 / 章节 ----------

const questionIndexCache = new Map()

function fileQuestionDocs(entry) {
  const hit = questionIndexCache.get(entry.file)
  if (hit && hit.sig === entry.sig) return hit.docs
  const docs = getGroups(entry.parsed).map((g, index) => ({ ...summarizeGroup(g, index), kind: String(g.kind || '') }))
  questionIndexCache.set(entry.file, { sig: entry.sig, docs })
  return docs
}

function kindNameOfDoc(doc) {
  return doc.kindLabel || doc.kind || '未标注题型'
}

function safeQuestionDocs(file) {
  try {
    if (!isSafeFileName(file)) return null
    const entry = readDataFile(file)
    if (!isEditableParsed(entry.parsed)) return null
    return fileQuestionDocs(entry)
  } catch {
    return null
  }
}

const plainJsonCache = new Map()

function readJsonCached(file) {
  const abs = path.join(DATA_DIR, file)
  let sig
  try {
    sig = statSig(abs)
  } catch {
    return null
  }
  const hit = plainJsonCache.get(file)
  if (hit && hit.sig === sig) return hit.parsed
  try {
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8'))
    plainJsonCache.set(file, { sig, parsed })
    return parsed
  } catch {
    return null
  }
}

function findItemIndex(items, id) {
  const direct = items.findIndex(it => it && it.id === id)
  if (direct !== -1) return direct
  return items.findIndex(it => it && Array.isArray(it.alternateIds) && it.alternateIds.includes(id))
}

const mnemonicCache = new Map()

function mnemonicDocs(entry) {
  const hit = mnemonicCache.get(entry.file)
  if (hit && hit.sig === entry.sig) return hit
  const items = Array.isArray(entry.parsed && entry.parsed.items) ? entry.parsed.items : []
  const docs = []
  items.forEach((it, index) => {
    if (!it || typeof it !== 'object') return
    const blocks = Array.isArray(it.blocks) ? it.blocks : []
    const pairs = []
    const texts = []
    for (const b of blocks) {
      if (!b || !Array.isArray(b.parts)) continue
      const joined = b.parts.map(p => (p && typeof p.text === 'string') ? p.text : '').join('')
      if (b.kind === 'mapping') {
        const sep = ' → '
        const pos = joined.indexOf(sep)
        if (pos >= 0) pairs.push([joined.slice(0, pos), joined.slice(pos + sep.length)])
        else pairs.push([joined, ''])
      } else if (b.kind === 'text') {
        texts.push(joined)
      }
    }
    const textFull = texts.join(' ')
    docs.push({
      index,
      id: String(it.id || ''),
      number: it.number != null ? it.number : index + 1,
      subject: String(it.subject || ''),
      chapter: String(it.chapter || ''),
      section: String(it.section || ''),
      title: String(it.title || ''),
      scope: String(it.scope || ''),
      pairs,
      textFull,
      textPreview: textFull.replace(/\s+/g, ' ').trim().slice(0, 140),
      hay: [it.title, it.chapter, it.section, it.scope, ...pairs.flat(), ...texts].join('\n').toLowerCase(),
    })
  })
  const result = { sig: entry.sig, docs }
  mnemonicCache.set(entry.file, result)
  return result
}

const numericCache = new Map()

function maskNumericText(text, blanks) {
  const t = String(text || '')
  const list = Array.isArray(blanks)
    ? blanks.filter(b => b && Number.isInteger(b.start) && Number.isInteger(b.end) && b.start >= 0 && b.end <= t.length && b.start < b.end).slice().sort((a, b) => a.start - b.start)
    : []
  let out = ''
  let cur = 0
  for (const b of list) {
    if (b.start < cur) continue
    out += t.slice(cur, b.start) + '____'
    cur = b.end
  }
  out += t.slice(cur)
  return out.replace(/\s+/g, ' ').trim()
}

function numericDocs(entry) {
  const hit = numericCache.get(entry.file)
  if (hit && hit.sig === entry.sig) return hit
  const items = Array.isArray(entry.parsed && entry.parsed.items) ? entry.parsed.items : []
  const docs = []
  items.forEach((it, index) => {
    if (!it || typeof it !== 'object') return
    const text = String(it.text || '')
    docs.push({
      index,
      id: String(it.id || ''),
      subject: String(it.subject || ''),
      chapter: String(it.chapter || ''),
      section: String(it.section || ''),
      title: String(it.title || ''),
      category: String(it.category || ''),
      blankCount: Array.isArray(it.blanks) ? it.blanks.length : 0,
      preview: maskNumericText(text, it.blanks).slice(0, 160),
      textFull: text,
      hay: [it.title, it.chapter, it.section, it.category, text].join('\n').toLowerCase(),
    })
  })
  const result = { sig: entry.sig, docs }
  numericCache.set(entry.file, result)
  return result
}

function loadTestPapers() {
  const out = []
  for (const file of TEST_CATALOG_FILES) {
    const parsed = readJsonCached(file)
    if (!Array.isArray(parsed)) continue
    for (const p of parsed) {
      if (!p || typeof p !== 'object' || typeof p.id !== 'string' || typeof p.sourceFile !== 'string' || !Array.isArray(p.groupIds)) continue
      const subject = SUBJECT_LABELS[p.subject] ? p.subject : subjectOf(p.sourceFile)
      out.push({
        id: p.id,
        subject,
        subjectLabel: SUBJECT_LABELS[subject] || String(p.subjectLabel || ''),
        title: String(p.title || p.id),
        category: String(p.category || '未分类'),
        sourceFile: p.sourceFile,
        groupIds: p.groupIds.filter(id => typeof id === 'string'),
      })
    }
  }
  return out
}

let overviewCache = null

function dataDirSignature() {
  let names = []
  try {
    names = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.json')).sort()
  } catch {
    return ''
  }
  return names.map(n => {
    try {
      const s = fs.statSync(path.join(DATA_DIR, n))
      return n + ':' + s.mtimeMs + ':' + s.size
    } catch {
      return n
    }
  }).join('|')
}

function buildOverview() {
  const sig = dataDirSignature()
  if (overviewCache && overviewCache.sig === sig) return overviewCache.data
  const files = editableFiles()
  const totalGroups = files.reduce((n, f) => n + f.groups, 0)
  const totalStems = files.reduce((n, f) => n + f.stems, 0)

  const subjects = {}
  for (const key of SUBJECT_TAB_ORDER) {
    subjects[key] = { label: SUBJECT_LABELS[key], sectionLabel: SUBJECT_SECTION_LABELS[key] || (SUBJECT_LABELS[key] + '章节') }
  }

  // 题库：按学科聚合章节（topic）与题型（kindLabel / kind）
  const qAcc = {}
  for (const key of SUBJECT_TAB_ORDER) qAcc[key] = { groups: 0, stems: 0, files: 0, topics: new Map(), kinds: new Map() }
  for (const meta of files) {
    const acc = qAcc[meta.subject]
    if (!acc) continue
    acc.files++
    let entry
    try {
      entry = readDataFile(meta.file)
    } catch {
      continue
    }
    for (const doc of fileQuestionDocs(entry)) {
      acc.groups++
      acc.stems += doc.stemCount
      const topic = doc.topic || '未分类'
      acc.topics.set(topic, (acc.topics.get(topic) || 0) + 1)
      const kind = kindNameOfDoc(doc)
      acc.kinds.set(kind, (acc.kinds.get(kind) || 0) + 1)
    }
  }
  const questionsBySubject = {}
  for (const key of SUBJECT_TAB_ORDER) {
    const acc = qAcc[key]
    const preferred = []
    try {
      const base = readDataFile(key + '-data.json')
      if (base.parsed && Array.isArray(base.parsed.topics)) {
        for (const t of base.parsed.topics) {
          if (typeof t === 'string' && t !== '全部' && acc.topics.has(t) && !preferred.includes(t)) preferred.push(t)
        }
      }
    } catch { /* 没有主文件时按题组数量排序 */ }
    const rest = Array.from(acc.topics.keys())
      .filter(t => !preferred.includes(t))
      .sort((a, b) => acc.topics.get(b) - acc.topics.get(a) || a.localeCompare(b, 'zh-Hans-CN'))
    const topics = preferred.concat(rest).map(name => ({ name, count: acc.topics.get(name) }))
    const kinds = Array.from(acc.kinds.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
      .map(([name, count]) => ({ name, count }))
    questionsBySubject[key] = { groups: acc.groups, stems: acc.stems, files: acc.files, topics, kinds }
  }

  // 速记：按学科聚合章节（保持数据中的原始顺序）
  const mnAcc = {}
  let mnTotal = 0
  try {
    const entry = readDataFile(MNEMONICS_FILE)
    const docs = mnemonicDocs(entry).docs
    mnTotal = docs.length
    for (const doc of docs) {
      const s = doc.subject || 'other'
      const acc = mnAcc[s] || (mnAcc[s] = { count: 0, chapters: new Map() })
      acc.count++
      const ch = doc.chapter || '未分类'
      acc.chapters.set(ch, (acc.chapters.get(ch) || 0) + 1)
    }
  } catch { /* 文件缺失 */ }
  const mnemonicsBySubject = {}
  for (const s of Object.keys(mnAcc)) {
    mnemonicsBySubject[s] = {
      count: mnAcc[s].count,
      chapters: Array.from(mnAcc[s].chapters.entries()).map(([name, count]) => ({ name, count })),
    }
  }

  // 数字填空：按学科聚合章节与类别
  const numAcc = {}
  const numCategories = new Map()
  let numTotal = 0
  let numBlanks = 0
  try {
    const entry = readDataFile(NUMERIC_FILE)
    const docs = numericDocs(entry).docs
    numTotal = docs.length
    for (const doc of docs) {
      const s = doc.subject || 'other'
      const acc = numAcc[s] || (numAcc[s] = { count: 0, blanks: 0, chapters: new Map() })
      acc.count++
      acc.blanks += doc.blankCount
      numBlanks += doc.blankCount
      const ch = doc.chapter || '未分类'
      acc.chapters.set(ch, (acc.chapters.get(ch) || 0) + 1)
      const cat = doc.category || '未分类'
      numCategories.set(cat, (numCategories.get(cat) || 0) + 1)
    }
  } catch { /* 文件缺失 */ }
  const numbersBySubject = {}
  for (const s of Object.keys(numAcc)) {
    numbersBySubject[s] = {
      count: numAcc[s].count,
      blanks: numAcc[s].blanks,
      chapters: Array.from(numAcc[s].chapters.entries()).map(([name, count]) => ({ name, count })),
    }
  }

  // 补充测试：目录中的试卷按学科归类
  const papers = loadTestPapers()
  const testsBySubject = {}
  for (const paper of papers) {
    let groupCount = 0
    let stemCount = 0
    const docs = safeQuestionDocs(paper.sourceFile)
    if (docs) {
      const byId = new Map(docs.map(d => [d.id, d]))
      for (const gid of paper.groupIds) {
        const d = byId.get(gid)
        if (d) {
          groupCount++
          stemCount += d.stemCount
        }
      }
    } else {
      groupCount = paper.groupIds.length
    }
    ;(testsBySubject[paper.subject] = testsBySubject[paper.subject] || []).push({
      id: paper.id,
      subject: paper.subject,
      subjectLabel: paper.subjectLabel || SUBJECT_LABELS[paper.subject] || '',
      title: paper.title,
      category: paper.category,
      sourceFile: paper.sourceFile,
      sourceLabel: labelOf(paper.sourceFile),
      groupCount,
      stemCount,
    })
  }

  const data = {
    app: 'question-editor',
    dataDir: DATA_DIR,
    files,
    order: { subjects: SUBJECT_TAB_ORDER, mnemonicSubjects: MNEMONIC_SUBJECT_ORDER, numericSubjects: NUMERIC_SUBJECT_ORDER },
    subjects,
    questions: { totalGroups, totalStems, totalFiles: files.length, bySubject: questionsBySubject },
    mnemonics: { total: mnTotal, bySubject: mnemonicsBySubject },
    numbers: {
      total: numTotal,
      blanks: numBlanks,
      bySubject: numbersBySubject,
      categories: Array.from(numCategories.entries()).map(([name, count]) => ({ name, count })),
    },
    tests: { total: papers.length, bySubject: testsBySubject },
    stats: { files: files.length, groups: totalGroups, stems: totalStems, mnemonics: mnTotal, numbers: numTotal, blanks: numBlanks, papers: papers.length },
  }
  overviewCache = { sig, data }
  return data
}

// ---------- 速记 / 数字填空：校验与保存 ----------

function validateMnemonicItem(item, original) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return '条目必须是一个 JSON 对象'
  if (typeof item.id !== 'string' || !item.id) return '口诀缺少 id'
  if (item.id !== original.id) return '不允许修改口诀 id'
  for (const [key, label] of [['subject', '学科'], ['chapter', '章节'], ['section', '小节'], ['title', '标题']]) {
    if (typeof item[key] !== 'string') return label + '必须是字符串'
  }
  if (!item.title.trim()) return '标题不能为空'
  if (item.scope !== undefined && typeof item.scope !== 'string') return '适用范围必须是字符串'
  if (item.number !== undefined && typeof item.number !== 'number') return 'number 必须是数字'
  if (item.locations !== undefined && !Array.isArray(item.locations)) return 'locations 必须是数组'
  if (!Array.isArray(item.blocks) || item.blocks.length === 0) return '至少需要一个口诀内容块'
  for (let i = 0; i < item.blocks.length; i++) {
    const b = item.blocks[i]
    const no = `第 ${i + 1} 块`
    if (!b || typeof b !== 'object' || Array.isArray(b)) return no + '格式错误'
    if (b.kind !== 'text' && b.kind !== 'mapping') return no + '的 kind 只能是 text 或 mapping'
    if (!Array.isArray(b.parts) || b.parts.length === 0) return no + '缺少 parts'
    for (let j = 0; j < b.parts.length; j++) {
      const p = b.parts[j]
      if (!p || typeof p !== 'object' || Array.isArray(p)) return `${no}第 ${j + 1} 个片段格式错误`
      if (typeof p.text !== 'string') return `${no}第 ${j + 1} 个片段的 text 必须是字符串`
      if (p.color !== undefined && typeof p.color !== 'string') return `${no}第 ${j + 1} 个片段的 color 必须是字符串`
      if (p.bold !== undefined && typeof p.bold !== 'boolean') return `${no}第 ${j + 1} 个片段的 bold 必须是布尔值`
    }
  }
  return null
}

function validateNumericItem(item, original) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return '条目必须是一个 JSON 对象'
  if (typeof item.id !== 'string' || !item.id) return '条目缺少 id'
  if (item.id !== original.id) return '不允许修改条目 id'
  for (const [key, label] of [['subject', '学科'], ['chapter', '章节'], ['section', '小节'], ['title', '标题'], ['category', '类别'], ['text', '内容']]) {
    if (typeof item[key] !== 'string') return label + '必须是字符串'
  }
  if (!item.text.trim()) return '内容不能为空'
  if (!Array.isArray(item.blanks) || item.blanks.length === 0) return '至少需要一个填空'
  const len = item.text.length
  let prevEnd = 0
  for (let i = 0; i < item.blanks.length; i++) {
    const b = item.blanks[i]
    const no = `第 ${i + 1} 空`
    if (!b || typeof b !== 'object' || Array.isArray(b)) return no + '格式错误'
    if (!Number.isInteger(b.start) || !Number.isInteger(b.end)) return no + '的 start / end 必须是整数'
    if (b.start < 0 || b.end > len || b.start >= b.end) return no + '的范围超出原文范围'
    if (b.start < prevEnd) return no + '与前面的空重叠或未按顺序排列'
    if (typeof b.answer !== 'string' || !b.answer) return no + '的 answer 不能为空'
    if (item.text.slice(b.start, b.end) !== b.answer) return `${no}的 answer 与原文 [${b.start}, ${b.end}) 不一致（原文为 "${item.text.slice(b.start, b.end)}"）`
    prevEnd = b.end
  }
  const checkRange = (s, e) => Number.isInteger(s) && Number.isInteger(e) && s >= 0 && e <= len && s <= e
  if (item.hints !== undefined) {
    if (!Array.isArray(item.hints)) return 'hints 必须是数组'
    for (let i = 0; i < item.hints.length; i++) {
      const h = item.hints[i]
      if (!h || !checkRange(h.start, h.end)) return `第 ${i + 1} 个提示（hints）的范围超出原文`
    }
  }
  if (item.layout !== undefined) {
    if (!Array.isArray(item.layout)) return 'layout 必须是数组'
    for (let i = 0; i < item.layout.length; i++) {
      const block = item.layout[i]
      const no = `第 ${i + 1} 个排版块`
      if (!block || typeof block !== 'object' || Array.isArray(block)) return no + '格式错误'
      if (!checkRange(block.start, block.end)) return no + '的 start / end 范围超出原文'
      if (block.type === 'table') {
        if (!Array.isArray(block.rows)) return no + '缺少 rows'
        for (const row of block.rows) {
          if (!Array.isArray(row)) return no + '的 rows 格式错误'
          for (const cell of row) {
            if (!cell || typeof cell !== 'object' || Array.isArray(cell)) return no + '的单元格格式错误'
            if (cell.ranges === undefined) continue
            if (!Array.isArray(cell.ranges)) return no + '的单元格 ranges 格式错误'
            for (const r of cell.ranges) {
              if (!Array.isArray(r) || !checkRange(r[0], r[1])) return no + '的单元格 range 范围超出原文'
            }
          }
        }
      }
    }
  }
  if (item.source !== undefined && (!item.source || typeof item.source !== 'object' || Array.isArray(item.source))) return 'source 格式错误'
  return null
}

function writeTopLevelItemFile(file, raw, arrayKey, target, originalId, item) {
  try {
    const spans = findKeyArraySpans(raw, arrayKey)
    const span = spans[target]
    if (!span) throw new Error('span not found')
    const sliceCheck = JSON.parse(raw.slice(span.start, span.end))
    if (!sliceCheck || sliceCheck.id !== originalId) throw new Error('span mismatch')
    const replacement = serializeGroupLikeOriginal(raw, span.start, span.end, item)
    const candidate = raw.slice(0, span.start) + replacement + raw.slice(span.end)
    const reparsed = JSON.parse(candidate)
    const items = reparsed && Array.isArray(reparsed[arrayKey]) ? reparsed[arrayKey] : []
    if (JSON.stringify(items[target]) !== JSON.stringify(item)) throw new Error('item mismatch')
    return candidate
  } catch {
    const parsed = JSON.parse(raw)
    parsed[arrayKey][target] = JSON.parse(JSON.stringify(item))
    const newRaw = JSON.stringify(parsed, null, 2) + '\n'
    const reparsed = JSON.parse(newRaw)
    if (JSON.stringify(reparsed[arrayKey][target]) !== JSON.stringify(item)) throw httpError(500, '保存校验失败，未写入')
    return newRaw
  }
}

async function saveTopLevelItem(req, res, opts) {
  const bodyText = await readBody(req)
  let body
  try {
    body = JSON.parse(bodyText)
  } catch {
    throw httpError(400, '请求 JSON 解析失败')
  }
  const id = body && body.id
  const item = body && body.item
  if (typeof id !== 'string' || !id) throw httpError(400, '缺少条目 id')
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw httpError(400, '条目必须是一个 JSON 对象')
  const abs = path.join(DATA_DIR, opts.file)
  let raw
  try {
    raw = fs.readFileSync(abs, 'utf8')
  } catch {
    throw httpError(404, '数据文件不存在：' + opts.file)
  }
  const parsed = JSON.parse(raw)
  const items = parsed && Array.isArray(parsed[opts.arrayKey]) ? parsed[opts.arrayKey] : null
  if (!items) throw httpError(400, '数据文件格式异常：' + opts.file)
  const target = findItemIndex(items, id)
  if (target === -1) throw httpError(409, '该条目已不存在或已被外部修改，请刷新页面后重试')
  const original = items[target]
  if (item.id !== original.id) throw httpError(400, '不允许修改条目 id')
  const error = opts.kind === 'mnemonic' ? validateMnemonicItem(item, original) : validateNumericItem(item, original)
  if (error) throw httpError(400, error)
  const newRaw = writeTopLevelItemFile(opts.file, raw, opts.arrayKey, target, original.id, item)
  const backup = writeBackup(opts.file, raw)
  const tmpPath = `${abs}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tmpPath, newRaw, 'utf8')
  fs.renameSync(tmpPath, abs)
  fileCache.delete(opts.file)
  mnemonicCache.delete(opts.file)
  numericCache.delete(opts.file)
  overviewCache = null
  const saved = JSON.parse(newRaw)[opts.arrayKey][target]
  console.log(`[已保存] ${opts.file} #${target} ${saved.id}（备份: ${backup}）`)
  sendJson(res, 200, { ok: true, backup, index: target, item: saved })
}

function pickSearchHit(fields, terms) {
  for (const [label, value] of fields) {
    const text = String(value || '')
    if (!text) continue
    const lower = text.toLowerCase()
    const term = terms.find(t => lower.includes(t))
    if (term) return { where: label, snippet: snippetAround(text, term), term }
  }
  return null
}

// ---------- HTTP ----------

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(httpError(413, '请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function summarizeGroup(g, index) {
  const stems = Array.isArray(g.stems) ? g.stems : []
  const options = Array.isArray(g.options) ? g.options : []
  const first = stems[0]
  return {
    index,
    id: String(g.id || ''),
    title: String(g.title || ''),
    topic: String(g.topic || ''),
    kindLabel: String(g.kindLabel || ''),
    stemCount: stems.length,
    optionCount: options.length,
    preview: first && typeof first.text === 'string' ? first.text.replace(/\s+/g, ' ').slice(0, 90) : '',
  }
}

async function handleApi(req, res, url) {
  const route = url.pathname

  if (req.method === 'GET' && route === '/api/ping') {
    sendJson(res, 200, { app: 'question-editor', ok: true })
    return
  }

  if (req.method === 'GET' && route === '/api/files') {
    const files = editableFiles()
    sendJson(res, 200, { app: 'question-editor', files, dataDir: DATA_DIR })
    return
  }

  if (req.method === 'GET' && route === '/api/groups') {
    const file = url.searchParams.get('file') || ''
    const entry = requireEditableFile(file)
    const groups = getGroups(entry.parsed)
    sendJson(res, 200, {
      file,
      total: groups.length,
      topics: Array.isArray(entry.parsed.topics) ? entry.parsed.topics.filter(t => typeof t === 'string') : [],
      summaries: groups.map(summarizeGroup),
    })
    return
  }

  if (req.method === 'GET' && route === '/api/group') {
    const file = url.searchParams.get('file') || ''
    const index = Number(url.searchParams.get('index'))
    const entry = requireEditableFile(file)
    const groups = getGroups(entry.parsed)
    if (!Number.isInteger(index) || index < 0 || index >= groups.length) throw httpError(404, '题组不存在')
    sendJson(res, 200, {
      file,
      index,
      group: groups[index],
      topics: Array.isArray(entry.parsed.topics) ? entry.parsed.topics.filter(t => typeof t === 'string') : [],
    })
    return
  }

  if (req.method === 'PUT' && route === '/api/group') {
    const bodyText = await readBody(req)
    let body
    try {
      body = JSON.parse(bodyText)
    } catch {
      throw httpError(400, '请求 JSON 解析失败')
    }
    const { file, index, originalId, group } = body || {}
    const entry = requireEditableFile(file)
    const raw = fs.readFileSync(entry.abs, 'utf8')
    const parsed = JSON.parse(raw)
    const groups = getGroups(parsed)
    let target = -1
    if (Number.isInteger(index) && groups[index] && groups[index].id === originalId) target = index
    else target = groups.findIndex(g => g && g.id === originalId)
    if (target === -1) throw httpError(409, '题组已不存在或已被外部修改，请刷新页面后重试')
    if (typeof group !== 'object' || group === null) throw httpError(400, '缺少题组数据')
    if (group.id !== originalId) throw httpError(400, '不允许修改题组 id')

    const error = validateGroup(group, groups[target])
    if (error) throw httpError(400, error)

    // 只替换目标题组在原文中的片段，其余内容保持字节级不变
    const isArrayRoot = Array.isArray(parsed)
    let newRaw
    try {
      const spans = findGroupsSpans(raw, isArrayRoot)
      const span = spans[target]
      if (!span) throw new Error('span not found')
      const sliceCheck = JSON.parse(raw.slice(span.start, span.end))
      if (!sliceCheck || sliceCheck.id !== originalId) throw new Error('span mismatch')
      const replacement = serializeGroupLikeOriginal(raw, span.start, span.end, group)
      const candidate = raw.slice(0, span.start) + replacement + raw.slice(span.end)
      const reparsed = JSON.parse(candidate)
      if (JSON.stringify(getGroups(reparsed)[target]) !== JSON.stringify(group)) throw new Error('group mismatch')
      newRaw = candidate
    } catch {
      // 片段定位失败时的兜底：整文件重写（会展开为 2 空格缩进的标准格式）
      groups[target] = JSON.parse(JSON.stringify(group))
      newRaw = JSON.stringify(parsed, null, 2) + '\n'
      const reparsed = JSON.parse(newRaw)
      if (JSON.stringify(getGroups(reparsed)[target]) !== JSON.stringify(group)) {
        throw httpError(500, '保存校验失败，未写入')
      }
    }

    const backup = writeBackup(file, raw)
    const tmpPath = `${entry.abs}.tmp-${process.pid}-${Date.now()}`
    fs.writeFileSync(tmpPath, newRaw, 'utf8')
    fs.renameSync(tmpPath, entry.abs)

    fileCache.delete(file)
    searchCache.delete(file)
    questionIndexCache.delete(file)
    overviewCache = null
    const savedGroup = getGroups(JSON.parse(newRaw))[target]
    console.log(`[已保存] ${file} #${target} ${group.id}（备份: ${backup}）`)
    sendJson(res, 200, { ok: true, backup, index: target, group: savedGroup })
    return
  }

  if (req.method === 'GET' && route === '/api/overview') {
    sendJson(res, 200, buildOverview())
    return
  }

  if (req.method === 'GET' && route === '/api/questions') {
    const subject = url.searchParams.get('subject') || ''
    if (!SUBJECT_LABELS[subject]) throw httpError(400, '未知学科：' + subject)
    const topic = url.searchParams.get('topic') || ''
    const kind = url.searchParams.get('kind') || ''
    const summaries = []
    for (const meta of editableFiles()) {
      if (meta.subject !== subject) continue
      let entry
      try {
        entry = readDataFile(meta.file)
      } catch {
        continue
      }
      for (const doc of fileQuestionDocs(entry)) {
        if (topic && doc.topic !== topic) continue
        if (kind && kindNameOfDoc(doc) !== kind) continue
        summaries.push({ ...doc, file: meta.file, fileLabel: meta.label, subject: meta.subject, subjectLabel: meta.subjectLabel })
      }
    }
    sendJson(res, 200, { subject, subjectLabel: SUBJECT_LABELS[subject], topic, kind, total: summaries.length, summaries })
    return
  }

  if (req.method === 'GET' && route === '/api/test') {
    const id = url.searchParams.get('id') || ''
    const paper = loadTestPapers().find(p => p.id === id)
    if (!paper) throw httpError(404, '试卷不存在：' + id)
    const summaries = []
    const docs = safeQuestionDocs(paper.sourceFile)
    if (docs) {
      const byId = new Map(docs.map(d => [d.id, d]))
      const subject = subjectOf(paper.sourceFile)
      for (const gid of paper.groupIds) {
        const doc = byId.get(gid)
        if (!doc) continue
        summaries.push({ ...doc, file: paper.sourceFile, fileLabel: labelOf(paper.sourceFile), subject, subjectLabel: SUBJECT_LABELS[subject] || '其他' })
      }
    }
    sendJson(res, 200, {
      paper: {
        id: paper.id,
        subject: paper.subject,
        subjectLabel: paper.subjectLabel || SUBJECT_LABELS[paper.subject] || '',
        title: paper.title,
        category: paper.category,
        sourceFile: paper.sourceFile,
        sourceLabel: labelOf(paper.sourceFile),
        groupCount: summaries.length,
        stemCount: summaries.reduce((n, s) => n + s.stemCount, 0),
      },
      summaries,
    })
    return
  }

  if (req.method === 'GET' && route === '/api/mnemonics') {
    const subject = url.searchParams.get('subject') || ''
    const chapter = url.searchParams.get('chapter') || ''
    let entry
    try {
      entry = readDataFile(MNEMONICS_FILE)
    } catch {
      throw httpError(404, '速记数据文件不存在：' + MNEMONICS_FILE)
    }
    const items = []
    for (const d of mnemonicDocs(entry).docs) {
      if (subject && d.subject !== subject) continue
      if (chapter && d.chapter !== chapter) continue
      items.push({ id: d.id, number: d.number, subject: d.subject, chapter: d.chapter, section: d.section, title: d.title, scope: d.scope, pairs: d.pairs, textPreview: d.textPreview })
    }
    sendJson(res, 200, { subject, chapter, total: items.length, items })
    return
  }

  if (req.method === 'GET' && route === '/api/mnemonic') {
    const id = url.searchParams.get('id') || ''
    let entry
    try {
      entry = readDataFile(MNEMONICS_FILE)
    } catch {
      throw httpError(404, '速记数据文件不存在：' + MNEMONICS_FILE)
    }
    const items = Array.isArray(entry.parsed && entry.parsed.items) ? entry.parsed.items : null
    if (!items) throw httpError(400, '速记数据格式异常')
    const index = findItemIndex(items, id)
    if (index === -1) throw httpError(404, '口诀不存在：' + id)
    sendJson(res, 200, { index, item: items[index] })
    return
  }

  if (req.method === 'PUT' && route === '/api/mnemonic') {
    await saveTopLevelItem(req, res, { file: MNEMONICS_FILE, arrayKey: 'items', kind: 'mnemonic' })
    return
  }

  if (req.method === 'GET' && route === '/api/numbers') {
    const subject = url.searchParams.get('subject') || ''
    const chapter = url.searchParams.get('chapter') || ''
    const category = url.searchParams.get('category') || ''
    let entry
    try {
      entry = readDataFile(NUMERIC_FILE)
    } catch {
      throw httpError(404, '数字填空数据文件不存在：' + NUMERIC_FILE)
    }
    const items = []
    for (const d of numericDocs(entry).docs) {
      if (subject && d.subject !== subject) continue
      if (chapter && d.chapter !== chapter) continue
      if (category && d.category !== category) continue
      items.push({ id: d.id, subject: d.subject, chapter: d.chapter, section: d.section, title: d.title, category: d.category, blankCount: d.blankCount, preview: d.preview })
    }
    sendJson(res, 200, { subject, chapter, category, total: items.length, items })
    return
  }

  if (req.method === 'GET' && route === '/api/number') {
    const id = url.searchParams.get('id') || ''
    let entry
    try {
      entry = readDataFile(NUMERIC_FILE)
    } catch {
      throw httpError(404, '数字填空数据文件不存在：' + NUMERIC_FILE)
    }
    const items = Array.isArray(entry.parsed && entry.parsed.items) ? entry.parsed.items : null
    if (!items) throw httpError(400, '数字填空数据格式异常')
    const index = findItemIndex(items, id)
    if (index === -1) throw httpError(404, '数字条目不存在：' + id)
    sendJson(res, 200, { index, item: items[index] })
    return
  }

  if (req.method === 'PUT' && route === '/api/number') {
    await saveTopLevelItem(req, res, { file: NUMERIC_FILE, arrayKey: 'items', kind: 'numeric' })
    return
  }

  if (req.method === 'GET' && route === '/api/search') {
    const q = (url.searchParams.get('q') || '').trim()
    if (!q) {
      sendJson(res, 200, { results: [], total: 0 })
      return
    }
    const type = url.searchParams.get('type') || 'questions'
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
    const results = []
    let total = 0
    if (type === 'mnemonics' || type === 'numbers') {
      const file = type === 'mnemonics' ? MNEMONICS_FILE : NUMERIC_FILE
      let docs = []
      try {
        const entry = readDataFile(file)
        docs = type === 'mnemonics' ? mnemonicDocs(entry).docs : numericDocs(entry).docs
      } catch {
        docs = []
      }
      const subjectFilter = url.searchParams.get('subject') || ''
      for (const d of docs) {
        if (subjectFilter && d.subject !== subjectFilter) continue
        if (!terms.every(t => d.hay.includes(t))) continue
        total++
        if (results.length >= 120) continue
        const hit = type === 'mnemonics'
          ? pickSearchHit([['口诀', d.pairs.map(p => p[0]).join('\n')], ['释义', d.pairs.map(p => p[1]).join('\n')], ['说明', d.textFull], ['标题', d.title], ['小节', d.section], ['章节', d.chapter]], terms)
          : pickSearchHit([['内容', d.textFull], ['标题', d.title], ['小节', d.section], ['章节', d.chapter], ['类别', d.category]], terms)
        const base = {
          kind: type === 'mnemonics' ? 'mnemonic' : 'number',
          id: d.id,
          subject: d.subject,
          subjectLabel: SUBJECT_LABELS[d.subject] || d.subject,
          chapter: d.chapter,
          section: d.section,
          title: d.title,
          where: hit ? hit.where : '',
          snippet: hit ? hit.snippet : '',
          term: hit ? hit.term : terms[0],
        }
        if (type === 'mnemonics') base.number = d.number
        else base.category = d.category
        results.push(base)
      }
      sendJson(res, 200, { results, total })
      return
    }
    const onlyFile = url.searchParams.get('file') || ''
    const metas = editableFiles()
    const metaByFile = new Map(metas.map(m => [m.file, m]))
    const targets = onlyFile ? metas.filter(m => m.file === onlyFile) : metas
    for (const meta of targets) {
      let entry
      try {
        entry = readDataFile(meta.file)
      } catch {
        continue
      }
      const found = searchFile(entry, terms, metaByFile.get(meta.file))
      total += found.length
      for (const r of found) {
        if (results.length >= 120) break
        results.push(r)
      }
    }
    sendJson(res, 200, { results, total })
    return
  }

  if (req.method === 'GET' && route === '/api/github/status') {
    const config = readUploadConfig()
    let files = []
    let filesError = ''
    try {
      files = await listModifiedDataFiles()
    } catch (err) {
      filesError = err.message || String(err)
    }
    let repo = null
    try {
      repo = config.repoUrl ? parseGithubRepo(config.repoUrl) : null
    } catch {
      repo = null
    }
    sendJson(res, 200, { config, repo, files, filesError, lastUpload: readUploadState() })
    return
  }

  if (req.method === 'POST' && route === '/api/github/config') {
    const bodyText = await readBody(req)
    let body
    try {
      body = JSON.parse(bodyText || '{}')
    } catch {
      throw httpError(400, '请求 JSON 解析失败')
    }
    const repo = parseGithubRepo(body && body.repoUrl)
    const branch = validateBranch(body && body.branch)
    const config = { repoUrl: repo.webUrl, branch }
    saveUploadConfig(config)
    sendJson(res, 200, { ok: true, config, repo })
    return
  }

  if (req.method === 'POST' && route === '/api/github/upload') {
    await readBody(req)
    const result = await uploadModifiedToGithub()
    sendJson(res, 200, result)
    return
  }

  throw httpError(404, '接口不存在')
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url)
      return
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = fs.readFileSync(UI_PATH, 'utf8')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(req.method === 'HEAD' ? undefined : html)
      return
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/editor.js') {
      const js = fs.readFileSync(path.join(__dirname, 'editor.js'), 'utf8')
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(req.method === 'HEAD' ? undefined : js)
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not found')
  } catch (err) {
    if (res.headersSent) {
      res.end()
      return
    }
    const status = err.status || 500
    sendJson(res, status, { error: err.message || String(err) })
  }
})

function listenWithRetry(port, host, attemptsLeft = 20) {
  let settled = false
  const detach = () => {
    server.removeListener('error', onError)
    server.removeListener('listening', onListening)
  }
  const retryNext = () => {
    detach()
    const next = () => {
      if (attemptsLeft > 0) {
        console.log(`端口 ${port} 不可用，尝试 ${port + 1} …`)
        listenWithRetry(port + 1, host, attemptsLeft - 1)
      } else {
        console.error('启动失败：找不到可用端口')
        process.exit(1)
      }
    }
    if (server.listening) server.close(next)
    else next()
  }
  const onError = err => {
    if (settled) return
    settled = true
    if (err.code === 'EADDRINUSE') { retryNext(); return }
    detach()
    console.error('启动失败：', err.message)
    process.exit(1)
  }
  const onListening = () => {
    // Windows 下可能与他进程“共享绑定”，用一次真实请求确认端口确实由本服务响应
    const probe = http.get({ host: '127.0.0.1', port, path: '/api/ping', timeout: 1500 }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => {
        if (settled) return
        settled = true
        let ok = false
        try { ok = JSON.parse(body).app === 'question-editor' } catch { /* not ours */ }
        if (!ok) { settled = false; retryNext(); return }
        detach()
        server.on('error', err => console.error('服务错误：', err.message))
        announce(port)
      })
    })
    probe.on('timeout', () => { probe.destroy(); if (!settled) { settled = true; retryNext() } })
    probe.on('error', () => { if (!settled) { settled = true; retryNext() } })
  }
  server.once('error', onError)
  server.once('listening', onListening)
  server.listen(port, host)
}

function announce(port) {
  const displayHost = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST
  const url = `http://${displayHost}:${port}`
  console.log(`\n题库编辑器已启动：${url}`)
  console.log(`数据目录：${DATA_DIR}`)
  console.log(`备份目录：${BACKUP_DIR}`)
  console.log('按 Ctrl+C 停止服务\n')
  if (args.open) {
    const cmd = process.platform === 'win32'
      ? `cmd /c start "" "${url}"`
      : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`
    exec(cmd, () => {})
  }
}

fs.mkdirSync(BACKUP_DIR, { recursive: true })
listenWithRetry(START_PORT, HOST)
