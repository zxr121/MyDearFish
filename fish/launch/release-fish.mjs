#!/usr/bin/env node
// 打版：本地先打 unsigned 安装包 → 推 fish-release 标签 → 等 CI 发布 → 下载安装包 → 对照 nightly.yml 校验 → 打成交付 zip（exe + SnowLuma 安装包 + 安装说明 + nightly.yml）。
// 常用：node fish/launch/release-fish.mjs [--tag <已有标签>] [--again] [--dry-run] [--out <目录>] [--timeout <分钟>] [--snowluma <zip>]
import { execFileSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { 打交付zip, 校验雪包, SHA256, SHA512 } from './delivery-zip.mjs'
import { 最后已知发行包, 发行镜像仓库, 发行包下载地址 } from '../plugins/dsh-qq-bridge/lib/snowluma-release.js'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const REMOTE = 'ssh'
const SLUG = 'zxr121/MyDearFish'
const PROXY = (process.env.FISH_RELEASE_PROXY || 'https://gh-proxy.com/').replace(/\/+$/u, '') + '/'
const WORKFLOW = `https://github.com/${SLUG}/actions/workflows/build-fish-exe.yml`
const DOWNLOADS = join(process.env.USERPROFILE || 'C:\\Users\\83726', 'Downloads')
const 桌面配置 = join(REPO, 'apps', 'desktop', '.env.windows')
const 本地产物目录 = join(REPO, 'apps', 'desktop', '.desktop-build', 'targets', 'win-x64', 'unsigned-artifacts')

const 参数 = { tag: '', again: false, dryRun: false, skipLocal: false, out: DOWNLOADS, timeoutMin: 60, snowluma: '' }
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--tag') 参数.tag = argv[++i] || ''
  else if (a === '--again') 参数.again = true
  else if (a === '--dry-run') 参数.dryRun = true
  else if (a === '--skip-local') 参数.skipLocal = true
  else if (a === '--out') 参数.out = resolve(argv[++i] || DOWNLOADS)
  else if (a === '--timeout') 参数.timeoutMin = Math.max(5, Number(argv[++i]) || 60)
  else if (a === '--snowluma') 参数.snowluma = resolve(argv[++i] || '')
  else if (a === '-h' || a === '--help') {
    console.log(`用法：node fish/launch/release-fish.mjs [选项]

默认先在本地打一版 unsigned exe，成功后才推 fish-release 标签、等 CI 发布。
  --tag <标签>     标签已经推过，只等发布、下载并校验（跳过本地打包）
  --again          这个提交已经打过版，仍要再打一版
  --dry-run        只预检并打印计划，不本地打包、不推标签
  --skip-local     跳过本地打包，直接推标签等 CI（本机没装 VS C++ Build Tools 时用）
  --out <目录>     安装包和交付 zip 的输出目录（默认 ${DOWNLOADS}）
  --timeout <分>   等 CI 的上限分钟数（默认 60）
  --snowluma <zip> 指定随包分发的 SnowLuma 安装包（默认找已核对的 v2.4.2，找不到就从镜像下载）`)
    process.exit(0)
  } else {
    console.error(`不认识的参数：${a}`)
    process.exit(2)
  }
}

const PATH键 = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH'
const 分隔符 = process.platform === 'win32' ? ';' : ':'
const git环境 = {
  ...process.env,
  [PATH键]: [dirname(process.execPath), join(REPO, 'node_modules', '.bin'), process.env[PATH键] || ''].join(分隔符),
}

let 进度行长度 = 0

function 时间() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

function 说(文 = '') {
  if (process.stdout.isTTY && 进度行长度) {
    process.stdout.write(`\r${' '.repeat(进度行长度)}\r`)
    进度行长度 = 0
  }
  console.log(`[${时间()}] ${文}`)
}

