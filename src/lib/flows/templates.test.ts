import { describe, expect, it } from 'vitest'

import { getFlowTemplate, listFlowTemplates } from './templates'

// The VendiOra qualification template must stay cloneable: a broken
// graph (dangling node_key, missing terminal node) would produce a flow
// that stalls mid-conversation with a real lead.

describe('VendiOra qualification flow template', () => {
  const template = getFlowTemplate('vendiora_qualifica')

  it('is listed in the gallery', () => {
    expect(listFlowTemplates().map((t) => t.slug)).toContain('vendiora_qualifica')
  })

  it('starts on the first inbound message and asks the four qualification questions', () => {
    expect(template?.trigger_type).toBe('first_inbound_message')
    const collected = template?.nodes
      .filter((n) => n.node_type === 'collect_input')
      .map((n) => (n.config as { var_key: string }).var_key)
    expect(collected).toEqual(['prodotto', 'esperienza', 'tempistiche'])
  })

  it('asks the budget with three buttons and ends in a handoff with the answers', () => {
    const budget = template?.nodes.find((n) => n.node_key === 'ask_budget')
    expect(budget?.node_type).toBe('send_buttons')
    const buttons = (budget?.config as { buttons: { reply_id: string }[] }).buttons
    expect(buttons.map((b) => b.reply_id)).toEqual(['basso', 'medio', 'alto'])
    const handoff = template?.nodes.find((n) => n.node_type === 'handoff')
    expect(JSON.stringify(handoff?.config)).toContain('{{vars.prodotto}}')
    expect(JSON.stringify(handoff?.config)).toContain('{{vars.budget}}')
  })

  it('uses WhatsApp single-asterisk bold, not Markdown double asterisks', () => {
    const customerCopy = template!.nodes
      .filter((n) => ['collect_input', 'send_message', 'send_buttons'].includes(n.node_type))
      .map((n) => JSON.stringify(n.config))
      .join('\n')
    expect(customerCopy).not.toContain('**')
  })

  it('links every node reference to an existing node', () => {
    expect(template).toBeTruthy()
    const keys = new Set(template!.nodes.map((n) => n.node_key))
    const refs: string[] = []
    for (const node of template!.nodes) {
      const cfg = node.config as Record<string, unknown>
      for (const key of ['next_node_key', 'true_next', 'false_next']) {
        if (typeof cfg[key] === 'string') refs.push(cfg[key] as string)
      }
      for (const button of (cfg.buttons as { next_node_key: string }[] | undefined) ?? []) {
        refs.push(button.next_node_key)
      }
    }
    expect(template!.entry_node_id).toBe('start')
    for (const ref of refs) expect(keys.has(ref), `dangling ${ref}`).toBe(true)
  })
})
