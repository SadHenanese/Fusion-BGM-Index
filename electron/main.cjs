const { app, BrowserWindow, ipcMain, shell, clipboard, dialog, Tray, Menu, nativeImage } = require('electron')
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const http = require('http')

const DEV = process.env.NODE_ENV === 'development'
const PORT = 8765
// 未打包时（含 NODE_ENV=production 直接 electron .）以项目根目录为准；
// 打包后 app.isPackaged 为 true，资源位于 process.resourcesPath。
const ROOT = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..')
const BACKEND_DIR = path.join(ROOT, 'backend')
// 系统拖拽时跟手的光标图标（Windows 也要求必须给 icon）
const DRAG_ICON = path.join(ROOT, 'assets', 'drag-icon.png')

let backendProcess = null
let mainWindow = null
let tray = null
let trayState = { playing: false, title: '' }
let watchdogTimer = null
let healthFailures = 0
let restartFailures = 0
let restarting = false

// 打包版把数据与日志放到用户目录：安装包不再携带开发机数据库，
// 也避免写入 Program Files 等无写权限的安装位置；开发时仍沿用 backend/data。
const USER_DATA = app.getPath('userData')
const DATA_DIR = app.isPackaged
  ? path.join(USER_DATA, 'data')
  : path.join(BACKEND_DIR, 'data')