function 进度(文) {
  if (process.stdout.isTTY) {
    process.stdout.write(`\r${文.padEnd(进度行长度)}`)
    进度行长度 = 文.length
  } else {
    console.log(`[${时间()}] ${文}`)
  }
}

function 收尾() {
  if (process.stdout.isTTY && 进度行长度) {
    process.stdout.write('\n')
    进度行长度 = 0
  }
}

function 阶段(n, 总数, 名) {
  收尾()
  说(`━━ [${n}/${总数}] ${名} ━━`)
}

function 失败(文) {
  收尾()
  console.error(`\n打版中止：${文}`)
  process.exit(1)
}

function 睡(毫秒) {
  return new Promise((r) => setTimeout(r, 毫秒))
}

function MB(n) {
  return `${(n / 1048576).toFixed(1)} MB`
}

function 时钟(秒) {
  const s = Math.max(0, Math.round(秒))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}

function UTC日期() {
  const d = new Date()
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`
}

function git(args, { 静默 = true } = {}) {
  return execFileSync('git', args, {
    cwd: REPO,
    env: git环境,
    encoding: 'utf8',
    stdio: 静默 ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    timeout: 180000,
  })
}

function 远端标签(模式) {
  const 输出 = git(['ls-remote', '--tags', REMOTE, ...(模式 ? [模式] : [])])
  const 表 = new Map()
  for (const 行 of 输出.split('\n')) {
    const m = /^([0-9a-f]{40})\s+refs\/tags\/(.+)$/.exec(行.trim())
    if (!m) continue
    if (m[2].endsWith('^{}')) 表.set(m[2].slice(0, -3), m[1])
    else if (!表.has(m[2])) 表.set(m[2], m[1])
  }
  return 表
}

function 请求(url, { headers = {}, timeout = 30000, redirects = 10 } = {}) {
  return new Promise((resolve, reject) => {
    const go = (u, left) => {
      const mod = u.startsWith('https:') ? httpsGet : httpGet
      const req = mod(u, { headers: { 'User-Agent': 'mydearfish-release', Accept: '*/*', ...headers } }, (res) => {
        const { statusCode, headers: h } = res
        if ([301, 302, 303, 307, 308].includes(statusCode) && h.location && left > 0) {
          res.resume()
          return go(new URL(h.location, u).toString(), left - 1)
        }
        resolve({ res, url: u })
      })
      req.setTimeout(timeout, () => req.destroy(new Error('网络空闲超时')))
      req.on('error', reject)
    }
    go(url, redirects)
  })
}

async function 取文本(url, { timeout = 25000, 上限 = 4_000_000 } = {}) {
  const { res } = await 请求(url, { timeout })
  if (res.statusCode !== 200) {
    res.resume()
    throw new Error(`HTTP ${res.statusCode}`)
  }
  let 文本 = ''
  for await (const 块 of res) {
    文本 += 块
    if (文本.length > 上限) {
      res.destroy()
      break
    }
  }
  return 文本
}

async function 取小文件(url, 名) {
  let 最后错误 = null
  for (let i = 1; i <= 8; i++) {
    for (const 目标 of [url, PROXY + url]) {
      try {
        return await 取文本(目标)
      } catch (错误) {
        最后错误 = 错误
      }
    }
    说(`  ${名} 没取到（${最后错误?.message || '未知错误'}），第 ${i} 次重试`)
    await 睡(1200 * i)
  }
  throw 最后错误 || new Error(`${名} 取不到`)
}

function 解析nightly(文本, 文件名) {
  for (const 块 of 文本.split(/\n\s*-\s+/)) {
    if (!块.includes(文件名)) continue
    return {
      url: /url:\s*(\S+)/.exec(块)?.[1] || 文件名,
      sha: /sha512:\s*(\S+)/.exec(块)?.[1] || '',
      size: Number(/size:\s*(\d+)/.exec(块)?.[1] || 0),
    }
  }
  const 整段 = {
    url: /url:\s*(\S+)/.exec(文本)?.[1] || 文件名,
    sha: /sha512:\s*(\S+)/.exec(文本)?.[1] || '',
    size: Number(/size:\s*(\d+)/.exec(文本)?.[1] || 0),
  }
  return 整段
}

async function CI状态(tag) {
  try {
    const html = await 取文本(WORKFLOW, { timeout: 25000 })
    const 位置 = html.indexOf(`refs/tags/${tag}"`)
    if (位置 < 0) return null
    const 前 = html.slice(Math.max(0, 位置 - 3000), 位置)
    const 后 = html.slice(位置, 位置 + 4000)
    const 编号 = /"runNumber":(\d+)/.exec(前)?.[1] || /"runNumber":(\d+)/.exec(后)?.[1]
    const 种类 = /WORKFLOW_RUN_TIMING_KIND_([A-Z_]+)/.exec(后)?.[1]
    const 文案 = /"text":"([^"]+)"/.exec(后)?.[1]
    const 翻译 = { IN_PROGRESS: '构建中', QUEUED: '排队', REQUESTED: '排队', WAITING: '排队', COMPLETED: '已完成' }
    const 状态 = 翻译[种类] || 种类 || 文案 || ''
    if (!编号 && !状态) return null
    return { 编号, 状态, 种类: 种类 || '' }
  } catch {
    return null
  }
}

