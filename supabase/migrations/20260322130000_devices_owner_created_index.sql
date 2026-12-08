-- Supports keyset pagination of a user's devices ordered by created_at desc.
-- Replaces the single-column owner index for this access pattern (the old index is kept for
-- compatibility; drop it in a later migration once this one is verified in production).
create index if not exists devices_owner_created_at_idx
  on public.devices (owner_user_id, created_at desc);
