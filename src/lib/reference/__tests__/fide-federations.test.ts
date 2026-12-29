import { describe, expect, it } from "vitest";
import { countries } from "country-data-list";
import { countryByCode } from "../countries";
import { fideFederationCode } from "../fide-federations";

const ON_FIDE_RANKINGS_PAGE = new Set(
  `AFG ALB ALG AND ANG ANT ARG ARM ARU AUS AUT AZE BAH BAN BAR BDI BEL BER
    BHU BIH BIZ BLR BOL BOT BRA BRN BRU BUL BUR CAF CAM CAN CAY CHA CHI CHN
    CIV CMR COD COL COM CPV CRC CRO CUB CUR CYP CZE DEN DJI DMA DOM ECU EGY
    ENG ERI ESA ESP EST ETH FAI FIJ FIN FRA GAB GAM GCI GEO GEQ GER GHA GRE
    GRN GUA GUI GUM GUY HAI HKG HON HUN INA IND IRI IRL IRQ ISL ISR ISV ITA
    IVB JAM JCI JOR JPN KAZ KEN KGZ KIR KOR KOS KSA KUW LAO LAT LBA LBN LBR
    LCA LES LIE LTU LUX MAC MAD MAR MAS MAW MDA MDV MEX MGL MHL MKD MLI MLT
    MNC MNE MOZ MRI MTN MYA NAM NCA NED NEP NGR NIG NOR NRU NZL OMA PAK PAN
    PAR PER PHI PLE PLW PNG POL POR PUR QAT ROU RSA RUS RWA SCO SEN SEY SGP
    SKN SLE SLO SMR SOL SOM SRB SRI SSD STP SUD SUI SUR SVK SWE SWZ SYR TAN
    TGA THA TJK TKM TLS TOG TPE TTO TUN TUR UAE UGA UKR URU USA UZB VAN VEN
    VIE VIN WLS YEM ZAM ZIM`.split(/\s+/),
);

const offered = [
  ...new Set(countries.all.map((country) => country.alpha2)),
].filter((code) => countryByCode(code));

describe("fideFederationCode", () => {
  it.each([
    ["MY", "MAS"],
    ["SG", "SGP"],
    ["ID", "INA"],
    ["TW", "TPE"],
    ["LB", "LBN"],
    ["MC", "MNC"],
    ["CW", "CUR"],
  ])("gives FIDE's code for %s: %s", (country, code) => {
    expect(fideFederationCode(country)).toBe(code);
  });

  it.each(["GB", "GL", "KP", "ZZ", "", null, undefined])(
    "gives none where there is no single FIDE federation: %s",
    (country) => {
      expect(fideFederationCode(country)).toBeNull();
    },
  );

  it("never gives a code FIDE doesn't use, or one code to two countries", () => {
    const codes = offered.flatMap((code) => fideFederationCode(code) ?? []);
    expect(codes.filter((code) => !ON_FIDE_RANKINGS_PAGE.has(code))).toEqual(
      [],
    );
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("covers every FIDE federation that is a country we offer", () => {
    const codes = new Set(offered.map(fideFederationCode));
    expect(
      [...ON_FIDE_RANKINGS_PAGE].filter((code) => !codes.has(code)),
    ).toEqual(["ENG", "KOS", "SCO", "WLS"]);
  });
});