async function 下载安装包({ url, 文件, 大小, sha, 算法 = 'sha512', 出错 = 失败 }) {
  mkdirSync(参数.out, { recursive: true })
  const 摘要函数 = 算法 === 'sha256' ? SHA256 : SHA512
  const 摘要名 = 算法 === 'sha256' ? 'SHA-256' : 'SHA-512'
  const 目标 = join(参数.out, 文件)
  if (existsSync(目标)) {
    const 现有 = statSync(目标).size
    if (大小 && 现有 === 大小 && (await 摘要函数(目标)).toLowerCase() === String(sha).toLowerCase()) {
      说(`  已有安装包且校验一致：${目标}`)
      return 目标
    }
    说(`  已有安装包不完整或校验不符（${现有} 字节），重新下载`)
    unlinkSync(目标)
  }

  let 尝试 = 0
  let 走镜像 = false
  while (尝试 < 100) {
    尝试++
    const 已有 = existsSync(目标) ? statSync(目标).size : 0
    if (大小 && 已有 === 大小) break
    const 地址 = 走镜像 ? PROXY + url : url
    let 输出 = null
    try {
      const { res } = await 请求(地址, { headers: 已有 ? { Range: `bytes=${已有}-` } : {}, timeout: 45000 })
      const 码 = res.statusCode
      if (码 === 416) {
        res.resume()
        break
      }
      if (码 !== 200 && 码 !== 206) {
        res.resume()
        throw new Error(`HTTP ${码}`)
      }
      const 续传 = 码 === 206 && 已有 > 0
      if (码 === 200 && 已有 > 0) 说('  服务器没理会断点，从头下载')
      输出 = createWriteStream(目标, { flags: 续传 ? 'a' : 'w' })
      const 总量 = 大小 || Number(res.headers['content-length'] || 0) + (续传 ? 已有 : 0)
      let 已收 = 续传 ? 已有 : 0
      const 起点 = 已收
      const 开始 = Date.now()
      let 上次刷新 = 0
      const 显示 = () => {
        const 秒 = Math.max(0.001, (Date.now() - 开始) / 1000)
        const 速度 = (已收 - 起点) / 秒
        const 百分比 = 总量 ? (已收 / 总量) * 100 : 0
        const 剩余 = 速度 > 0 && 总量 > 已收 ? (总量 - 已收) / 速度 : 0
        进度(`  下载 ${MB(已收)} / ${总量 ? MB(总量) : '?'}  ${百分比.toFixed(1)}%  ${MB(速度)}/s  剩 ${时钟(剩余)}`)
      }
      await new Promise((resolve, reject) => {
        let 慢次数 = 0
        const 监控 = setInterval(() => {
          const 秒 = Math.max(0.001, (Date.now() - 开始) / 1000)
          const 均速 = (已收 - 起点) / 秒
          if (秒 > 15 && 均速 < 800 * 1024 && (!总量 || 已收 < 总量 * 0.98)) {
            慢次数++
            if (慢次数 >= 2) res.destroy(new Error('速度过慢'))
          } else {
            慢次数 = 0
          }
        }, 5000)
        const 清理 = () => clearInterval(监控)
        res.on('data', (块) => {
          已收 += 块.length
          const 现在 = Date.now()
          if (process.stdout.isTTY) 显示()
          else if (现在 - 上次刷新 >= 10000) {
            上次刷新 = 现在
            显示()
          }
        })
        res.on('error', (错误) => {
          清理()
          reject(错误)
        })
        输出.on('error', (错误) => {
          清理()
          reject(错误)
        })
        输出.on('finish', () => {
          清理()
          resolve()
        })
        res.pipe(输出)
      })
      显示()
      收尾()
      if (大小 && statSync(目标).size !== 大小) throw new Error(`大小不符（${statSync(目标).size} / ${大小}）`)
      break
    } catch (错误) {
      收尾()
      try {
        输出?.destroy()
      } catch {}
      if (尝试 >= 100) throw 错误
      const 现在 = existsSync(目标) ? statSync(目标).size : 0
      说(`  连接中断（${错误.message}），第 ${尝试} 次重试，已下 ${MB(现在)}`)
      if (错误.message === '速度过慢') {
        if (!走镜像) 说('  直连太慢，改走 gh-proxy.com 镜像')
        走镜像 = true
      } else if (!走镜像 && 尝试 % 4 === 0) {
        走镜像 = true
        说('  改走 gh-proxy.com 镜像')
      } else if (走镜像 && 尝试 % 6 === 0) {
        走镜像 = false
        说('  回到直连')
      }
      await 睡(Math.min(5000, 800 * 尝试))
    }
  }

  const 大小实际 = statSync(目标).size
  if (大小 && 大小实际 !== 大小) 出错(`安装包大小不符：${大小实际} 字节，期望 ${大小} 字节`)
  说(`  下载完成：${MB(大小实际)}`)
  进度(`  校验 ${摘要名} …`)
  收尾()
  const 实际 = await 摘要函数(目标)
  if (sha && 实际.toLowerCase() !== String(sha).toLowerCase()) {
    unlinkSync(目标)
    出错(`${摘要名} 不一致：\n  实际 ${实际}\n  期望 ${sha}`)
  }
  说(`  ${摘要名} 与清单一致`)
  return 目标
}

