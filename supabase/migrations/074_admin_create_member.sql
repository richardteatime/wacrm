-- ============================================================
-- 074_admin_create_member.sql
--
-- Direct member creation by an account admin (no invitation, no
-- confirmation email). The API route creates a brand-new, already
-- confirmed auth user with the service-role Admin API; the signup
-- trigger (`handle_new_user`) gives that user a personal account
-- and an owner profile. This RPC then moves the fresh profile into
-- the admin's account with the requested role and deletes the now
-- empty personal account, all in one transaction.
--
-- Safety
--   * EXECUTE is granted to service_role only — browsers (anon /
--     authenticated) can never call it, so a user cannot attach an
--     arbitrary user id to an account.
--   * The owner role is refused; ownership changes go through
--     transfer_account_ownership.
--   * The target user must be freshly created (auth.users row less
--     than 15 minutes old), still be the sole owner of their own
--     personal account, and that account must have no other
--     members. Any existing user who already joined a team, or
--     owns a team, is never moved.
-- ============================================================

CREATE OR REPLACE FUNCTION public.attach_created_member(
  p_user_id UUID,
  p_account_id UUID,
  p_role public.account_role_enum
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_personal_account_id UUID;
  v_personal_owner UUID;
  v_current_role public.account_role_enum;
  v_user_created_at TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL OR p_account_id IS NULL OR p_role IS NULL THEN
    RAISE EXCEPTION 'user, account and role are required' USING ERRCODE = '22023';
  END IF;

  IF p_role = 'owner' THEN
    RAISE EXCEPTION 'Created members cannot be owners' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.accounts WHERE id = p_account_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target account not found' USING ERRCODE = '22023';
  END IF;

  SELECT u.created_at
  INTO v_user_created_at
  FROM auth.users u
  WHERE u.id = p_user_id;

  IF v_user_created_at IS NULL OR v_user_created_at < NOW() - INTERVAL '15 minutes' THEN
    RAISE EXCEPTION 'Only freshly created users can be attached' USING ERRCODE = '42501';
  END IF;

  SELECT p.account_id, p.account_role, a.owner_user_id
  INTO v_personal_account_id, v_current_role, v_personal_owner
  FROM public.profiles p
  JOIN public.accounts a ON a.id = p.account_id
  WHERE p.user_id = p_user_id
  FOR UPDATE OF p, a;

  IF v_personal_account_id IS NULL THEN
    RAISE EXCEPTION 'Created user has no profile' USING ERRCODE = 'P0002';
  END IF;

  IF v_personal_account_id = p_account_id THEN
    RAISE EXCEPTION 'User is already a member of this account' USING ERRCODE = '23505';
  END IF;

  IF v_personal_owner IS DISTINCT FROM p_user_id
     OR v_current_role IS DISTINCT FROM 'owner'
  THEN
    RAISE EXCEPTION 'User is not the sole owner of a personal account' USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.profiles WHERE account_id = v_personal_account_id AND user_id <> p_user_id
  ) THEN
    RAISE EXCEPTION 'Personal account has other members' USING ERRCODE = '23505';
  END IF;

  -- Move the profile first so deleting the personal account does
  -- not cascade to this user's profile.
  UPDATE public.profiles SET account_id = p_account_id, account_role = p_role WHERE user_id = p_user_id;

  DELETE FROM public.accounts WHERE id = v_personal_account_id AND owner_user_id = p_user_id;
END;
$$;

ALTER FUNCTION public.attach_created_member(UUID, UUID, public.account_role_enum) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.attach_created_member(UUID, UUID, public.account_role_enum) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attach_created_member(UUID, UUID, public.account_role_enum) TO service_role;
