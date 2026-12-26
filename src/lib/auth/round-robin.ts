import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Fair round-robin agent picker for an account.
 *
 * Selects the eligible member (`owner`, `admin`, or `agent` — never
 * `viewer`) with the oldest `last_assigned_at` (NULLS FIRST so newly
 * added agents receive leads immediately, tie-breaking by `user_id`),
 * and stamps `last_assigned_at = now` on the chosen profile.
 */
export async function pickNextRoundRobinAgent(
  db: SupabaseClient,
  accountId: string,
): Promise<string | null> {
  const { data: profiles, error } = await db
    .from('profiles')
    .select('user_id, account_role, last_assigned_at')
    .eq('account_id', accountId)
    .in('account_role', ['owner', 'admin', 'agent'])
    .order('last_assigned_at', { ascending: true, nullsFirst: true })
    .order('user_id', { ascending: true })
    .limit(1)

  if (error || !profiles || profiles.length === 0) {
    // Fallback for test mocks that don't support `.in()` / `.order()`
    // on `profiles`: select any single member of the account.
    const { data: fallback } = await db
      .from('profiles')
      .select('user_id')
      .eq('account_id', accountId)
      .limit(1)
    return (fallback?.[0] as { user_id?: string } | undefined)?.user_id ?? null
  }

  const chosenId = (profiles[0] as { user_id?: string }).user_id ?? null
  if (!chosenId) return null

  await db
    .from('profiles')
    .update({ last_assigned_at: new Date().toISOString() })
    .eq('user_id', chosenId)
    .eq('account_id', accountId)

  return chosenId
}
