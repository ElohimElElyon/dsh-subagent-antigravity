export const PLUGIN_NAME = 'subagent-antigravity'
export const DEFAULT_PROVIDER_NAME = 'antigravity'
export const DEFAULT_DISPOSE_GRACE_MS = 3000
export const MAX_TIMER_DELAY_MS = 2147483647

export const PERMISSION_MODES = Object.freeze(['auto', 'accept-edits', 'plan', 'bypassPermissions'])

const VALID_MODES = new Set(PERMISSION_MODES)

export function normalizeConfig(raw) {
  const s = raw && typeof raw === 'object' ? raw : {}
  const providerName = typeof s.providerName === 'string' && s.providerName.trim()
    ? s.providerName.trim()
    : DEFAULT_PROVIDER_NAME
  const model = typeof s.model === 'string' && s.model.trim() ? s.model.trim() : undefined
  const env = s.env && typeof s.env === 'object' && !Array.isArray(s.env) ? s.env : {}
  const permissionMode = typeof s.permissionMode === 'string' && VALID_MODES.has(s.permissionMode)
    ? s.permissionMode
    : 'auto'
  const grace = Number(s.disposeGraceMs)
  const disposeGraceMs = Number.isFinite(grace) && grace > 0 ? grace : DEFAULT_DISPOSE_GRACE_MS
  return { providerName, model, env, permissionMode, disposeGraceMs }
}

export function extractPromptText(blocks) {
  if (typeof blocks === 'string') return blocks.trim()
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string' && b.text.trim())
    .map((b) => b.text)
    .join('\n\n')
    .trim()
}

export function buildAgyArgs(config, prompt) {
  const cfg = normalizeConfig(config)
  const args = ['--output-format', 'text']
  if (cfg.model) args.push('--model', cfg.model)
  if (cfg.permissionMode === 'bypassPermissions') args.push('--dangerously-skip-permissions')
  else args.push('--mode', cfg.permissionMode)
  args.push('--print', prompt)
  return args
}

export function limitDiagnostic(text, maxBytes = 4096) {
  if (typeof text !== 'string' || !text.trim()) return undefined
  const clean = text.trim()
  return clean.length <= maxBytes ? clean : `${clean.slice(0, maxBytes - 24)}\n[diagnostic truncated]`
}