async function 准备雪包() {
  const 资产 = 最后已知发行包.资产
  const 期望 = { name: 资产.name, size: Number(资产.size), digest: 资产.digest }
  if (参数.snowluma) {
    const 雪 = await 校验雪包(参数.snowluma)
    说(`  SnowLuma 安装包：${参数.snowluma}（${MB(雪.大小)}）`)
    return { 路径: 参数.snowluma, ...雪 }
  }
  const 候选 = [
    join(参数.out, 资产.name),
    join('D:\\SnowLuma', 资产.name),
    join(DOWNLOADS, 资产.name),
  ]
  for (const 文件 of 候选) {
    if (!existsSync(文件)) continue
    try {
      const 雪 = await 校验雪包(文件, 期望)
      说(`  SnowLuma 安装包：${文件}（${MB(雪.大小)}）`)
      return { 路径: 文件, ...雪 }
    } catch (错误) {
      说(`  ${文件} 不可用：${错误.message}`)
    }
  }
  说(`  本地没有 ${资产.name}，从镜像下载…`)
  let 最后错误 = null
  for (const 镜像 of 发行镜像仓库) {
    try {
      const 文件 = await 下载安装包({
        url: 发行包下载地址(镜像.仓库, 最后已知发行包.标签, 资产.name),
        文件: 资产.name,
        大小: Number(资产.size),
        sha: String(资产.digest || '').replace(/^sha256:/i, ''),
        算法: 'sha256',
        出错: (文) => {
          throw new Error(文)
        },
      })
      const 雪 = await 校验雪包(文件, 期望)
      return { 路径: 文件, ...雪 }
    } catch (错误) {
      最后错误 = 错误
      说(`  ${镜像.仓库} 没下成：${错误.message}`)
    }
  }
  throw new Error(`SnowLuma 安装包没准备好：${最后错误?.message || '未知错误'}；可以用 --snowluma <zip> 指定本地包`)
}

