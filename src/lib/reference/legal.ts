import type { Locale } from "@/i18n/locales";

type Localized<T> = Readonly<Record<Locale, T>>;

export interface LegalVersion {
  version: string;
  changes: Localized<readonly string[]>;
}

export const TERMS_HISTORY: readonly LegalVersion[] = [
  {
    version: "2026-12-30",
    changes: {
      en: [
        "Accounts you hold yourself are for people aged 18 and over. Someone under 18 takes part only as a dependent of a parent or legal guardian, who accepts these terms for them and is responsible for their use of the platform, including payments. An adult player may authorise a helper to act as their agent, and stays the party to these terms. A legally appointed guardian may act for an adult who lacks capacity. Your name must match your MyKad or passport — it is used for official tournament records and FIDE/MCF registration.",
        "Tournaments follow the FIDE Laws of Chess. You agree to abide by the arbiter's decisions, to compete without computer assistance, and to accept results as final unless you appeal within the time the arbiter sets.",
        "Entry fees are collected by MY Chess Tour on the organiser's behalf and paid out to them under a written Organizer Agreement.",
        "Your entry fee pays for running the event — venue, arbiters, equipment and rating fees. It is not a stake, and no part of it is paid out to another player as prize money.",
        "Prizes are set by the organiser, shown on the event page and funded by the organiser, a sponsor or a grant — never from entry fees. They are awarded on the arbiter's certified results, and a disqualified player, or one who entered a category on inaccurate profile details, is not entitled to one. The organiser pays its winners directly; MY Chess Tour never collects, holds or pays prize money. Prizes are paid in Malaysian Ringgit, and any tax due on them is yours.",
        "You pay the entry fee the organiser sets and nothing more. The total you pay is always shown in full before you pay, in Malaysian Ringgit.",
        "If an event is cancelled with our approval, every confirmed player is refunded in full. Refunds outside a cancellation follow the organiser's policy shown at registration.",
        "Organising tournaments requires an approved organization and acceptance of the versioned Organizer Agreement. Nothing in that agreement reduces our obligations to players.",
        "A code of conduct covering respect, harassment, cheating and rating manipulation, enforced by suspension, disqualification, or reporting to the MCF and FIDE.",
        "Platform content is ours or licensed to us, liability is limited as far as Malaysian law permits, and disputes are governed by Malaysian law and heard in the courts of Malaysia.",
        "These Terms and the Privacy Policy are available in English and Bahasa Malaysia. Both versions have equal legal effect.",
        "Privacy Policy: what we collect (account, player profile, business verification and tournament data), how long we keep it, and your rights under the PDPA. Your date of birth is asked for when you sign up, to confirm you are 18 or over. Change history is deleted after 1 year. If you delete your account, your change history is deleted with it, except where it concerns money, which stays for the rest of its year without your personal data. Your public player profile is deleted with your account, even if you have a FIDE ID or a national rating ID.",
        "Privacy Policy: your OKU card (health data) is collected only with its own explicit consent, a separate checkbox shown when you give us that data and never part of accepting these terms. You can withdraw it at any time in Settings, which deletes the card and removes your OKU verification. Your OKU status isn't shown to the public, except that if you win an OKU prize, your name is shown with that prize while you consent.",
        "Privacy Policy: we ask for the MyKad, MyKid or passport number of every player, so that each person has one player record. We ask for the number only, never a copy of the document. We keep a scrambled form of it and its last 4 digits, never the full number, and organisers never receive it.",
        "Privacy Policy: a guardian or helper who gives us someone else's data, such as their date of birth, disability status or OKU card, confirms they have the authority to. A child's data is provided and managed by their parent or legal guardian, who gives any separate consent and exercises the child's PDPA rights for them.",
        "Privacy Policy: how your data is protected. All of it, organisers' bank details and your documents included, is encrypted in transit (HTTPS) and at rest, with access controlled row by row. Once saved, an organiser's full bank account number is never shown again — only its last 4 digits — and it is masked in our change logs.",
        "Privacy Policy: who your data is shared with — FIDE and the MCF for rating and registration, the organisers of tournaments you enter (your name, title, FIDE/MCF IDs and ratings, gender, date of birth, nationality and whether you are verified OKU — never your OKU card or contact details) for pairing, categories and special prizes, CHIP as our payment processor, Sentry for error monitoring (servers in the United States; when an error happens in your browser, a recording of that page with all text and typing hidden; timing data for some page loads; reports, recordings and timing data deleted after 30 days), and PostHog for usage analytics (no cookies, not linked to your account; servers in the United States; deleted after 1 year). Business verification documents are not shared with third parties.",
        "Privacy Policy: besides the session cookies that keep you signed in, a cookie remembers the language you chose. We use no advertising or tracking cookies.",
      ],
      ms: [
        "Akaun yang dipegang sendiri adalah untuk individu berumur 18 tahun ke atas. Seseorang yang berumur bawah 18 tahun hanya mengambil bahagian sebagai tanggungan ibu bapa atau penjaga yang sah, yang menerima terma ini bagi pihaknya dan bertanggungjawab atas penggunaan platform olehnya, termasuk bayaran. Pemain dewasa boleh memberi kuasa kepada pembantu untuk bertindak sebagai ejennya, dan kekal sebagai pihak kepada terma ini. Penjaga yang dilantik di sisi undang-undang boleh bertindak bagi pihak orang dewasa yang tidak berupaya. Nama anda mesti sepadan dengan MyKad atau pasport anda — ia digunakan untuk rekod rasmi kejohanan dan pendaftaran FIDE/MCF.",
        "Kejohanan mengikut Undang-Undang Catur FIDE. Anda bersetuju untuk mematuhi keputusan pengadil, bertanding tanpa bantuan komputer, dan menerima keputusan sebagai muktamad melainkan anda membuat rayuan dalam tempoh yang ditetapkan oleh pengadil.",
        "Yuran penyertaan dikutip oleh MY Chess Tour bagi pihak penganjur dan dibayar kepada mereka di bawah Perjanjian Penganjur bertulis.",
        "Yuran penyertaan anda membiayai penganjuran acara — tempat, pengadil, peralatan dan yuran penarafan. Ia bukan taruhan, dan tiada sebahagian daripadanya dibayar kepada pemain lain sebagai wang hadiah.",
        "Hadiah ditetapkan oleh penganjur, dipaparkan di halaman acara dan dibiayai oleh penganjur, penaja atau geran — tidak sekali-kali daripada yuran penyertaan. Hadiah diberikan berdasarkan keputusan yang disahkan oleh pengadil, dan pemain yang dibatalkan penyertaannya, atau yang menyertai sesuatu kategori berdasarkan butiran profil yang tidak tepat, tidak berhak menerimanya. Penganjur membayar pemenangnya secara terus; MY Chess Tour tidak sekali-kali mengutip, menyimpan atau membayar wang hadiah. Hadiah dibayar dalam Ringgit Malaysia, dan sebarang cukai ke atasnya adalah tanggungan anda.",
        "Anda membayar yuran penyertaan yang ditetapkan oleh penganjur dan tidak lebih daripada itu. Jumlah yang anda bayar sentiasa dipaparkan sepenuhnya sebelum anda membayar, dalam Ringgit Malaysia.",
        "Jika sesuatu acara dibatalkan dengan kelulusan kami, setiap pemain yang disahkan menerima bayaran balik sepenuhnya. Bayaran balik di luar pembatalan mengikut dasar penganjur yang dipaparkan semasa pendaftaran.",
        "Penganjuran kejohanan memerlukan organisasi yang diluluskan dan penerimaan Perjanjian Penganjur yang mempunyai versi. Tiada apa-apa dalam perjanjian itu yang mengurangkan obligasi kami kepada pemain.",
        "Tatakelakuan yang meliputi sikap hormat, gangguan, penipuan dan manipulasi penarafan, dikuatkuasakan melalui penggantungan, pembatalan penyertaan, atau laporan kepada MCF dan FIDE.",
        "Kandungan platform adalah milik kami atau dilesenkan kepada kami, liabiliti dihadkan setakat yang dibenarkan oleh undang-undang Malaysia, dan pertikaian ditadbir oleh undang-undang Malaysia dan dibicarakan di mahkamah Malaysia.",
        "Terma ini dan Dasar Privasi disediakan dalam bahasa Inggeris dan Bahasa Malaysia. Kedua-dua versi mempunyai kesan undang-undang yang sama.",
        "Dasar Privasi: apa yang kami kumpul (data akaun, profil pemain, pengesahan perniagaan dan kejohanan), berapa lama kami menyimpannya, dan hak anda di bawah PDPA. Tarikh lahir anda diminta semasa anda mendaftar, untuk mengesahkan anda berumur 18 tahun ke atas. Sejarah perubahan dipadamkan selepas 1 tahun. Jika anda memadamkan akaun anda, sejarah perubahan anda dipadamkan bersamanya, kecuali yang berkaitan dengan wang, yang kekal sehingga genap 1 tahun tanpa data peribadi anda. Profil pemain awam anda dipadamkan bersama akaun anda, walaupun anda mempunyai ID FIDE atau ID penarafan kebangsaan.",
        "Dasar Privasi: kad OKU anda (data kesihatan) hanya dikumpul dengan persetujuan nyata tersendiri, iaitu kotak semak berasingan yang dipaparkan apabila anda memberikan data itu dan tidak sekali-kali sebahagian daripada penerimaan terma ini. Anda boleh menariknya balik pada bila-bila masa di Tetapan, yang akan memadamkan kad itu dan membatalkan pengesahan OKU anda. Status OKU anda tidak dipaparkan kepada orang awam, kecuali jika anda memenangi hadiah OKU, nama anda dipaparkan bersama hadiah itu selagi anda bersetuju.",
        "Dasar Privasi: kami meminta nombor MyKad, MyKid atau pasport setiap pemain, supaya setiap orang mempunyai satu rekod pemain sahaja. Kami hanya meminta nombornya, tidak sekali-kali salinan dokumen itu. Kami menyimpan nombor itu dalam bentuk yang diacak dan 4 digit terakhirnya, tidak sekali-kali nombor penuh, dan penganjur tidak sekali-kali menerimanya.",
        "Dasar Privasi: penjaga atau pembantu yang memberikan data orang lain kepada kami, seperti tarikh lahir, status kurang upaya atau kad OKU orang itu, mengesahkan bahawa mereka mempunyai kuasa untuk berbuat demikian. Data kanak-kanak diberikan dan diuruskan oleh ibu bapa atau penjaga yang sah, yang memberikan sebarang persetujuan berasingan dan menjalankan hak PDPA kanak-kanak itu bagi pihaknya.",
        "Dasar Privasi: cara data anda dilindungi. Kesemuanya, termasuk butiran bank penganjur dan dokumen anda, disulitkan semasa penghantaran (HTTPS) dan semasa disimpan, dengan akses dikawal baris demi baris. Setelah disimpan, nombor akaun bank penuh penganjur tidak akan dipaparkan lagi — hanya 4 digit terakhirnya — dan ia disembunyikan dalam log perubahan kami.",
        "Dasar Privasi: dengan siapa data anda dikongsi — FIDE dan MCF untuk penarafan dan pendaftaran, penganjur kejohanan yang anda sertai (nama, gelaran, ID dan penarafan FIDE/MCF, jantina, tarikh lahir, kewarganegaraan anda dan sama ada anda OKU yang disahkan — tidak sekali-kali kad OKU atau butiran hubungan anda) untuk pasangan, kategori dan hadiah khas, CHIP sebagai pemproses pembayaran kami, Sentry untuk pemantauan ralat (pelayan di Amerika Syarikat; apabila ralat berlaku dalam pelayar anda, rakaman halaman tersebut dengan semua teks dan taipan disembunyikan; data masa bagi sebahagian halaman yang dibuka; laporan, rakaman dan data masa dipadamkan selepas 30 hari), dan PostHog untuk analitik penggunaan (tanpa kuki, tidak dikaitkan dengan akaun anda; pelayan di Amerika Syarikat; dipadamkan selepas 1 tahun). Dokumen pengesahan perniagaan tidak dikongsi dengan pihak ketiga.",
        "Dasar Privasi: selain kuki sesi yang mengekalkan log masuk anda, satu kuki mengingati bahasa pilihan anda. Kami tidak menggunakan kuki pengiklanan atau penjejakan.",
      ],
    },
  },
];

