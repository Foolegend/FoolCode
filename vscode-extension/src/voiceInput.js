'use strict'

/**
 * Voice input: record a WAV on the extension-host side and transcribe it.
 *
 * VS Code blocks `getUserMedia` inside extension webviews (the iframe carries
 * no `allow="microphone"` and the Electron permission handler denies it), so
 * the microphone is driven from the host process instead:
 *
 *   win32: PowerShell + WinMM MCI records 16 kHz mono PCM, then Windows
 *          Speech Recognition (System.Speech) transcribes it locally.
 *
 * If `<configHome>/voice.json` defines an `asr` block, that OpenAI-compatible
 * `/audio/transcriptions` endpoint is used instead (Whisper API and friends),
 * which is much more accurate than the built-in Windows recognizer:
 *
 *   {
 *     "language": "zh",
 *     "asr": {
 *       "baseUrl": "https://api.openai.com/v1",
 *       "apiKey": "sk-...",
 *       "model": "whisper-1"
 *     }
 *   }
 */

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')

const DEFAULT_MAX_RECORD_MS = 120 * 1000
const START_TIMEOUT_MS = 15 * 1000
const STOP_TIMEOUT_MS = 10 * 1000
const TRANSCRIBE_TIMEOUT_MS = 60 * 1000
const POWERSHELL = 'powershell.exe'

// Pinned sherpa-onnx-node runtime (N-API addon, prebuilt per platform).
const SHERPA_VERSION = '2.0.4'
const SHERPA_RUNTIME_REGISTRIES = [
  'https://registry.npmmirror.com',
  'https://registry.npmjs.org',
]
const SENSE_VOICE_REPO =
  'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09'
const SENSE_VOICE_MIRRORS = [
  `https://hf-mirror.com/${SENSE_VOICE_REPO}/resolve/main`,
  `https://huggingface.co/${SENSE_VOICE_REPO}/resolve/main`,
]

function expandHome(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(os.homedir(), raw.slice(2))
  }
  return raw
}

function isNonEmptyFile(file) {
  try {
    return fs.statSync(file).size > 0
  } catch {
    return false
  }
}

function defaultSherpaRuntimeDir(configHome) {
  return configHome ? path.join(configHome, 'voice', 'runtime') : ''
}

function defaultSherpaModelDir(configHome) {
  return configHome
    ? path.join(configHome, 'voice', 'models', 'sense-voice')
    : ''
}

function normalizeVoiceConfig(raw, configHome) {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const language = String(source.language || '').trim()
  const engineRaw = String(source.engine || 'auto').trim().toLowerCase()
  const engine = ['auto', 'sherpa', 'sapi', 'whisper'].includes(engineRaw)
    ? engineRaw
    : 'auto'
  const asrRaw =
    source.asr && typeof source.asr === 'object' && !Array.isArray(source.asr)
      ? source.asr
      : null
  let asr = null
  if (asrRaw) {
    const baseUrl = String(asrRaw.baseUrl || asrRaw.base_url || '').trim()
    const apiKey = String(asrRaw.apiKey || asrRaw.api_key || '').trim()
    if (baseUrl && apiKey) {
      asr = {
        baseUrl,
        apiKey,
        model: String(asrRaw.model || '').trim() || 'whisper-1',
        language:
          String(asrRaw.language || '').trim() || language.slice(0, 2),
      }
    }
  }
  const sherpaRaw =
    source.sherpa &&
    typeof source.sherpa === 'object' &&
    !Array.isArray(source.sherpa)
      ? source.sherpa
      : {}
  const threads = Number(sherpaRaw.numThreads || sherpaRaw.num_threads)
  const sherpa = {
    modelDir:
      expandHome(sherpaRaw.modelDir || sherpaRaw.model_dir) ||
      defaultSherpaModelDir(configHome),
    runtimeDir:
      expandHome(sherpaRaw.runtimeDir || sherpaRaw.runtime_dir) ||
      defaultSherpaRuntimeDir(configHome),
    language: String(sherpaRaw.language || '').trim() || language,
    numThreads:
      Number.isFinite(threads) && threads > 0 ? Math.floor(threads) : 2,
    modelUrl: String(sherpaRaw.modelUrl || sherpaRaw.model_url || '').trim(),
    tokensUrl: String(sherpaRaw.tokensUrl || sherpaRaw.tokens_url || '').trim(),
    registry: String(sherpaRaw.registry || '').trim(),
    download: sherpaRaw.download !== false,
  }
  return { asr, language, engine, sherpa }
}

