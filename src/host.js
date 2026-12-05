import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import {
  buildAgyArgs,
  extractPromptText,
  limitDiagnostic,
  normalizeConfig,
} from './shared.js'

const STRIPPED_ENV_KEYS = [
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_PROJECT_ID',
]

export const NO_START_CAPABILITIES = Object.freeze({
  agentOptions: false,
  agentPreset: false,
  outputSchema: false,
  depthLimit: false,
})

function isExecutable(filePath) {
  try {
    if (!statSync(filePath).isFile()) return false
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function assertUsableCwd(prefix, cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) {
    throw new Error(`${prefix}: child cwd must be an absolute path: ${cwd}`)
  }
  try {
    if (!statSync(cwd).isDirectory()) throw new Error('not a directory')
    accessSync(cwd, constants.X_OK)
  } catch {
    throw new Error(`${prefix}: child cwd is not an accessible directory: ${cwd}`)
  }
}

export function resolveBinary(binary, env = process.env) {
  const raw = typeof binary === 'string' && binary.trim() ? binary.trim() : 'agy'
  if (raw.startsWith('~/')) return join(homedir(), raw.slice(2))
  if (raw.includes('/')) return raw
  for (const dir of (env?.PATH || '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, raw)
    if (isExecutable(candidate)) return candidate
  }
  if (raw === 'agy') {
    const fallback = join(homedir(), '.local', 'bin', 'agy')
    if (isExecutable(fallback)) return fallback
  }
  return raw
}

export function buildChildEnv(extraEnv = {}, baseEnv = process.env) {
  const env = { ...baseEnv, ...extraEnv, NO_COLOR: '1', TERM: 'dumb' }
  for (const key of STRIPPED_ENV_KEYS) delete env[key]
  return env
}

function toOutputBlocks(text) {
  const trimmed = text.trim()
  return trimmed ? [{ type: 'text', text: trimmed }] : []
}

export function createAntigravityProvider(rawConfig, options = {}) {
  const cfg = normalizeConfig(rawConfig)
  const spawnFn = typeof options === 'function' ? options : (options.spawn || spawn)
  const onError = typeof options === 'object' && options ? options.onError : undefined

  return {
    name: cfg.providerName,
    capabilities: NO_START_CAPABILITIES,
    inheritsParentContext: false,
    async start(request) {
      try {
        assertUsableCwd('subagent-antigravity', request.cwd)
      } catch (err) {
        if (request.signal?.aborted) {
          throw new Error('subagent-antigravity: request was aborted before startup')
        }
        throw err
      }
      if (request.signal?.aborted) {
        throw new Error('subagent-antigravity: request was aborted before startup')
      }

      const prompt = extractPromptText(request.prompt)
      if (!prompt) {
        throw new Error('subagent-antigravity: prompt must contain non-empty text')
      }

      const env = buildChildEnv(cfg.env)
      const bin = resolveBinary('agy', env)
      const args = buildAgyArgs(cfg, prompt)
      const child = spawnFn(bin, args, {
        cwd: request.cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      let stdout = ''
      let stderr = ''
      let cancelled = false
      let exited = false
      let killTimer = null
      let disposal = null

      child.stdout?.setEncoding?.('utf8')
      child.stderr?.setEncoding?.('utf8')
      child.stdout?.on('data', (chunk) => { stdout += String(chunk) })
      child.stderr?.on('data', (chunk) => { stderr += String(chunk) })

      let resolveExit
      const exitPromise = new Promise((resolve) => { resolveExit = resolve })

      const terminate = () => {
        if (exited) return
        try { child.kill('SIGTERM') } catch { /* already dead */ }
        if (!killTimer) {
          killTimer = setTimeout(() => {
            if (!exited) {
              try { child.kill('SIGKILL') } catch { /* already dead */ }
            }
          }, cfg.disposeGraceMs)
          killTimer.unref?.()
        }
      }

      const onAbort = () => {
        cancelled = true
        terminate()
      }
      request.signal?.addEventListener?.('abort', onAbort, { once: true })

      const result = new Promise((resolve) => {
        let settled = false
        const finish = (outcome) => {
          if (settled) return
          settled = true
          exited = true
          if (killTimer) { clearTimeout(killTimer); killTimer = null }
          request.signal?.removeEventListener?.('abort', onAbort)
          resolveExit()
          resolve(outcome)
        }

        child.on('error', (err) => {
          if (cancelled) {
            finish({ output: toOutputBlocks(stdout), stopReason: 'aborted' })
            return
          }
          const detail = err?.code === 'ENOENT'
            ? `Antigravity CLI "${bin}" not found. Install agy and ensure it is on PATH.`
            : (err instanceof Error ? err.message : String(err))
          onError?.(detail, 'error')
          finish({
            output: toOutputBlocks(stdout),
            diagnostic: limitDiagnostic(stderr ? `${detail}\n${stderr}` : detail),
            stopReason: 'error',
          })
        })

        child.on('close', (code, signal) => {
          if (cancelled) {
            finish({ output: toOutputBlocks(stdout), stopReason: 'aborted' })
            return
          }
          if (code === 0) {
            finish({ output: toOutputBlocks(stdout), stopReason: 'completed' })
            return
          }
          const reason = signal ? `agy exited on signal ${signal}` : `agy exited with code ${code}`
          onError?.(reason, 'error')
          finish({
            output: toOutputBlocks(stdout),
            diagnostic: limitDiagnostic(stderr ? `${reason}\n${stderr}` : reason),
            stopReason: 'error',
          })
        })
      })

      return {
        id: randomUUID(),
        result,
        dispose() {
          if (disposal) return disposal
          cancelled = true
          request.signal?.removeEventListener?.('abort', onAbort)
          terminate()
          disposal = exitPromise
          return disposal
        },
      }
    },
  }
}
