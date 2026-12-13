-- =============================================================================
-- Store country codes as ISO 3166-1 alpha-2 (#954, from the #861 review).
--
-- Country codes were stored three ways: tournaments.venue_country as alpha-2
-- in a varchar(2), player_profiles.nationality as free text (varchar(100))
-- resolved by name, alpha-2 or alpha-3 at read time, and the nationality
-- items in tournaments.restrictions in the same free-text form. A value that
-- didn't resolve silently failed every nationality restriction.
--
-- All three now hold an upper-case alpha-2 code:
--
--   tournaments.venue_country    char(2), CHECK '^[A-Z]{2}$'
--   player_profiles.nationality  char(2), CHECK '^[A-Z]{2}$'
--   tournaments.restrictions     every {"type":"nationality"} item's value is
--                                a two-letter upper-case string (jsonpath CHECK)
--
-- Existing values are converted with the app's own country list (the
-- country-data-list package, assigned codes only), matching an English name
-- (case-insensitive), an alpha-2 or an alpha-3 code:
--
--   * a nationality that doesn't resolve becomes NULL. The player is asked for
--     it again at the next registration that needs it;
--   * a nationality restriction that doesn't resolve is removed. It could
--     never be met before, and the organizer sets it again from the list.
--
-- FIDE federation codes (MAS, not ISO's MYS) are a different thing and are
-- not touched.
-- =============================================================================

CREATE TEMPORARY TABLE iso_country (alpha2 char(2) PRIMARY KEY, alpha3 char(3) NOT NULL, name text NOT NULL)
  ON COMMIT DROP;
INSERT INTO iso_country (alpha2, alpha3, name) VALUES
  ('AD', 'AND', 'Andorra'),
  ('AE', 'ARE', 'United Arab Emirates'),
  ('AF', 'AFG', 'Afghanistan'),
  ('AG', 'ATG', 'Antigua And Barbuda'),
  ('AI', 'AIA', 'Anguilla'),
  ('AL', 'ALB', 'Albania'),
  ('AM', 'ARM', 'Armenia'),
  ('AO', 'AGO', 'Angola'),
  ('AQ', 'ATA', 'Antarctica'),
  ('AR', 'ARG', 'Argentina'),
  ('AS', 'ASM', 'American Samoa'),
  ('AT', 'AUT', 'Austria'),
  ('AU', 'AUS', 'Australia'),
  ('AW', 'ABW', 'Aruba'),
  ('AX', 'ALA', 'Åland Islands'),
  ('AZ', 'AZE', 'Azerbaijan'),
  ('BA', 'BIH', 'Bosnia & Herzegovina'),
  ('BB', 'BRB', 'Barbados'),
  ('BD', 'BGD', 'Bangladesh'),
  ('BE', 'BEL', 'Belgium'),
  ('BF', 'BFA', 'Burkina Faso'),
  ('BG', 'BGR', 'Bulgaria'),
  ('BH', 'BHR', 'Bahrain'),
  ('BI', 'BDI', 'Burundi'),
  ('BJ', 'BEN', 'Benin'),
  ('BL', 'BLM', 'Saint Barthélemy'),
  ('BM', 'BMU', 'Bermuda'),
  ('BN', 'BRN', 'Brunei Darussalam'),
  ('BO', 'BOL', 'Bolivia, Plurinational State Of'),
  ('BQ', 'BES', 'Bonaire, Sint Eustatius And Saba'),
  ('BR', 'BRA', 'Brazil'),
  ('BS', 'BHS', 'Bahamas'),
  ('BT', 'BTN', 'Bhutan'),
  ('BV', 'BVT', 'Bouvet Island'),
  ('BW', 'BWA', 'Botswana'),
  ('BY', 'BLR', 'Belarus'),
  ('BZ', 'BLZ', 'Belize'),
  ('CA', 'CAN', 'Canada'),
  ('CC', 'CCK', 'Cocos (Keeling) Islands'),
  ('CD', 'COD', 'Democratic Republic Of Congo'),
  ('CF', 'CAF', 'Central African Republic'),
  ('CG', 'COG', 'Republic Of Congo'),
  ('CH', 'CHE', 'Switzerland'),
  ('CI', 'CIV', 'Côte d''Ivoire'),
  ('CK', 'COK', 'Cook Islands'),
  ('CL', 'CHL', 'Chile'),
  ('CM', 'CMR', 'Cameroon'),
  ('CN', 'CHN', 'China'),
  ('CO', 'COL', 'Colombia'),
  ('CR', 'CRI', 'Costa Rica'),
  ('CU', 'CUB', 'Cuba'),
  ('CV', 'CPV', 'Cabo Verde'),
  ('CW', 'CUW', 'Curacao'),
  ('CX', 'CXR', 'Christmas Island'),
  ('CY', 'CYP', 'Cyprus'),
  ('CZ', 'CZE', 'Czech Republic'),
  ('DE', 'DEU', 'Germany'),
  ('DJ', 'DJI', 'Djibouti'),
  ('DK', 'DNK', 'Denmark'),
  ('DM', 'DMA', 'Dominica'),
  ('DO', 'DOM', 'Dominican Republic'),
  ('DZ', 'DZA', 'Algeria'),
  ('EC', 'ECU', 'Ecuador'),
  ('EE', 'EST', 'Estonia'),
  ('EG', 'EGY', 'Egypt'),
  ('EH', 'ESH', 'Western Sahara'),
  ('ER', 'ERI', 'Eritrea'),
  ('ES', 'ESP', 'Spain'),
  ('ET', 'ETH', 'Ethiopia'),
  ('FI', 'FIN', 'Finland'),
  ('FJ', 'FJI', 'Fiji'),
  ('FK', 'FLK', 'Falkland Islands'),
  ('FM', 'FSM', 'Micronesia, Federated States Of'),
  ('FO', 'FRO', 'Faroe Islands'),
  ('FR', 'FRA', 'France'),
  ('GA', 'GAB', 'Gabon'),
  ('GB', 'GBR', 'United Kingdom'),
  ('GD', 'GRD', 'Grenada'),
  ('GE', 'GEO', 'Georgia'),
  ('GF', 'GUF', 'French Guiana'),
  ('GG', 'GGY', 'Guernsey'),
  ('GH', 'GHA', 'Ghana'),
  ('GI', 'GIB', 'Gibraltar'),
  ('GL', 'GRL', 'Greenland'),
  ('GM', 'GMB', 'Gambia'),
  ('GN', 'GIN', 'Guinea'),
  ('GP', 'GLP', 'Guadeloupe'),
  ('GQ', 'GNQ', 'Equatorial Guinea'),
  ('GR', 'GRC', 'Greece'),
  ('GS', 'SGS', 'South Georgia And The South Sandwich Islands'),
  ('GT', 'GTM', 'Guatemala'),
  ('GU', 'GUM', 'Guam'),
  ('GW', 'GNB', 'Guinea-bissau'),
  ('GY', 'GUY', 'Guyana'),
  ('HK', 'HKG', 'Hong Kong'),
  ('HM', 'HMD', 'Heard Island And McDonald Islands'),
  ('HN', 'HND', 'Honduras'),
  ('HR', 'HRV', 'Croatia'),
  ('HT', 'HTI', 'Haiti'),
  ('HU', 'HUN', 'Hungary'),
  ('ID', 'IDN', 'Indonesia'),
  ('IE', 'IRL', 'Ireland'),
  ('IL', 'ISR', 'Israel'),
  ('IM', 'IMN', 'Isle Of Man'),
  ('IN', 'IND', 'India'),
  ('IO', 'IOT', 'British Indian Ocean Territory'),
  ('IQ', 'IRQ', 'Iraq'),
  ('IR', 'IRN', 'Iran, Islamic Republic Of'),
  ('IS', 'ISL', 'Iceland'),
  ('IT', 'ITA', 'Italy'),
  ('JE', 'JEY', 'Jersey'),
  ('JM', 'JAM', 'Jamaica'),
  ('JO', 'JOR', 'Jordan'),
  ('JP', 'JPN', 'Japan'),
  ('KE', 'KEN', 'Kenya'),
  ('KG', 'KGZ', 'Kyrgyzstan'),
  ('KH', 'KHM', 'Cambodia'),
  ('KI', 'KIR', 'Kiribati'),
  ('KM', 'COM', 'Comoros'),
  ('KN', 'KNA', 'Saint Kitts And Nevis'),
  ('KP', 'PRK', 'Korea, Democratic People''s Republic Of'),
  ('KR', 'KOR', 'Korea, Republic Of'),
  ('KW', 'KWT', 'Kuwait'),
  ('KY', 'CYM', 'Cayman Islands'),
  ('KZ', 'KAZ', 'Kazakhstan'),
  ('LA', 'LAO', 'Lao People''s Democratic Republic'),
  ('LB', 'LBN', 'Lebanon'),
  ('LC', 'LCA', 'Saint Lucia'),
  ('LI', 'LIE', 'Liechtenstein'),
  ('LK', 'LKA', 'Sri Lanka'),
  ('LR', 'LBR', 'Liberia'),
  ('LS', 'LSO', 'Lesotho'),
  ('LT', 'LTU', 'Lithuania'),
  ('LU', 'LUX', 'Luxembourg'),
  ('LV', 'LVA', 'Latvia'),
  ('LY', 'LBY', 'Libya'),
  ('MA', 'MAR', 'Morocco'),
  ('MC', 'MCO', 'Monaco'),
  ('MD', 'MDA', 'Moldova'),
  ('ME', 'MNE', 'Montenegro'),
  ('MF', 'MAF', 'Saint Martin'),
  ('MG', 'MDG', 'Madagascar'),
  ('MH', 'MHL', 'Marshall Islands'),
  ('MK', 'MKD', 'North Macedonia'),
  ('ML', 'MLI', 'Mali'),
  ('MM', 'MMR', 'Myanmar'),
  ('MN', 'MNG', 'Mongolia'),
  ('MO', 'MAC', 'Macao'),
  ('MP', 'MNP', 'Northern Mariana Islands'),
  ('MQ', 'MTQ', 'Martinique'),
  ('MR', 'MRT', 'Mauritania'),
  ('MS', 'MSR', 'Montserrat'),
  ('MT', 'MLT', 'Malta'),
  ('MU', 'MUS', 'Mauritius'),
  ('MV', 'MDV', 'Maldives'),
  ('MW', 'MWI', 'Malawi'),
  ('MX', 'MEX', 'Mexico'),
  ('MY', 'MYS', 'Malaysia'),
  ('MZ', 'MOZ', 'Mozambique'),
  ('NA', 'NAM', 'Namibia'),
  ('NC', 'NCL', 'New Caledonia'),
  ('NE', 'NER', 'Niger'),
  ('NF', 'NFK', 'Norfolk Island'),
  ('NG', 'NGA', 'Nigeria'),
  ('NI', 'NIC', 'Nicaragua'),
  ('NL', 'NLD', 'Netherlands'),
  ('NO', 'NOR', 'Norway'),
  ('NP', 'NPL', 'Nepal'),
  ('NR', 'NRU', 'Nauru'),
  ('NU', 'NIU', 'Niue'),
  ('NZ', 'NZL', 'New Zealand'),
  ('OM', 'OMN', 'Oman'),
  ('PA', 'PAN', 'Panama'),
  ('PE', 'PER', 'Peru'),
  ('PF', 'PYF', 'French Polynesia'),
  ('PG', 'PNG', 'Papua New Guinea'),
  ('PH', 'PHL', 'Philippines'),
  ('PK', 'PAK', 'Pakistan'),
  ('PL', 'POL', 'Poland'),
  ('PM', 'SPM', 'Saint Pierre And Miquelon'),
  ('PN', 'PCN', 'Pitcairn'),
  ('PR', 'PRI', 'Puerto Rico'),
  ('PS', 'PSE', 'Palestinian Territory, Occupied'),
  ('PT', 'PRT', 'Portugal'),
  ('PW', 'PLW', 'Palau'),
  ('PY', 'PRY', 'Paraguay'),
  ('QA', 'QAT', 'Qatar'),
  ('RE', 'REU', 'Reunion'),
  ('RO', 'ROU', 'Romania'),
  ('RS', 'SRB', 'Serbia'),
  ('RU', 'RUS', 'Russia'),
  ('RW', 'RWA', 'Rwanda'),
  ('SA', 'SAU', 'Saudi Arabia'),
  ('SB', 'SLB', 'Solomon Islands'),
  ('SC', 'SYC', 'Seychelles'),
  ('SD', 'SDN', 'Sudan'),
  ('SE', 'SWE', 'Sweden'),
  ('SG', 'SGP', 'Singapore'),
  ('SH', 'SHN', 'Saint Helena, Ascension And Tristan Da Cunha'),
  ('SI', 'SVN', 'Slovenia'),
  ('SJ', 'SJM', 'Svalbard And Jan Mayen'),
  ('SK', 'SVK', 'Slovakia'),
  ('SL', 'SLE', 'Sierra Leone'),
  ('SM', 'SMR', 'San Marino'),
  ('SN', 'SEN', 'Senegal'),
  ('SO', 'SOM', 'Somalia'),
  ('SR', 'SUR', 'Suriname'),
  ('SS', 'SSD', 'South Sudan'),
  ('ST', 'STP', 'Sao Tome and Principe'),
  ('SV', 'SLV', 'El Salvador'),
  ('SX', 'SXM', 'Sint Maarten'),
  ('SY', 'SYR', 'Syrian Arab Republic'),
  ('SZ', 'SWZ', 'Eswatini'),
  ('TC', 'TCA', 'Turks And Caicos Islands'),
  ('TD', 'TCD', 'Chad'),
  ('TF', 'ATF', 'French Southern Territories'),
  ('TG', 'TGO', 'Togo'),
  ('TH', 'THA', 'Thailand'),
  ('TJ', 'TJK', 'Tajikistan'),
  ('TK', 'TKL', 'Tokelau'),
  ('TL', 'TLS', 'Timor-Leste, Democratic Republic of'),
  ('TM', 'TKM', 'Turkmenistan'),
  ('TN', 'TUN', 'Tunisia'),
  ('TO', 'TON', 'Tonga'),
  ('TR', 'TUR', 'Turkiye'),
  ('TT', 'TTO', 'Trinidad And Tobago'),
  ('TV', 'TUV', 'Tuvalu'),
  ('TW', 'TWN', 'Taiwan'),
  ('TZ', 'TZA', 'Tanzania, United Republic Of'),
  ('UA', 'UKR', 'Ukraine'),
  ('UG', 'UGA', 'Uganda'),
  ('UM', 'UMI', 'United States Minor Outlying Islands'),
  ('US', 'USA', 'United States'),
  ('UY', 'URY', 'Uruguay'),
  ('UZ', 'UZB', 'Uzbekistan'),
  ('VA', 'VAT', 'Vatican City State'),
  ('VC', 'VCT', 'Saint Vincent And The Grenadines'),
  ('VE', 'VEN', 'Venezuela, Bolivarian Republic Of'),
  ('VG', 'VGB', 'Virgin Islands (British)'),
  ('VI', 'VIR', 'Virgin Islands (US)'),
  ('VN', 'VNM', 'Vietnam'),
  ('VU', 'VUT', 'Vanuatu'),
  ('WF', 'WLF', 'Wallis And Futuna'),
  ('WS', 'WSM', 'Samoa'),
  ('YE', 'YEM', 'Yemen'),
  ('YT', 'MYT', 'Mayotte'),
  ('ZA', 'ZAF', 'South Africa'),
  ('ZM', 'ZMB', 'Zambia'),
  ('ZW', 'ZWE', 'Zimbabwe');

CREATE FUNCTION pg_temp.iso_alpha2(p_value text) RETURNS char(2)
LANGUAGE sql STABLE AS $$
  SELECT c.alpha2 FROM iso_country c
   WHERE upper(c.alpha2) = upper(btrim(p_value))
      OR upper(c.alpha3) = upper(btrim(p_value))
      OR lower(c.name)   = lower(btrim(p_value))
   ORDER BY (upper(c.alpha2) = upper(btrim(p_value))) DESC
   LIMIT 1
$$;

-- ---- player_profiles.nationality --------------------------------------------

UPDATE player_profiles
   SET nationality = pg_temp.iso_alpha2(nationality)
 WHERE nationality IS NOT NULL
   AND nationality IS DISTINCT FROM pg_temp.iso_alpha2(nationality);

ALTER TABLE player_profiles
  ALTER COLUMN nationality TYPE char(2),
  ADD CONSTRAINT chk_player_profiles_nationality_iso CHECK (nationality ~ '^[A-Z]{2}$');

-- ---- tournaments.venue_country ----------------------------------------------

ALTER TABLE tournaments ALTER COLUMN venue_country DROP DEFAULT;
ALTER TABLE tournaments
  ALTER COLUMN venue_country TYPE char(2) USING upper(btrim(venue_country));
ALTER TABLE tournaments ALTER COLUMN venue_country SET DEFAULT 'MY';
ALTER TABLE tournaments
  ADD CONSTRAINT chk_tournaments_venue_country_iso CHECK (venue_country ~ '^[A-Z]{2}$');

-- ---- nationality items in tournaments.restrictions ---------------------------
-- guard_paid_fields locks restrictions once a tournament has paid entries. This
-- rewrites the same restriction in its new form, so the guard is off for this
-- one statement.

ALTER TABLE tournaments DISABLE TRIGGER guard_paid_fields;

UPDATE tournaments t
   SET restrictions = (
     SELECT COALESCE(jsonb_agg(
              CASE WHEN item->>'type' = 'nationality'
                   THEN jsonb_set(item, '{value}', to_jsonb(pg_temp.iso_alpha2(item->>'value')::text))
                   ELSE item END
              ORDER BY ord), '[]'::jsonb)
       FROM jsonb_array_elements(t.restrictions) WITH ORDINALITY AS e(item, ord)
      WHERE item->>'type' IS DISTINCT FROM 'nationality'
         OR pg_temp.iso_alpha2(item->>'value') IS NOT NULL)
 WHERE jsonb_typeof(t.restrictions) = 'array'
   AND jsonb_path_exists(t.restrictions, '$[*] ? (@.type == "nationality")');

ALTER TABLE tournaments ENABLE TRIGGER guard_paid_fields;

ALTER TABLE tournaments
  ADD CONSTRAINT chk_tournaments_restriction_nationality_iso CHECK (
    NOT jsonb_path_exists(
      restrictions,
      '$[*] ? (@.type == "nationality" && (@.value.type() != "string" || !(@.value like_regex "^[A-Z]{2}$")))'
    )
  );