export const ORGANIZER_AGREEMENT_HISTORY: readonly LegalVersion[] = [
  {
    version: "2026-12-30",
    changes: {
      en: [
        "Entry fees are an administration fee for running the event. They never fund prizes: every prize you declare must be funded from outside them — by a sponsor, a grant, or your own funds.",
        "MY Chess Tour's commission on each paid entry is a percentage of the entry fee, or a minimum amount if that is higher, as set by your pricing plan and shown when you create a tournament. It is always deducted from your revenue: players pay exactly your entry fee, and free entries pay no commission.",
        "MY Chess Tour may change the commission rate and minimum. An increase takes effect no earlier than 90 days after we email you about it, and a reduction may take effect immediately. A tournament's rate and minimum are fixed when it is published, and later changes never apply to it, whether or not anyone has registered.",
        "Payouts are your net revenue in full, disbursed automatically three days after the tournament's final scheduled session in the venue's timezone. MYR only, minimum RM 10.",
        "Early payouts are capped at 50% of net revenue, limited to two per tournament, available even while registration is still open, and granted at the platform's discretion.",
        "Early payouts are advances: if a tournament is later cancelled or refunded, the shortfall is repayable, and if a significant amount is not repaid on demand we may take legal action to recover it.",
        "You may nominate another approved organization to receive a payout, but you remain fully liable regardless of who is paid.",
        "You pay your winners directly and are responsible for every prize you declare. MY Chess Tour never collects, holds or pays prize money.",
        "On an approved cancellation, every confirmed player is refunded in full, your revenue for that tournament goes to zero, and MY Chess Tour gives up its commission.",
        "Entry fees and prizes lock once a player has paid; everything else locks at tournament start.",
        "You use players' personal data only to run the tournament they entered. You can export the participant list until the second day after the tournament, and you then delete your copies.",
        "Bank details and verification documents are your responsibility, and failed transfers caused by wrong details are your cost.",
        "This Agreement is available in English and Bahasa Malaysia. Both versions have equal legal effect.",
      ],
      ms: [
        "Yuran penyertaan ialah yuran pentadbiran untuk menganjurkan acara. Yuran ini tidak sekali-kali membiayai hadiah: setiap hadiah yang anda isytiharkan mesti dibiayai daripada sumber lain — penaja, geran atau dana anda sendiri.",
        "Komisen MY Chess Tour bagi setiap penyertaan berbayar ialah peratusan daripada yuran penyertaan, atau amaun minimum jika amaun itu lebih tinggi, mengikut pelan harga anda dan dipaparkan semasa anda membuat kejohanan. Ia sentiasa ditolak daripada hasil anda: pemain membayar tepat yuran penyertaan anda, dan penyertaan percuma tidak dikenakan komisen.",
        "MY Chess Tour boleh mengubah kadar dan minimum komisen. Kenaikan berkuat kuasa tidak lebih awal daripada 90 hari selepas kami menghantar e-mel kepada anda mengenainya, dan penurunan boleh berkuat kuasa serta-merta. Kadar dan minimum sesuatu kejohanan ditetapkan apabila ia diterbitkan, dan perubahan kemudian tidak sekali-kali terpakai kepadanya, sama ada atau tidak sesiapa telah mendaftar.",
        "Pembayaran ialah hasil bersih anda sepenuhnya, dibayar secara automatik tiga hari selepas sesi terakhir yang dijadualkan bagi kejohanan mengikut zon waktu tempat kejohanan. MYR sahaja, minimum RM 10.",
        "Pembayaran awal dihadkan kepada 50% daripada hasil bersih, paling banyak dua bagi setiap kejohanan, boleh diminta walaupun pendaftaran masih dibuka, dan diberikan mengikut budi bicara platform.",
        "Pembayaran awal ialah pendahuluan: jika kejohanan kemudiannya dibatalkan atau bayaran balik dibuat, kekurangannya perlu dibayar balik, dan jika amaun yang ketara tidak dibayar balik apabila dituntut, kami boleh mengambil tindakan undang-undang untuk mendapatkannya semula.",
        "Anda boleh menamakan organisasi lain yang diluluskan untuk menerima pembayaran, tetapi anda kekal bertanggungan sepenuhnya tanpa mengira siapa yang dibayar.",
        "Anda membayar pemenang anda secara terus dan bertanggungjawab atas setiap hadiah yang anda isytiharkan. MY Chess Tour tidak sekali-kali mengutip, menyimpan atau membayar wang hadiah.",
        "Apabila pembatalan diluluskan, setiap pemain yang disahkan menerima bayaran balik sepenuhnya, hasil anda bagi kejohanan itu menjadi sifar, dan MY Chess Tour melepaskan komisennya.",
        "Yuran penyertaan dan hadiah dikunci sebaik sahaja seorang pemain telah membayar; semua yang lain dikunci apabila kejohanan bermula.",
        "Anda menggunakan data peribadi pemain hanya untuk menjalankan kejohanan yang mereka sertai. Anda boleh mengeksport senarai peserta sehingga hari kedua selepas kejohanan, dan anda kemudian memadamkan salinan anda.",
        "Butiran bank dan dokumen pengesahan adalah tanggungjawab anda, dan pindahan yang gagal akibat butiran yang salah adalah tanggungan anda.",
        "Perjanjian ini disediakan dalam bahasa Inggeris dan Bahasa Malaysia. Kedua-dua versi mempunyai kesan undang-undang yang sama.",
      ],
    },
  },
];