function 源码插件版本() {
  const 目录 = join(REPO, 'fish', 'plugins')
  const 表 = new Map()
  for (const 名 of readdirSync(目录).sort()) {
    const 清单 = join(目录, 名, 'package.json')
    if (!existsSync(清单)) continue
    const pkg = JSON.parse(readFileSync(清单, 'utf8'))
    if (pkg.name && pkg.version) 表.set(pkg.name, pkg.version)
  }
  return 表
}

function 打印插件版本() {
  const 源码 = 源码插件版本()
  说(`源码插件：${[...源码].map(([名, 版本]) => `${名} ${版本}`).join(' · ')}`)
  const 根们 = [join(REPO, 'data', 'profiles')]
  if (process.env.DSH_HOME) 根们.push(join(process.env.DSH_HOME, 'profiles'))
  const 提醒 = []
  for (const 根 of [...new Set(根们)]) {
    if (!existsSync(根)) continue
    for (const 档 of readdirSync(根).sort()) {
      const 偏 = []
      for (const [名, 版本] of 源码) {
        const 清单 = join(根, 档, 'node_modules', 名, 'package.json')
        if (!existsSync(清单)) continue
        const 运行时 = JSON.parse(readFileSync(清单, 'utf8')).version
        偏.push(`${名} ${运行时}${运行时 === 版本 ? '' : `（源码 ${版本}）`}`)
        if (运行时 !== 版本) {
          提醒.push(`注意：${档} 里的 ${名} 是 ${运行时}，源码是 ${版本}；打版打包源码，但本机自测可能跑的是旧副本`)
        }
      }
      if (偏.length > 0) 说(`运行时 ${档}：${偏.join(' · ')}`)
    }
  }
  for (const 文 of 提醒) 说(文)
}

function 跑鱼测试() {
  说('跑大肥鱼测试（鱼脑、各插件冒烟、组合提示词快照）…')
  try {
    execFileSync(process.execPath, [join(REPO, 'scripts', 'test-fish.mjs')], {
      cwd: REPO,
      env: git环境,
      stdio: 'inherit',
      timeout: 10 * 60_000,
    })
  } catch {
    失败('大肥鱼测试没通过，先修好再打版。')
  }
}

/** 开发桌面端占着 .desktop-build/targets/win-x64/runtime；本地打包会重写它。 */
function 桌面端在跑() {
  if (process.platform !== 'win32') return false
  try {
    const 出 = execFileSync('powershell', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'electron.exe' -and $_.CommandLine -like '*MyDearFish*apps*desktop*' } | Measure-Object | Select-Object -ExpandProperty Count",
    ], { encoding: 'utf8', windowsHide: true, timeout: 15_000 })
    return Number(出.trim()) > 0
  } catch {
    return false
  }
}

