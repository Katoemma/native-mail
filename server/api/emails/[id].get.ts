import { withJmap } from '../../utils/jmap-auth'
import { getEmailFull } from '../../services/jmap/email'
import type { ApiEmailResponse } from '../../../shared/types'

export default defineEventHandler(async (event): Promise<ApiEmailResponse> => {
  const id = getRouterParam(event, 'id')!

  return withJmap(event, async ({ client, jmapSession, accessToken }) => {
    const email = await getEmailFull(client, jmapSession.accountId, id, {
      accessToken,
      jmapSession,
    })
    return { email }
  })
})
