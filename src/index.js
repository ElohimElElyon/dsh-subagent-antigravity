import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_DISPOSE_GRACE_MS,
  DEFAULT_PROVIDER_NAME,
  MAX_TIMER_DELAY_MS,
  PERMISSION_MODES,
  PLUGIN_NAME,
} from './shared.js'
import { createAntigravityProvider } from './host.js'

export const name = PLUGIN_NAME
export const inject = ['subagents']

export const Config = z.object({
  providerName: z.string().min(1).default(DEFAULT_PROVIDER_NAME),
  model: z.string().min(1),
  env: z.dict(z.string()).default({}),
  permissionMode: z.union([...PERMISSION_MODES]).default('auto'),
  disposeGraceMs: z.number().default(DEFAULT_DISPOSE_GRACE_MS),
})

export function apply(ctx, config = {}) {
  const grace = config.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS
  if (!Number.isFinite(grace) || grace <= 0) {
    throw new Error('subagent-antigravity: disposeGraceMs must be a positive finite number')
  }
  if (grace > MAX_TIMER_DELAY_MS) {
    throw new Error(`subagent-antigravity: disposeGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  const providerName = config.providerName ?? DEFAULT_PROVIDER_NAME
  ctx.subagents.registerProvider(createAntigravityProvider(config, {
    onError: (detail, stopReason) => {
      ctx.logger?.warn?.(`subagent-antigravity "${providerName}": child run failed (${stopReason}): ${detail}`)
    },
  }))
}