/** 本地 unsigned 打包只读 .env.windows；缺文件时补一份能直接打的最小设置。 */
function 保证本地打包配置() {
  if (existsSync(桌面配置)) return
  mkdirSync(dirname(桌面配置), { recursive: true })
  writeFileSync(桌面配置, [
    'DSH_DESKTOP_APP_ID=com.mydearfish.desktop',
    `DSH_DESKTOP_UPDATE_FEED_URL=https://github.com/${SLUG}/releases/latest/download/`,
    `DSH_DESKTOP_UPDATE_DOWNLOAD_PAGE=https://github.com/${SLUG}/releases/latest`,
    'DSH_DESKTOP_WINDOWS_SIGNATURE_CACHE_CONCURRENCY=4',
    '',
  ].join('\n'))
  说('  已生成 apps/desktop/.env.windows（已 gitignore）')
}

/** 先在本机打一版 unsigned exe；失败就不推标签，免得 CI 先跑起来。 */
async function 本地打一版() {
  if (process.platform !== 'win32') 失败('本地打包只支持 Windows 主机。')
  if (桌面端在跑()) 失败('开发桌面端还在运行；先完全退出 DSH，再打版（本地打包会重写 .desktop-build/targets/win-x64/runtime）。')
  保证本地打包配置()
  const 开始 = Date.now()
  说('  跑 package:desktop:win:x64:unsigned（不签名，通常 15–30 分钟）…')
  // Windows 自带的 bsdtar 认得 D:\ 开头的归档路径；Git 的 GNU tar 会把盘符冒号当成远程主机。
  // GitHub 直连不稳时，Electron / electron-builder 的二进制走 npmmirror；环境变量可覆盖。
  const 打包环境 = {
    ...git环境,
    ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
    ELECTRON_BUILDER_BINARIES_MIRROR: process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/',
    ...(process.platform === 'win32'
      ? { [PATH键]: [join(process.env.SystemRoot || 'C:\\Windows', 'System32'), git环境[PATH键]].join(分隔符) }
      : {}),
  }
  try {
    execFileSync(process.execPath, [
      join(REPO, 'node_modules', 'pnpm', 'bin', 'pnpm.mjs'),
      'run', 'package:desktop:win:x64:unsigned', '--', '--build-version', 'auto',
    ], { cwd: REPO, env: 打包环境, stdio: 'inherit', timeout: 60 * 60_000 })
  } catch {
    失败('本地打包失败；没有推标签，也没有构建。')
  }
  const 新包 = readdirSync(本地产物目录)
    .filter((名) => 名.endsWith('-win-x64-unsigned.exe'))
    .map((名) => join(本地产物目录, 名))
    .filter((文件) => statSync(文件).isFile() && statSync(文件).mtimeMs >= 开始 - 60_000)
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  if (新包.length === 0) 失败(`本地打包结束但没找到新安装包：${本地产物目录}`)
  const 文件 = 新包[0]
  const 大小 = statSync(文件).size
  const sha = await SHA512(文件)
  return { 文件, 大小, sha }
}