export const TERMS_VERSION = TERMS_HISTORY[0].version;

export const ORGANIZER_AGREEMENT_VERSION =
  ORGANIZER_AGREEMENT_HISTORY[0].version;

export type LegalDocument = "terms" | "privacy" | "organizerAgreement";

export const LEGAL_DOCUMENTS: readonly LegalDocument[] = [
  "terms",
  "privacy",
  "organizerAgreement",
];

const LEGAL_PATHS: Readonly<Record<LegalDocument, string>> = {
  terms: "/terms",
  privacy: "/privacy",
  organizerAgreement: "/organizer-agreement",
};

export function legalHistory(document: LegalDocument): readonly LegalVersion[] {
  return document === "organizerAgreement"
    ? ORGANIZER_AGREEMENT_HISTORY
    : TERMS_HISTORY;
}

export function currentLegalVersion(document: LegalDocument): string {
  return legalHistory(document)[0].version;
}

export interface LegalVersionPeriod {
  version: string;
  from: string;
  until: string | null;
}

export function versionPeriod(
  history: readonly LegalVersion[],
  version: string,
): LegalVersionPeriod | null {
  const index = history.findIndex((entry) => entry.version === version);
  if (index === -1) return null;
  return {
    version,
    from: version,
    until: index === 0 ? null : history[index - 1].version,
  };
}

