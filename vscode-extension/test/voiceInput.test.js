'use strict'

/**
 * Headless tests for voice input config and ASR request plumbing.
 *
 * Run from the repository root:
 *   node vscode-extension/test/voiceInput.test.js
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')

const {
  loadVoiceConfig,
  normalizeVoiceConfig,
  whisperEndpoint,
  transcribeViaApi,
  normalizeSpeechCulture,
  transcribeFile,
  resolveVoiceEngine,
  voiceNeedsDownload,
  hasSherpaModel,
  sherpaRuntimeLayout,
  normalizeSherpaLanguage,
  extractTarGz,
  ensureSherpaRuntime,
  ensureSherpaModel,
  buildRecordScript,
  pcmToWav,
  unixRecorderCandidates,
  createRecorder,
} = require('../src/voiceInput')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fool-voice-test-'))
}

function makeWav(dir) {
  const file = path.join(dir, 'input.wav')
  fs.writeFileSync(file, Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(60, 1)]))
  return file
}

function makeTar(files) {
  const chunks = []
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const header = Buffer.alloc(512, 0)
    header.write(name, 0, 100, 'utf8')
    header.write('0000644\0', 100, 8)
    header.write('0000000\0', 108, 8)
    header.write('0000000\0', 116, 8)
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12)
    header.write('00000000000\0', 136, 12)
    header.write('        ', 148, 8)
    header.write('0', 156, 1)
    header.write('ustar\0', 257, 6)
    header.write('00', 263, 2)
    let sum = 0
    for (const byte of header) sum += byte
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8)
    chunks.push(header)
    const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512, 0)
    data.copy(padded)
    chunks.push(padded)
  }
  chunks.push(Buffer.alloc(1024, 0))
  return Buffer.concat(chunks)
}

function fakeResponse(text, status = 200) {
  const buffer = Buffer.from(text)
  let sent = false
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: name =>
        String(name).toLowerCase() === 'content-length'
          ? String(buffer.length)
          : null,
    },
    body: {
      getReader() {
        return {
          async read() {
            if (sent) return { done: true, value: undefined }
            sent = true
            return { done: false, value: new Uint8Array(buffer) }
          },
        }
      },
    },
    async arrayBuffer() {
      return buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength,
      )
    },
    async text() {
      return text
    },
  }
}

test('missing voice.json is not an error', () => {
  const dir = tempDir()
  try {
    const config = loadVoiceConfig(dir)
    assert.strictEqual(config.asr, null)
    assert.strictEqual(config.language, '')
    assert.strictEqual(config.error, null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('malformed voice.json reports an error and falls back', () => {
  const dir = tempDir()
  try {
    fs.writeFileSync(path.join(dir, 'voice.json'), '{not json')
    const config = loadVoiceConfig(dir)
    assert.strictEqual(config.asr, null)
    assert.ok(config.error && config.error.includes('voice.json'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('voice.json asr block is normalized', () => {
  const dir = tempDir()
  try {
    fs.writeFileSync(
      path.join(dir, 'voice.json'),
      JSON.stringify({
        language: 'zh',
        asr: {
          baseUrl: 'https://api.openai.com/v1/',
          apiKey: 'sk-test',
          model: 'whisper-1',
        },
      }),
    )
    const config = loadVoiceConfig(dir)
    assert.strictEqual(config.error, null)
    assert.strictEqual(config.asr.baseUrl, 'https://api.openai.com/v1/')
    assert.strictEqual(config.asr.apiKey, 'sk-test')
    assert.strictEqual(config.asr.model, 'whisper-1')
    assert.strictEqual(config.asr.language, 'zh')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('incomplete asr block is ignored', () => {
  const config = normalizeVoiceConfig({ asr: { baseUrl: 'https://x.test/v1' } })
  assert.strictEqual(config.asr, null)
})

test('whisperEndpoint appends the transcription path once', () => {
  assert.strictEqual(
    whisperEndpoint('https://api.openai.com/v1/'),
    'https://api.openai.com/v1/audio/transcriptions',
  )
  assert.strictEqual(
    whisperEndpoint('https://api.openai.com/v1/audio/transcriptions'),
    'https://api.openai.com/v1/audio/transcriptions',
  )
  assert.throws(() => whisperEndpoint(''))
})

test('speech cultures default sensibly', () => {
  assert.strictEqual(normalizeSpeechCulture('zh'), 'zh-CN')
  assert.strictEqual(normalizeSpeechCulture('en'), 'en-US')
  assert.strictEqual(normalizeSpeechCulture('zh-CN'), 'zh-CN')
  assert.strictEqual(normalizeSpeechCulture(''), '')
})

test('transcribeViaApi posts multipart audio and returns text', async () => {
  const dir = tempDir()
  const wav = makeWav(dir)
  try {
    let captured
    const fetchImpl = async (url, init) => {
      captured = { url, init }
      return { ok: true, status: 200, text: async () => '{"text":" 你好 "}' }
    }
    const text = await transcribeViaApi(
      wav,
      {
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        model: 'whisper-1',
        language: 'zh',
      },
      { fetchImpl },
    )
    assert.strictEqual(text, '你好')
    assert.strictEqual(
      captured.url,
      'https://api.example.com/v1/audio/transcriptions',
    )
    assert.strictEqual(captured.init.method, 'POST')
    assert.strictEqual(
      captured.init.headers.Authorization,
      'Bearer sk-test',
    )
    assert.ok(captured.init.body instanceof FormData)
    assert.strictEqual(captured.init.body.get('model'), 'whisper-1')
    assert.strictEqual(captured.init.body.get('language'), 'zh')
    assert.strictEqual(captured.init.body.get('response_format'), 'json')
    const file = captured.init.body.get('file')
    assert.ok(file && file.name === 'audio.wav')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('transcribeViaApi surfaces HTTP errors', async () => {
  const dir = tempDir()
  const wav = makeWav(dir)
  try {
    const fetchImpl = async () => ({
      ok: false,
      status: 401,
      text: async () => '{"error":"bad key"}',
    })
    await assert.rejects(
      () =>
        transcribeViaApi(
          wav,
          { baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
          { fetchImpl },
        ),
      /401/,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('transcribeFile uses the configured API before the local engine', async () => {
  const dir = tempDir()
  const wav = makeWav(dir)
  try {
    let called = false
    const fetchImpl = async () => {
      called = true
      return { ok: true, status: 200, text: async () => '{"text":"ok"}' }
    }
    const text = await transcribeFile(
      wav,
      {
        asr: {
          baseUrl: 'https://x.test/v1',
          apiKey: 'k',
          model: 'm',
          language: 'zh',
        },
        language: 'zh',
      },
      { fetchImpl },
    )
    assert.strictEqual(text, 'ok')
    assert.strictEqual(called, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('transcribeFile without asr refuses non-Windows hosts', async () => {
  await assert.rejects(
    () => transcribeFile('missing.wav', { asr: null, language: '' }, { platform: 'linux' }),
    /Windows/,
  )
})

test('buildRecordScript embeds the escaped path and timeout', () => {
  const script = buildRecordScript({
    wavPath: "C:\\tmp\\it's.wav",
    stopPath: 'C:\\tmp\\stop',
    maxMs: 5000,
  })
  assert.ok(script.includes("C:\\tmp\\it''s.wav"))
  assert.ok(script.includes('AddMilliseconds(5000)'))
  assert.ok(script.includes('READY'))
  assert.ok(script.includes('OK'))
})

test('createRecorder rejects unsupported platforms without spawning', () => {
  assert.throws(() => createRecorder({ platform: 'darwin' }), /Windows 和 Linux/)
})

test('pcmToWav prepends a valid 16 kHz mono PCM header', () => {
  const pcm = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
  const wav = pcmToWav(pcm)
  assert.strictEqual(wav.length, 44 + pcm.length)
  assert.strictEqual(wav.toString('ascii', 0, 4), 'RIFF')
  assert.strictEqual(wav.readUInt32LE(4), 36 + pcm.length)
  assert.strictEqual(wav.toString('ascii', 8, 12), 'WAVE')
  assert.strictEqual(wav.readUInt16LE(20), 1)
  assert.strictEqual(wav.readUInt16LE(22), 1)
  assert.strictEqual(wav.readUInt32LE(24), 16000)
  assert.strictEqual(wav.readUInt16LE(34), 16)
  assert.strictEqual(wav.toString('ascii', 36, 40), 'data')
  assert.strictEqual(wav.readUInt32LE(40), pcm.length)
  assert.deepStrictEqual(wav.subarray(44), pcm)
})

test('linux recorder candidates prefer arecord then pipewire/pulse/ffmpeg', () => {
  const names = unixRecorderCandidates('linux').map(c => c.name)
  assert.deepStrictEqual(names, [
    'arecord',
    'pw-record',
    'parecord',
    'ffmpeg-pulse',
    'ffmpeg-alsa',
  ])
  assert.deepStrictEqual(unixRecorderCandidates('darwin'), [])
  const arecord = unixRecorderCandidates('linux')[0]
  assert.ok(arecord.args.includes('16000'))
  assert.ok(arecord.args.includes('S16_LE'))
})

test('linux recorder reports missing tools', async () => {
  const recorder = createRecorder({
    platform: 'linux',
    candidates: [
      { name: 'nope', command: 'definitely-not-a-real-recorder-abc', args: [] },
    ],
  })
  try {
    await assert.rejects(() => recorder.start(), /无法启动录音/)
  } finally {
    recorder.cleanup()
  }
})

test('linux recorder falls back to the next tool and wraps PCM into WAV', async () => {
  const script =
    'process.stdout.write(Buffer.alloc(3200, 7)); setInterval(() => {}, 1000)'
  const recorder = createRecorder({
    platform: 'linux',
    stopTimeoutMs: 500,
    candidates: [
      {
        name: 'missing',
        command: 'definitely-not-a-real-recorder-xyz',
        args: [],
      },
      { name: 'fake', command: process.execPath, args: ['-e', script] },
    ],
  })
  try {
    await recorder.start()
    await new Promise(resolve => setTimeout(resolve, 100))
    const wav = await recorder.stop()
    const data = fs.readFileSync(wav)
    assert.strictEqual(data.toString('ascii', 0, 4), 'RIFF')
    assert.strictEqual(data.toString('ascii', 8, 12), 'WAVE')
    assert.strictEqual(data.readUInt32LE(24), 16000)
    assert.strictEqual(data.length, 44 + 3200)
    assert.ok(data.subarray(44).every(byte => byte === 7))
  } finally {
    recorder.cleanup()
  }
})

test('voice config defaults sherpa paths under configHome', () => {
  const dir = tempDir()
  try {
    const config = loadVoiceConfig(dir)
    assert.strictEqual(config.engine, 'auto')
    assert.strictEqual(config.sherpa.modelDir, path.join(dir, 'voice', 'models', 'sense-voice'))
    assert.strictEqual(config.sherpa.runtimeDir, path.join(dir, 'voice', 'runtime'))
    assert.strictEqual(config.sherpa.download, true)
    assert.strictEqual(config.sherpa.numThreads, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('normalizeVoiceConfig keeps explicit sherpa paths and engine', () => {
  const config = normalizeVoiceConfig({
    engine: 'sherpa',
    language: 'zh-CN',
    sherpa: {
      model_dir: '~/models/sense',
      runtimeDir: 'C:/runtime',
      num_threads: 4,
      download: false,
    },
  })
  assert.strictEqual(config.engine, 'sherpa')
  assert.strictEqual(config.sherpa.language, 'zh-CN')
  assert.strictEqual(config.sherpa.numThreads, 4)
  assert.strictEqual(config.sherpa.download, false)
  assert.ok(config.sherpa.modelDir.endsWith(path.join('models', 'sense')))
  assert.strictEqual(config.sherpa.runtimeDir, 'C:/runtime')
  assert.strictEqual(normalizeVoiceConfig({ engine: 'bogus' }).engine, 'auto')
})

test('resolveVoiceEngine auto picks sherpa, whisper, or sapi', () => {
  const dir = tempDir()
  try {
    const configHome = path.join(dir, 'home')
    const options = { platform: 'win32', arch: 'x64' }
    const base = normalizeVoiceConfig({}, configHome)
    assert.strictEqual(resolveVoiceEngine(base, options), 'sherpa')
    assert.strictEqual(voiceNeedsDownload(base, options), true)

    const withAsr = normalizeVoiceConfig(
      { asr: { baseUrl: 'https://x.test/v1', apiKey: 'k' } },
      configHome,
    )
    assert.strictEqual(resolveVoiceEngine(withAsr, options), 'whisper')

    const noDownload = normalizeVoiceConfig(
      { sherpa: { download: false } },
      configHome,
    )
    assert.strictEqual(resolveVoiceEngine(noDownload, options), 'sapi')
    assert.strictEqual(voiceNeedsDownload(noDownload, options), false)

    const ready = normalizeVoiceConfig(
      {
        sherpa: {
          modelDir: path.join(dir, 'model'),
          runtimeDir: path.join(dir, 'runtime'),
        },
      },
      configHome,
    )
    fs.mkdirSync(ready.sherpa.modelDir, { recursive: true })
    fs.writeFileSync(path.join(ready.sherpa.modelDir, 'model.int8.onnx'), 'M')
    fs.writeFileSync(path.join(ready.sherpa.modelDir, 'tokens.txt'), 'T')
    const layout = sherpaRuntimeLayout(ready.sherpa.runtimeDir, 'win32', 'x64')
    fs.mkdirSync(path.dirname(layout.modulePath), { recursive: true })
    fs.mkdirSync(layout.platformDir, { recursive: true })
    fs.writeFileSync(layout.modulePath, 'J')
    fs.writeFileSync(layout.platformBinary, 'B')
    assert.strictEqual(resolveVoiceEngine(ready, options), 'sherpa')
    assert.strictEqual(voiceNeedsDownload(ready, options), false)
    assert.strictEqual(
      resolveVoiceEngine({ ...ready, engine: 'sapi' }, options),
      'sapi',
    )
    assert.strictEqual(
      resolveVoiceEngine({ ...ready, engine: 'whisper' }, options),
      'whisper',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('normalizeSherpaLanguage maps config languages', () => {
  assert.strictEqual(normalizeSherpaLanguage(''), 'auto')
  assert.strictEqual(normalizeSherpaLanguage('zh-CN'), 'zh')
  assert.strictEqual(normalizeSherpaLanguage('en-US'), 'en')
  assert.strictEqual(normalizeSherpaLanguage('yue-HK'), 'yue')
  assert.strictEqual(normalizeSherpaLanguage('fr'), 'auto')
})

test('extractTarGz unpacks package files and rejects traversal', () => {
  const dir = tempDir()
  try {
    const tgz = zlib.gzipSync(
      makeTar({
        'package/sherpa-onnx.js': 'module.exports = {}',
        'package/lib/x.js': 'x',
        '../evil.txt': 'nope',
      }),
    )
    extractTarGz(tgz, dir)
    assert.strictEqual(
      fs.readFileSync(path.join(dir, 'sherpa-onnx.js'), 'utf8'),
      'module.exports = {}',
    )
    assert.strictEqual(fs.readFileSync(path.join(dir, 'lib', 'x.js'), 'utf8'), 'x')
    assert.strictEqual(fs.existsSync(path.join(os.tmpdir(), 'evil.txt')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureSherpaModel downloads model and tokens when missing', async () => {
  const dir = tempDir()
  try {
    const sherpa = normalizeVoiceConfig({}, path.join(dir, 'home')).sherpa
    const requested = []
    const fetchImpl = async url => {
      requested.push(url)
      if (url.endsWith('model.int8.onnx')) return fakeResponse('MODELDATA')
      if (url.endsWith('tokens.txt')) return fakeResponse('tokens')
      throw new Error(`unexpected url ${url}`)
    }
    const prepared = await ensureSherpaModel(sherpa, { fetchImpl })
    assert.ok(prepared.modelPath.endsWith('model.int8.onnx'))
    assert.strictEqual(fs.readFileSync(prepared.modelPath, 'utf8'), 'MODELDATA')
    assert.strictEqual(fs.readFileSync(prepared.tokensPath, 'utf8'), 'tokens')
    assert.ok(requested.every(url => url.startsWith('https://hf-mirror.com/')))
    assert.strictEqual(hasSherpaModel(sherpa), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureSherpaRuntime downloads and extracts both packages', async () => {
  const dir = tempDir()
  try {
    const sherpa = normalizeVoiceConfig({}, path.join(dir, 'home')).sherpa
    const nodeTgz = zlib.gzipSync(
      makeTar({ 'package/sherpa-onnx.js': 'module.exports = {}' }),
    )
    const platformTgz = zlib.gzipSync(
      makeTar({ 'package/sherpa-onnx.node': 'BIN' }),
    )
    const fetchImpl = async url => {
      const body = url.includes('/sherpa-onnx-node/-/')
        ? nodeTgz
        : url.includes('/sherpa-onnx-win-x64/-/')
          ? platformTgz
          : null
      if (!body) throw new Error(`unexpected url ${url}`)
      return { ok: true, status: 200, arrayBuffer: async () => body }
    }
    const layout = await ensureSherpaRuntime(sherpa, {
      fetchImpl,
      platform: 'win32',
      arch: 'x64',
    })
    assert.strictEqual(fs.readFileSync(layout.modulePath, 'utf8'), 'module.exports = {}')
    assert.strictEqual(fs.readFileSync(layout.platformBinary, 'utf8'), 'BIN')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('transcribeFile runs sherpa with a ready runtime and model', async () => {
  const dir = tempDir()
  try {
    const config = normalizeVoiceConfig(
      {
        language: 'zh-CN',
        sherpa: {
          modelDir: path.join(dir, 'model'),
          runtimeDir: path.join(dir, 'runtime'),
          numThreads: 3,
        },
      },
      path.join(dir, 'home'),
    )
    fs.mkdirSync(config.sherpa.modelDir, { recursive: true })
    fs.writeFileSync(path.join(config.sherpa.modelDir, 'model.int8.onnx'), 'M')
    fs.writeFileSync(path.join(config.sherpa.modelDir, 'tokens.txt'), 'T')
    const layout = sherpaRuntimeLayout(config.sherpa.runtimeDir, 'win32', 'x64')
    fs.mkdirSync(path.dirname(layout.modulePath), { recursive: true })
    fs.mkdirSync(layout.platformDir, { recursive: true })
    fs.writeFileSync(layout.modulePath, 'J')
    fs.writeFileSync(layout.platformBinary, 'B')

    const calls = []
    const fakeLib = {
      OfflineRecognizer: class {
        constructor(cfg) {
          calls.push(cfg)
        }
        createStream() {
          return { acceptWaveform() {} }
        }
        async decodeAsync() {
          return { text: '你好世界' }
        }
      },
      readWave(file, enableExternalBuffer) {
        assert.strictEqual(file, 'fake.wav')
        assert.strictEqual(enableExternalBuffer, false)
        return { sampleRate: 16000, samples: new Float32Array(1) }
      },
    }
    const statuses = []
    const text = await transcribeFile('fake.wav', config, {
      platform: 'win32',
      arch: 'x64',
      onStatus: message => statuses.push(message),
      loadSherpaModule: modulePath => {
        assert.ok(modulePath.endsWith(path.join('sherpa-onnx-node', 'sherpa-onnx.js')))
        return fakeLib
      },
    })
    assert.strictEqual(text, '你好世界')
    assert.ok(statuses.includes('正在识别语音…'))
    assert.strictEqual(calls.length, 1)
    const modelConfig = calls[0].modelConfig
    assert.strictEqual(modelConfig.senseVoice.language, 'zh')
    assert.ok(modelConfig.senseVoice.model.endsWith('model.int8.onnx'))
    assert.ok(modelConfig.tokens.endsWith('tokens.txt'))
    assert.strictEqual(modelConfig.numThreads, 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

;(async () => {
  let failed = 0
  for (const { name, fn } of tests) {
    try {
      await fn()
      console.log(`ok - ${name}`)
    } catch (error) {
      failed += 1
      console.error(`not ok - ${name}`)
      console.error(error.stack)
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`)
  process.exit(failed === 0 ? 0 : 1)
})()
