-- =============================================================================
-- Staging seed data
-- MY Chess Tour
--
-- Creates: 1 platform admin · 5 organizers · 50 players (40 with their own
--          account, 10 juniors who are dependents of a parent among them, and
--          one adult helped by another) · 59 tournaments · ~400 registrations,
--          one payment attempt each
--
-- Tournaments:
--   * The 2027 calendar: one published tournament every Saturday of 2027
--     (2 January to 25 December) and a year-end blitz on Friday 31 December,
--     so every week of the year has at least one. Fixed dates.
--   * Six relative to the day the seed runs, for the flows a fixed calendar
--     can't keep current: two that ended within the listing's 30-day "past"
--     window (their winners entered), one ongoing, two drafts, and one
--     upcoming.
--
-- Run it on a freshly built database (supabase/staging/drop_all.sql, then
-- `supabase db push`): every migration first, since the roles come from
-- 011_roles_table.sql, create_dependent from 153_guardianships_functions.sql
-- and compute_registration_amounts from 403_payments_functions.sql.
-- Password for all seed accounts: Abcd!234
--
-- Identity note: inserting into auth.users fires on_auth_user_created, which
-- writes the public.users row (id = the auth id) and the account holder's own
-- players row, as signup does. The seed then marks the account
-- verified. Registrations, winners and other person columns take the
-- player's id (players.id), never the account's.
--
-- Ratings (#1005): this month's FIDE and national rows for the player's ids, as
-- the monthly sync leaves them. A FIDE id gets its fide_players row (#1078),
-- named as the player is so the readers' name check passes (#1082), and an
-- national rating id its national_players row (#1080), before a player claims it.
-- =============================================================================

-- Tag all audit log entries created during seeding
SET LOCAL app.audit_context = 'seed';

CREATE FUNCTION pg_temp.seed_fide_player(p_player uuid, p_fide_id integer)
RETURNS void
LANGUAGE sql AS $fn$
  INSERT INTO fide_players (id, name)
  SELECT p_fide_id, last_name || ', ' || first_name FROM players
   WHERE id = p_player AND p_fide_id IS NOT NULL
  ON CONFLICT (id) DO NOTHING;
$fn$;

CREATE FUNCTION pg_temp.seed_national_rating_id(p_player uuid, p_country text, p_national_rating_id integer)
RETURNS void
LANGUAGE sql AS $fn$
  INSERT INTO national_players (id, country, name)
  SELECT p_national_rating_id, p_country, first_name || ' ' || last_name FROM players
   WHERE id = p_player AND p_national_rating_id IS NOT NULL
  ON CONFLICT (id, country) DO NOTHING;
  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified)
  SELECT p_player, p_country, p_national_rating_id, true
   WHERE p_national_rating_id IS NOT NULL;
$fn$;

CREATE FUNCTION pg_temp.seed_ratings(p_player uuid, p_std integer, p_rpd integer, p_blz integer, p_nat integer)
RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  v_pp    players;
  v_month date := date_trunc('month', (now() AT TIME ZONE 'Asia/Kuala_Lumpur'))::date;
BEGIN
  SELECT * INTO v_pp FROM players WHERE id = p_player;
  IF v_pp.fide_id IS NOT NULL THEN
    INSERT INTO fide_ratings (id, month, standard, rapid, blitz)
      VALUES (v_pp.fide_id, v_month, p_std, p_rpd, p_blz);
  END IF;
  INSERT INTO national_ratings (id, country, month, rating)
    SELECT national_rating_id, country, v_month, p_nat
    FROM player_national_rating_ids WHERE player_id = p_player;
END;
$fn$;

DO $$
DECLARE
  -- Keep in step with src/lib/reference/legal.ts: TERMS_VERSION (players and
  -- guardians) and, through current_organizer_agreement_version(), the
  -- Organizer Agreement. An older version here opens every seeded account
  -- behind the re-acceptance gate.
  c_terms_version constant text := '2026-11-24';

  -- Tracked IDs
  v_admin_id       uuid;
  org_profile_ids  uuid[] := '{}';
  org_user_ids     uuid[] := '{}';
  -- Each player's account (NULL for a junior dependent) and player row.
  player_user_ids  uuid[] := '{}';
  player_ids       uuid[] := '{}';
  -- Who pays for each player's registrations: themselves, or for a junior
  -- dependent, their parent.
  payer_user_ids   uuid[] := '{}';
  tourney_ids      uuid[] := '{}';

  -- RBAC role IDs (look them up)
  r_owner_id          integer;
  r_platform_admin_id integer;

  -- Loop / temp vars
  i            integer;
  idx          integer;
  w            integer;
  reg_idx      integer := 0;
  new_user_id  uuid;
  new_player_id uuid;
  new_org_id   uuid;
  new_t_id     uuid;
  new_reg_id   uuid;
  v_dependent  jsonb;
  v_guardianship_id uuid;
  v_org_created timestamptz;
  v_org_reviewed timestamptz;

  -- Pre-compute bcrypt hash once
  pwd_hash     text := crypt('Abcd!234', gen_salt('bf'));

  -- Player derivation vars
  p_first      text;
  p_last       text;
  p_email      text;
  p_gender     varchar(10);
  p_dob        date;
  p_fide_std   integer;
  p_fide_rpd   integer;
  p_fide_blz   integer;
  p_nat        integer;

  -- Registration vars
  reg_status   text;
  k            integer;
  n_regs       integer;
  v_t          tournaments;
  v_pp         players;
  v_rating     integer;
  v_eligible   boolean;
  v_fee_id     smallint;
  v_base_cents integer;
  v_discount   integer;
  v_amounts    record;
  v_win_start  timestamptz;
  v_win_end    timestamptz;
  v_reg_at     timestamptz;
  v_settled_at timestamptz;
  new_pay_id   bigint;
  new_att_id   uuid;
  n_confirmed  integer := 0;
  n_failed     integer := 0;
  n_expired    integer := 0;
  scenario_ids  uuid[];
  cal_restricted_ids uuid[];
  cal_open_ids  uuid[];
  cand_ids      uuid[];
  n_restricted  integer;

  n_winners      integer := 0;
  v_prize        record;
  v_winner       uuid;

  -- The tournament plan, one entry per tournament, built before inserting.
  pl_name     text[] := '{}';
  pl_start    date[] := '{}';
  pl_status   tournament_status[] := '{}';
  pl_org      integer[] := '{}';
  pl_venue    integer[] := '{}';
  pl_format   text[] := '{}';
  pl_restr    integer[] := '{}';
  s           integer;

  -- Tournament vars
  t_published_at timestamptz;
  t_start      date;
  t_end        date;
  t_deadline   timestamptz;
  t_status     tournament_status;
  t_fee          integer;
  v_idx          integer;
  t_early_until  timestamptz;

  -- Name pools
  malay_first  text[] := ARRAY[
    'Ahmad','Muhammad','Ali','Ibrahim','Hassan','Aziz','Razif',
    'Farid','Hafiz','Zaid','Ammar','Faris','Danish','Izzat',
    'Arif','Syafiq','Rizal','Amirul','Khairul','Siti',
    'Nur','Farah','Aisyah','Zara','Amirah','Fatimah'
  ];
  malay_last   text[] := ARRAY[
    'Abdullah','Rahman','Ismail','Hassan','Ibrahim','Ahmad',
    'Kamaruddin','Yusof','Hamid','Ghani','Zainal','Azman',
    'Rashid','Talib','Osman','Mansor','Salleh','Daud','Zakaria'
  ];
  chinese_first text[] := ARRAY[
    'Wei','Ming','Jian','Hui','Xin','Kai','Jun','Ying','Hao','Ling'
  ];
  chinese_last  text[] := ARRAY[
    'Tan','Lee','Lim','Wong','Ng','Yap','Ong','Chin','Goh'
  ];
  indian_first  text[] := ARRAY[
    'Raj','Vijay','Kumar','Suresh','Priya','Murali','Ganesan'
  ];
  indian_last   text[] := ARRAY[
    'Krishnan','Rajan','Kumar','Chandran','Pillai','Nair','Gopal'
  ];
  junior_first  text[] := ARRAY[
    'Adam','Aiman','Mei','Iman','Arjun','Sofia','Hakim','Xin Yi','Rayyan','Kavya'
  ];

  org_names   text[] := ARRAY[
    'Kuala Lumpur Chess Association',
    'Selangor Chess Federation',
    'Penang Chess Association',
    'Johor Chess Association',
    'Malaysian Chess Federation'
  ];
  org_descs   text[] := ARRAY[
    'Organising premier chess events in Kuala Lumpur and the Klang Valley since 1992.',
    'The governing body for competitive chess in Selangor, hosting state and national events.',
    'Promoting chess excellence across Penang through regular tournaments and coaching.',
    'Dedicated to growing the chess community in Johor through competitive and grassroots events.',
    'The national governing body for chess in Malaysia, affiliated with FIDE.'
  ];
  org_emails  text[] := ARRAY[
    'organizer1@mct.com','organizer2@mct.com','organizer3@mct.com',
    'organizer4@mct.com','organizer5@mct.com'
  ];
  org_first   text[] := ARRAY['Ahmad','Mohd','Wei','Raj','Siti'];
  org_last    text[] := ARRAY['Kamaruddin','Yusof','Ming','Krishnan','Rahman'];
  -- Payout destinations. Seeded as 'verified' because every payout phase from
  -- #519 onward needs a usable recipient to develop against, and because an
  -- unverified seed org would open its dashboard behind the bank-account banner.
  -- SWIFT codes must exist in MALAYSIAN_BANKS (src/lib/reference/malaysian-banks.ts).
  org_bank_codes   text[] := ARRAY['MBBEMYKL','CIBBMYKL','PBBEMYKL','RHBBMYKL','HLBBMYKL'];
  org_bank_names   text[] := ARRAY['Maybank','CIMB Bank','Public Bank','RHB Bank','Hong Leong Bank'];
  -- Venues carry their own state/region and timezone: a tournament's dates are
  -- calendar dates at its venue, so the two have to agree (tournaments.timezone;
  -- picklist in VENUE_TIME_ZONES, src/lib/tournaments/datetime.ts).
  --
  -- Positions 7–9 are outside Malaysia, two at UTC+7, which is what makes a
  -- seeded database disagree with Malaysia about what day it is.
  venue_names text[] := ARRAY[
    'KL Convention Centre',           'Sunway Pyramid Convention Centre',
    'Penang Chess Academy',           'Johor Bahru Chess Club',
    'Ipoh Chess Centre',              'Alor Setar Municipal Hall',
    'Bangkok Chess Club',             'Jakarta Chess Arena',
    'Singapore Chess Centre',
    'Kota Kinabalu Convention Centre','Kuching Chess Federation Hall',
    'Seremban Chess Hall',            'Kuantan Sports Complex'
  ];
  venue_cities text[] := ARRAY[
    'Kuala Lumpur',   'Petaling Jaya',
    'George Town',    'Johor Bahru',
    'Ipoh',           'Alor Setar',
    'Bangkok',        'Jakarta',
    'Singapore',
    'Kota Kinabalu',  'Kuching',
    'Seremban',       'Kuantan'
  ];
  venue_states text[] := ARRAY[
    'W.P. Kuala Lumpur','Selangor','Pulau Pinang','Johor',
    'Perak','Kedah',
    'Bangkok','Jakarta','Singapore',
    'Sabah','Sarawak',
    'Negeri Sembilan','Pahang'
  ];
  venue_tz text[] := ARRAY[
    'Asia/Kuala_Lumpur','Asia/Kuala_Lumpur','Asia/Kuala_Lumpur','Asia/Kuala_Lumpur',
    'Asia/Kuala_Lumpur','Asia/Kuala_Lumpur',
    'Asia/Bangkok','Asia/Jakarta','Asia/Singapore',
    'Asia/Kuala_Lumpur','Asia/Kuala_Lumpur',
    'Asia/Kuala_Lumpur','Asia/Kuala_Lumpur'
  ];
  -- ISO 3166-1 alpha-2 of each venue (tournaments.venue_country). Deliberately
  -- separate from the timezone above: the country decides which payout rails and
  -- currency the money moves on, the timezone decides how the dates read.
  --
  -- TH/ID/SG are NOT in SUPPORTED_COUNTRIES (src/lib/tournaments/venues.ts is
  -- MY-only today). They exist to exercise cross-country reads; editing one
  -- through the creation wizard falls back to MY, the accepted cost of seeding
  -- venues the picklist cannot yet express.
  venue_countries text[] := ARRAY[
    'MY','MY','MY','MY',
    'MY','MY',
    'TH','ID','SG',
    'MY','MY',
    'MY','MY'
  ];

  -- The 2027 calendar cycles through these series week by week, so each runs
  -- four times a year, about three months apart. The month goes in the name,
  -- which keeps names (and so slugs) unique.
  -- Restriction codes: 0 open, 1 Malaysians only, 2 under 18, 3 women only,
  -- 4 under 1800, 5 Malaysians under 21.
  series_names text[] := ARRAY[
    'KL Open Chess Championship',        'Selangor Rapid Chess Tournament',
    'Penang International Chess Festival','Johor Chess Open',
    'Perak State Championship',          'Kedah Open Chess Tournament',
    'Bangkok Open Chess Championship',   'Jakarta Rapid Chess Open',
    'Singapore Blitz Chess Open',        'Sabah Rapid Chess Open',
    'Sarawak Women''s Chess Festival',   'National Age Group Championship',
    'KL Junior Chess Championship'
  ];
  series_venue  integer[] := ARRAY[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2];
  series_format text[] := ARRAY[
    'classical', 'rapid', 'classical', 'rapid', 'classical', 'rapid',
    'classical', 'rapid', 'blitz', 'rapid', 'classical', 'classical', 'rapid'
  ];
  series_restr  integer[] := ARRAY[0, 0, 0, 0, 1, 4, 0, 0, 0, 0, 3, 5, 2];

  fee_opts  integer[] := ARRAY[3000, 4000, 5000, 6000, 8000];
  max_parts integer[] := ARRAY[64, 80, 100, 128, 150];

BEGIN

  SELECT id INTO r_owner_id FROM roles WHERE name = 'owner';
  SELECT id INTO r_platform_admin_id FROM roles WHERE name = 'platform_admin';

  -- ===========================================================================
  -- 0. PLATFORM ADMIN
  -- A global-scope admin (every platform.* key) — assigned via user_global_roles, not
  -- an organization membership. Reviews organizer applications, CHIP checks, etc.
  -- ===========================================================================
  RAISE NOTICE '[0/5] Seeding platform admin...';

  v_admin_id := gen_random_uuid();

  INSERT INTO auth.users (
    id, instance_id, aud, role,
    email, encrypted_password,
    email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at,
    confirmation_token, recovery_token, email_change,
    email_change_token_new, email_change_token_current,
    phone_change, phone_change_token, reauthentication_token
  ) VALUES (
    v_admin_id,
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated',
    'review@chip.com', pwd_hash,
    now(),
    '{"provider":"email","providers":["email"]}',
    json_build_object('first_name', 'CHIP', 'last_name', 'Review',
                      'date_of_birth', '1985-06-01'),
    now(), now(),
    '', '', '', '', '', '', '', ''
  );

  -- Email/password sign-in resolves through auth.identities; raw inserts into
  -- auth.users bypass the Auth Admin API, so create the identity explicitly.
  INSERT INTO auth.identities (
    provider_id, user_id, identity_data, provider,
    last_sign_in_at, created_at, updated_at
  ) VALUES (
    v_admin_id::text, v_admin_id,
    jsonb_build_object('sub', v_admin_id::text, 'email', 'review@chip.com',
                       'email_verified', true, 'phone_verified', false),
    'email', now(), now(), now()
  );

  -- Mark verified so the account is immediately login-ready.
  UPDATE public.users SET verified_at = now() WHERE id = v_admin_id;

  INSERT INTO public.user_global_roles (user_id, role_id)
  VALUES (v_admin_id, r_platform_admin_id);

  RAISE NOTICE '  > 1 platform admin created (review@chip.com)';

  -- ===========================================================================
  -- 1. ORGANIZERS
  -- Each applied four months ago and was approved by the platform admin the
  -- next day, as create_organization_application and
  -- review_organization_application would leave it: the organization, its
  -- registered name, its application history and its owner membership.
  -- ===========================================================================
  RAISE NOTICE '[1/5] Seeding organizers...';

  FOR i IN 1..5 LOOP
    new_user_id := gen_random_uuid();
    v_org_created  := now() - interval '120 days' + make_interval(hours => i);
    v_org_reviewed := v_org_created + interval '1 day';

    INSERT INTO auth.users (
      id, instance_id, aud, role,
      email, encrypted_password,
      email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data,
      created_at, updated_at,
      confirmation_token, recovery_token, email_change,
      email_change_token_new, email_change_token_current,
      phone_change, phone_change_token, reauthentication_token
    ) VALUES (
      new_user_id,
      '00000000-0000-0000-0000-000000000000',
      'authenticated', 'authenticated',
      org_emails[i], pwd_hash,
      now(),
      '{"provider":"email","providers":["email"]}',
      json_build_object('first_name', org_first[i], 'last_name', org_last[i],
                        'date_of_birth', (date '1975-03-01' + i * 400)::text),
      now(), now(),
      '', '', '', '', '', '', '', ''
    );

    INSERT INTO auth.identities (
      provider_id, user_id, identity_data, provider,
      last_sign_in_at, created_at, updated_at
    ) VALUES (
      new_user_id::text, new_user_id,
      jsonb_build_object('sub', new_user_id::text, 'email', org_emails[i],
                         'email_verified', true, 'phone_verified', false),
      'email', now(), now(), now()
    );

    -- The trigger already created the row (verified_at NULL); mark seed
    -- accounts verified so they're immediately login-ready.
    UPDATE public.users SET verified_at = now() WHERE id = new_user_id;

    -- Adult organizers: the date of birth rode in the metadata, as signup
    -- sends it (handle_new_user requires one, #1083).
    UPDATE public.players SET nationality = 'MY' WHERE user_id = new_user_id;

    org_user_ids := array_append(org_user_ids, new_user_id);

    -- An approved organization carries its slug (chk_organizations_approved_slug).
    -- Its application, and its acceptance of the Organizer Agreement, are
    -- rows of their own (organization_applications, organizer_agreement_acceptances).
    INSERT INTO public.organizations (
      name, slug, description, email, phone,
      approved_at, created_by, created_at
    ) VALUES (
      org_names[i],
      trim(both '-' from lower(regexp_replace(org_names[i], '[^A-Za-z0-9]+', '-', 'g'))),
      org_descs[i], org_emails[i],
      '+601' || (i + 1)::text || (1000000 + i * 123456)::text,
      v_org_reviewed, new_user_id, v_org_created
    ) RETURNING id INTO new_org_id;

    org_profile_ids := array_append(org_profile_ids, new_org_id);

    -- The current Organizer Agreement, otherwise every seeded dashboard opens
    -- behind the re-acceptance gate.
    INSERT INTO public.organizer_agreement_acceptances (organization_id, version, accepted_by, accepted_at)
    VALUES (new_org_id, current_organizer_agreement_version(), new_user_id, v_org_created);

    -- The approved application. A society's registered name is the one on
    -- its ROS registration, which payout holder names are matched against
    -- (#374). The national federation (the last one) is a sports body
    -- registered with the Sports Commissioner, on the sports-body plan.
    INSERT INTO public.organization_applications (
      organization_id, registered_name, registration_number, entity_type,
      status, submitted_by, submitted_at, reviewed_by, reviewed_at
    ) VALUES (
      new_org_id, upper(org_names[i]),
      CASE WHEN i = 5 THEN 'PJS-' ELSE 'PPM-' END || lpad((1000 + i)::text, 6, '0') || '-14',
      CASE WHEN i = 5 THEN 'sports_body' ELSE 'society' END::org_entity_type,
      'approved', new_user_id, v_org_created, v_admin_id, v_org_reviewed
    );

    INSERT INTO public.organization_pricing_plans (organization_id, plan, created_at)
    VALUES (
      new_org_id,
      CASE WHEN i = 5 THEN 'sports_body' ELSE 'standard' END::pricing_plan,
      v_org_reviewed
    );

    INSERT INTO public.organization_staff (organization_id, user_id, role_id, joined_at)
    VALUES (new_org_id, new_user_id, r_owner_id, v_org_reviewed);

    -- Inserted directly rather than through set_organization_bank_account,
    -- which can only ever produce a 'pending' row (CHIP Send is what verifies,
    -- from #519). A seed needs the end state, not the starting one: the CHIP
    -- Send recipient id a verified account carries, and the holder name the
    -- bank returned, which matched. The ids are fake; nothing calls CHIP with
    -- them until payouts run against a sandbox.
    INSERT INTO public.organization_bank_accounts (
      organization_id, bank_name, bank_code, account_holder, account_number,
      status, gateway_bank_account_id, checked_at, gateway_bank_holder_name, created_by
    ) VALUES (
      new_org_id, org_bank_names[i], org_bank_codes[i], org_names[i],
      '5140' || lpad((1000000 + i * 98765)::text, 8, '0'),
      'verified', 900000 + i, now(), upper(org_names[i]), new_user_id
    );
  END LOOP;

  RAISE NOTICE '  > 5 approved organizers created (each with a verified payout bank account)';

  -- ===========================================================================
  -- 2. PLAYERS
  -- Every 5th player is a junior. Under-18s can't hold an account (#710), so a
  -- junior is a managed dependent of the player before them, created the way
  -- the app creates one (create_dependent): no login, a 'minor' guardianship
  -- with their parent, who accepted the Terms for them.
  -- ===========================================================================
  RAISE NOTICE '[2/5] Seeding players...';

  FOR i IN 1..50 LOOP
    IF i % 10 < 7 THEN
      p_first := malay_first[((i - 1) % array_length(malay_first,  1)) + 1];
      p_last  := malay_last [((i - 1) % array_length(malay_last,   1)) + 1];
    ELSIF i % 10 < 9 THEN
      p_first := chinese_first[((i - 1) % array_length(chinese_first, 1)) + 1];
      p_last  := chinese_last [((i - 1) % array_length(chinese_last,  1)) + 1];
    ELSE
      p_first := indian_first[((i - 1) % array_length(indian_first, 1)) + 1];
      p_last  := indian_last [((i - 1) % array_length(indian_last,  1)) + 1];
    END IF;

    p_gender := CASE WHEN i % 4 = 0 THEN 'female' ELSE 'male' END;
    -- Deterministic but varied ratings
    p_fide_std := CASE WHEN i % 3 != 0 THEN 1000 + (i * 23) % 1200 ELSE NULL END;
    p_fide_rpd := CASE WHEN p_fide_std IS NOT NULL THEN p_fide_std - 50 + (i % 100) ELSE NULL END;
    p_fide_blz := CASE WHEN p_fide_std IS NOT NULL THEN p_fide_std - 100 + (i % 80) ELSE NULL END;
    p_nat    := 800 + (i * 31) % 1300;

    IF i % 5 = 0 THEN
      -- Aged 8 to 15 on the day the seed runs, so none turns 18 during 2027
      -- and sets off the age-out emails (#721).
      p_dob := (current_date - make_interval(years => 8 + (i / 5) % 8))::date - (i * 13) % 300;
      v_dependent := create_dependent(
        p_guardian_user_id => player_user_ids[i - 1],
        p_first_name       => junior_first[i / 5],
        -- The parent's surname.
        p_last_name        => (SELECT last_name FROM players WHERE user_id = player_user_ids[i - 1]),
        p_date_of_birth    => p_dob,
        p_relationship     => (CASE WHEN i % 10 = 0 THEN 'legal_guardian' ELSE 'parent' END)::guardianship_relationship,
        p_basis            => 'minor',
        p_terms_version    => c_terms_version,
        -- Not the app's hash, which needs its secret, so adding one of these
        -- numbers in the app isn't refused.
        p_id_type          => 'nric',
        p_id_hash          => encode(sha256(('seed-junior-' || i)::bytea), 'hex'),
        p_id_last4         => lpad(i::text, 4, '0'),
        p_gender           => p_gender::gender,
        p_nationality      => 'MY'
      );
      new_player_id := (v_dependent ->> 'dependent_id')::uuid;

      PERFORM pg_temp.seed_fide_player(new_player_id, CASE WHEN p_fide_std IS NOT NULL THEN 10000000 + i * 7 END);
      PERFORM pg_temp.seed_national_rating_id(new_player_id, 'MY', 20000 + i);
      UPDATE public.players SET
        fide_id                 = CASE WHEN p_fide_std IS NOT NULL THEN 10000000 + i * 7 END,
        fide_rating_verified    = p_fide_std IS NOT NULL
      WHERE id = new_player_id;
      PERFORM pg_temp.seed_ratings(new_player_id, p_fide_std, p_fide_rpd, p_fide_blz, p_nat);

      player_user_ids := array_append(player_user_ids, NULL::uuid);
      player_ids      := array_append(player_ids, new_player_id);
      payer_user_ids  := array_append(payer_user_ids, player_user_ids[i - 1]);
      CONTINUE;
    END IF;

    new_user_id := gen_random_uuid();
    p_email  := lower(p_first) || '.' || lower(p_last) || i || '@mct.com';
    -- Aged 19 to 43 on the day the seed runs.
    p_dob := (current_date - interval '19 years')::date - (i * 173) % 9000;

    INSERT INTO auth.users (
      id, instance_id, aud, role,
      email, encrypted_password,
      email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data,
      created_at, updated_at,
      confirmation_token, recovery_token, email_change,
      email_change_token_new, email_change_token_current,
      phone_change, phone_change_token, reauthentication_token
    ) VALUES (
      new_user_id,
      '00000000-0000-0000-0000-000000000000',
      'authenticated', 'authenticated',
      p_email, pwd_hash,
      now(),
      '{"provider":"email","providers":["email"]}',
      -- date_of_birth rides in the metadata as signup sends it (#710).
      json_build_object('first_name', p_first, 'last_name', p_last,
                        'date_of_birth', p_dob),
      now() - (i || ' days')::interval,
      now() - (i || ' days')::interval,
      '', '', '', '', '', '', '', ''
    );

    INSERT INTO auth.identities (
      provider_id, user_id, identity_data, provider,
      last_sign_in_at, created_at, updated_at
    ) VALUES (
      new_user_id::text, new_user_id,
      jsonb_build_object('sub', new_user_id::text, 'email', p_email,
                         'email_verified', true, 'phone_verified', false),
      'email',
      now() - (i || ' days')::interval,
      now() - (i || ' days')::interval,
      now() - (i || ' days')::interval
    );

    -- Mark seed accounts verified so they're immediately login-ready.
    UPDATE public.users SET verified_at = now() WHERE id = new_user_id;

    -- The trigger created the player row from the signup metadata; fill in
    -- the chess details.
    PERFORM pg_temp.seed_fide_player((SELECT id FROM public.players WHERE user_id = new_user_id),
                                     CASE WHEN p_fide_std IS NOT NULL THEN 10000000 + i * 7 END);
    PERFORM pg_temp.seed_national_rating_id((SELECT id FROM public.players WHERE user_id = new_user_id),
                                     'MY', CASE WHEN i % 2 = 0 THEN 20000 + i END);
    UPDATE public.players SET
      fide_id                 = CASE WHEN p_fide_std IS NOT NULL THEN 10000000 + i * 7 END,
      fide_rating_verified    = p_fide_std IS NOT NULL,
      gender               = p_gender::gender,
      nationality          = 'MY'
    WHERE user_id = new_user_id
    RETURNING id INTO new_player_id;
    PERFORM pg_temp.seed_ratings(new_player_id, p_fide_std, p_fide_rpd, p_fide_blz, p_nat);
    -- Registering needs an identity document (#1199). Not the app's hash, as
    -- for the juniors.
    UPDATE public.player_details SET
      id_type  = 'passport',
      id_hash  = encode(sha256(('seed-player-' || i)::bytea), 'hex'),
      id_last4 = lpad(i::text, 4, '0')
    WHERE player_id = new_player_id;

    player_user_ids := array_append(player_user_ids, new_user_id);
    player_ids      := array_append(player_ids, new_player_id);
    payer_user_ids  := array_append(payer_user_ids, new_user_id);
  END LOOP;

  -- A helper (#719): player 3 invited player 2 to help with their account, and
  -- player 2 accepted. The accepted invitation and the 'authorised'
  -- guardianship it created, as accept_helper_invitation leaves them.
  INSERT INTO public.guardianships (
    guardian_user_id, dependent_player_id, relationship, basis,
    authorisation_method, created_at
  ) VALUES (
    player_user_ids[2], player_ids[3], 'carer', 'authorised',
    'player_invite', now() - interval '9 days'
  ) RETURNING id INTO v_guardianship_id;
  -- The helper accepts the Terms for the player they help (#1084).
  INSERT INTO terms_acceptances (version, accepted_by, accepted_at, on_behalf, on_behalf_basis)
  VALUES (c_terms_version, player_user_ids[2], now() - interval '9 days', player_ids[3], 'authorised');

  INSERT INTO public.helper_invitations (
    player_user_id, target_email, relationship, token_hash, status,
    sent_at, expires_at, responded_at, guardianship_id
  ) VALUES (
    player_user_ids[3],
    (SELECT email FROM users WHERE id = player_user_ids[2]),
    'carer',
    encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'),
    'accepted',
    now() - interval '10 days',
    now() - interval '10 days' + interval '72 hours',
    now() - interval '9 days', v_guardianship_id
  );

  RAISE NOTICE '  > 50 players created: 40 accounts, 10 junior dependents, 1 helper';

  -- Every account accepts the current Terms for its own player, as the signup
  -- route records it (terms_acceptances, #1084). Dependents' rows come from
  -- create_dependent.
  INSERT INTO terms_acceptances (version, accepted_by, on_behalf)
  SELECT c_terms_version, p.user_id, p.id
  FROM players p
  WHERE p.user_id IS NOT NULL;

  -- Two OKU cards for the admin review queue (oku_verifications, #1085): one
  -- approved, one waiting. The card files are not uploaded, so the review
  -- page shows no preview. Health consent came first (sensitive_data_consents,
  -- #1086). Player 5 is a junior, so their parent gave it and sent the card;
  -- player 6 did both from their own account.
  INSERT INTO sensitive_data_consents (player_id, category, version, granted_by, on_behalf_basis, created_at)
  VALUES
    (player_ids[5], 'health', '2026-11-19', payer_user_ids[5], 'minor', now() - interval '21 days'),
    (player_ids[6], 'health', '2026-11-19', player_user_ids[6], NULL, now() - interval '3 days');
  INSERT INTO oku_verifications (
    player_id, status, document_path, submitted_by, submitted_at,
    reviewed_by, reviewed_at
  ) VALUES
    (player_ids[5], 'approved', 'players/' || player_ids[5] || '/oku/seed-card.png',
     payer_user_ids[5], now() - interval '20 days', v_admin_id, now() - interval '19 days'),
    (player_ids[6], 'pending', 'players/' || player_ids[6] || '/oku/seed-card.png',
     player_user_ids[6], now() - interval '2 days', NULL, NULL);

  -- ===========================================================================
  -- 3. TOURNAMENTS
  -- Planned first, then inserted in one loop. The six relative ones come
  -- first, then the 2027 calendar.
  --
  -- Each one leaving draft takes its plan's commission in effect now (the
  -- schedule's first rows, one per plan, inserted by
  -- 291_commission_rates_table.sql). Those rows are dated when the migration
  -- ran, though, after the published_at the seeded tournaments are given, so
  -- they are moved back a year: then commission_rate_at(plan, published_at)
  -- agrees with each tournament's terms.
  -- ===========================================================================
  RAISE NOTICE '[3/5] Seeding tournaments...';

  UPDATE commission_rates
  SET effective_at = now() - interval '1 year'
  WHERE created_by IS NULL
    AND cancelled_at IS NULL
    AND effective_at = (SELECT min(effective_at) FROM commission_rates);

  -- Relative to the day the seed runs.
  pl_name     := ARRAY['Klang Valley Weekend Swiss', 'Penang Heritage Rapid',
                       'Ipoh Chess Centre Classic', 'Negeri Sembilan Chess Open',
                       'Pahang Chess Classic', 'Merdeka Prize Chess Open'];
  pl_start    := ARRAY[current_date - 20, current_date - 6, current_date - 1,
                       current_date + 80, current_date + 94, current_date + 108];
  pl_status   := ARRAY['published', 'published', 'published',
                       'draft', 'draft', 'published']::tournament_status[];
  pl_org      := ARRAY[1, 2, 3, 4, 5, 5];
  pl_venue    := ARRAY[1, 3, 5, 12, 13, 1];
  pl_format   := ARRAY['rapid', 'rapid', 'classical', 'classical', 'classical', 'classical'];
  pl_restr    := ARRAY[0, 1, 0, 0, 4, 0];

  -- Every Saturday of 2027, then the year-end blitz on Friday 31 December, the
  -- one week (27–31 December) without a Saturday in 2027.
  FOR w IN 1..52 LOOP
    s := ((w - 1) % array_length(series_names, 1)) + 1;
    pl_name     := pl_name || (series_names[s] || ' (' || to_char(date '2027-01-02' + (w - 1) * 7, 'FMMonth YYYY') || ')');
    pl_start    := pl_start || (date '2027-01-02' + (w - 1) * 7);
    pl_status   := pl_status || 'published'::tournament_status;
    pl_org      := pl_org || ((w - 1) % 5 + 1);
    pl_venue    := pl_venue || series_venue[s];
    pl_format   := pl_format || series_format[s];
    pl_restr    := pl_restr || series_restr[s];
  END LOOP;
  pl_name     := pl_name || 'KL Year-End Blitz (December 2027)'::text;
  pl_start    := pl_start || date '2027-12-31';
  pl_status   := pl_status || 'published'::tournament_status;
  pl_org      := pl_org || 5;
  pl_venue    := pl_venue || 1;
  pl_format   := pl_format || 'blitz'::text;
  pl_restr    := pl_restr || 0;

  FOR idx IN 1..array_length(pl_name, 1) LOOP
    t_start    := pl_start[idx];
    -- Classical events run over the weekend; rapid and blitz finish in a day.
    t_end      := t_start + CASE WHEN pl_format[idx] = 'classical' THEN 1 ELSE 0 END;
    t_deadline := (t_start - 7)::timestamptz;
    t_status   := pl_status[idx];
    i          := pl_org[idx];
    v_idx      := pl_venue[idx];

    -- Published three weeks before the seed ran, or two weeks before the
    -- start if that is earlier, so it is never in the future and always leaves
    -- a registration window before the deadline. Satisfies chk_published_at.
    t_published_at := LEAST((t_start - 14)::timestamptz, now() - interval '21 days');

    t_fee := fee_opts[((idx - 1) % 5) + 1];

    -- The early bird ends when the day a week before the deadline ends at the
    -- venue: "on or before this date" holds all of that day, and the early
    -- bird has to end by the deadline (trg_tournament_entry_fees_periods).
    t_early_until := (((t_deadline - interval '7 days') AT TIME ZONE venue_tz[v_idx])::date
                      + time '23:59:59') AT TIME ZONE venue_tz[v_idx];

    INSERT INTO public.tournaments (
      organization_id, name, slug, description,
      venue_name, venue_state, venue_city, venue_country, timezone,
      start_date, end_date, registration_deadline,
      time_control_category, rounds, format,
      base_minutes, increment_seconds, delay_seconds,
      is_fide_rated, is_national_rated,
      max_rating, min_age, max_age, age_cutoff, nationality, gender,
      max_participants, status,
      published_at, registration_closed_at
    ) VALUES (
      org_profile_ids[i],
      pl_name[idx],
      -- Published tournaments get a public slug (matches slugify() in
      -- src/lib/tournaments/slugs.ts); drafts have none. Seed names are unique → no collision.
      CASE
        WHEN t_status <> 'draft'::tournament_status
        THEN regexp_replace(
               regexp_replace(lower(pl_name[idx]), '[^a-z0-9]+', '-', 'g'),
               '(^-+|-+$)', '', 'g'
             )
        ELSE NULL
      END,
      pl_name[idx] || ' — a competitive ' || pl_format[idx] || ' chess event.',
      venue_names[v_idx],
      venue_states[v_idx],
      venue_cities[v_idx],
      venue_countries[v_idx],
      venue_tz[v_idx],
      t_start, t_end, t_deadline,
      pl_format[idx]::time_control_category,
      CASE pl_format[idx] WHEN 'classical' THEN 7 WHEN 'rapid' THEN 9 ELSE 11 END,
      'swiss',
      CASE pl_format[idx] WHEN 'classical' THEN 90 WHEN 'rapid' THEN 15 ELSE 3 END,
      CASE pl_format[idx] WHEN 'classical' THEN 30 WHEN 'rapid' THEN 10 ELSE 2 END,
      0,
      (pl_format[idx] = 'classical' OR idx % 2 = 0),
      true,
      -- Restrictions (pl_restr): 0 open, 1 nationals only, 2 under 18,
      -- 3 women only, 4 under 1800, 5 nationals and under 21. Ages are counted
      -- on 1 January of the start year, the wizard's default age_cutoff;
      -- every tournament has one, for its under-13 fee.
      CASE WHEN pl_restr[idx] = 4 THEN 1799 END,
      NULL,
      CASE pl_restr[idx] WHEN 2 THEN 18 WHEN 5 THEN 21 END,
      'january_1'::age_cutoff,
      CASE WHEN pl_restr[idx] IN (1, 5) THEN 'MY' END,
      CASE WHEN pl_restr[idx] = 3 THEN 'female'::gender END,
      max_parts[((idx - 1) % 5) + 1],
      t_status,
      CASE WHEN t_status <> 'draft'::tournament_status THEN t_published_at ELSE NULL END,
      -- registration_closed_at defaults to the deadline at publish; drafts NULL.
      CASE WHEN t_status <> 'draft'::tournament_status THEN t_deadline ELSE NULL END
    ) RETURNING id INTO new_t_id;

    -- Standard, with a 20% early bird, and 40% off for players under 13.
    INSERT INTO public.tournament_entry_fees (
      id, tournament_id, tier, amount_cents, max_age,
      early_bird_until, early_bird_discount_cents
    ) VALUES
      (1, new_t_id, 'standard', t_fee, NULL, t_early_until, (t_fee * 0.2)::integer),
      (2, new_t_id, 'age_based', (t_fee * 0.6)::integer, 13, NULL, NULL);

    -- The agenda, in wall-clock times at the venue (tournament_schedules):
    -- check-in, the rounds (a classical event's split over its two days),
    -- and the prize giving on the last day.
    INSERT INTO public.tournament_schedules (tournament_id, sort_order, title, starts_at, ends_at)
    SELECT new_t_id, row_number() OVER (ORDER BY ord) - 1, item.title, item.starts_at, item.ends_at
    FROM (VALUES
      (1, 'Registration and check-in', t_start + time '08:00', t_start + time '08:45'),
      (2, CASE WHEN pl_format[idx] = 'classical' THEN 'Rounds 1–4' ELSE 'All rounds' END,
       t_start + time '09:00', t_start + time '18:00'),
      (3, 'Rounds 5–7', t_end + time '09:00', t_end + time '17:00'),
      (4, 'Prize giving', t_end + time '18:00', t_end + time '18:30')
    ) AS item(ord, title, starts_at, ends_at)
    WHERE item.title <> 'Rounds 5–7' OR pl_format[idx] = 'classical';

    -- Prizes, saved as the wizard saves them (replace_tournament_prizes, as
    -- the organizer): the Open placings, cash with a trophy or medal, and two
    -- special prizes, a special prize being a category with one prize and no
    -- placement. The organizer pays them; entry fees never fund prizes.
    PERFORM replace_tournament_prizes(new_t_id, org_user_ids[i], jsonb_build_array(
      jsonb_build_object('name', 'Open', 'prizes', jsonb_build_array(
        jsonb_build_object('placement', 1, 'cash_cents', t_fee * 20, 'items', jsonb_build_array('trophy')),
        jsonb_build_object('placement', 2, 'cash_cents', t_fee * 12, 'items', jsonb_build_array('medal')),
        jsonb_build_object('placement', 3, 'cash_cents', t_fee * 8, 'items', jsonb_build_array('medal')))),
      jsonb_build_object('name', 'Best Under-1500', 'prizes', jsonb_build_array(
        jsonb_build_object('cash_cents', t_fee * 5))),
      jsonb_build_object('name', 'Best Female Player', 'prizes', jsonb_build_array(
        jsonb_build_object('cash_cents', t_fee * 5, 'items', jsonb_build_array('trophy'))))));

    -- The insert made the tournament_details row (create_tournament_details)
    -- and, for a published one, fixed its commission from the organization's
    -- plan (fix_tournament_commission_rate). The publisher is the owner.
    IF t_status <> 'draft'::tournament_status THEN
      UPDATE public.tournament_details
      SET published_by = org_user_ids[i]
      WHERE tournament_id = new_t_id;
    END IF;

    tourney_ids := array_append(tourney_ids, new_t_id);
  END LOOP;

  RAISE NOTICE '  > % tournaments created: 53 on the 2027 calendar, 2 recently ended, 1 ongoing, 1 upcoming, 2 drafts',
    array_length(tourney_ids, 1);

  -- ===========================================================================
  -- 4. REGISTRATIONS & PAYMENTS
  --
  -- Shaped like what start_checkout and settle_checkout_attempt produce, not
  -- hand-rolled:
  --   * every registration has one checkout attempt with one line (payments)
  --     and points at the line through registrations.current_payment_id;
  --   * the payer is kept apart from the participant (#708): a junior's
  --     registration is the junior's (registrations.player_id), made and paid
  --     for by their parent (checkout_attempts.payer_user_id);
  --   * amounts come from compute_registration_amounts on the standard fee,
  --     less the early bird when it applied, at the tournament's fixed terms
  --     (tournament_details);
  --   * end states only, because a pending_payment row whose attempt is past
  --     its due_at is something the expiry sweep would immediately cancel:
  --       confirmed                    attempt 'paid', booked as one checkout
  --                                    entry on the ledger when not free
  --                                    (settle_checkout_attempt, paid)
  --       cancelled, payment_failed    attempt 'failed' (settle_checkout_attempt, declined)
  --       cancelled, payment_expired   attempt left 'pending'
  --                                    (expire_stale_pending_payments; the pending row
  --                                    is what lets a late `paid` webhook still rescue it).
  -- Players only register for published tournaments they are eligible for, and
  -- only inside the registration window (published_at .. deadline, never in the
  -- future). Inserted directly rather than through the functions because those
  -- stamp now() and the seed needs back-dated history.
  --
  -- Each player tries two of the three ended / ongoing tournaments (so the
  -- payout flows have plenty of paid entries), then up to three restricted 2027
  -- events they're eligible for (so the junior, women's and rating-capped
  -- events have entrants), then the open ones, each list starting from the
  -- player's own week, until they have eight registrations.
  -- ===========================================================================
  RAISE NOTICE '[4/5] Seeding registrations and payments...';

  scenario_ids := tourney_ids[1:3];
  SELECT array_agg(id ORDER BY start_date) FILTER (WHERE num_nonnulls(max_rating, min_age, max_age, nationality, gender) > 0),
         array_agg(id ORDER BY start_date) FILTER (WHERE num_nonnulls(max_rating, min_age, max_age, nationality, gender) = 0)
    INTO cal_restricted_ids, cal_open_ids
    FROM tournaments
    WHERE id = ANY(tourney_ids[7:]);

  FOR i IN 1..50 LOOP
    SELECT * INTO v_pp FROM players WHERE id = player_ids[i];
    n_regs := 0;
    n_restricted := 0;

    cand_ids := '{}';
    FOR k IN 0..2 LOOP
      IF (i + k) % 3 <> 0 THEN
        cand_ids := cand_ids || scenario_ids[k + 1];
      END IF;
    END LOOP;
    cand_ids := cand_ids
      -- Age- and gender-restricted events first: the fewest players can enter.
      || (SELECT array_agg(c.id ORDER BY
                   num_nonnulls(t.max_age, t.gender) = 0,
                   (c.ord + (i - 1) * 7) % array_length(cal_restricted_ids, 1))
            FROM unnest(cal_restricted_ids) WITH ORDINALITY AS c(id, ord)
            JOIN tournaments t ON t.id = c.id)
      || (SELECT array_agg(c.id ORDER BY (c.ord + (i - 1) * 7) % array_length(cal_open_ids, 1))
            FROM unnest(cal_open_ids) WITH ORDINALITY AS c(id, ord));

    FOREACH new_t_id IN ARRAY cand_ids LOOP
      EXIT WHEN n_regs = 8;
      SELECT * INTO v_t FROM tournaments WHERE id = new_t_id;
      CONTINUE WHEN num_nonnulls(v_t.max_rating, v_t.min_age, v_t.max_age, v_t.nationality, v_t.gender) > 0
                AND NOT (v_t.id = ANY(scenario_ids))
                AND n_restricted = 3;

      -- Eligibility, mirroring checkRestrictions / resolvePlayerRating
      -- (src/app/api/v1/tournaments/[slug]/registrations/validators.ts,
      -- src/app/tournaments/utils.ts) for the restriction kinds seeded above.
      -- Ages are judged by age_cutoff, max_age exclusive (under 18 =
      -- not yet 18 on the cutoff). An unrated player passes a max rating.
      v_eligible := (v_t.gender IS NULL OR v_pp.gender = v_t.gender)
        AND (v_t.nationality IS NULL OR v_pp.nationality = v_t.nationality)
        AND (v_t.max_age IS NULL
             OR meets_age_rule((SELECT d.date_of_birth FROM player_details d WHERE d.player_id = v_pp.id),
                               v_t.age_cutoff, v_t.start_date, NULL, v_t.max_age));
      IF v_eligible AND v_t.max_rating IS NOT NULL THEN
        -- FIDE-rated: the FIDE list for the time control. Otherwise national-rated
        -- (all seeded tournaments are): the national rating.
        v_rating := CASE
          WHEN v_t.is_fide_rated THEN
            (SELECT CASE v_t.time_control_category
                      WHEN 'blitz' THEN f.blitz
                      WHEN 'rapid' THEN f.rapid
                      ELSE f.standard
                    END
             FROM current_fide_rating(v_pp) f)
          ELSE (SELECT m.rating FROM player_national_rating_ids n, current_national_rating(n) m
                 WHERE n.player_id = v_pp.id AND n.country = v_t.venue_country)
        END;
        v_eligible := v_rating IS NULL OR v_rating <= v_t.max_rating;
      END IF;
      CONTINUE WHEN NOT v_eligible;
      IF num_nonnulls(v_t.max_rating, v_t.min_age, v_t.max_age, v_t.nationality, v_t.gender) > 0
         AND NOT (v_t.id = ANY(scenario_ids)) THEN
        n_restricted := n_restricted + 1;
      END IF;

      reg_status := CASE
        WHEN reg_idx % 10 < 8 THEN 'confirmed'
        WHEN reg_idx % 10 = 8 THEN 'payment_failed'
        ELSE                       'payment_expired'
      END;

      -- Somewhere in the registration window, deterministically spread.
      v_win_start := v_t.published_at + interval '1 hour';
      v_win_end   := LEAST(now(), v_t.registration_deadline) - interval '1 hour';
      v_reg_at    := v_win_start + (v_win_end - v_win_start) * (((reg_idx * 37) % 97) / 97.0);
      v_settled_at := v_reg_at + make_interval(mins => 2 + reg_idx % 7);

      -- The early bird only for a registration before it ended, so either
      -- price is one the player could genuinely have been charged.
      SELECT f.id, f.amount_cents,
             CASE WHEN reg_idx % 3 <> 0 AND v_reg_at <= f.early_bird_until
                  THEN f.early_bird_discount_cents ELSE 0 END
        INTO v_fee_id, v_base_cents, v_discount
        FROM public.tournament_entry_fees f
       WHERE f.tournament_id = v_t.id AND f.tier = 'standard';
      v_base_cents := v_base_cents - v_discount;
      SELECT a.* INTO v_amounts
        FROM public.tournament_details d,
             compute_registration_amounts(v_base_cents, d.commission_rate, d.commission_min_cents) a
       WHERE d.tournament_id = v_t.id;

      INSERT INTO public.registrations (
        player_id, tournament_id, entry_fee_id, status,
        created_at, confirmed_at, cancelled_at, cancellation_reason
      ) VALUES (
        player_ids[i], v_t.id, v_fee_id,
        CASE WHEN reg_status = 'confirmed' THEN 'confirmed' ELSE 'cancelled' END::registration_status,
        v_reg_at,
        CASE WHEN reg_status = 'confirmed' THEN v_settled_at END,
        CASE WHEN reg_status = 'payment_failed' THEN v_settled_at
             WHEN reg_status = 'payment_expired' THEN v_reg_at + interval '10 minutes' END,
        CASE WHEN reg_status <> 'confirmed' THEN reg_status::public.registration_cancellation_reason END
      ) RETURNING id INTO new_reg_id;

      -- One checkout attempt per registration (#506): the CHIP purchase, its
      -- link and its status live there, and the payment row is its line item.
      INSERT INTO public.checkout_attempts (
        tournament_id, payer_user_id, status, total_gross_cents, currency,
        gateway_transaction_id, payment_method, due_at, paid_at, created_at
      ) VALUES (
        v_t.id, payer_user_ids[i],
        CASE reg_status
          WHEN 'confirmed'      THEN 'paid'::payment_status
          WHEN 'payment_failed' THEN 'failed'::payment_status
          ELSE                       'pending'::payment_status
        END,
        v_amounts.gross_amount_cents,
        'MYR',
        -- Every attempt had a CHIP purchase created for it, paid or not.
        'SEED-' || upper(substring(md5(new_reg_id::text), 1, 12)),
        -- CHIP's transaction_data.payment_method values, as the webhook records them.
        CASE WHEN reg_status = 'confirmed'
          THEN (ARRAY['fpx_b2c','visa','mastercard','dnqr','fpx_b2c'])[(reg_idx % 5) + 1]
        END,
        v_reg_at + interval '10 minutes',
        CASE WHEN reg_status = 'confirmed' THEN v_settled_at END,
        v_reg_at
      ) RETURNING id INTO new_att_id;

      INSERT INTO public.payments (
        checkout_attempt_id, registration_id, tournament_id, entry_fee_id,
        gross_amount_cents, platform_fee_cents, net_amount_cents
      ) VALUES (
        new_att_id, new_reg_id, v_t.id, v_fee_id,
        v_amounts.gross_amount_cents, v_amounts.platform_fee_cents,
        v_amounts.net_amount_cents
      ) RETURNING id INTO new_pay_id;

      UPDATE public.registrations SET current_payment_id = new_pay_id WHERE id = new_reg_id;

      IF reg_status = 'confirmed' AND v_amounts.gross_amount_cents > 0 THEN
        INSERT INTO public.ledger (
          type, amount_cents, tournament_id, organization_id, checkout_attempt_id, created_at
        ) VALUES (
          'checkout', v_amounts.gross_amount_cents, v_t.id, v_t.organization_id, new_att_id, v_settled_at
        );
      END IF;

      CASE reg_status
        WHEN 'confirmed'      THEN n_confirmed := n_confirmed + 1;
        WHEN 'payment_failed' THEN n_failed    := n_failed + 1;
        ELSE                       n_expired   := n_expired + 1;
      END CASE;

      n_regs  := n_regs + 1;
      reg_idx := reg_idx + 1;
    END LOOP;
  END LOOP;

  RAISE NOTICE '  > % registrations, each with one payment attempt (% confirmed/paid, % failed, % expired)',
    reg_idx, n_confirmed, n_failed, n_expired;

  -- ===========================================================================
  -- 5. WINNERS
  --
  -- The two tournaments that ended within the past list's window have their
  -- winners entered, as record_tournament_winner stores them: one confirmed
  -- player per prize, a player winning one prize per tournament, entered by
  -- the owner on the evening of the last day. Written directly because the
  -- function refuses once the results are final (results_final_on). The
  -- ongoing one is left for its organizer to enter.
  --   Open 1st–3rd        the first three confirmed players
  --   Best Female Player  the first confirmed woman not already a winner
  --   Best Under-1500     the next confirmed player not already a winner
  -- ===========================================================================
  RAISE NOTICE '[5/5] Seeding winners...';

  FOR v_t IN SELECT * FROM tournaments WHERE id = ANY(tourney_ids[1:2]) LOOP
    FOR v_prize IN
      SELECT p.id, c.name AS category, p.placement
      FROM tournament_prizes p
      JOIN tournament_prize_categories c ON c.id = p.category_id
      WHERE p.tournament_id = v_t.id
      ORDER BY c.name = 'Best Under-1500', c.sort_order, p.placement
    LOOP
      SELECT r.player_id INTO v_winner
      FROM registrations r
      JOIN players pl ON pl.id = r.player_id
      WHERE r.tournament_id = v_t.id
        AND r.status = 'confirmed'
        AND (v_prize.category <> 'Best Female Player' OR pl.gender = 'female')
        AND NOT EXISTS (SELECT 1 FROM tournament_prizes w
                        WHERE w.tournament_id = v_t.id AND w.winner = r.player_id)
      ORDER BY r.confirmed_at, r.id
      LIMIT 1;
      CONTINUE WHEN NOT FOUND;

      UPDATE public.tournament_prizes
      SET winner            = v_winner,
          winner_entered_by = (SELECT owner.user_id FROM organization_staff owner
                               WHERE owner.organization_id = v_t.organization_id
                                 AND owner.role_id = r_owner_id),
          winner_entered_at = (v_t.end_date + time '19:00') AT TIME ZONE v_t.timezone
      WHERE id = v_prize.id;
    END LOOP;
    n_winners := n_winners + (SELECT count(*) FROM tournament_prizes
                              WHERE tournament_id = v_t.id AND winner IS NOT NULL);
  END LOOP;

  RAISE NOTICE '  > % winners entered on the 2 recently ended tournaments', n_winners;
  RAISE NOTICE '';
  RAISE NOTICE '=== Seed complete ===';
  RAISE NOTICE 'All accounts are verified and login-ready. Password: Abcd!234';

END;
$$;

RESET app.audit_context;