async function 主流程() {
  说('打版开始')
  阶段(1, 8, '预检')
  const HEAD = git(['rev-parse', 'HEAD']).trim()
  const 短 = HEAD.slice(0, 7)
  const 分支 = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim()
  const 产品版本 = JSON.parse(readFileSync(join(REPO, 'apps', 'desktop', 'package.json'), 'utf8')).version
  说(`仓库 ${REPO}`)
  说(`HEAD ${短}（${分支}）· 产品版本 ${产品版本}`)
  if (!参数.tag) {
    if (git(['status', '--porcelain']).trim()) 失败('工作区有未提交改动，先提交或 stash 再打版。')
    说('工作区干净')
    打印插件版本()
    跑鱼测试()
  }
  说('读取远端标签（ssh）…')
  let 标签表 = 远端标签()
  说(`远端标签 ${标签表.size} 个`)

  let tag = 参数.tag
  let 本地包 = null
  if (tag) {
    if (!标签表.has(tag)) 失败(`远端没有标签 ${tag}`)
    const 指向 = 标签表.get(tag)
    if (指向 !== HEAD) 说(`注意：${tag} 指向 ${指向.slice(0, 7)}，不是当前 HEAD ${短}`)
    说('--tag 只等已发布的包，跳过本地打包')
  } else {
    const 已发布 = [...标签表].find(([名, sha]) => sha === HEAD && (名.startsWith('fish-release-') || 名.startsWith('v')))
    if (已发布 && !参数.again) {
      const 发布 = [...标签表].find(([名, sha]) => sha === HEAD && 名.startsWith('v'))?.[0]
      说(`这个提交已经打过版：${已发布[0]}${发布 ? `（${发布}）` : '（构建可能还在跑）'}`)
      说(`只等发布并下载：node fish/launch/release-fish.mjs --tag ${已发布[0]}`)
      return
    }
    const 本地 = new Set(git(['tag', '--list']).split('\n').filter(Boolean))
    const 今天 = `fish-release-${UTC日期()}`
    let 候选 = 今天
    for (let i = 2; 标签表.has(候选) || (本地.has(候选) && git(['rev-parse', `${候选}^{commit}`]).trim() !== HEAD); i++) {
      候选 = `${今天}-${i}`
    }
    tag = 候选
    说(`将打标签 ${tag} → ${短}`)
    if (参数.dryRun) {
      说('--dry-run：不本地打包、不推送，到此为止')
      return
    }
    阶段(2, 8, '本地打包')
    if (参数.skipLocal) {
      说('  按 --skip-local 跳过本地打包，直接推标签等 CI')
    } else {
      本地包 = await 本地打一版()
      说(`  本地安装包 ${本地包.文件}`)
      说(`  大小 ${本地包.大小.toLocaleString('en-US')} 字节（${MB(本地包.大小)}）`)
      说(`  SHA-512 ${本地包.sha}`)
    }
    if (!本地.has(tag)) git(['tag', tag])
    说('推送标签；pre-push 会先跑 typecheck（约 30 秒）')
    const 推送开始 = Date.now()
    git(['push', REMOTE, tag], { 静默: false })
    说(`标签已推送（${时钟((Date.now() - 推送开始) / 1000)}）`)
    标签表 = 远端标签(`fish-release-${UTC日期()}*`)
  }

  const 目标提交 = 标签表.get(tag) || HEAD
  if (参数.dryRun) {
    说(`--dry-run：${tag} → ${目标提交.slice(0, 7)}，不等待也不下载`)
    return
  }

  阶段(3, 8, '等 CI 构建')
  let 版本 = ''
  const 已有发布 = [...标签表].find(([名, sha]) => 名.startsWith('v') && sha === 目标提交)
  if (已有发布) 版本 = 已有发布[0].slice(1)
  if (!版本) {
    说(`构建通常 19–24 分钟；每 30 秒检查一次，最多等 ${参数.timeoutMin} 分钟`)
  }
  const 等待起点 = Date.now()
  const 截止 = 等待起点 + 参数.timeoutMin * 60000
  let 完成次数 = 0
  while (!版本) {
    if (Date.now() > 截止) {
      失败(`等了 ${参数.timeoutMin} 分钟还没发布，去看 ${WORKFLOW}`)
    }
    let 表 = new Map()
    try {
      表 = 远端标签('v*')
    } catch (错误) {
      说(`  读远端标签失败（${错误.message}），稍后重试`)
    }
    const 命中 = [...表].find(([名, sha]) => 名.startsWith('v') && sha === 目标提交)
    if (命中) {
      版本 = 命中[0].slice(1)
      break
    }
    const run = await CI状态(tag)
    完成次数 = run?.种类 === 'COMPLETED' ? 完成次数 + 1 : 0
    const 已等 = 时钟((Date.now() - 等待起点) / 1000)
    const 状态文 = run ? ` · Actions Run #${run.编号 || '?'} ${run.状态 || '运行中'}` : ''
    说(`  已等 ${已等}${状态文}`)
    if (完成次数 >= 2) 失败(`CI 已完成但没有发布，可能构建失败；去看 ${WORKFLOW}`)
    await 睡(30000)
  }
  说(`发布完成：v${版本}`)

  阶段(4, 8, '取 nightly.yml')
  const 安装包名 = `deepseek-harness-${版本}-win-x64-unsigned.exe`
  const 发布地址 = `https://github.com/${SLUG}/releases/download/v${版本}/${安装包名}`
  const nightly = await 取小文件(`https://github.com/${SLUG}/releases/download/v${版本}/nightly.yml`, 'nightly.yml')
  const 清单 = 解析nightly(nightly, 安装包名)
  if (!清单.sha || !清单.size) 失败(`nightly.yml 里没找到 ${安装包名} 的大小或 SHA-512`)
  说(`  安装包 ${basename(清单.url || 安装包名)} · ${MB(清单.size)}`)

  阶段(5, 8, '下载安装包')
  说(`  目标目录 ${参数.out}`)
  const 安装包 = await 下载安装包({ url: 发布地址, 文件: 安装包名, 大小: 清单.size, sha: 清单.sha })

  阶段(6, 8, '校验')
  const 实际大小 = statSync(安装包).size
  const 实际sha = await SHA512(安装包)
  if (实际大小 !== 清单.size || 实际sha !== 清单.sha) 失败('安装包与 nightly.yml 对不上')
  说(`  大小 ${实际大小.toLocaleString('en-US')} 字节`)
  说(`  SHA-512 ${实际sha}`)

  阶段(7, 8, '打交付 zip（含 SnowLuma 安装包）')
  let 雪 = null
  try {
    雪 = await 准备雪包()
  } catch (错误) {
    失败(`SnowLuma 安装包没准备好：${错误.message}`)
  }
  let 交付 = null
  try {
    交付 = await 打交付zip({ 输出目录: 参数.out, 版本, 安装包, 大小: 实际大小, sha: 实际sha, nightly, 雪包: 雪.路径 })
  } catch (错误) {
    说(`  安装包已经下载并校验：${安装包}`)
    失败(`交付 zip 没打成：${错误.message}`)
  }
  说(`  ${交付.文件}`)
  说(`  ${交付.大小.toLocaleString('en-US')} 字节（${MB(交付.大小)}）· SHA-512 ${交付.sha}`)
  说(`  内容：${交付.内容.join(' + ')}`)
  说(`  SnowLuma ${雪.名} · ${MB(雪.大小)} · SHA-256 ${雪.sha256}`)

  阶段(8, 8, '交付')
  说('──────────────────────────────')
  if (本地包) {
    说(`本地包    ${本地包.文件}`)
    说(`          ${本地包.大小.toLocaleString('en-US')} 字节（${MB(本地包.大小)}）· SHA-512 ${本地包.sha}`)
  }
  说(`版本      ${版本}`)
  说(`安装包    ${安装包}`)
  说(`大小      ${实际大小.toLocaleString('en-US')} 字节（${MB(实际大小)}）`)
  说(`SHA-512   ${实际sha}`)
  说(`交付包    ${交付.文件}`)
  说(`大小      ${交付.大小.toLocaleString('en-US')} 字节（${MB(交付.大小)}）`)
  说(`SHA-512   ${交付.sha}`)
  说(`校验文件  ${交付.文件}.sha512`)
  说(`内容      ${交付.内容.join(' + ')}`)
  说('交付包里含 SnowLuma 安装包；设置页「从本地 zip 安装」选同一个文件夹里的那个 zip。')
  说(`发布页    https://github.com/${SLUG}/releases/tag/v${版本}`)
  说('未签名：先在托盘完全退出旧版再安装；SmartScreen 点「更多信息 → 仍要运行」。')
  说('打版完成')
}

主流程().catch((错误) => 失败(错误?.stack || String(错误)))