function loadVoiceConfig(configHome) {
  const file = path.join(configHome, 'voice.json')
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return {
        ...normalizeVoiceConfig({}, configHome),
        error: null,
        file,
      }
    }
    return {
      ...normalizeVoiceConfig({}, configHome),
      error: `读取 ${file} 失败：${error && error.message ? error.message : error}`,
      file,
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ...normalizeVoiceConfig({}, configHome),
      error: `${file} 不是 JSON 对象。`,
      file,
    }
  }
  return { ...normalizeVoiceConfig(raw, configHome), error: null, file }
}

function whisperEndpoint(baseUrl) {
  const trimmed = String(baseUrl || '')
    .trim()
    .replace(/\/+$/, '')
  if (!trimmed) throw new Error('voice.json 的 asr.baseUrl 为空。')
  if (/\/audio\/transcriptions$/i.test(trimmed)) return trimmed
  return `${trimmed}/audio/transcriptions`
}

async function transcribeViaApi(wavPath, asr, options = {}) {
  const fetchImpl = options.fetchImpl || fetch
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前环境不支持 fetch。')
  }
  const bytes = await fs.promises.readFile(wavPath)
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'audio.wav')
  form.append('model', asr.model || 'whisper-1')
  if (asr.language) form.append('language', String(asr.language).slice(0, 2))
  form.append('response_format', 'json')
  const response = await fetchImpl(whisperEndpoint(asr.baseUrl), {
    method: 'POST',
    headers: { Authorization: `Bearer ${asr.apiKey}` },
    body: form,
  })
  const body = await response.text()
  if (!response.ok) {
    const detail = String(body || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200)
    throw new Error(`ASR 请求失败（${response.status}）${detail ? `：${detail}` : ''}`)
  }
  let parsed
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new Error('ASR 返回的不是 JSON。')
  }
  return String(parsed && parsed.text ? parsed.text : '').trim()
}

function normalizeSpeechCulture(language) {
  const raw = String(language || '').trim()
  if (!raw) return ''
  const lower = raw.toLowerCase()
  if (lower === 'zh') return 'zh-CN'
  if (lower === 'en') return 'en-US'
  return raw
}

function buildTranscribeScript(wavPath, culture) {
  const wav = String(wavPath).replace(/'/g, "''")
  const cultureLiteral = String(culture || '').replace(/'/g, "''")
  return `
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
try {
  $engine = $null
  $cultureName = '${cultureLiteral}'
  if ($cultureName -ne '') {
    try {
      $culture = [System.Globalization.CultureInfo]::GetCultureInfo($cultureName)
      $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($culture)
    } catch { $engine = $null }
  }
  if ($null -eq $engine) {
    $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new()
  }
  $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
  $engine.SetInputToWaveFile('${wav}')
  $texts = @()
  while ($true) {
    try { $result = $engine.Recognize() } catch { break }
    if ($null -eq $result) { break }
    $texts += $result.Text
  }
  $engine.Dispose()
  Write-Output ('TEXT:' + ($texts -join '|'))
} catch {
  Write-Output ('ERROR:' + $_.Exception.Message)
}
`
}

function runPowerShell(script, options = {}) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return spawn(
    options.powershellPath || POWERSHELL,
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encoded,
    ],
    {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
}

function collectChild(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {
        // already gone
      }
      reject(new Error('语音识别超时。'))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      stdout += chunk
    })
    child.stderr.on('data', chunk => {
      stderr += chunk
    })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`无法启动 PowerShell：${error.message}`))
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

