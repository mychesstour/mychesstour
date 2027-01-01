-- =============================================================================
-- Staging seed data
-- MY Chess Tour
--
-- Creates 1 platform admin, 7 organizations, 60 players and 61 tournaments,
-- with registrations, payments, payouts and winners to match.
--
-- Accounts. The admin and the organizers use real inboxes, so the emails the
-- app sends them can be read:
--   admin@mychesstour.com     platform admin
--   the 7 in seed_organizers  each owns one approved organization
-- Every player with a login has an example.com address, which reaches nobody.
--
-- Password for all seed accounts: Abcd!234
-- This file is public, so on a site other people can open, change the admin's
-- and the organizers' passwords ("Forgot password") right after seeding.
--
-- Tournaments. Every name starts with "Demo", so nobody takes one for a real
-- event. The list is seed_tournaments below, one row each, and says what every
-- one is for:
--   1-10   rated by FIDE, nationally, both or neither x classical, rapid, blitz
--   11-24  open to all, covering every entry fee tier, early birds and late fees
--   25-38  restricted: juniors, seniors, women, nationality, rating
--   39-51  other formats, venues, and states of registration
--   52-53  ended within the last 30 days
--   54-61  archived
-- Dates are relative to the day the seed runs, so it never goes stale.
--
-- Run it on a freshly built database (supabase/staging/drop_all.sql, then
-- `supabase db push`). It is one transaction: if it fails, nothing is left.
--
-- Inserting into auth.users fires on_auth_user_created, which writes the
-- public.users row (id = the auth id) and the account holder's own players row,
-- as signup does. Registrations, winners and other person columns take the
-- player's id (players.id), never the account's.
-- =============================================================================

BEGIN;

-- Tag all audit log entries created during seeding
SET LOCAL app.audit_context = 'seed';

-- =============================================================================
-- The data
-- =============================================================================

CREATE TEMP TABLE seed_organizers (
  n           integer PRIMARY KEY,
  email       text NOT NULL,
  last_name   text NOT NULL,
  org_name    text NOT NULL,
  entity_type org_entity_type NOT NULL,
  reg_number  text,
  plan        pricing_plan NOT NULL,
  bank_code   text NOT NULL,
  bank_name   text NOT NULL,
  description text NOT NULL
) ON COMMIT DROP;

-- One of every entity type. Bank codes must exist in MALAYSIAN_BANKS
-- (src/lib/reference/malaysian-banks.ts), and a company's number is its
-- 12-digit SSM one.
INSERT INTO seed_organizers VALUES
  (1, 'hafiz@mychesstour.com',   'One',   'Demo National Chess Federation', 'sports_body', 'PJS-001001-14', 'sports_body', 'MBBEMYKL', 'Maybank',          'A sports body, on the sports-body pricing plan.'),
  (2, 'social@mychesstour.com',  'Two',   'Demo Selangor Chess Academy',    'company',     '201901000002',  'standard',    'CIBBMYKL', 'CIMB Bank',        'A company that runs chess classes and events.'),
  (3, 'support@mychesstour.com', 'Three', 'Demo Penang Chess Society',      'society',     'PPM-001003-07', 'standard',    'PBBEMYKL', 'Public Bank',      'A registered society.'),
  (4, 'ops@mychesstour.com',     'Four',  'Demo Johor Chess Club',          'society',     'PPM-001004-01', 'standard',    'RHBBMYKL', 'RHB Bank',         'A registered society.'),
  (5, 'privacy@mychesstour.com', 'Five',  'Demo School Chess Council',      'institution', NULL,            'standard',    'HLBBMYKL', 'Hong Leong Bank',  'An institution that runs events for juniors.'),
  (6, 'missingnins58@gmail.com', 'Six',   'Demo Ipoh Chess Weekends',       'independent', NULL,            'standard',    'MBBEMYKL', 'Maybank',          'An independent organizer.'),
  (7, 'mhafiz9676@gmail.com',    'Seven', 'Demo Borneo Chess Events',       'company',     '202001000007',  'standard',    'CIBBMYKL', 'CIMB Bank',        'A company that runs events in Sabah and Sarawak.');

CREATE TEMP TABLE seed_players (
  n           integer PRIMARY KEY,
  first_name  text NOT NULL,
  last_name   text NOT NULL,
  gender      gender NOT NULL,
  age         integer NOT NULL,   -- on the day the seed runs
  nationality text NOT NULL,
  title       chess_title,
  standard    integer,            -- FIDE ratings; all NULL: no FIDE ID
  rapid       integer,
  blitz       integer,
  national    integer,            -- NULL: no national rating ID
  oku         approval_status,
  guardian    integer,            -- the player who manages this one
  user_id     uuid,
  player_id   uuid,
  payer_id    uuid
) ON COMMIT DROP;

