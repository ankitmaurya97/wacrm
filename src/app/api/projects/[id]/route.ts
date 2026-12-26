import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map((v) => String(v).trim()).filter(Boolean))]
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  let accountId: string
  try {
    accountId = (await requireRole('viewer')).accountId
  } catch (err) {
    return toErrorResponse(err)
  }

  const { id } = await context.params
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('projects')
    .select('*')
    .eq('id', id)
    .eq('account_id', accountId)
    .maybeSingle()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ project: data })
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  let accountId: string
  try {
    accountId = (await requireRole('agent')).accountId
  } catch (err) {
    return toErrorResponse(err)
  }

  const { id } = await context.params
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (typeof body.name === 'string') {
    if (!body.name.trim()) {
      return NextResponse.json({ error: 'Project name cannot be empty' }, { status: 400 })
    }
    patch.name = body.name.trim()
  }
  const optionalText = [
    'location_name',
    'price_range',
    'configurations',
    'rera_id',
    'brochure_url',
    'floor_plan_url',
    'default_pipeline_id',
    'default_stage_id',
  ] as const
  for (const key of optionalText) {
    if (body[key] !== undefined) {
      patch[key] = typeof body[key] === 'string' && body[key].trim() ? body[key].trim() : null
    }
  }
  if (body.latitude !== undefined) {
    patch.latitude = typeof body.latitude === 'number' && Number.isFinite(body.latitude) ? body.latitude : null
  }
  if (body.longitude !== undefined) {
    patch.longitude = typeof body.longitude === 'number' && Number.isFinite(body.longitude) ? body.longitude : null
  }
  if (body.meta_ad_ids !== undefined) patch.meta_ad_ids = normalizeStringArray(body.meta_ad_ids)
  if (body.template_names !== undefined) patch.template_names = normalizeStringArray(body.template_names)
  if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active)

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('projects')
    .update(patch)
    .eq('id', id)
    .eq('account_id', accountId)
    .select('*')
    .maybeSingle()

  if (error) {
    const status = error.code === '23505' ? 409 : 500
    return NextResponse.json({ error: error.message }, { status })
  }
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ project: data })
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  let accountId: string
  try {
    accountId = (await requireRole('agent')).accountId
  } catch (err) {
    return toErrorResponse(err)
  }

  const { id } = await context.params
  const supabase = await createClient()
  const { error } = await supabase
    .from('projects')
    .delete()
    .eq('id', id)
    .eq('account_id', accountId)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ deleted: true })
}