const LOG_FILE = path.join(DATA_DIR, 'electron-launch.log')
const LOG_MAX_BYTES = 1024 * 1024
let logBytesSinceCheck = 0
function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}\n`
  // 只写 UTF-8 日志文件；cmd.exe 默认 GBK，中文写控制台会乱码
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    // 每写 32KB 检查一次体积，超过上限保留尾部一半，避免日志无限增长
    logBytesSinceCheck += Buffer.byteLength(line, 'utf8')
    if (logBytesSinceCheck >= 32 * 1024) {
      logBytesSinceCheck = 0
      let size = 0
      try { size = fs.statSync(LOG_FILE).size } catch { /* 首次写入无文件 */ }
      if (size > LOG_MAX_BYTES) {
        const data = fs.readFileSync(LOG_FILE)
        fs.writeFileSync(LOG_FILE, data.subarray(data.length - Math.floor(LOG_MAX_BYTES / 2)))
      }
    }
    fs.appendFileSync(LOG_FILE, line, 'utf8')
  } catch { /* ignore */ }
}
log('App start, DEV =', DEV, 'ROOT =', ROOT)

function pingBackend() {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: PORT, path: '/api/health', timeout: 2000 },
      (res) => { res.resume(); resolve(res.statusCode === 200) },
    )
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

// 只认真正装了后端依赖的解释器。WorkBuddy 内置 Python 会被升级/重置，
// 之前只判断文件存在，结果 uvicorn 丢失后连续 12 秒超时、窗口显示"无法连接本地服务"。
const REQUIRED_MODULES = 'import uvicorn, fastapi, httpx, aiosqlite'
function pythonHasDeps(candidate) {
  try {
    const args = candidate === 'py' ? ['-3', '-c', REQUIRED_MODULES] : ['-c', REQUIRED_MODULES]
    const r = require('child_process').spawnSync(candidate, args, {
      encoding: 'utf8', windowsHide: true, timeout: 5000,
    })
    return r.status === 0
  } catch { return false }
}

// 查找可用的 Python 解释器：优先级 显式指定 > 专用虚拟环境 > 环境变量 > 系统路径。
function findPython() {
  const home = process.env.USERPROFILE || process.env.HOME || ''
  const candidates = [
    process.env.BGM_PYTHON,
    process.env.PYTHON,
    // 专用虚拟环境，独立于 WorkBuddy 内置 Python，不会被其升级冲掉
    home && path.join(home, '.bgm-finder', 'venv', 'Scripts', 'python.exe'),
    home && path.join(home, '.bgm-finder', 'venv', 'bin', 'python'),
    process.env.PYTHON_HOME && path.join(process.env.PYTHON_HOME, 'python.exe'),
    // WorkBuddy 内置 Python（需通过依赖校验才使用）
    home && path.join(home, '.workbuddy-ai', 'binaries', 'python', 'versions', '3.13.12', 'python.exe'),
    home && path.join(home, '.workbuddy-ai', 'binaries', 'python', 'envs', 'default', 'python.exe'),
    // 系统常见位置
    'C:\\Python313\\python.exe',
    'C:\\Python312\\python.exe',
    'C:\\Python311\\python.exe',
    'python', 'python3', 'py',
  ].filter(Boolean)

  for (const c of candidates) {
    try {
      // 绝对路径：存在才试；命令名：用 where 检查是否可解析
      if (path.isAbsolute(c)) {
        if (!fs.existsSync(c)) continue
      } else {
        const r = require('child_process').spawnSync('where', [c], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
        if (r.status !== 0 || !r.stdout.trim()) continue
      }
      if (pythonHasDeps(c)) return c
      log('Python 缺少后端依赖，跳过:', c)
    } catch { /* 继续尝试下一个 */ }
  }
  return null
}

async function ensureBackend() {
  if (await pingBackend()) { log('Backend already running, reusing'); return true }
  const python = findPython()
  if (!python) {
    log('Backend 无法启动：未找到装有 fastapi/uvicorn/httpx/aiosqlite 的 Python')
    return false
  }
  const runScript = path.join(BACKEND_DIR, 'run.py')
  log('Starting backend:', python, runScript)
  if (!fs.existsSync(runScript)) {
    log('Backend entry not found:', runScript)
    return false
  }
  let exited = false
  let exitCode = null
  // 局部捕获本次 spawn 的进程：旧进程 exit 回调可能晚于新进程 spawn，
  // 那时不能把全局 backendProcess（已指向新进程）误清空，否则退出时杀不到后端。
  const proc = spawn(python, [runScript], {
    cwd: BACKEND_DIR,
    env: {
      ...process.env,
      BGM_ROOT: ROOT,
      BGM_PLATFORMS: path.join(ROOT, 'platforms.json'),
      BGM_DATA_DIR: process.env.BGM_DATA_DIR || DATA_DIR,
      PYTHONIOENCODING: 'utf-8',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  backendProcess = proc
  proc.stdout.on('data', (d) => log('[backend] ' + String(d).trim()))
  proc.stderr.on('data', (d) => log('[backend:err] ' + String(d).trim()))
  proc.on('error', (err) => { exited = true; log('Backend spawn error:', err.message) })
  proc.on('exit', (code) => {
    exited = true
    exitCode = code
    log('Backend exited, code =', code)
    if (backendProcess === proc) backendProcess = null
  })

  // 后端正常 1 秒内即可响应；此前固定等 12 秒，失败时窗口迟迟不出现。
  // 进程一旦已经退出就没必要再空等，直接失败并让看门狗按退避重试。
  for (let i = 0; i < 20; i++) {
    if (exited) { log('Backend exited during startup, code =', exitCode); return false }
    await new Promise((r) => setTimeout(r, 300))
    if (await pingBackend()) { log('Backend started OK'); return true }
  }
  log('Backend start timeout')
  return false
}

// 后端崩溃后自动拉起；启动失败时按指数退避重试，避免缺依赖时每 8 秒
// 疯狂重启、每次又空等十几秒，把界面拖死。
function scheduleWatchdog(delay) {
  if (watchdogTimer) clearTimeout(watchdogTimer)
  watchdogTimer = setTimeout(async () => {
    watchdogTimer = null
    if (app.isQuitting) return
    if (await pingBackend()) {
      healthFailures = 0
      restartFailures = 0
      scheduleWatchdog(4000)
      return
    }
    healthFailures += 1
    // 连续两次失败才重启：单次失败可能只是正在做重活、事件循环被占满
    if (healthFailures < 2) { scheduleWatchdog(4000); return }
    healthFailures = 0
    if (restarting) { scheduleWatchdog(4000); return }
    restarting = true
    log('Backend 无响应，自动重启后端')
    // 等旧进程真正退出再拉起：否则 kill 后端口尚未释放，ensureBackend 的
    // pingBackend() 可能误判"已在运行"而不 spawn，导致服务一直起不来。
    const old = backendProcess
    if (old && old.exitCode === null && old.signalCode === null) {
      try { old.kill() } catch { /* ignore */ }
      await new Promise((resolve) => {
        if (old.exitCode !== null || old.signalCode !== null) return resolve(true)
        old.once('exit', () => resolve(true))
        setTimeout(() => resolve(false), 3000)
      })
    }
    // 不在这里手动清空 backendProcess：旧进程的 exit 回调若晚于新进程 spawn，
    // 局部 proc 保护会确保它只清空自己；这里清空反而可能误伤新进程。
    const ok = await ensureBackend()
    restarting = false
    restartFailures = ok ? 0 : restartFailures + 1
    // 4s → 8s → 16s … 最长 60s；恢复正常后由上面的分支清零
    scheduleWatchdog(Math.min(4000 * Math.pow(2, restartFailures), 60000))
  }, delay)
}

function startBackendWatchdog() {
  if (!watchdogTimer) scheduleWatchdog(4000)
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 640,
    frame: false,
    backgroundColor: '#111113',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false, // 允许本地桌面应用加载平台封面与音频
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())

  const devUrl = 'http://127.0.0.1:5173'
  if (DEV) {
    mainWindow.loadURL(devUrl).catch((err) => console.error('[BGM Finder] 加载开发地址失败', err))
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  // 关窗即隐藏到托盘；只有托盘菜单的「退出」才真正结束进程
  mainWindow.on('close', (event) => {
    if (app.isQuitting) return
    event.preventDefault()
    mainWindow.hide()
  })
  mainWindow.on('closed', () => { mainWindow = null })
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) { createWindow(); return }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function sendPlayerCommand(command) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('player:command', command)
}

function refreshTrayMenu() {
  if (!tray) return
  const title = trayState.title
    ? (trayState.title.length > 26 ? trayState.title.slice(0, 25) + '…' : trayState.title)
    : '未在试听'
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: '显示 / 隐藏 BGM Finder',
      click: () => { if (mainWindow && mainWindow.isVisible()) mainWindow.hide(); else showMainWindow() },
    },
    { type: 'separator' },
    { label: trayState.playing ? '暂停试听' : '开始试听', click: () => sendPlayerCommand('toggle') },
    { label: '上一首', click: () => sendPlayerCommand('prev') },
    { label: '下一首', click: () => sendPlayerCommand('next') },
    { type: 'separator' },
    { label: title, enabled: false },
    { type: 'separator' },
    {
      label: '退出 BGM Finder',
      click: () => { app.isQuitting = true; app.quit() },
    },
  ]))
  tray.setToolTip(`BGM Finder · ${title}`)
}

function createTray() {
  const iconPath = path.join(ROOT, 'assets', 'icon.ico')
  const icon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
  tray = new Tray(icon)
  refreshTrayMenu()
  tray.on('double-click', showMainWindow)
}

ipcMain.on('tray:state', (_event, state) => {
  if (!state || typeof state !== 'object') return
  trayState = {
    playing: !!state.playing,
    title: typeof state.title === 'string' ? state.title : '',
  }
  refreshTrayMenu()
})

ipcMain.handle('window:minimize', () => mainWindow?.minimize())
ipcMain.handle('window:maximize', () => {
  if (!mainWindow) return
  if (mainWindow.isMaximized()) mainWindow.unmaximize()
  else mainWindow.maximize()
})
ipcMain.handle('window:close', () => mainWindow?.close())
ipcMain.handle('shell:openExternal', (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url)
})
ipcMain.handle('shell:showItem', (_event, filePath) => {
  if (typeof filePath === 'string' && fs.existsSync(filePath)) shell.showItemInFolder(filePath)
})
ipcMain.handle('dialog:openFile', async (_event, filters) => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: Array.isArray(filters) ? filters : [],
  })
  return res.canceled || !res.filePaths.length ? null : res.filePaths[0]
})
ipcMain.handle('clipboard:writeText', (_event, text) => {
  if (typeof text !== 'string' || !text) return false
  clipboard.writeText(text)
  return true
})

// ---- 检查更新：查询 GitHub Releases 最新版本，与本地版本比较 ----
const https = require('https')

/**
 * 读取更新源仓库（owner/repo）。优先级：环境变量 > package.json 的 updateRepo 字段。
 * 留空时返回 null，前端据此显示「未配置更新源」而不是当成网络错误。
 */
function resolveUpdateRepo() {
  const fromEnv = String(process.env.BGM_UPDATE_REPO || '').trim()
  let fromPkg = ''
  // 打包后 package.json 在 app.asar 内（app.getAppPath()），不在 resourcesPath 根；
  // 开发时两者一致。逐个尝试，避免安装版永远读到"未配置更新源"。
  for (const base of [app.getAppPath(), ROOT]) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8'))
      fromPkg = String(pkg.updateRepo || '').trim()
      if (fromPkg) break
    } catch { /* 该路径无 package.json，继续下一个 */ }
  }
  const raw = fromEnv || fromPkg
  if (!raw) return null
  // 允许填完整 URL，也允许 owner/repo
  const m = raw.match(/(?:github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i)
  if (!m || m[1] === 'owner' || m[2] === 'repo') return null
  return `${m[1]}/${m[2]}`
}

/** 把版本号里的数字段取出来做比较，忽略 v 前缀与预发布后缀。 */
function compareVersions(a, b) {
  const nums = (v) => String(v || '').replace(/^v/i, '').split(/[.+-]/)
    .map((x) => { const n = parseInt(x, 10); return Number.isFinite(n) ? n : 0 })
  const x = nums(a), y = nums(b)
  const len = Math.max(x.length, y.length)
  for (let i = 0; i < len; i++) {
    const d = (x[i] || 0) - (y[i] || 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  return 0
}

function httpsGetJson(url, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) return reject(new Error('重定向次数过多'))
    const req = https.get(url, {
      timeout: 8000,
      headers: {
        'User-Agent': `BGM-Finder/${app.getVersion()}`,
        Accept: 'application/vnd.github+json',
      },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        return resolve(httpsGetJson(res.headers.location, redirectCount + 1))
      }
      const chunks = []
      res.on('data', (c) => {
        chunks.push(c)
        if (Buffer.concat(chunks).length > 2 * 1024 * 1024) req.destroy(new Error('响应过大'))
      })
      res.on('end', () => {
        try {
          const body = Buffer.concat(chunks).toString('utf8')
          if (res.statusCode !== 200) {
            const err = new Error(`HTTP ${res.statusCode}`)
            err.statusCode = res.statusCode
            return reject(err)
          }
          resolve(JSON.parse(body))
        } catch (e) { reject(e) }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('请求超时')))
  })
}

ipcMain.handle('update:check', async () => {
  const repo = resolveUpdateRepo()
  if (!repo) {
    return { status: 'unconfigured', currentVersion: app.getVersion() }
  }
  try {
    const release = await httpsGetJson(`https://api.github.com/repos/${repo}/releases/latest`)
    const tag = String(release.tag_name || '').trim()
    const currentVersion = app.getVersion()
    if (!tag) throw new Error('发布信息缺少版本号')
    const cmp = compareVersions(tag, currentVersion)
    // 首条非空正文作为更新说明；GitHub Markdown 只保留纯文本展示，避免渲染 HTML
    const notes = String(release.body || '').replace(/\r\n/g, '\n').trim().slice(0, 800)
    return {
      status: cmp > 0 ? 'available' : 'up-to-date',
      currentVersion,
      latestVersion: tag,
      notes,
      url: typeof release.html_url === 'string' && /^https:\/\/github\.com\//i.test(release.html_url)
        ? release.html_url : `https://github.com/${repo}/releases`,
      publishedAt: String(release.published_at || release.created_at || ''),
    }
  } catch (e) {
    // 仓库存在但从未发布过版本时，releases/latest 返回 404。这不是网络错误，
    // 单独给出友好状态并附仓库 Releases 页，方便发布第一个版本后再来检查。
    if (e && e.statusCode === 404) {
      return {
        status: 'no-releases',
        currentVersion: app.getVersion(),
        url: `https://github.com/${repo}/releases`,
      }
    }
    return {
      status: 'error',
      currentVersion: app.getVersion(),
      reason: String(e && e.message ? e.message : e),
    }
  }
})