export function legalVersionPeriod(
  document: LegalDocument,
  version: string,
): LegalVersionPeriod | null {
  return versionPeriod(legalHistory(document), version);
}

export function supersededLegalVersions(
  document: LegalDocument,
): (LegalVersionPeriod & { until: string })[] {
  const history = legalHistory(document);
  return history.slice(1).map((entry, i) => ({
    version: entry.version,
    from: entry.version,
    until: history[i].version,
  }));
}

export function legalPath(document: LegalDocument, version?: string): string {
  const base = LEGAL_PATHS[document];
  return version === undefined || version === currentLegalVersion(document)
    ? base
    : `${base}/${version}`;
}

export function acceptedLegalVersionPath(
  document: LegalDocument,
  version: string | null,
): string | null {
  if (version === null || !legalVersionPeriod(document, version)) return null;
  return legalPath(document, version);
}

export function changesSince(
  history: readonly LegalVersion[],
  acceptedVersion: string | null,
  locale: Locale,
): string[] {
  const relevant =
    acceptedVersion === null
      ? history
      : history.filter((entry) => entry.version > acceptedVersion);

  return relevant.flatMap((entry) => [...entry.changes[locale]]);
}

export type SensitiveDataCategory = "health";

export interface ConsentVersion {
  version: string;
  statement: Localized<string>;
}

