#!/usr/bin/env bun
/**
 * Vendors the ripgrep binaries that the bundled FoolCode CLI expects.
 *
 * `src/utils/ripgrep.ts` resolves the builtin binary as
 *   <bundle dir>/vendor/ripgrep/<arch>-<platform>/rg[.exe]
 * and for the CLI shipped inside the VSIX the bundle dir is
 * `vscode-extension/bundled`, so the VSIX must carry
 *   vscode-extension/bundled/vendor/ripgrep/x64-win32/rg.exe
 * (and the equivalents for the other platforms). Without them every Grep /
 * Glob call fails with `ENOENT ... uv_spawn ... rg.exe`.
 *
 * Only x64-win32 and x64-linux are vendored for now. Directories for any
 * other platform are pruned, so on those hosts Grep/Glob needs a system `rg`
 * (USE_BUILTIN_RIPGREP=0).
 *
 * Binaries come from the upstream ripgrep releases, pinned to a version and
 * verified against the `.sha256` file published next to each asset.
 *
 *   bun vscode-extension/scripts/vendor-ripgrep.ts
 *   bun vscode-extension/scripts/vendor-ripgrep.ts --force
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, unzipSync } from 'fflate'

const RIPGREP_VERSION = '16.0.0'
const RELEASE_BASE = `https://github.com/BurntSushi/ripgrep/releases/download/${RIPGREP_VERSION}`

const scriptDir = dirname(fileURLToPath(import.meta.url))
const extensionDir = resolve(scriptDir, '..')
const vendorRoot = join(extensionDir, 'bundled', 'vendor', 'ripgrep')

const force = process.argv.slice(2).includes('--force')

if (!process.versions.bun) {
  console.error(
    'This script must be run with Bun (bun vscode-extension/scripts/vendor-ripgrep.ts).',
  )
  process.exit(1)
}

type Target = {
  /** Directory name `src/utils/ripgrep.ts` looks for. */
  dir: string
  /** Rust target triple of the upstream release asset. */
  triple: string
  archive: 'zip' | 'tar.gz'
  binary: string
}

// Linux uses the static musl builds so one VSIX works on glibc and musl alike.
const TARGETS: Target[] = [
  {
    dir: 'x64-win32',
    triple: 'x86_64-pc-windows-msvc',
    archive: 'zip',
    binary: 'rg.exe',
  },
  {
    dir: 'x64-linux',
    triple: 'x86_64-unknown-linux-musl',
    archive: 'tar.gz',
    binary: 'rg',
  },
]

function assetName(target: Target): string {
  return `ripgrep-${RIPGREP_VERSION}-${target.triple}.${target.archive}`
}

const DOWNLOAD_ATTEMPTS = 4