-- 1-40 have an account. 41-60 are juniors: under-18s can't hold one (#710), so
-- each is a dependent of an adult here. None is over 16, so none turns 18 and
-- sets off the age-out emails (#721) for a year.
INSERT INTO seed_players (n, first_name, last_name, gender, age, nationality, title, standard, rapid, blitz, national, oku, guardian) VALUES
  ( 1, 'Farid',     'Rahman',      'male',   34, 'MY', 'GM',  2510, 2480, 2495, 2450, NULL,       NULL),
  ( 2, 'Mei Ling',  'Tan',         'female', 31, 'MY', 'WGM', 2320, 2290, 2275, 2260, NULL,       NULL),
  ( 3, 'Arif',      'Ismail',      'male',   28, 'MY', 'IM',  2405, 2390, 2410, 2380, NULL,       NULL),
  ( 4, 'Priya',     'Nair',        'female', 27, 'MY', 'WIM', 2215, 2180, 2190, 2170, NULL,       NULL),
  ( 5, 'Jun Kai',   'Wong',        'male',   24, 'SG', 'FM',  2305, 2310, 2330, NULL, NULL,       NULL),
  ( 6, 'Kumar',     'Pillai',      'male',   45, 'MY', 'FM',  2290, 2250, 2230, 2240, NULL,       NULL),
  ( 7, 'Aisyah',    'Osman',       'female', 23, 'MY', 'WFM', 2105, 2080, 2070, 2050, NULL,       NULL),
  ( 8, 'Hassan',    'Daud',        'male',   52, 'MY', 'CM',  2190, 2150, 2120, 2130, NULL,       NULL),
  ( 9, 'Dewi',      'Santoso',     'female', 29, 'ID', 'WCM', 2010, 1990, 1985, NULL, NULL,       NULL),
  (10, 'Wei Jian',  'Lim',         'male',   38, 'MY', NULL,  2055, 2010, 1995, 2020, NULL,       NULL),
  (11, 'Zaid',      'Kamaruddin',  'male',   41, 'MY', NULL,  1985, 1950, 1930, 1960, NULL,       NULL),
  (12, 'Suresh',    'Gopal',       'male',   36, 'MY', NULL,  1920, 1905, 1890, 1900, 'approved', NULL),
  (13, 'Hui Xin',   'Ong',         'female', 33, 'MY', NULL,  1870, 1840, 1850, 1860, NULL,       NULL),
  (14, 'Somchai',   'Srisai',      'male',   44, 'TH', NULL,  1835, 1820, 1810, NULL, NULL,       NULL),
  (15, 'Nur',       'Hamid',       'female', 39, 'MY', NULL,  1790, 1760, 1745, 1770, NULL,       NULL),
  (16, 'Rizal',     'Ghani',       'male',   47, 'MY', NULL,  1755, 1740, 1730, 1725, NULL,       NULL),
  (17, 'Ying',      'Goh',         'female', 26, 'SG', NULL,  1710, 1695, 1680, NULL, NULL,       NULL),
  (18, 'Ibrahim',   'Salleh',      'male',   68, 'MY', NULL,  1690, 1650, 1620, 1670, NULL,       NULL),
  (19, 'Ganesan',   'Krishnan',    'male',   71, 'MY', NULL,  1640, 1600, 1580, 1630, NULL,       NULL),
  (20, 'Siti',      'Yusof',       'female', 66, 'MY', NULL,  1580, 1555, 1540, 1560, NULL,       NULL),
  (21, 'Chin Hock', 'Lee',         'male',   74, 'MY', NULL,  NULL, NULL, NULL, 1540, NULL,       NULL),
  (22, 'Budi',      'Wijaya',      'male',   57, 'ID', NULL,  1660, 1630, 1615, NULL, NULL,       NULL),
  (23, 'Fatimah',   'Zakaria',     'female', 54, 'MY', NULL,  1525, 1500, 1490, 1510, NULL,       NULL),
  (24, 'Murali',    'Chandran',    'male',   61, 'MY', NULL,  1610, 1575, 1560, 1590, 'approved', NULL),
  (25, 'Ah Kow',    'Yap',         'male',   58, 'MY', NULL,  NULL, NULL, NULL, 1450, NULL,       NULL),
  (26, 'Amirul',    'Azman',       'male',   22, 'MY', NULL,  1560, 1590, 1605, 1550, NULL,       NULL),
  (27, 'Farah',     'Talib',       'female', 25, 'MY', NULL,  1495, 1480, 1470, 1480, 'approved', NULL),
  (28, 'Danish',    'Mansor',      'male',   20, 'MY', NULL,  1430, 1465, 1490, 1420, NULL,       NULL),
  (29, 'Xin Hui',   'Chin',        'female', 19, 'MY', NULL,  1385, 1400, 1415, 1370, NULL,       NULL),
  (30, 'Marcus',    'Teo',         'male',   35, 'SG', NULL,  1450, 1440, 1435, NULL, NULL,       NULL),
  (31, 'Izzat',     'Abdullah',    'male',   30, 'MY', NULL,  NULL, NULL, NULL, 1320, NULL,       NULL),
  (32, 'Kavitha',   'Rajan',       'female', 37, 'MY', NULL,  NULL, NULL, NULL, 1275, 'pending',  NULL),
  (33, 'Khairul',   'Rashid',      'male',   42, 'MY', NULL,  NULL, NULL, NULL, 1210, NULL,       NULL),
  (34, 'Ploy',      'Chaiyasit',   'female', 32, 'TH', NULL,  1340, 1325, 1310, NULL, NULL,       NULL),
  (35, 'Daniel',    'Smith',       'male',   40, 'GB', NULL,  1775, 1760, 1750, NULL, NULL,       NULL),
  (36, 'Anjali',    'Menon',       'female', 43, 'IN', NULL,  1685, 1660, 1645, NULL, NULL,       NULL),
  (37, 'Syafiq',    'Zainal',      'male',   21, 'MY', NULL,  NULL, NULL, NULL, NULL, NULL,       NULL),
  (38, 'Amirah',    'Hashim',      'female', 28, 'MY', NULL,  NULL, NULL, NULL, NULL, NULL,       NULL),
  (39, 'Hao',       'Ng',          'male',   46, 'MY', NULL,  NULL, NULL, NULL, 1390, NULL,       NULL),
  (40, 'Rosmah',    'Idris',       'female', 51, 'MY', NULL,  1410, 1395, 1380, 1400, NULL,       NULL),
  (41, 'Adam',      'Kamaruddin',  'male',   16, 'MY', NULL,  1880, 1895, 1910, 1850, NULL,       11),
  (42, 'Sofia',     'Kamaruddin',  'female', 13, 'MY', NULL,  1620, 1610, 1605, 1600, NULL,       11),
  (43, 'Rayyan',    'Kamaruddin',  'male',    8, 'MY', NULL,  NULL, NULL, NULL, NULL, NULL,       11),
  (44, 'Xin Yi',    'Lim',         'female', 15, 'MY', NULL,  1725, 1700, 1690, 1705, NULL,       10),
  (45, 'Zhi Hao',   'Lim',         'male',   11, 'MY', NULL,  1510, 1535, 1540, 1500, NULL,       10),
  (46, 'Zhi Wei',   'Lim',         'male',    7, 'MY', NULL,  NULL, NULL, NULL, 1020, NULL,       10),
  (47, 'Arjun',     'Gopal',       'male',   14, 'MY', NULL,  1560, 1550, 1545, 1530, NULL,       12),
  (48, 'Kavya',     'Gopal',       'female', 10, 'MY', NULL,  1290, 1300, 1310, 1260, NULL,       12),
  (49, 'Iman',      'Hamid',       'female', 12, 'MY', NULL,  1355, 1340, 1335, 1330, 'approved', 15),
  (50, 'Hakim',     'Hamid',       'male',    9, 'MY', NULL,  NULL, NULL, NULL, 1105, NULL,       15),
  (51, 'Aiman',     'Ghani',       'male',   15, 'MY', NULL,  1665, 1680, 1690, 1640, NULL,       16),
  (52, 'Alia',      'Ghani',       'female', 16, 'MY', NULL,  1595, 1580, 1570, 1575, NULL,       16),
  (53, 'Ryan',      'Teo',         'male',   13, 'SG', NULL,  1480, 1475, 1465, NULL, NULL,       30),
  (54, 'Chloe',     'Teo',         'female', 10, 'SG', NULL,  1245, 1230, 1220, NULL, NULL,       30),
  (55, 'Ethan',     'Teo',         'male',    7, 'SG', NULL,  NULL, NULL, NULL, NULL, NULL,       30),
  (56, 'Mei Xuan',  'Ng',          'female', 14, 'MY', NULL,  1420, 1410, 1405, 1400, NULL,       39),
  (57, 'Jia Jun',   'Ng',          'male',   12, 'MY', NULL,  1315, 1330, 1340, 1290, NULL,       39),
  (58, 'Batrisyia', 'Rashid',      'female',  9, 'MY', NULL,  NULL, NULL, NULL, 1085, NULL,       33),
  (59, 'Irfan',     'Rashid',      'male',   16, 'MY', NULL,  1540, 1525, 1515, 1505, NULL,       33),
  (60, 'Putri',     'Santoso',     'female', 11, 'ID', NULL,  1265, 1250, 1240, NULL, NULL,        9);

CREATE TEMP TABLE seed_venues (
  code    text PRIMARY KEY,
  name    text NOT NULL,
  city    text NOT NULL,
  state   text NOT NULL,
  country text NOT NULL,
  tz      text NOT NULL
) ON COMMIT DROP;

-- A tournament's dates are calendar dates at its venue, so the time zone has to
-- be the venue's (VENUE_TIME_ZONES, src/lib/tournaments/datetime.ts). Bangkok
-- and Jakarta are at UTC+7, where the date can differ from Malaysia's. TH, ID
-- and SG aren't in SUPPORTED_COUNTRIES (src/lib/tournaments/venues.ts), so
-- editing one of those tournaments in the form falls back to Malaysia.
INSERT INTO seed_venues VALUES
  ('KL',  'Demo City Hall',          'Kuala Lumpur',   'W.P. Kuala Lumpur', 'MY', 'Asia/Kuala_Lumpur'),
  ('SEL', 'Demo Community Centre',   'Petaling Jaya',  'Selangor',          'MY', 'Asia/Kuala_Lumpur'),
  ('PNG', 'Demo Heritage Hall',      'George Town',    'Pulau Pinang',      'MY', 'Asia/Kuala_Lumpur'),
  ('JHR', 'Demo Sports Complex',     'Johor Bahru',    'Johor',             'MY', 'Asia/Kuala_Lumpur'),
  ('PRK', 'Demo Town Hall',          'Ipoh',           'Perak',             'MY', 'Asia/Kuala_Lumpur'),
  ('SBH', 'Demo Waterfront Hall',    'Kota Kinabalu',  'Sabah',             'MY', 'Asia/Kuala_Lumpur'),
  ('SWK', 'Demo Riverside Hall',     'Kuching',        'Sarawak',           'MY', 'Asia/Kuala_Lumpur'),
  ('MLK', 'Demo Old Town Hall',      'Melaka',         'Melaka',            'MY', 'Asia/Kuala_Lumpur'),
  ('BKK', 'Demo Bangkok Chess Hall', 'Bangkok',        'Bangkok',           'TH', 'Asia/Bangkok'),
  ('JKT', 'Demo Jakarta Chess Hall', 'Jakarta',        'Jakarta',           'ID', 'Asia/Jakarta'),
  ('SIN', 'Demo Singapore Hall',     'Singapore',      'Singapore',         'SG', 'Asia/Singapore');

CREATE TEMP TABLE seed_tournaments (
  n           integer PRIMARY KEY,
  name        text NOT NULL,      -- its slug is at most 50 characters
  about       text NOT NULL,
  org         integer NOT NULL REFERENCES seed_organizers,
  venue       text NOT NULL REFERENCES seed_venues,
  starts_in   integer NOT NULL,   -- days from today; negative: has started
  days        integer NOT NULL,
  category    time_control_category NOT NULL,
  fide        boolean NOT NULL,
  nat         boolean NOT NULL,
  fees        jsonb NOT NULL,     -- see seed_fees
  entrants    integer NOT NULL,   -- how many players to register
  rules       jsonb NOT NULL DEFAULT '{}',
  id          uuid
) ON COMMIT DROP;

-- fees: a list in the app's own shape, except for the two prices that depend on
-- the dates:
--   early: [discount in sen, days before the registration deadline it ends]
--   late:  sen added, from 2 days before the registration deadline
-- rules: everything that isn't the default, by name:
--   max_rating, min_age, max_age, age_cutoff, nationality, gender   who can enter
--   format, rounds, base, increment, delay                          how it's played
--   cap           player limit (default 100; null for none)
--   closes        days before the start that registration closes (default 7)
--   prizes        'none', or 'oku' for an extra prize for OKU players
--   state         'draft', 'closed', 'paused' or 'cancelled'
--   all_confirmed every entry is paid, none failed or expired
INSERT INTO seed_tournaments (n, name, about, org, venue, starts_in, days, category, fide, nat, fees, entrants, rules) VALUES
  -- ---- what it is rated by, and the time control ------------------------------
  ( 1, 'Demo FIDE-Rated Classical',       'Rated by FIDE only.',                          1, 'KL',  45, 3, 'classical', true,  false, '[{"tier":"standard","amount_cents":8000}]', 14, '{}'),
  ( 2, 'Demo FIDE-Rated Rapid',           'Rated by FIDE only.',                          2, 'SEL', 24, 1, 'rapid',     true,  false, '[{"tier":"standard","amount_cents":5000}]', 12, '{}'),
  ( 3, 'Demo FIDE-Rated Blitz',           'Rated by FIDE only.',                          3, 'PNG', 31, 1, 'blitz',     true,  false, '[{"tier":"standard","amount_cents":3000}]', 12, '{}'),
  ( 4, 'Demo National-Rated Classical',   'Rated by the national federation only.',       4, 'JHR', 52, 2, 'classical', false, true,  '[{"tier":"standard","amount_cents":6000}]', 12, '{}'),
  ( 5, 'Demo National-Rated Rapid',       'Rated by the national federation only.',       5, 'KL',  17, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":4000}]', 14, '{}'),
  ( 6, 'Demo National-Rated Blitz',       'Rated by the national federation only.',       6, 'PRK', 38, 1, 'blitz',     false, true,  '[{"tier":"standard","amount_cents":2500}]', 10, '{}'),
  ( 7, 'Demo FIDE and National Classical','Rated by both FIDE and the national federation.', 1, 'KL',  66, 4, 'classical', true,  true,  '[{"tier":"standard","amount_cents":10000}]', 14, '{"rounds":9}'),
  ( 8, 'Demo FIDE and National Rapid',    'Rated by both FIDE and the national federation.', 7, 'SBH', 59, 1, 'rapid',     true,  true,  '[{"tier":"standard","amount_cents":5000}]', 10, '{}'),
  ( 9, 'Demo FIDE and National Blitz',    'Rated by both FIDE and the national federation.', 7, 'SWK', 73, 1, 'blitz',     true,  true,  '[{"tier":"standard","amount_cents":3000}]', 10, '{}'),
  (10, 'Demo Unrated Casual Rapid',       'Not rated by anyone.',                         6, 'PRK', 20, 1, 'rapid',     false, false, '[{"tier":"standard","amount_cents":2000}]', 10, '{"prizes":"none"}'),

  -- ---- entry fees, all open to everyone ---------------------------------------
  (11, 'Demo Open: Standard Fee',         'One price for everyone.',                      2, 'SEL', 26, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":5000}]', 8, '{}'),
  (12, 'Demo Open: Early Bird',           'RM15 off until the early bird ends.',          2, 'SEL', 48, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":6000,"early":[1500,14]}]', 10, '{}'),
  (13, 'Demo Open: Early Bird Ended',     'The early bird is over: full price now.',      3, 'PNG', 30, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":6000,"early":[1500,28]}]', 10, '{}'),
  (14, 'Demo Open: Late Fee Now',         'The late price is on: RM20 more.',             4, 'JHR',  3, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":5000,"late":2000}]', 10, '{"closes":2}'),
  (15, 'Demo Open: Early Bird and Late',  'An early bird, then the full price, then a late price.', 1, 'KL', 55, 2, 'classical', true, true, '[{"tier":"standard","amount_cents":9000,"early":[2000,21],"late":3000}]', 10, '{}'),
  (16, 'Demo Open: Titled Players',       'Free for grandmasters and international masters, half price for other titles.', 1, 'KL', 41, 2, 'classical', true, true, '[{"tier":"standard","amount_cents":10000},{"tier":"titled_players","amount_cents":0,"titles":["GM","WGM","IM","WIM"]},{"tier":"titled_players","amount_cents":5000,"titles":["FM","WFM","CM","WCM"]}]', 14, '{}'),
  (17, 'Demo Open: Rating Bands',         'A price for each rating band: 2000 and over, 1600 to 1999, and under 1600.', 3, 'PNG', 34, 1, 'rapid', true, false, '[{"tier":"standard","amount_cents":8000},{"tier":"rating_based","amount_cents":3000,"min_rating":2000},{"tier":"rating_based","amount_cents":5000,"min_rating":1600,"max_rating":1999},{"tier":"rating_based","amount_cents":6000,"max_rating":1599}]', 14, '{}'),
  (18, 'Demo Open: Age Groups',           'Cheaper for under 12, 12 to 17, and 60 and over.', 5, 'KL', 27, 1, 'rapid', false, true, '[{"tier":"standard","amount_cents":6000},{"tier":"age_based","amount_cents":2000,"max_age":12},{"tier":"age_based","amount_cents":3500,"min_age":12,"max_age":18},{"tier":"age_based","amount_cents":3000,"min_age":60}]', 16, '{}'),
  (19, 'Demo Open: Nationality',          'Cheaper for Malaysians and for Singaporeans.', 4, 'JHR', 36, 1, 'rapid', true, false, '[{"tier":"standard","amount_cents":9000},{"tier":"nationality","amount_cents":5000,"nationality":"MY"},{"tier":"nationality","amount_cents":7000,"nationality":"SG"}]', 16, '{}'),
  (20, 'Demo Open: OKU',                  'Cheaper for players with an approved OKU card, with a prize for them.', 6, 'PRK', 43, 1, 'rapid', false, true, '[{"tier":"standard","amount_cents":5000},{"tier":"oku","amount_cents":1000}]', 14, '{"prizes":"oku"}'),
  (21, 'Demo Open: Free Entry',           'Nobody pays.',                                 5, 'SEL', 22, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":0}]', 12, '{"prizes":"none"}'),
  (22, 'Demo Open: Lowest Fee',           'RM5, the least a paid entry can cost.',        6, 'PRK', 29, 1, 'blitz',     false, false, '[{"tier":"standard","amount_cents":500}]', 8, '{"prizes":"none"}'),
  (23, 'Demo Open: Every Fee Tier',       'Standard, titled, rating, age, nationality and OKU fees together.', 2, 'SEL', 50, 2, 'classical', true, true, '[{"tier":"standard","amount_cents":10000},{"tier":"titled_players","amount_cents":0,"titles":["GM","WGM","IM","WIM","FM","WFM","CM","WCM"]},{"tier":"rating_based","amount_cents":7000,"min_rating":2000},{"tier":"age_based","amount_cents":5000,"max_age":18},{"tier":"age_based","amount_cents":6000,"min_age":60},{"tier":"nationality","amount_cents":8000,"nationality":"MY"},{"tier":"oku","amount_cents":3000}]', 20, '{}'),
  (24, 'Demo Open: Every Fee, Early and Late', 'Every fee tier, each paid one with its own early bird and late price.', 7, 'SBH', 62, 1, 'rapid', true, true, '[{"tier":"standard","amount_cents":8000,"early":[1500,21],"late":2000},{"tier":"titled_players","amount_cents":2000,"titles":["GM","WGM","IM","WIM","FM","WFM","CM","WCM"],"early":[500,21],"late":500},{"tier":"rating_based","amount_cents":5000,"min_rating":1900,"early":[1000,21],"late":1000},{"tier":"age_based","amount_cents":4000,"max_age":18,"early":[1000,21],"late":1000},{"tier":"age_based","amount_cents":4500,"min_age":60,"early":[1000,21],"late":1000},{"tier":"nationality","amount_cents":6000,"nationality":"MY","early":[1000,21],"late":1500},{"tier":"oku","amount_cents":2500,"early":[500,21],"late":500}]', 20, '{}'),

  -- ---- who can enter ----------------------------------------------------------
  (25, 'Demo Junior Under-8 Rapid',       'For players under 8.',                         5, 'KL',  28, 1, 'rapid',     false, false, '[{"tier":"standard","amount_cents":1500}]', 2, '{"max_age":8,"rounds":5}'),
  (26, 'Demo Junior Under-12 Rapid',      'For players under 12.',                        5, 'KL',  28, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":2500}]', 8, '{"max_age":12}'),
  (27, 'Demo Junior Under-18 Classical',  'For players under 18.',                        5, 'SEL', 40, 2, 'classical', true,  true,  '[{"tier":"standard","amount_cents":5000,"early":[1000,10]}]', 12, '{"max_age":18}'),
  (28, 'Demo Junior 10 to 15 Blitz',      'For ages 10 to 15, counted on the first day.', 5, 'PNG', 47, 1, 'blitz',     false, true,  '[{"tier":"standard","amount_cents":2000}]', 8, '{"min_age":10,"max_age":16,"age_cutoff":"birthday"}'),
  (29, 'Demo Senior 50+ Classical',       'For players 50 and over, counted on 31 December as FIDE does.', 3, 'PNG', 57, 3, 'classical', true, true, '[{"tier":"standard","amount_cents":6000}]', 8, '{"min_age":50,"age_cutoff":"december_31"}'),
  (30, 'Demo Senior 65+ Rapid',           'For players 65 and over, counted on 31 December as FIDE does.', 6, 'PRK', 33, 1, 'rapid', false, true, '[{"tier":"standard","amount_cents":3000}]', 4, '{"min_age":65,"age_cutoff":"december_31"}'),
  (31, 'Demo Women Classical',            'For women.',                                   1, 'KL',  64, 2, 'classical', true,  true,  '[{"tier":"standard","amount_cents":6000}]', 12, '{"gender":"female"}'),
  (32, 'Demo Girls Under-16 Rapid',       'For girls under 16.',                          5, 'JHR', 25, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":2500}]', 6, '{"gender":"female","max_age":16}'),
  (33, 'Demo Malaysians Only Classical',  'For Malaysian players.',                       1, 'KL',  71, 3, 'classical', true,  true,  '[{"tier":"standard","amount_cents":7000}]', 14, '{"nationality":"MY"}'),
  (34, 'Demo Singaporeans Only Rapid',    'For Singaporean players, held in Singapore.',  4, 'SIN', 46, 1, 'rapid',     true,  false, '[{"tier":"standard","amount_cents":5000}]', 4, '{"nationality":"SG"}'),
  (35, 'Demo Under-1400 Rapid',           'For ratings up to 1399, by national rating.',  2, 'SEL', 21, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":3000}]', 10, '{"max_rating":1399}'),
  (36, 'Demo Under-1800 Classical',       'For ratings up to 1799, by FIDE standard rating.', 4, 'JHR', 53, 2, 'classical', true, false, '[{"tier":"standard","amount_cents":6000}]', 12, '{"max_rating":1799}'),
  (37, 'Demo Under-2000 Blitz',           'For ratings up to 1999, by FIDE blitz rating.', 3, 'PNG', 39, 1, 'blitz',    true,  true,  '[{"tier":"standard","amount_cents":3000}]', 12, '{"max_rating":1999}'),
  (38, 'Demo Malaysian Girls Under-18',   'Nationality, gender, age and rating limits together.', 5, 'KL', 68, 2, 'classical', true, true, '[{"tier":"standard","amount_cents":4000}]', 5, '{"nationality":"MY","gender":"female","max_age":18,"max_rating":1699}'),

  -- ---- formats, venues and states of registration -----------------------------
  (39, 'Demo Round Robin Invitational',   'Everyone plays everyone: 10 players.',         1, 'KL',  35, 5, 'classical', true,  true,  '[{"tier":"standard","amount_cents":15000}]', 6, '{"format":"round_robin","rounds":9,"cap":10}'),
  (40, 'Demo Knockout Blitz',             'A knockout for 16 players.',                   2, 'SEL', 32, 1, 'blitz',     false, false, '[{"tier":"standard","amount_cents":2000}]', 8, '{"format":"knockout","rounds":4,"cap":16}'),
  (41, 'Demo Delay Clock Rapid',          'A clock with a 5-second delay and no increment.', 6, 'PRK', 44, 1, 'rapid',  false, true,  '[{"tier":"standard","amount_cents":3500}]', 6, '{"base":25,"increment":0,"delay":5}'),
  (42, 'Demo No Player Limit Rapid',      'As many players as want to come.',             7, 'SWK', 49, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":3000}]', 10, '{"cap":null}'),
  (43, 'Demo Bangkok Blitz',              'In Bangkok, an hour behind Malaysia.',         1, 'BKK', 37, 1, 'blitz',     true,  false, '[{"tier":"standard","amount_cents":4000}]', 8, '{}'),
  (44, 'Demo Jakarta Rapid',              'In Jakarta, an hour behind Malaysia.',         7, 'JKT', 54, 1, 'rapid',     true,  false, '[{"tier":"standard","amount_cents":4000}]', 8, '{}'),
  (45, 'Demo Full Tournament',            'Full: all 12 places are taken.',               3, 'PNG', 19, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":4000}]', 12, '{"cap":12,"all_confirmed":true}'),
  (46, 'Demo One Place Left',             '11 of 12 places are taken.',                   4, 'JHR', 23, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":4000}]', 11, '{"cap":12,"all_confirmed":true}'),
  (47, 'Demo Registration Closed',        'The organizer closed registration early.',     2, 'SEL', 16, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":4000}]', 8, '{"state":"closed"}'),
  (48, 'Demo Registration Paused',        'The organizer asked to cancel, and an admin has to decide.', 4, 'JHR', 42, 1, 'rapid', false, true, '[{"tier":"standard","amount_cents":4000}]', 6, '{"state":"paused"}'),
  (49, 'Demo Cancelled Tournament',       'Cancelled. Entry was free, so there is nothing to refund.', 6, 'PRK', 51, 1, 'rapid', false, true, '[{"tier":"standard","amount_cents":0}]', 6, '{"state":"cancelled","prizes":"none"}'),
  (50, 'Demo Draft Tournament',           'A draft that is ready to publish.',            3, 'PNG', 80, 2, 'classical', true,  true,  '[{"tier":"standard","amount_cents":7000}]', 0, '{"state":"draft"}'),
  (51, 'Demo Ongoing Classical',          'Being played now. Its winners can be entered on the last day.', 1, 'KL', -1, 3, 'classical', true, true, '[{"tier":"standard","amount_cents":8000}]', 16, '{}'),

  -- ---- ended within the last 30 days ------------------------------------------
  (52, 'Demo Last Week Rapid',            'Ended last week. Its payout is due.',          2, 'SEL',  -6, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":5000}]', 16, '{}'),
  (53, 'Demo Last Month Blitz',           'Ended within the last 30 days, and paid out.', 3, 'PNG', -20, 1, 'blitz',     true,  true,  '[{"tier":"standard","amount_cents":3000},{"tier":"age_based","amount_cents":1500,"max_age":18}]', 16, '{"prizes":"oku"}'),

  -- ---- archived: ended more than 30 days ago ----------------------------------
  (54, 'Demo Archived FIDE Classical',    'In the archive.',                              1, 'KL',  -45, 3, 'classical', true,  false, '[{"tier":"standard","amount_cents":9000}]', 14, '{}'),
  (55, 'Demo Archived National Rapid',    'In the archive.',                              2, 'SEL', -75, 1, 'rapid',     false, true,  '[{"tier":"standard","amount_cents":4000}]', 14, '{}'),
  (56, 'Demo Archived Blitz',             'In the archive.',                              3, 'PNG', -120, 1, 'blitz',    true,  true,  '[{"tier":"standard","amount_cents":3000}]', 12, '{}'),
  (57, 'Demo Archived Junior Under-16',   'In the archive.',                              5, 'JHR', -210, 1, 'rapid',    false, true,  '[{"tier":"standard","amount_cents":2500}]', 10, '{"max_age":16}'),
  (58, 'Demo Archived Women Rapid',       'In the archive.',                              4, 'MLK', -300, 1, 'rapid',    true,  true,  '[{"tier":"standard","amount_cents":4000}]', 10, '{"gender":"female"}'),
  (59, 'Demo Archived Senior 50+',        'In the archive.',                              6, 'PRK', -400, 2, 'classical', false, true, '[{"tier":"standard","amount_cents":5000}]', 8, '{"min_age":50,"age_cutoff":"december_31"}'),
  (60, 'Demo Archived Free Rapid',        'In the archive.',                              7, 'SBH', -520, 1, 'rapid',    false, false, '[{"tier":"standard","amount_cents":0}]', 10, '{"prizes":"none"}'),
  (61, 'Demo Archived Under-1800 Rapid',  'In the archive.',                              7, 'SWK', -700, 1, 'rapid',    false, true,  '[{"tier":"standard","amount_cents":3500}]', 10, '{"max_rating":1799}');

-- Every tier's fee, one row each, with its dates worked out. A player is
-- registered at the cheapest fee they qualify for.
CREATE FUNCTION pg_temp.seed_fees(p_fees jsonb, p_deadline timestamptz, p_tz text)
RETURNS jsonb
LANGUAGE sql STABLE AS $fn$
  SELECT jsonb_agg(
    (fee - 'early' - 'late')
    -- "On or before this date" holds all of that day at the venue.
    || CASE WHEN fee ? 'early' THEN jsonb_build_object(
         'early_bird_discount_cents', fee -> 'early' -> 0,
         'early_bird_until', ((p_deadline AT TIME ZONE p_tz)::date - (fee -> 'early' ->> 1)::integer
                              + time '23:59:59') AT TIME ZONE p_tz)
       ELSE '{}' END
    || CASE WHEN fee ? 'late' THEN jsonb_build_object(
         'late_fee_cents', fee -> 'late',
         'late_from', p_deadline - interval '2 days')
       ELSE '{}' END
    ORDER BY ord)
  FROM jsonb_array_elements(p_fees) WITH ORDINALITY AS f(fee, ord);
$fn$;

-- The rating a tournament goes by, as resolvePlayerRating
-- (src/app/[locale]/tournaments/utils.ts) and start_checkout read it: the FIDE
-- one for its time control, or the national one if it is only rated nationally.
CREATE FUNCTION pg_temp.seed_rating(p_t tournaments, p_player players)
RETURNS integer
LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE(
    CASE WHEN p_t.is_fide_rated OR NOT p_t.is_national_rated THEN
      (SELECT CASE p_t.time_control_category WHEN 'blitz' THEN r.blitz WHEN 'rapid' THEN r.rapid ELSE r.standard END
       FROM current_fide_rating(p_player) r)
    END,
    CASE WHEN NOT p_t.is_fide_rated THEN
      (SELECT r.rating
       FROM player_national_rating_ids n, current_national_rating(n) r
       WHERE n.player_id = p_player.id AND n.country = p_t.venue_country)
    END);
$fn$;

-- The cheapest fee the player qualifies for, or NULL if they can't enter at all
-- (checkRestrictions and start_checkout hold the same rules).
CREATE FUNCTION pg_temp.seed_fee_for(p_t tournaments, p_player players)
RETURNS smallint
LANGUAGE sql STABLE AS $fn$
  SELECT f.id
  FROM player_details d
  CROSS JOIN LATERAL (SELECT pg_temp.seed_rating(p_t, p_player) AS rating) r
  JOIN tournament_entry_fees f ON f.tournament_id = p_t.id
  WHERE d.player_id = p_player.id
    AND (NOT p_t.is_fide_rated OR p_player.fide_id IS NOT NULL)
    AND (p_t.gender IS NULL OR p_t.gender = p_player.gender)
    AND (p_t.nationality IS NULL OR p_t.nationality = p_player.nationality)
    AND (p_t.max_rating IS NULL OR r.rating IS NULL OR r.rating <= p_t.max_rating)
    AND (num_nonnulls(p_t.min_age, p_t.max_age) = 0
         OR meets_age_rule(d.date_of_birth, p_t.age_cutoff, p_t.start_date, p_t.min_age, p_t.max_age))
    AND CASE f.tier
          WHEN 'standard'       THEN true
          WHEN 'titled_players' THEN EXISTS (SELECT 1 FROM fide_players fp
                                             WHERE fp.id = p_player.fide_id AND fp.title = ANY (f.titles))
          WHEN 'rating_based'   THEN (f.min_rating IS NULL OR r.rating >= f.min_rating)
                                     AND (f.max_rating IS NULL OR r.rating IS NULL OR r.rating <= f.max_rating)
          WHEN 'age_based'      THEN meets_age_rule(d.date_of_birth, p_t.age_cutoff, p_t.start_date, f.min_age, f.max_age)
          WHEN 'nationality'    THEN f.nationality = p_player.nationality
          WHEN 'oku'            THEN oku_verified(p_player)
        END
  ORDER BY f.amount_cents, f.id
  LIMIT 1;
$fn$;

-- A verified account that can log in, as signup leaves it. Email/password
-- sign-in resolves through auth.identities, which an insert into auth.users
-- doesn't create.
CREATE FUNCTION pg_temp.seed_account(
  p_email text, p_password_hash text, p_first text, p_last text, p_date_of_birth date, p_created_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql AS $fn$
DECLARE
  v_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change,
    email_change_token_new, email_change_token_current,
    phone_change, phone_change_token, reauthentication_token
  ) VALUES (
    v_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    p_email, p_password_hash, p_created_at,
    '{"provider":"email","providers":["email"]}',
    jsonb_build_object('first_name', p_first, 'last_name', p_last, 'date_of_birth', p_date_of_birth),
    p_created_at, p_created_at,
    '', '', '', '', '', '', '', ''
  );
  INSERT INTO auth.identities (
    provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at
  ) VALUES (
    v_id::text, v_id,
    jsonb_build_object('sub', v_id, 'email', p_email, 'email_verified', true, 'phone_verified', false),
    'email', p_created_at, p_created_at, p_created_at
  );
  UPDATE public.users SET verified_at = now() WHERE id = v_id;
  RETURN v_id;
END;
$fn$;

-- =============================================================================
-- Building it
-- =============================================================================

DO $$
DECLARE
  -- Keep in step with TERMS_VERSION in src/lib/reference/legal.ts: an older
  -- version opens every seeded account behind the re-acceptance gate.
  -- The organizers' one comes from current_organizer_agreement_version().
  c_terms_version  constant text := '2026-12-30';
  -- SENSITIVE_CONSENT_VERSION's 'health' entry, in the same file.
  c_health_version constant text := '2026-12-29';
  -- Before the oldest archived tournament was published.
  c_since          constant timestamptz := now() - interval '900 days';
  c_password_hash  constant text := crypt('Abcd!234', gen_salt('bf'));

  v_month       date := date_trunc('month', now() AT TIME ZONE 'Asia/Kuala_Lumpur');
  v_admin_id    uuid;
  v_owner_role  integer;
  v_org_ids     uuid[] := '{}';
  v_owner_ids   uuid[] := '{}';
  o             seed_organizers;
  p             seed_players;
  s             seed_tournaments;
  v             seed_venues;
  t             tournaments;
  v_user_id     uuid;
  v_org_id      uuid;
  v_start       date;
  v_end         date;
  v_deadline    timestamptz;
  v_published   timestamptz;
  v_closed      timestamptz;
  v_draft       boolean;
  v_free        boolean;
  v_prizes      jsonb;
  v_request_id  integer;
  v_guardianship_id uuid;
  v_cart        record;
  v_line        record;
  v_outcome     text;
  v_from        timestamptz;
  v_at          timestamptz;
  v_settled_at  timestamptz;
  v_attempt_id  uuid;
  v_payment_id  bigint;
  v_registration_id uuid;
  v_total       integer;
  v_amounts     record;
  v_carts       integer := 0;
  v_prize       record;
  v_winner      uuid;
  v_payout_id   uuid;
  v_net         integer;
BEGIN
  SELECT id INTO v_owner_role FROM roles WHERE name = 'owner';

  -- ---- platform admin ---------------------------------------------------------
  v_admin_id := pg_temp.seed_account('admin@mychesstour.com', c_password_hash, 'Demo', 'Admin', date '1985-06-01', c_since);
  INSERT INTO user_global_roles (user_id, role_id)
  SELECT v_admin_id, id FROM roles WHERE name = 'platform_admin';

  -- The commission schedule's first rows (commission_rates_table.sql) are dated
  -- when the migration ran, after the seeded tournaments were published. Moved
  -- back, they agree with the terms each tournament gets.
  UPDATE commission_rates
  SET effective_at = c_since
  WHERE created_by IS NULL
    AND cancelled_at IS NULL
    AND effective_at = (SELECT min(effective_at) FROM commission_rates);

  -- ---- organizers -------------------------------------------------------------
  -- Applied, and were approved by the admin the next day, as
  -- create_organization_application and review_organization_application leave it.
  FOR o IN SELECT * FROM seed_organizers ORDER BY n LOOP
    v_user_id := pg_temp.seed_account(o.email, c_password_hash, 'Organizer', o.last_name,
                                      date '1975-03-01' + o.n * 400, c_since);
    UPDATE players SET nationality = 'MY' WHERE user_id = v_user_id;

    INSERT INTO organizations (name, slug, description, email, phone, approved_at, created_by, created_at)
    VALUES (o.org_name, trim(both '-' from regexp_replace(lower(o.org_name), '[^a-z0-9]+', '-', 'g')),
            'A demo organization for testing. ' || o.description, o.email,
            '+6010' || lpad(o.n::text, 7, '0'), c_since + interval '1 day', v_user_id, c_since)
    RETURNING id INTO v_org_id;

    INSERT INTO organization_applications (
      organization_id, registered_name, registration_number, entity_type,
      status, submitted_by, submitted_at, reviewed_by, reviewed_at
    ) VALUES (
      v_org_id, upper(o.org_name), o.reg_number, o.entity_type,
      'approved', v_user_id, c_since, v_admin_id, c_since + interval '1 day'
    );
    INSERT INTO organizer_agreement_acceptances (organization_id, version, accepted_by)
    VALUES (v_org_id, current_organizer_agreement_version(), v_user_id);
    INSERT INTO organization_pricing_plans (organization_id, plan, created_at)
    VALUES (v_org_id, o.plan, c_since + interval '1 day');
    INSERT INTO organization_staff (organization_id, user_id, role_id, joined_at)
    VALUES (v_org_id, v_user_id, v_owner_role, c_since + interval '1 day');
    -- Verified, so payouts can be tried. CHIP knows nothing of these made-up ids.
    INSERT INTO organization_bank_accounts (
      organization_id, bank_name, bank_code, account_holder, account_number,
      status, gateway_bank_account_id, checked_at, gateway_bank_holder_name, created_by
    ) VALUES (
      v_org_id, o.bank_name, o.bank_code, o.org_name, '5140' || lpad((1000000 + o.n * 98765)::text, 8, '0'),
      'verified', 900000 + o.n, now(), upper(o.org_name), v_user_id
    );

    v_org_ids   := v_org_ids || v_org_id;
    v_owner_ids := v_owner_ids || v_user_id;
  END LOOP;

  -- ---- players ----------------------------------------------------------------
  -- The guardians come before their dependents.
  FOR p IN SELECT * FROM seed_players ORDER BY n LOOP
    IF p.guardian IS NULL THEN
      p.user_id := pg_temp.seed_account(
        regexp_replace(lower(p.first_name || '.' || p.last_name), '\s', '', 'g') || '@example.com',
        c_password_hash, p.first_name, p.last_name,
        (current_date - make_interval(years => p.age))::date - (p.n * 13) % 200, c_since);
      SELECT id INTO p.player_id FROM players WHERE user_id = p.user_id;
      p.payer_id := p.user_id;
      -- Not the app's hash, which needs its secret, so adding the same number in
      -- the app isn't refused.
      UPDATE player_details
      SET id_type  = CASE WHEN p.nationality = 'MY' THEN 'nric' ELSE 'passport' END::id_type,
          id_hash  = encode(sha256(('seed-player-' || p.n)::bytea), 'hex'),
          id_last4 = lpad(p.n::text, 4, '0')
      WHERE player_id = p.player_id;
      INSERT INTO terms_acceptances (version, accepted_by, on_behalf)
      VALUES (c_terms_version, p.user_id, p.player_id);
    ELSE
      SELECT user_id INTO p.payer_id FROM seed_players WHERE n = p.guardian;
      p.player_id := (create_dependent(
        p_guardian_user_id => p.payer_id,
        p_first_name       => p.first_name,
        p_last_name        => p.last_name,
        p_date_of_birth    => (current_date - make_interval(years => p.age))::date - (p.n * 13) % 200,
        p_relationship     => 'parent',
        p_basis            => 'minor',
        p_terms_version    => c_terms_version,
        p_id_type          => CASE WHEN p.nationality = 'MY' THEN 'nric' ELSE 'passport' END::id_type,
        p_id_hash          => encode(sha256(('seed-player-' || p.n)::bytea), 'hex'),
        p_id_last4         => lpad(p.n::text, 4, '0'),
        p_gender           => p.gender,
        p_nationality      => p.nationality
      ) ->> 'dependent_id')::uuid;
    END IF;
    UPDATE seed_players SET user_id = p.user_id, player_id = p.player_id, payer_id = p.payer_id WHERE n = p.n;

    -- This month's rating lists, as the monthly sync leaves them: the lists'
    -- own player first, named as ours is, then the claim on their ID, then the
    -- rating. The IDs are far above any real one, so no real player is matched.
    IF p.standard IS NOT NULL THEN
      INSERT INTO fide_players (id, name, title)
      VALUES (990000000 + p.n, p.last_name || ', ' || p.first_name, p.title);
      INSERT INTO fide_ratings (id, month, standard, rapid, blitz)
      VALUES (990000000 + p.n, v_month, p.standard, p.rapid, p.blitz);
    END IF;
    UPDATE players
    SET gender               = p.gender,
        nationality          = p.nationality,
        fide_id              = CASE WHEN p.standard IS NOT NULL THEN 990000000 + p.n END,
        fide_rating_verified = p.standard IS NOT NULL
    WHERE id = p.player_id;
    IF p.national IS NOT NULL THEN
      INSERT INTO national_players (id, country, name)
      VALUES (990000000 + p.n, 'MY', p.first_name || ' ' || p.last_name);
      INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified)
      VALUES (p.player_id, 'MY', 990000000 + p.n, true);
      INSERT INTO national_ratings (id, country, month, rating)
      VALUES (990000000 + p.n, 'MY', v_month, p.national);
    END IF;

    -- OKU cards, with the consent that has to come first. The files aren't
    -- uploaded, so the review page shows no preview.
    IF p.oku IS NOT NULL THEN
      INSERT INTO sensitive_data_consents (player_id, category, version, granted_by, on_behalf_basis, created_at)
      VALUES (p.player_id, 'health', c_health_version, p.payer_id,
              CASE WHEN p.guardian IS NOT NULL THEN 'minor' END::guardianship_basis, now() - interval '3 days');
      INSERT INTO oku_verifications (
        player_id, status, document_path, submitted_by, submitted_at, reviewed_by, reviewed_at
      ) VALUES (
        p.player_id, p.oku, 'players/' || p.player_id || '/oku/seed-card.png', p.payer_id, now() - interval '2 days',
        CASE WHEN p.oku <> 'pending' THEN v_admin_id END,
        CASE WHEN p.oku <> 'pending' THEN now() - interval '1 day' END
      );
    END IF;
  END LOOP;

  -- A helper (#719): player 3 invited player 2 to help with their account, and
  -- player 2 accepted, as accept_helper_invitation leaves it.
  INSERT INTO guardianships (guardian_user_id, dependent_player_id, relationship, basis, authorisation_method, created_at)
  SELECT helper.user_id, helped.player_id, 'carer', 'authorised', 'player_invite', now() - interval '9 days'
  FROM seed_players helper, seed_players helped
  WHERE helper.n = 2 AND helped.n = 3
  RETURNING id INTO v_guardianship_id;
  INSERT INTO terms_acceptances (version, accepted_by, accepted_at, on_behalf, on_behalf_basis)
  SELECT c_terms_version, guardian_user_id, created_at, dependent_player_id, 'authorised'
  FROM guardianships WHERE id = v_guardianship_id;
  INSERT INTO helper_invitations (
    player_user_id, target_email, relationship, token_hash, status, sent_at, expires_at, responded_at, guardianship_id
  )
  SELECT helped.user_id, u.email, 'carer', encode(sha256(gen_random_uuid()::text::bytea), 'hex'), 'accepted',
         now() - interval '10 days', now() - interval '7 days', now() - interval '9 days', v_guardianship_id
  FROM seed_players helped, seed_players helper
  JOIN users u ON u.id = helper.user_id
  WHERE helper.n = 2 AND helped.n = 3;

  -- ---- tournaments ------------------------------------------------------------
  FOR s IN SELECT * FROM seed_tournaments ORDER BY n LOOP
    SELECT * INTO v FROM seed_venues WHERE code = s.venue;
    v_draft     := COALESCE(s.rules ->> 'state', '') = 'draft';
    v_start     := (now() AT TIME ZONE v.tz)::date + s.starts_in;
    v_end       := v_start + s.days - 1;
    v_deadline  := (v_start - COALESCE((s.rules ->> 'closes')::integer, 7) + time '18:00') AT TIME ZONE v.tz;
    -- Always at least 3 weeks ago, so each has had time to take entries.
    v_published := LEAST(v_start::timestamp AT TIME ZONE v.tz - interval '60 days', now() - interval '21 days');

    INSERT INTO tournaments (
      organization_id, name, slug, description,
      venue_name, venue_city, venue_state, venue_country, timezone,
      start_date, end_date, registration_deadline, registration_closed_at,
      time_control_category, format, rounds, base_minutes, increment_seconds, delay_seconds,
      is_fide_rated, is_national_rated,
      max_rating, min_age, max_age, age_cutoff, nationality, gender, max_participants,
      status, published_at, created_at
    ) VALUES (
      v_org_ids[s.org], s.name,
      -- As slugify() makes it (src/lib/tournaments/slugs.ts). A draft has none.
      CASE WHEN NOT v_draft THEN trim(both '-' from regexp_replace(lower(s.name), '[^a-z0-9]+', '-', 'g')) END,
      'This is a demo tournament for testing. It isn''t a real event, so please don''t plan to go. ' || s.about,
      v.name, v.city, v.state, v.country, v.tz,
      v_start, v_end, v_deadline, CASE WHEN NOT v_draft THEN v_deadline END,
      s.category,
      COALESCE(s.rules ->> 'format', 'swiss')::tournament_format,
      COALESCE((s.rules ->> 'rounds')::integer, 7),
      COALESCE((s.rules ->> 'base')::integer,
               CASE s.category WHEN 'classical' THEN 90 WHEN 'rapid' THEN 15 ELSE 3 END),
      COALESCE((s.rules ->> 'increment')::integer,
               CASE s.category WHEN 'classical' THEN 30 WHEN 'rapid' THEN 10 ELSE 2 END),
      COALESCE((s.rules ->> 'delay')::integer, 0),
      s.fide, s.nat,
      (s.rules ->> 'max_rating')::integer, (s.rules ->> 'min_age')::integer, (s.rules ->> 'max_age')::integer,
      -- 1 January is the form's default.
      CASE WHEN s.rules ?| ARRAY['min_age', 'max_age'] OR s.fees @> '[{"tier":"age_based"}]'
           THEN COALESCE(s.rules ->> 'age_cutoff', 'january_1') END::age_cutoff,
      s.rules ->> 'nationality', (s.rules ->> 'gender')::gender,
      CASE WHEN s.rules ? 'cap' THEN (s.rules ->> 'cap')::integer ELSE 100 END,
      CASE WHEN v_draft THEN 'draft' ELSE 'published' END::tournament_status,
      CASE WHEN NOT v_draft THEN v_published END,
      v_published - interval '1 day'
    ) RETURNING * INTO t;
    UPDATE seed_tournaments SET id = t.id WHERE n = s.n;

    -- Publishing fixed the commission from the organization's plan
    -- (fix_tournament_commission_rate). The publisher is the owner.
    IF NOT v_draft THEN
      UPDATE tournament_details SET published_by = v_owner_ids[s.org] WHERE tournament_id = t.id;
    END IF;

    PERFORM replace_tournament_entry_fees(t.id, v_owner_ids[s.org], pg_temp.seed_fees(s.fees, v_deadline, v.tz));

    -- Wall-clock times at the venue.
    INSERT INTO tournament_schedules (tournament_id, sort_order, title, starts_at, ends_at)
    SELECT t.id, row_number() OVER (ORDER BY item.starts_at) - 1, item.title, item.starts_at, item.ends_at
    FROM (
      SELECT 'Registration and check-in' AS title, v_start + time '08:00' AS starts_at, v_start + time '08:45' AS ends_at
      UNION ALL
      SELECT CASE WHEN s.days = 1 THEN 'All rounds' ELSE 'Rounds, day ' || (day + 1) END,
             v_start + day + time '09:00', v_start + day + time '17:30'
      FROM generate_series(0, s.days - 1) AS day
      UNION ALL
      SELECT 'Prize giving', v_end + time '18:00', v_end + time '18:30'
    ) AS item;

    -- The organizer pays the prizes: entry fees never fund them.
    IF COALESCE(s.rules ->> 'prizes', '') <> 'none' THEN
      v_prizes := jsonb_build_array(jsonb_build_object('name', 'Open', 'prizes', jsonb_build_array(
        jsonb_build_object('placement', 1, 'cash_cents', 50000, 'items', jsonb_build_array('trophy')),
        jsonb_build_object('placement', 2, 'cash_cents', 30000, 'items', jsonb_build_array('medal')),
        jsonb_build_object('placement', 3, 'cash_cents', 20000, 'items', jsonb_build_array('medal')))));
      IF t.gender IS NULL THEN
        v_prizes := v_prizes || jsonb_build_object('name', 'Best Female Player', 'prizes', jsonb_build_array(
          jsonb_build_object('cash_cents', 10000, 'items', jsonb_build_array('trophy'))));
      END IF;
      IF s.rules ->> 'prizes' = 'oku' THEN
        v_prizes := v_prizes || jsonb_build_object('name', 'Best OKU Player', 'is_oku', true, 'prizes', jsonb_build_array(
          jsonb_build_object('cash_cents', 10000, 'items', jsonb_build_array('trophy'))));
      END IF;
      PERFORM replace_tournament_prizes(t.id, v_owner_ids[s.org], v_prizes);
    END IF;
  END LOOP;

  -- ---- registrations and payments ---------------------------------------------
  -- Shaped as start_checkout and settle_checkout_attempt leave them, but written
  -- directly, because those stamp now() and the seed needs a history:
  --   * a checkout is one payer's, for themselves and the players they manage,
  --     with one payments line per player;
  --   * amounts come from compute_registration_amounts, on the price on that day
  --     and the tournament's own commission;
  --   * only end states, because the expiry sweep would cancel anything waiting:
  --       confirmed                   attempt 'paid', booked on the ledger unless free
  --       cancelled, payment_failed   attempt 'failed'
  --       cancelled, payment_expired  attempt still 'pending', so that a late
  --                                   payment can rescue it.
  -- The players are taken in turn from everyone who can enter, one from each fee
  -- at a time, so every fee that someone qualifies for gets used.
  FOR s IN SELECT * FROM seed_tournaments WHERE entrants > 0 ORDER BY n LOOP
    SELECT * INTO t FROM tournaments WHERE id = s.id;
    v_closed := LEAST(now(), t.registration_closed_at);

    FOR v_cart IN
      SELECT e.payer_id, array_agg(e.player_id ORDER BY e.n) AS player_ids, array_agg(e.fee_id ORDER BY e.n) AS fee_ids,
             min(e.turn) AS turn, count(*) OVER () AS carts
      FROM (
        SELECT q.*, row_number() OVER (ORDER BY q.fee_turn, q.shuffle) AS turn
        FROM (
          SELECT sp.n, sp.payer_id, sp.player_id, fee.id AS fee_id, md5(s.n || '-' || sp.n) AS shuffle,
                 row_number() OVER (PARTITION BY fee.id ORDER BY md5(s.n || '-' || sp.n)) AS fee_turn
          FROM seed_players sp
          JOIN players pl ON pl.id = sp.player_id
          CROSS JOIN LATERAL (SELECT pg_temp.seed_fee_for(t, pl) AS id) fee
          WHERE fee.id IS NOT NULL
            -- Whoever had an account was 18 by then.
            AND (sp.guardian IS NOT NULL
                 OR (SELECT eighteenth_birthday(d.date_of_birth) FROM player_details d
                     WHERE d.player_id = pl.id) <= t.published_at::date)
        ) q
      ) e
      WHERE e.turn <= s.entrants
      GROUP BY e.payer_id
      ORDER BY min(e.turn)
    LOOP
      v_carts := v_carts + 1;
      v_free := (SELECT bool_and(f.amount_cents = 0) FROM tournament_entry_fees f
                 WHERE f.tournament_id = t.id AND f.id = ANY (v_cart.fee_ids));
      v_outcome := CASE
        WHEN v_free OR s.rules ? 'all_confirmed' OR v_carts % 10 NOT IN (4, 9) THEN 'confirmed'
        WHEN v_carts % 10 = 4 THEN 'payment_failed'
        ELSE 'payment_expired'
      END;

      -- Spread over the time registration has been open.
      v_from       := t.published_at + interval '1 hour';
      v_at         := v_from + (v_closed - interval '1 hour' - v_from) * (v_cart.turn::double precision / (s.entrants + 1));
      v_settled_at := v_at + make_interval(mins => 2 + v_carts % 7);

      INSERT INTO checkout_attempts (
        tournament_id, payer_user_id, status, total_gross_cents,
        gateway_transaction_id, payment_method, due_at, paid_at, created_at
      ) VALUES (
        t.id, v_cart.payer_id,
        CASE v_outcome WHEN 'confirmed' THEN 'paid' WHEN 'payment_failed' THEN 'failed' ELSE 'pending' END::payment_status,
        0,
        CASE WHEN NOT v_free THEN 'SEED-' || lpad(v_carts::text, 6, '0') END,
        -- CHIP's names for FPX and DuitNow QR, as the webhook records them.
        CASE WHEN v_outcome = 'confirmed' AND NOT v_free THEN (ARRAY['fpx_b2c', 'dnqr'])[v_carts % 2 + 1] END,
        v_at + interval '10 minutes',
        CASE WHEN v_outcome = 'confirmed' THEN v_settled_at END,
        v_at
      ) RETURNING id INTO v_attempt_id;
      v_total := 0;

      FOR v_line IN
        SELECT c.player_id, c.fee_id, d.commission_rate, d.commission_min_cents,
               f.amount_cents
               - CASE WHEN v_at <  f.early_bird_until THEN f.early_bird_discount_cents ELSE 0 END
               + CASE WHEN v_at >= f.late_from        THEN f.late_fee_cents            ELSE 0 END AS price
        FROM unnest(v_cart.player_ids, v_cart.fee_ids) AS c(player_id, fee_id)
        JOIN tournament_entry_fees f ON f.tournament_id = t.id AND f.id = c.fee_id
        JOIN tournament_details d ON d.tournament_id = t.id
      LOOP
        SELECT * INTO v_amounts
        FROM compute_registration_amounts(v_line.price, v_line.commission_rate, v_line.commission_min_cents);

        INSERT INTO registrations (
          player_id, tournament_id, entry_fee_id, status, created_at, confirmed_at, cancelled_at, cancellation_reason
        ) VALUES (
          v_line.player_id, t.id, v_line.fee_id,
          CASE WHEN v_outcome = 'confirmed' THEN 'confirmed' ELSE 'cancelled' END::registration_status,
          v_at,
          CASE WHEN v_outcome = 'confirmed' THEN v_settled_at END,
          CASE v_outcome WHEN 'payment_failed'  THEN v_settled_at
                         WHEN 'payment_expired' THEN v_at + interval '10 minutes' END,
          CASE WHEN v_outcome <> 'confirmed' THEN v_outcome END::registration_cancellation_reason
        ) RETURNING id INTO v_registration_id;

        INSERT INTO payments (
          checkout_attempt_id, registration_id, tournament_id, entry_fee_id,
          gross_amount_cents, platform_fee_cents, net_amount_cents
        ) VALUES (
          v_attempt_id, v_registration_id, t.id, v_line.fee_id,
          v_amounts.gross_amount_cents, v_amounts.platform_fee_cents, v_amounts.net_amount_cents
        ) RETURNING id INTO v_payment_id;
        UPDATE registrations SET current_payment_id = v_payment_id WHERE id = v_registration_id;
        v_total := v_total + v_amounts.gross_amount_cents;
      END LOOP;

      UPDATE checkout_attempts SET total_gross_cents = v_total WHERE id = v_attempt_id;
      IF v_outcome = 'confirmed' AND v_total > 0 THEN
        INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, checkout_attempt_id, created_at)
        VALUES ('checkout', v_total, t.id, t.organization_id, v_attempt_id, v_settled_at);
      END IF;
    END LOOP;

    -- ---- what happened next ---------------------------------------------------
    IF s.rules ->> 'state' = 'closed' THEN
      UPDATE tournaments SET registration_closed_at = now() WHERE id = t.id;
    ELSIF s.rules ->> 'state' IN ('paused', 'cancelled') THEN
      INSERT INTO tournament_cancellation_requests (tournament_id, requested_by, reason)
      VALUES (t.id, v_owner_ids[s.org], 'The venue is no longer available.')
      RETURNING id INTO v_request_id;
      IF s.rules ->> 'state' = 'cancelled' THEN
        PERFORM review_tournament_cancellation(v_request_id, v_admin_id, 'approve', NULL);
      END IF;
    END IF;

    CONTINUE WHEN s.starts_in + s.days > 0;

    -- Winners, as record_tournament_winner stores them: each a confirmed player,
    -- strongest first, one prize a player. The special prizes go first, so
    -- that the placings don't take their only candidates.
    FOR v_prize IN
      SELECT z.id, c.name, c.is_oku
      FROM tournament_prizes z
      JOIN tournament_prize_categories c ON c.id = z.category_id
      WHERE z.tournament_id = t.id
      ORDER BY c.name = 'Open', c.is_oku DESC, z.placement
    LOOP
      SELECT r.player_id INTO v_winner
      FROM registrations r
      JOIN seed_players sp ON sp.player_id = r.player_id
      WHERE r.tournament_id = t.id
        AND r.status = 'confirmed'
        AND (v_prize.name <> 'Best Female Player' OR sp.gender = 'female')
        AND (NOT v_prize.is_oku OR sp.oku = 'approved')
        AND NOT EXISTS (SELECT 1 FROM tournament_prizes w WHERE w.tournament_id = t.id AND w.winner = r.player_id)
      ORDER BY GREATEST(sp.standard, sp.national) DESC NULLS LAST, sp.n
      LIMIT 1;
      CONTINUE WHEN NOT FOUND;
      UPDATE tournament_prizes
      SET winner            = v_winner,
          winner_entered_by = v_owner_ids[s.org],
          winner_entered_at = (t.end_date + time '19:00') AT TIME ZONE t.timezone
      WHERE id = v_prize.id;
    END LOOP;

    -- The organizer's payout, sent 3 days after the end. Last week's is left
    -- for the next payout run.
    v_net := available_payout_cents(t.id);
    IF s.starts_in + s.days < -14 AND v_net > 0 THEN
      v_at := (t.end_date + 3 + time '10:00') AT TIME ZONE t.timezone;
      INSERT INTO payouts (
        tournament_id, recipient_org_id, recipient_org_bank_acc_id, amount_cents, status,
        gateway_payout_id, sent_at, processed_at, created_at
      )
      SELECT t.id, t.organization_id, b.id, v_net, 'paid', 900000 + s.n, v_at, v_at + interval '1 hour', v_at
      FROM organization_bank_accounts b
      WHERE b.organization_id = t.organization_id
      RETURNING id INTO v_payout_id;
      INSERT INTO ledger (type, amount_cents, tournament_id, organization_id, payout_id, created_at)
      VALUES ('payout', -v_net, t.id, t.organization_id, v_payout_id, v_at + interval '1 hour');
    END IF;
  END LOOP;

  RAISE NOTICE '1 admin, % organizations, % players, % tournaments, % registrations',
    (SELECT count(*) FROM organizations), (SELECT count(*) FROM seed_players),
    (SELECT count(*) FROM tournaments), (SELECT count(*) FROM registrations);
  RAISE NOTICE 'Every account is verified and can log in. Password: Abcd!234';
END;
$$;

COMMIT;