export const SENSITIVE_DATA_CONSENT_HISTORY: Readonly<
  Record<SensitiveDataCategory, readonly ConsentVersion[]>
> = {
  health: [
    {
      version: "2026-12-29",
      statement: {
        en: "I consent to MY Chess Tour processing my OKU card and disability status to verify me for OKU fee tiers, categories and special prizes. Only platform reviewers see my card. Organisers of tournaments I enter see only that I am verified OKU. If I win an OKU prize, my name is shown publicly with that prize. I can withdraw this consent at any time, which deletes my card, removes my OKU verification and hides my name on OKU prizes.",
        ms: "Saya bersetuju MY Chess Tour memproses kad OKU dan status kurang upaya saya untuk mengesahkan saya bagi kadar yuran, kategori dan hadiah khas OKU. Hanya penyemak platform yang melihat kad saya. Penganjur kejohanan yang saya sertai hanya melihat bahawa saya OKU yang disahkan. Jika saya memenangi hadiah OKU, nama saya dipaparkan kepada umum bersama hadiah itu. Saya boleh menarik balik persetujuan ini pada bila-bila masa, yang akan memadamkan kad saya, membatalkan pengesahan OKU saya dan menyembunyikan nama saya pada hadiah OKU.",
      },
    },
    {
      version: "2026-11-19",
      statement: {
        en: "I consent to MY Chess Tour processing my OKU card and disability status to verify me for OKU fee tiers, categories and special prizes. Only platform reviewers see my card. Organisers of tournaments I enter see only that I am verified OKU. I can withdraw this consent at any time, which deletes my card and removes my OKU verification.",
        ms: "Saya bersetuju MY Chess Tour memproses kad OKU dan status kurang upaya saya untuk mengesahkan saya bagi kadar yuran, kategori dan hadiah khas OKU. Hanya penyemak platform yang melihat kad saya. Penganjur kejohanan yang saya sertai hanya melihat bahawa saya OKU yang disahkan. Saya boleh menarik balik persetujuan ini pada bila-bila masa, yang akan memadamkan kad saya dan membatalkan pengesahan OKU saya.",
      },
    },
  ],
};