// 把列表里的曲目直接拖到桌面 / 文件夹 / 剪辑软件时间线。
// 文件必须先由后端抓到本地缓存，这里只负责发起系统级文件拖拽。
ipcMain.handle('drag:start', (event, payload) => {
  const raw = Array.isArray(payload?.files) ? payload.files : []
  const files = raw
    .filter((p) => typeof p === 'string' && path.isAbsolute(p) && fs.existsSync(p))
    .slice(0, 40)
  if (!files.length) return { ok: false, reason: 'no-file' }
  try {
    if (!fs.existsSync(DRAG_ICON)) log('drag icon missing:', DRAG_ICON)
    const startedAt = Date.now()
    log('startDrag begin:', files.length, 'file(s)')
    event.sender.startDrag({ file: files[0], files, icon: DRAG_ICON })
    log('startDrag end after', Date.now() - startedAt, 'ms')
    return { ok: true, count: files.length }
  } catch (err) {
    log('startDrag failed:', err && err.message)
    return { ok: false, reason: String(err && err.message) }
  }
})

// 桌面音乐播放器：允许程序化播放（用户点击曲目即视为授权），避免 Chromium 自动播放策略拦截
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

// 深色界面下 Windows 的 LCD 子像素抗锯齿会在小字号中文边缘生成彩色描边，
// 观感像"发虚/毛边"；统一改为灰度抗锯齿，字形边缘更干净。
if (process.platform === 'win32') app.commandLine.appendSwitch('disable-lcd-text')

// 单实例锁：重复双击启动时，新进程不另起一套（会与已有实例的后端端口/托盘冲突，
// 表现为"点了没反应、打不开"），而是让已有实例把窗口显示出来并退出。
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) showMainWindow()
  })

  app.whenReady().then(async () => {
    // activate 要在 await 之前注册：后端启动期间（最长十几秒）的激活事件不能丢
    app.on('activate', showMainWindow)
    // 先出窗口，再拉后端：后端失败时不再让用户对着空白界面干等 12 秒
    createWindow()
    createTray()
    startBackendWatchdog()
    restarting = true
    try { await ensureBackend() } finally { restarting = false }
  })

  // 托盘常驻：关闭窗口只是隐藏，进程继续提供试听控制
  app.on('window-all-closed', () => { /* 由托盘菜单「退出」结束进程 */ })

  app.on('before-quit', () => {
    app.isQuitting = true
    if (watchdogTimer) { clearTimeout(watchdogTimer); watchdogTimer = null }
    if (backendProcess && !backendProcess.killed) {
      try { backendProcess.kill() } catch { /* ignore */ }
    }
  })
}
