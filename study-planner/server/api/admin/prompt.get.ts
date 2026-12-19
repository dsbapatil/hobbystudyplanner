import { MEMORY_NOTE } from '../../agent/levi'
import { DEFAULT_PROMPT_TEMPLATE, PROMPT_BLOCKS, PROMPT_VERSION } from '../../agent/prompts/system'

export default defineAdminHandler(async () =>
  ok({
    custom: await loadCustomPrompt(),
    defaultText: DEFAULT_PROMPT_TEMPLATE,
    version: PROMPT_VERSION,
    blocks: Object.fromEntries(Object.entries(PROMPT_BLOCKS).map(([name, build]) => [name, build()])),
    memoryNote: MEMORY_NOTE
  })
)
