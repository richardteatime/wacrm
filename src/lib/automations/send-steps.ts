import type { AutomationStepType } from '@/types'

/** The steps that write to the contact. */
export const SEND_STEPS: ReadonlySet<AutomationStepType> = new Set([
  'send_message',
  'send_buttons',
  'send_list',
  'send_template',
])
