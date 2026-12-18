import { StudentService } from '../../services'

export default defineApiHandler(async () => {
  const res = await StudentService.listProfiles()
  return ok({ profiles: res.ok ? res.data : [] })
})