export const OKU_PRIZE_CONSENT_SINCE = "2026-12-29";

export interface ConsentGrant {
  version: string;
  withdrawn_at: string | null;
}

export function coversOkuPrizes(
  grant: ConsentGrant | null | undefined,
): boolean {
  return (
    !!grant &&
    grant.withdrawn_at === null &&
    grant.version >= OKU_PRIZE_CONSENT_SINCE
  );
}

export function currentConsent(
  category: SensitiveDataCategory,
): ConsentVersion {
  return SENSITIVE_DATA_CONSENT_HISTORY[category][0];
}

export type ConsentBasis = "minor" | "authorised";

export const ON_BEHALF_CONSENT_HISTORY: Readonly<
  Record<
    SensitiveDataCategory,
    Readonly<Record<ConsentBasis, readonly ConsentVersion[]>>
  >
> = {
  health: {
    minor: [
      {
        version: "2026-12-29",
        statement: {
          en: "As this player's parent or legal guardian, I consent on their behalf to MY Chess Tour processing their OKU card and disability status to verify them for OKU fee tiers, categories and special prizes. Only platform reviewers see the card. Organisers of tournaments they enter see only that they are verified OKU. If they win an OKU prize, their name is shown publicly with that prize. I can withdraw this consent at any time, which deletes the card, removes their OKU verification and hides their name on OKU prizes.",
          ms: "Sebagai ibu bapa atau penjaga yang sah bagi pemain ini, saya bersetuju bagi pihaknya MY Chess Tour memproses kad OKU dan status kurang upayanya untuk mengesahkannya bagi kadar yuran, kategori dan hadiah khas OKU. Hanya penyemak platform yang melihat kad itu. Penganjur kejohanan yang disertainya hanya melihat bahawa dia OKU yang disahkan. Jika dia memenangi hadiah OKU, namanya dipaparkan kepada umum bersama hadiah itu. Saya boleh menarik balik persetujuan ini pada bila-bila masa, yang akan memadamkan kad itu, membatalkan pengesahan OKUnya dan menyembunyikan namanya pada hadiah OKU.",
        },
      },
      {
        version: "2026-11-24",
        statement: {
          en: "As this player's parent or legal guardian, I consent on their behalf to MY Chess Tour processing their OKU card and disability status to verify them for OKU fee tiers, categories and special prizes. Only platform reviewers see the card. Organisers of tournaments they enter see only that they are verified OKU. I can withdraw this consent at any time, which deletes the card and removes their OKU verification.",
          ms: "Sebagai ibu bapa atau penjaga yang sah bagi pemain ini, saya bersetuju bagi pihaknya MY Chess Tour memproses kad OKU dan status kurang upayanya untuk mengesahkannya bagi kadar yuran, kategori dan hadiah khas OKU. Hanya penyemak platform yang melihat kad itu. Penganjur kejohanan yang disertainya hanya melihat bahawa dia OKU yang disahkan. Saya boleh menarik balik persetujuan ini pada bila-bila masa, yang akan memadamkan kad itu dan membatalkan pengesahan OKUnya.",
        },
      },
    ],
    authorised: [
      {
        version: "2026-12-29",
        statement: {
          en: "This player has agreed to MY Chess Tour processing their OKU card and disability status to verify them for OKU fee tiers, categories and special prizes, and has asked me to record that for them. Only platform reviewers see the card. Organisers of tournaments they enter see only that they are verified OKU. If they win an OKU prize, their name is shown publicly with that prize. They can withdraw this consent at any time, themselves or through me, which deletes the card, removes their OKU verification and hides their name on OKU prizes.",
          ms: "Pemain ini telah bersetuju MY Chess Tour memproses kad OKU dan status kurang upayanya untuk mengesahkannya bagi kadar yuran, kategori dan hadiah khas OKU, dan telah meminta saya merekodkannya bagi pihaknya. Hanya penyemak platform yang melihat kad itu. Penganjur kejohanan yang disertainya hanya melihat bahawa dia OKU yang disahkan. Jika dia memenangi hadiah OKU, namanya dipaparkan kepada umum bersama hadiah itu. Dia boleh menarik balik persetujuan ini pada bila-bila masa, sendiri atau melalui saya, yang akan memadamkan kad itu, membatalkan pengesahan OKUnya dan menyembunyikan namanya pada hadiah OKU.",
        },
      },
      {
        version: "2026-11-24",
        statement: {
          en: "This player has agreed to MY Chess Tour processing their OKU card and disability status to verify them for OKU fee tiers, categories and special prizes, and has asked me to record that for them. Only platform reviewers see the card. Organisers of tournaments they enter see only that they are verified OKU. They can withdraw this consent at any time, themselves or through me, which deletes the card and removes their OKU verification.",
          ms: "Pemain ini telah bersetuju MY Chess Tour memproses kad OKU dan status kurang upayanya untuk mengesahkannya bagi kadar yuran, kategori dan hadiah khas OKU, dan telah meminta saya merekodkannya bagi pihaknya. Hanya penyemak platform yang melihat kad itu. Penganjur kejohanan yang disertainya hanya melihat bahawa dia OKU yang disahkan. Dia boleh menarik balik persetujuan ini pada bila-bila masa, sendiri atau melalui saya, yang akan memadamkan kad itu dan membatalkan pengesahan OKUnya.",
        },
      },
    ],
  },
};

export function onBehalfConsent(
  category: SensitiveDataCategory,
  basis: ConsentBasis,
): ConsentVersion {
  return ON_BEHALF_CONSENT_HISTORY[category][basis][0];
}

export function isSensitiveDataCategory(
  value: unknown,
): value is SensitiveDataCategory {
  return value === "health";
}

const LEGAL_VERSION_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const MONTHS: Localized<readonly string[]> = {
  en: [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ],
  ms: [
    "Januari",
    "Februari",
    "Mac",
    "April",
    "Mei",
    "Jun",
    "Julai",
    "Ogos",
    "September",
    "Oktober",
    "November",
    "Disember",
  ],
};

export function formatLegalVersion(
  version: string,
  locale: Locale = "en",
): string {
  const match = LEGAL_VERSION_PATTERN.exec(version);
  if (!match) return version;

  const [, year, month, day] = match;
  const monthName = MONTHS[locale][Number(month) - 1];
  if (!monthName) return version;

  return `${Number(day)} ${monthName} ${year}`;
}