async function transcribeLocal(wavPath, language, options = {}) {
  if ((options.platform || process.platform) !== 'win32') {
    throw new Error(
      'Windows 本地语音识别只支持 Windows；其他平台请在 voice.json 配置 asr 接口。',
    )
  }
  const culture = normalizeSpeechCulture(language)
  const child = runPowerShell(buildTranscribeScript(wavPath, culture), options)
  const result = await collectChild(child, TRANSCRIBE_TIMEOUT_MS)
  const lines = String(result.stdout || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  const errorLine = lines.find(line => line.startsWith('ERROR:'))
  if (errorLine) throw new Error(errorLine.slice(6).trim())
  const textLine = lines.find(line => line.startsWith('TEXT:'))
  if (!textLine) {
    const detail = String(result.stderr || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200)
    throw new Error(`本地语音识别失败${detail ? `：${detail}` : ''}`)
  }
  const parts = textLine
    .slice(5)
    .split('|')
    .map(part => part.trim())
    .filter(Boolean)
  if (parts.length === 0) return ''
  const cjk = /[\u3400-\u9fff]/.test(parts[0])
  return parts.join(cjk ? '' : ' ').trim()
}

function platformPackageName(platform, arch) {
  const plat = platform === 'win32' ? 'win' : platform
  return `sherpa-onnx-${plat}-${arch}`
}

function sherpaRuntimeLayout(runtimeDir, platform, arch) {
  const packageName = platformPackageName(platform, arch)
  const platformDir = path.join(runtimeDir, packageName)
  return {
    packageName,
    modulePath: path.join(runtimeDir, 'sherpa-onnx-node', 'sherpa-onnx.js'),
    platformDir,
    platformBinary: path.join(platformDir, 'sherpa-onnx.node'),
  }
}

function findSherpaModelFile(modelDir) {
  if (!modelDir) return ''
  const int8 = path.join(modelDir, 'model.int8.onnx')
  if (isNonEmptyFile(int8)) return int8
  const full = path.join(modelDir, 'model.onnx')
  if (isNonEmptyFile(full)) return full
  return ''
}

function hasSherpaModel(sherpa) {
  if (!sherpa || !sherpa.modelDir) return false
  return (
    Boolean(findSherpaModelFile(sherpa.modelDir)) &&
    isNonEmptyFile(path.join(sherpa.modelDir, 'tokens.txt'))
  )
}

function hasSherpaRuntime(sherpa, options = {}) {
  if (!sherpa || !sherpa.runtimeDir) return false
  const layout = sherpaRuntimeLayout(
    sherpa.runtimeDir,
    options.platform || process.platform,
    options.arch || process.arch,
  )
  return (
    isNonEmptyFile(layout.modulePath) &&
    isNonEmptyFile(layout.platformBinary)
  )
}

function resolveVoiceEngine(config, options = {}) {
  const source = config || {}
  const engine = String(source.engine || 'auto').toLowerCase()
  const sherpa = source.sherpa || null
  if (engine === 'whisper' || engine === 'sapi' || engine === 'sherpa') {
    return engine
  }
  if (sherpa && hasSherpaModel(sherpa) && hasSherpaRuntime(sherpa, options)) {
    return 'sherpa'
  }
  if (source.asr) return 'whisper'
  if (sherpa && sherpa.download) return 'sherpa'
  if ((options.platform || process.platform) === 'win32') return 'sapi'
  if (sherpa && sherpa.runtimeDir) return 'sherpa'
  return 'sapi'
}

function voiceNeedsDownload(config, options = {}) {
  const engine = resolveVoiceEngine(config, options)
  if (engine !== 'sherpa') return false
  const sherpa = config && config.sherpa
  if (!sherpa || !sherpa.download) return false
  return !hasSherpaModel(sherpa) || !hasSherpaRuntime(sherpa, options)
}

function formatMb(bytes) {
  return `${(Number(bytes || 0) / (1024 * 1024)).toFixed(1)} MB`
}

async function fetchBuffer(urls, options = {}) {
  const list = Array.isArray(urls) ? urls : [urls]
  const fetchImpl = options.fetchImpl || fetch
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前环境不支持 fetch。')
  }
  let lastError
  for (const url of list) {
    try {
      const response = await fetchImpl(url, { signal: options.signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      if (options.signal && options.signal.aborted) {
        throw new Error('已取消下载。')
      }
      lastError = error
    }
  }
  throw new Error(
    `下载失败：${lastError && lastError.message ? lastError.message : '未知错误'}`,
  )
}

async function downloadFile(urls, destPath, options = {}) {
  const list = Array.isArray(urls) ? urls : [urls]
  const fetchImpl = options.fetchImpl || fetch
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前环境不支持 fetch。')
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  const partPath = `${destPath}.part`
  let lastError
  for (const url of list) {
    let handle
    try {
      const response = await fetchImpl(url, { signal: options.signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const total =
        Number(
          response.headers && response.headers.get
            ? response.headers.get('content-length')
            : 0,
        ) || 0
      handle = await fs.promises.open(partPath, 'w')
      let loaded = 0
      let lastReportAt = 0
      const report = () => {
        if (typeof options.onProgress !== 'function') return
        const now = Date.now()
        if (now - lastReportAt < 150) return
        lastReportAt = now
        options.onProgress({ loaded, total, done: false })
      }
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          const chunk = Buffer.from(value)
          await handle.write(chunk)
          loaded += chunk.length
          report()
        }
      } else {
        const chunk = Buffer.from(await response.arrayBuffer())
        await handle.write(chunk)
        loaded += chunk.length
      }
      await handle.close()
      handle = undefined
      try {
        fs.rmSync(destPath, { force: true })
      } catch {
        // best effort
      }
      fs.renameSync(partPath, destPath)
      if (typeof options.onProgress === 'function') {
        options.onProgress({ loaded, total, done: true })
      }
      return
    } catch (error) {
      if (handle) {
        try {
          await handle.close()
        } catch {
          // best effort
        }
      }
      try {
        fs.rmSync(partPath, { force: true })
      } catch {
        // best effort
      }
      if (options.signal && options.signal.aborted) {
        throw new Error('已取消下载。')
      }
      lastError = error
    }
  }
  throw new Error(
    `下载失败：${lastError && lastError.message ? lastError.message : '未知错误'}`,
  )
}

function readTarString(buffer, start, length) {
  const slice = buffer.subarray(start, start + length)
  const end = slice.indexOf(0)
  return (end >= 0 ? slice.subarray(0, end) : slice)
    .toString('utf8')
    .trim()
}

/** Minimal ustar reader (pax/GNU long names included); extracts files under destDir. */
function extractTarGz(gzipped, destDir) {
  const tar = zlib.gunzipSync(gzipped)
  const root = path.resolve(destDir)
  fs.mkdirSync(root, { recursive: true })
  let offset = 0
  let pendingName = ''
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    let name = readTarString(header, 0, 100)
    const prefix = readTarString(header, 345, 155)
    if (prefix) name = `${prefix}/${name}`
    const rawSize = readTarString(header, 124, 12).replace(/\0.*$/, '')
    const size = parseInt(rawSize || '0', 8) || 0
    const typeFlag = String.fromCharCode(header[156] || 48)
    const dataStart = offset + 512
    const dataEnd = Math.min(dataStart + size, tar.length)
    const data = tar.subarray(dataStart, dataEnd)
    offset = dataStart + Math.ceil(size / 512) * 512
    if (typeFlag === 'x' || typeFlag === 'X') {
      const match = /\d+ path=([^\n]+)\n/.exec(data.toString('utf8'))
      if (match) pendingName = match[1]
      continue
    }
    if (typeFlag === 'L') {
      pendingName = data.toString('utf8').replace(/\0.*$/, '').trim()
      continue
    }
    if (pendingName) {
      name = pendingName
      pendingName = ''
    }
    let parts = name.split('/').filter(part => part && part !== '.')
    if (parts[0] === 'package') parts = parts.slice(1)
    if (parts.length === 0) continue
    if (parts.some(part => part === '..' || part.includes('\\'))) continue
    const target = path.resolve(root, ...parts)
    if (target !== root && !target.startsWith(root + path.sep)) continue
    if (typeFlag === '5') {
      fs.mkdirSync(target, { recursive: true })
      continue
    }
    if (typeFlag === '0' || typeFlag === '\0' || typeFlag === '7') {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, data)
    }
  }
}

