import { listMemories } from '../../../agent/memory'

export default defineApiHandler(async (event) => {
  const memories = await listMemories(requireProfileId(event))
  return ok({ memories })
})
