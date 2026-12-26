import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

function toSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || `project-${Date.now()}`
  )
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map((v) => String(v).trim()).filter(Boolean))]
}

export async function GET() {
  let accountId: string
  try {
    accountId = (await requireRole('viewer')).accountId
  } catch (err) {
    return toErrorResponse(err)
  }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('projects')
    .select('*')
    .eq('account_id', accountId)
    .order('created_at', { ascending: false })

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  return NextResponse.json({ projects: data ?? [] })
}

export async function POST(request: Request) {
  let accountId: string
  let userId: string
  try {
    const ctx = await requireRole('agent')
    accountId = ctx.accountId
    userId = ctx.userId
  } catch (err) {
    return toErrorResponse(err)
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name) {
    return NextResponse.json({ error: 'Project name is required' }, { status: 400 })
  }

  const slug =
    typeof body.slug === 'string' && body.slug.trim() ? toSlug(body.slug) : toSlug(name)

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('projects')
    .insert({
      account_id: accountId,
      user_id: userId,
      name,
      slug,
      location_name: typeof body.location_name === 'string' ? body.location_name.trim() || null : null,
      latitude: typeof body.latitude === 'number' && Number.isFinite(body.latitude) ? body.latitude : null,
      longitude: typeof body.longitude === 'number' && Number.isFinite(body.longitude) ? body.longitude : null,
      price_range: typeof body.price_range === 'string' ? body.price_range.trim() || null : null,
      configurations: typeof body.configurations === 'string' ? body.configurations.trim() || null : null,
      rera_id: typeof body.rera_id === 'string' ? body.rera_id.trim() || null : null,
      brochure_url: typeof body.brochure_url === 'string' ? body.brochure_url.trim() || null : null,
      floor_plan_url: typeof body.floor_plan_url === 'string' ? body.floor_plan_url.trim() || null : null,
      default_pipeline_id:
        typeof body.default_pipeline_id === 'string' && body.default_pipeline_id.trim()
          ? body.default_pipeline_id.trim()
          : null,
      default_stage_id:
        typeof body.default_stage_id === 'string' && body.default_stage_id.trim()
          ? body.default_stage_id.trim()
          : null,
      meta_ad_ids: normalizeStringArray(body.meta_ad_ids),
      template_names: normalizeStringArray(body.template_names),
      is_active: body.is_active !== false,
    })
    .select('*')
    .single()

  if (error) {
    const status = error.code === '23505' ? 409 : 500
    return NextResponse.json({ error: error.message }, { status })
  }

  return NextResponse.json({ project: data }, { status: 201 })
}