async function ensureSherpaRuntime(sherpa, options = {}) {
  const platform = options.platform || process.platform
  const arch = options.arch || process.arch
  const layout = sherpaRuntimeLayout(sherpa.runtimeDir, platform, arch)
  if (
    isNonEmptyFile(layout.modulePath) &&
    isNonEmptyFile(layout.platformBinary)
  ) {
    return layout
  }
  if (!sherpa.download) {
    throw new Error(
      `缺少 sherpa 运行时（${layout.modulePath}）。请手动放置，或在 voice.json 中开启 sherpa.download。`,
    )
  }
  if (!sherpa.runtimeDir) throw new Error('voice.json 的 sherpa.runtimeDir 为空。')
  if (options.onStatus) options.onStatus('正在下载语音识别运行时…')
  const registries = sherpa.registry
    ? [sherpa.registry]
    : SHERPA_RUNTIME_REGISTRIES
  const packages = [
    {
      name: 'sherpa-onnx-node',
      dest: path.join(sherpa.runtimeDir, 'sherpa-onnx-node'),
    },
    { name: layout.packageName, dest: layout.platformDir },
  ]
  for (const pkg of packages) {
    const urls = registries.map(
      base =>
        `${String(base).replace(/\/+$/, '')}/${pkg.name}/-/${pkg.name}-${SHERPA_VERSION}.tgz`,
    )
    const tgz = await fetchBuffer(urls, options)
    fs.rmSync(pkg.dest, { recursive: true, force: true })
    extractTarGz(tgz, pkg.dest)
  }
  if (
    !isNonEmptyFile(layout.modulePath) ||
    !isNonEmptyFile(layout.platformBinary)
  ) {
    throw new Error('语音识别运行时文件不完整。')
  }
  return layout
}