async function download(url: string): Promise<Uint8Array> {
  let lastError: unknown
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(120_000),
      })
      if (!response.ok) {
        throw new Error(`${url} -> HTTP ${response.status}`)
      }
      return new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      lastError = error
      // Release downloads are flaky on some networks; retry with backoff.
      if (attempt < DOWNLOAD_ATTEMPTS) {
        await Bun.sleep(attempt * 2_000)
      }
    }
  }
  throw new Error(
    `failed to download ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  )
}

async function verifyChecksum(
  archive: Uint8Array,
  asset: string,
): Promise<void> {
  const text = new TextDecoder().decode(
    await download(`${RELEASE_BASE}/${asset}.sha256`),
  )
  // Upstream ships two shapes: `<hash>  <file>` for most assets and CertUtil
  // output (`SHA256 hash of <file>:` / `<hash>`) for the Windows ones.
  const expected = text.match(/\b[0-9a-f]{64}\b/i)?.[0].toLowerCase()
  if (!expected) {
    throw new Error(`no sha256 hash found in ${asset}.sha256`)
  }
  const actual = createHash('sha256').update(archive).digest('hex')
  if (expected !== actual) {
    throw new Error(
      `checksum mismatch for ${asset}: expected ${expected}, got ${actual}`,
    )
  }
}

function extractFromZip(archive: Uint8Array, binary: string): Uint8Array {
  for (const [name, contents] of Object.entries(unzipSync(archive))) {
    // Directory entries come back empty; only real files carry the binary.
    if (basename(name) === binary && contents.length > 0) {
      return contents
    }
  }
  throw new Error(`no ${binary} inside the zip archive`)
}

function tarField(block: Uint8Array, start: number, length: number): string {
  const raw = block.subarray(start, start + length)
  const end = raw.indexOf(0)
  return new TextDecoder()
    .decode(end === -1 ? raw : raw.subarray(0, end))
    .trim()
}

function extractFromTar(archive: Uint8Array, binary: string): Uint8Array {
  let offset = 0
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512)
    const name = tarField(header, 0, 100)
    // An all-zero block marks the end of the archive.
    if (name === '') break
    const prefix = tarField(header, 345, 155)
    const size = Number.parseInt(tarField(header, 124, 12) || '0', 8)
    const typeflag = header[156] === 0 ? '0' : String.fromCharCode(header[156])
    const bodyStart = offset + 512
    const path = prefix ? `${prefix}/${name}` : name
    // '0' is a regular file, '7' a contiguous one; everything else (pax
    // headers, directories, links) is skipped by advancing past its body.
    if (
      (typeflag === '0' || typeflag === '7') &&
      basename(path) === binary &&
      size > 0
    ) {
      return archive.subarray(bodyStart, bodyStart + size)
    }
    offset = bodyStart + Math.ceil(size / 512) * 512
  }
  throw new Error(`no ${binary} inside the tar archive`)
}

function megabytes(bytes: Uint8Array): string {
  return (bytes.length / 1024 / 1024).toFixed(2)
}

try {
  console.log(`Vendoring ripgrep ${RIPGREP_VERSION} into ${vendorRoot}`)

  // Drop platform directories left over from earlier runs so the VSIX only
  // carries the targets above.
  mkdirSync(vendorRoot, { recursive: true })
  const wanted = new Set(TARGETS.map(target => target.dir))
  for (const entry of readdirSync(vendorRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && !wanted.has(entry.name)) {
      rmSync(join(vendorRoot, entry.name), { recursive: true, force: true })
      console.log(`  pruned  ${entry.name}`)
    }
  }

  for (const target of TARGETS) {
    const outPath = join(vendorRoot, target.dir, target.binary)
    if (!force && existsSync(outPath) && statSync(outPath).size > 0) {
      console.log(`  cached   ${target.dir}/${target.binary}`)
      continue
    }

    const asset = assetName(target)
    const archive = await download(`${RELEASE_BASE}/${asset}`)
    await verifyChecksum(archive, asset)
    const binary =
      target.archive === 'zip'
        ? extractFromZip(archive, target.binary)
        : extractFromTar(gunzipSync(archive), target.binary)

    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, binary)
    try {
      // Windows ignores the mode, but a VSIX built there still needs the
      // executable bit when it is unpacked on Linux/macOS.
      chmodSync(outPath, 0o755)
    } catch {
      // Best effort: some filesystems reject chmod.
    }
    console.log(
      `  vendored ${target.dir}/${target.binary} (${megabytes(binary)} MB)`,
    )
  }

  // The host binary is the one we can actually run, so make sure it works.
  const hostDir = `${process.arch}-${process.platform}`
  const hostPath = join(
    vendorRoot,
    hostDir,
    process.platform === 'win32' ? 'rg.exe' : 'rg',
  )
  if (!wanted.has(hostDir)) {
    console.log(`  host     ${hostDir}: not vendored, skipping probe`)
  } else {
    const probe = spawnSync(hostPath, ['--version'], { encoding: 'utf8' })
    if (probe.status !== 0 || !probe.stdout?.startsWith('ripgrep ')) {
      throw new Error(
        `${hostPath} did not run: ${probe.error?.message ?? probe.stderr ?? `exit ${probe.status}`}`,
      )
    }
    console.log(`  host     ${hostDir}: ${probe.stdout.split('\n')[0]}`)
  }
} catch (error) {
  console.error(
    `\n[vendor-ripgrep] ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exit(1)
}