async function ensureSherpaModel(sherpa, options = {}) {
  const tokensPath = path.join(sherpa.modelDir, 'tokens.txt')
  const existingModel = findSherpaModelFile(sherpa.modelDir)
  if (existingModel && isNonEmptyFile(tokensPath)) {
    return { modelPath: existingModel, tokensPath }
  }
  if (!sherpa.modelDir) throw new Error('voice.json 的 sherpa.modelDir 为空。')
  if (!sherpa.download) {
    throw new Error(
      `缺少 SenseVoice 模型文件（${sherpa.modelDir}）。请放置 model.int8.onnx 和 tokens.txt，或在 voice.json 中开启 sherpa.download。`,
    )
  }
  fs.mkdirSync(sherpa.modelDir, { recursive: true })
  const modelPath = path.join(sherpa.modelDir, 'model.int8.onnx')
  if (!existingModel) {
    const urls = sherpa.modelUrl
      ? [sherpa.modelUrl]
      : SENSE_VOICE_MIRRORS.map(base => `${base}/model.int8.onnx`)
    if (options.onStatus) options.onStatus('正在下载 SenseVoice 模型…')
    await downloadFile(urls, modelPath, {
      ...options,
      onProgress: info => {
        if (typeof options.onProgress !== 'function') return
        const percent =
          info.total > 0
            ? ` (${Math.round((info.loaded / info.total) * 100)}%)`
            : ''
        options.onProgress({
          ...info,
          message: `正在下载 SenseVoice 模型${percent} ${formatMb(info.loaded)} / ${formatMb(info.total)}`,
        })
      },
    })
  }
  if (!isNonEmptyFile(tokensPath)) {
    const urls = sherpa.tokensUrl
      ? [sherpa.tokensUrl]
      : SENSE_VOICE_MIRRORS.map(base => `${base}/tokens.txt`)
    if (options.onStatus) options.onStatus('正在下载 SenseVoice 词表…')
    await downloadFile(urls, tokensPath, options)
  }
  const model = findSherpaModelFile(sherpa.modelDir)
  if (!model || !isNonEmptyFile(tokensPath)) {
    throw new Error('语音模型文件不完整。')
  }
  return { modelPath: model, tokensPath }
}

async function ensureSherpa(sherpa, options = {}) {
  const layout = await ensureSherpaRuntime(sherpa, options)
  const files = await ensureSherpaModel(sherpa, options)
  return { ...layout, ...files }
}

function normalizeSherpaLanguage(language) {
  const raw = String(language || '').trim().toLowerCase()
  if (!raw) return 'auto'
  if (raw === 'zh' || raw.startsWith('zh-') || raw.startsWith('zh_')) return 'zh'
  if (raw === 'yue' || raw.startsWith('yue-') || raw.startsWith('yue_')) {
    return 'yue'
  }
  if (raw.startsWith('en')) return 'en'
  if (raw.startsWith('ja')) return 'ja'
  if (raw.startsWith('ko')) return 'ko'
  return 'auto'
}

async function transcribeSherpa(wavPath, sherpa, prepared, options = {}) {
  const loadModule =
    typeof options.loadSherpaModule === 'function'
      ? options.loadSherpaModule
      : modulePath => require(modulePath)
  const sherpaLib = loadModule(prepared.modulePath)
  const recognizer = new sherpaLib.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: {
        model: prepared.modelPath,
        language: normalizeSherpaLanguage(sherpa.language),
        useInverseTextNormalization: 1,
      },
      tokens: prepared.tokensPath,
      numThreads: Math.max(1, Math.min(8, Number(sherpa.numThreads) || 2)),
      provider: 'cpu',
      debug: 0,
    },
  })
  // Pass false so the addon copies samples into a normal V8 buffer; the default
  // external buffer trips Electron's V8 ("External buffers are not allowed").
  const wave = sherpaLib.readWave(wavPath, false)
  const stream = recognizer.createStream()
  stream.acceptWaveform(wave)
  let result
  if (typeof recognizer.decodeAsync === 'function') {
    result = await recognizer.decodeAsync(stream)
  } else {
    recognizer.decode(stream)
    result = recognizer.getResult(stream)
  }
  return String(result && result.text ? result.text : '').trim()
}

async function transcribeFile(wavPath, config, options = {}) {
  const source = config || {}
  const engine = resolveVoiceEngine(source, options)
  if (engine === 'whisper') {
    if (!source.asr) {
      throw new Error('voice.json 指定了 whisper 引擎，但缺少 asr 配置。')
    }
    return transcribeViaApi(wavPath, source.asr, options)
  }
  if (engine === 'sapi') {
    return transcribeLocal(wavPath, source.language, options)
  }
  const sherpa = source.sherpa || {}
  const prepared = await ensureSherpa(sherpa, options)
  if (options.onStatus) options.onStatus('正在识别语音…')
  return transcribeSherpa(wavPath, sherpa, prepared, options)
}

function buildRecordScript(options) {
  const wav = String(options.wavPath).replace(/'/g, "''")
  const stop = String(options.stopPath).replace(/'/g, "''")
  const maxMs = Math.max(
    1000,
    Number(options.maxMs) || DEFAULT_MAX_RECORD_MS,
  )
  return `
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition 'using System;
using System.Text;
using System.Runtime.InteropServices;
public static class FoolMci {
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
  public static extern int mciSendStringW(string cmd, StringBuilder ret, int len, IntPtr hwnd);
  public static int Send(string cmd) {
    var sb = new StringBuilder(256);
    return mciSendStringW(cmd, sb, 256, IntPtr.Zero);
  }
}'
$wav = '${wav}'
$stop = '${stop}'
$alias = 'foolrec'
$err = [FoolMci]::Send('open new type waveaudio alias ' + $alias)
if ($err -ne 0) { Write-Output ('ERROR:open:' + $err); exit 1 }
$err = [FoolMci]::Send('set ' + $alias + ' time format ms bitspersample 16 channels 1 samplespersec 16000 bytespersec 32000 alignment 2')
if ($err -ne 0) { [void][FoolMci]::Send('close ' + $alias); Write-Output ('ERROR:set:' + $err); exit 1 }
$err = [FoolMci]::Send('record ' + $alias)
if ($err -ne 0) { [void][FoolMci]::Send('close ' + $alias); Write-Output ('ERROR:record:' + $err); exit 1 }
Write-Output 'READY'
$deadline = [DateTime]::UtcNow.AddMilliseconds(${maxMs})
while (-not (Test-Path -LiteralPath $stop)) {
  if ([DateTime]::UtcNow -ge $deadline) { break }
  Start-Sleep -Milliseconds 100
}
[void][FoolMci]::Send('stop ' + $alias)
$escaped = $wav.Replace('"', '""')
$err = [FoolMci]::Send('save ' + $alias + ' "' + $escaped + '"')
[void][FoolMci]::Send('close ' + $alias)
if ($err -ne 0) { Write-Output ('ERROR:save:' + $err); exit 1 }
Write-Output 'OK'
`
}

function createWindowsRecorder(options = {}) {
  const maxMs =
    Number(options.maxMs) > 0 ? Number(options.maxMs) : DEFAULT_MAX_RECORD_MS
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fool-voice-'))
  const wavPath = path.join(dir, 'input.wav')
  const stopPath = path.join(dir, 'stop')
  let child = null
  let exitInfo = null
  let exitWaiters = []

  function cleanup() {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // best effort
    }
  }

  function kill() {
    if (!child || exitInfo) return
    try {
      child.kill()
    } catch {
      // already gone
    }
  }

  function start() {
    const script = buildRecordScript({ wavPath, stopPath, maxMs })
    child = runPowerShell(script, { powershellPath: options.powershellPath })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    return new Promise((resolve, reject) => {
      let settled = false
      const settle = (fn, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn(value)
      }
      const timer = setTimeout(() => {
        settle(reject, new Error('启动录音超时。'))
      }, START_TIMEOUT_MS)
      child.on('error', error => {
        settle(reject, new Error(`无法启动 PowerShell：${error.message}`))
      })
      child.stdout.on('data', chunk => {
        stdout += chunk
        if (stdout.includes('READY')) {
          settle(resolve)
          return
        }
        const errorMatch = /ERROR:([^\r\n]+)/.exec(stdout)
        if (errorMatch) settle(reject, new Error(errorMatch[1].trim()))
      })
      child.stderr.on('data', chunk => {
        stderr += chunk
      })
      child.on('close', code => {
        exitInfo = { code, stdout, stderr }
        for (const resolveExit of exitWaiters.splice(0)) resolveExit(exitInfo)
        if (!stdout.includes('READY')) {
          const detail = `${stderr} ${stdout}`.replace(/\s+/g, ' ').trim().slice(0, 200)
          settle(reject, new Error(`录音启动失败${detail ? `：${detail}` : ''}`))
        }
      })
    })
  }

  async function stop() {
    if (!child) throw new Error('录音尚未启动。')
    try {
      fs.writeFileSync(stopPath, 'stop')
    } catch {
      // the script may have already cleaned up
    }
    const result =
      exitInfo ||
      (await new Promise(resolve => {
        exitWaiters.push(resolve)
        setTimeout(() => {
          const index = exitWaiters.indexOf(resolve)
          if (index < 0) return
          exitWaiters.splice(index, 1)
          kill()
          resolve(null)
        }, STOP_TIMEOUT_MS)
      }))
    if (!result) throw new Error('结束录音超时。')
    const errorMatch = /ERROR:([^\r\n]+)/.exec(result.stdout)
    if (errorMatch) throw new Error(errorMatch[1].trim())
    if (result.code !== 0 || !result.stdout.includes('OK')) {
      const detail = String(result.stderr || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200)
      throw new Error(`录音失败${detail ? `：${detail}` : ''}`)
    }
    let size = 0
    try {
      size = fs.statSync(wavPath).size
    } catch {
      // missing file
    }
    if (size <= 44) throw new Error('没有录到音频。')
    return wavPath
  }

  function cancel() {
    kill()
    cleanup()
  }

  return { wavPath, start, stop, cancel, cleanup }
}

/** Wrap raw 16-bit PCM in a RIFF/WAVE header. */
function pcmToWav(pcm, options = {}) {
  const sampleRate = Number(options.sampleRate) || 16000
  const channels = Number(options.channels) || 1
  const bitsPerSample = Number(options.bitsPerSample) || 16
  const data = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm || [])
  const blockAlign = channels * (bitsPerSample / 8)
  const byteRate = sampleRate * blockAlign
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(blockAlign, 32)
  header.writeUInt16LE(bitsPerSample, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

function unixRecorderCandidates(platform) {
  if (platform !== 'linux') return []
  return [
    {
      name: 'arecord',
      command: 'arecord',
      args: ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', '16000', '-c', '1'],
    },
    {
      name: 'pw-record',
      command: 'pw-record',
      args: ['--format', 's16', '--rate', '16000', '--channels', '1', '-'],
    },
    {
      name: 'parecord',
      command: 'parecord',
      args: ['--raw', '--format=s16le', '--rate=16000', '--channels=1'],
    },
    {
      name: 'ffmpeg-pulse',
      command: 'ffmpeg',
      args: [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'pulse',
        '-i',
        'default',
        '-f',
        's16le',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-',
      ],
    },
    {
      name: 'ffmpeg-alsa',
      command: 'ffmpeg',
      args: [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'alsa',
        '-i',
        'default',
        '-f',
        's16le',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-',
      ],
    },
  ]
}

function createPosixRecorder(options = {}) {
  const platform = options.platform || process.platform
  const maxMs =
    Number(options.maxMs) > 0 ? Number(options.maxMs) : DEFAULT_MAX_RECORD_MS
  const stopTimeoutMs =
    Number(options.stopTimeoutMs) > 0
      ? Number(options.stopTimeoutMs)
      : STOP_TIMEOUT_MS
  const candidates = Array.isArray(options.candidates)
    ? options.candidates
    : unixRecorderCandidates(platform)
  if (candidates.length === 0) {
    throw new Error('语音输入目前只支持 Windows 和 Linux。')
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fool-voice-'))
  const wavPath = path.join(dir, 'input.wav')
  let child = null
  let chunks = []
  let exitInfo = null
  let exitWaiters = []
  let maxTimer = null
  let started = false

  function cleanup() {
    if (maxTimer) {
      clearTimeout(maxTimer)
      maxTimer = null
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // best effort
    }
  }

  function killProcess(signal) {
    if (!child || exitInfo) return
    try {
      child.kill(signal || 'SIGINT')
    } catch {
      // already gone
    }
  }

  function start() {
    return new Promise((resolve, reject) => {
      let settled = false
      let attempt = 0
      const errors = []
      const tryNext = () => {
        if (settled) return
        if (attempt >= candidates.length) {
          settled = true
          reject(
            new Error(
              `无法启动录音：${errors.join('；') || '没有可用的录音工具'}`,
            ),
          )
          return
        }
        const candidate = candidates[attempt++]
        const name = candidate.name || candidate.command
        let gotData = false
        let abandoned = false
        let stderr = ''
        let proc
        try {
          proc = spawn(candidate.command, candidate.args || [], {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        } catch (error) {
          errors.push(`${name}: ${error.message}`)
          tryNext()
          return
        }
        child = proc
        exitInfo = null
        const failAttempt = message => {
          if (settled || gotData || abandoned) return
          abandoned = true
          errors.push(`${name}: ${message}`)
          try {
            proc.kill()
          } catch {
            // already gone
          }
          if (child === proc) child = null
          tryNext()
        }
        const startTimer = setTimeout(() => failAttempt('等待音频超时'), START_TIMEOUT_MS)
        proc.on('error', error => {
          clearTimeout(startTimer)
          failAttempt(
            error && error.code === 'ENOENT' ? '未安装' : error.message,
          )
        })
        proc.stdout.on('data', chunk => {
          if (abandoned) return
          if (!gotData) {
            gotData = true
            started = true
            clearTimeout(startTimer)
            if (settled) return
            settled = true
            resolve()
            maxTimer = setTimeout(() => killProcess('SIGINT'), maxMs)
            if (maxTimer.unref) maxTimer.unref()
          }
          chunks.push(chunk)
        })
        proc.stderr.setEncoding('utf8')
        proc.stderr.on('data', text => {
          stderr += text
        })
        proc.on('close', code => {
          clearTimeout(startTimer)
          if (!gotData) {
            if (settled || abandoned) return
            const detail = stderr.replace(/\s+/g, ' ').trim().slice(0, 120)
            errors.push(`${name}: ${detail || `退出码 ${code}`}`)
            if (child === proc) child = null
            tryNext()
            return
          }
          const info = { code, stderr }
          if (child === proc) {
            exitInfo = info
            if (maxTimer) {
              clearTimeout(maxTimer)
              maxTimer = null
            }
            for (const resolveExit of exitWaiters.splice(0)) resolveExit(info)
          }
        })
      }
      tryNext()
    })
  }

  async function stop() {
    if (!started && !child) throw new Error('录音尚未启动。')
    if (!exitInfo && child) {
      killProcess('SIGINT')
      await new Promise(resolve => {
        let settled = false
        const finish = info => {
          if (settled) return
          settled = true
          clearTimeout(escalate)
          clearTimeout(force)
          resolve(info)
        }
        exitWaiters.push(finish)
        const escalate = setTimeout(() => {
          try {
            if (child) child.kill('SIGKILL')
          } catch {
            // already gone
          }
        }, stopTimeoutMs)
        const force = setTimeout(() => {
          const index = exitWaiters.indexOf(finish)
          if (index >= 0) exitWaiters.splice(index, 1)
          finish({ code: -1, stderr: '录音工具没有退出' })
        }, stopTimeoutMs + 2000)
      })
    }
    if (maxTimer) {
      clearTimeout(maxTimer)
      maxTimer = null
    }
    const pcm = Buffer.concat(chunks)
    if (pcm.length === 0) throw new Error('没有录到音频。')
    fs.writeFileSync(
      wavPath,
      pcmToWav(pcm, { sampleRate: 16000, channels: 1, bitsPerSample: 16 }),
    )
    return wavPath
  }

  function cancel() {
    killProcess('SIGINT')
    cleanup()
  }

  return { wavPath, start, stop, cancel, cleanup }
}

function createRecorder(options = {}) {
  const platform = options.platform || process.platform
  if (platform === 'win32') return createWindowsRecorder(options)
  if (platform === 'linux') return createPosixRecorder(options)
  throw new Error(
    '语音输入目前只支持 Windows 和 Linux（Linux 需要 arecord / pw-record / parecord / ffmpeg 之一）。',
  )
}

module.exports = {
  loadVoiceConfig,
  normalizeVoiceConfig,
  whisperEndpoint,
  transcribeViaApi,
  normalizeSpeechCulture,
  transcribeLocal,
  transcribeFile,
  resolveVoiceEngine,
  voiceNeedsDownload,
  hasSherpaModel,
  hasSherpaRuntime,
  platformPackageName,
  sherpaRuntimeLayout,
  normalizeSherpaLanguage,
  extractTarGz,
  ensureSherpaRuntime,
  ensureSherpaModel,
  transcribeSherpa,
  buildRecordScript,
  pcmToWav,
  unixRecorderCandidates,
  createPosixRecorder,
  createRecorder,
}
