import { Link } from "@/i18n/navigation";
import { SUPPORT_EMAIL } from "@/lib/reference/contact";
import { linkTarget, type LegalContentProps } from "@/components/legal/shared";

export default function TermsMs({ variant }: LegalContentProps) {
  const Heading = variant === "page" ? "h2" : "h3";
  return (
    <>
      <p>
        Selamat datang ke MY Chess Tour (&quot;MCT&quot;, &quot;kami&quot; atau
        &quot;pihak kami&quot;). Terma Perkhidmatan ini mengawal penggunaan
        platform dan perkhidmatan kami oleh anda. Dengan membuat akaun atau
        menyertai mana-mana kejohanan, anda bersetuju dengan terma ini.
      </p>

      <section>
        <Heading>1. Penerimaan Terma</Heading>
        <p>
          Dengan mendaftar akaun atau menggunakan mana-mana perkhidmatan MCT,
          anda mengesahkan bahawa anda berumur sekurang-kurangnya 18 tahun dan
          bersetuju untuk terikat dengan Terma ini dan Dasar Privasi kami. Jika
          anda tidak bersetuju, anda tidak boleh menggunakan perkhidmatan kami.
        </p>
        <p>
          Akaun yang dipegang sendiri adalah untuk individu berumur 18 tahun ke
          atas. Individu lain mengambil bahagian melalui seseorang yang
          bertindak bagi pihak mereka:
        </p>
        <ul>
          <li>
            <strong>Pemain bawah 18 tahun.</strong> Seseorang yang berumur bawah
            18 tahun hanya boleh mengambil bahagian sebagai tanggungan ibu bapa
            atau penjaga yang sah di sisi undang-undang. Ibu bapa atau penjaga
            tersebut menerima Terma ini bagi pihak kanak-kanak itu dan
            bertanggungjawab atas penggunaan platform oleh kanak-kanak itu,
            termasuk sebarang bayaran yang dibuat.
          </li>
          <li>
            <strong>Pembantu.</strong> Pemain dewasa boleh memberi kuasa kepada
            seorang pembantu, seperti penjaga peribadi, untuk bertindak bagi
            pihaknya. Pembantu bertindak sebagai ejen pemain dalam lingkungan
            kuasa yang diberikan oleh pemain. Pemain kekal sebagai pihak kepada
            Terma ini.
          </li>
          <li>
            <strong>Penjaga yang dilantik di sisi undang-undang.</strong>{" "}
            Seseorang yang dilantik secara sah untuk bertindak bagi pihak orang
            dewasa yang tidak berupaya boleh bertindak bagi pihak orang dewasa
            itu dan menerima Terma ini bagi pihaknya.
          </li>
        </ul>
        <p>
          Penjaga atau pembantu mengesahkan bahawa mereka mempunyai kuasa yang
          menjadi asas tindakan mereka, dan kami boleh meminta bukti
          mengenainya.
        </p>
      </section>

      <section>
        <Heading>2. Pendaftaran Akaun</Heading>
        <p>
          Anda mesti memberikan maklumat yang tepat, lengkap dan terkini semasa
          membuat akaun. Nama anda mesti sepadan dengan nama pada kad pengenalan
          (MyKad) atau pasport anda, kerana nama itu digunakan untuk rekod rasmi
          kejohanan dan pendaftaran FIDE/MCF.
        </p>
        <ul>
          <li>Anda bertanggungjawab menjaga keselamatan akaun anda.</li>
          <li>
            Anda tidak boleh berkongsi butiran log masuk anda dengan orang lain.
          </li>
          <li>
            Anda mesti memaklumkan kami dengan segera jika anda mengesyaki akses
            tanpa kebenaran ke akaun anda.
          </li>
          <li>Setiap individu hanya boleh mempunyai satu akaun aktif.</li>
        </ul>
      </section>

      <section>
        <Heading>3. Penyertaan Kejohanan</Heading>
        <p>
          Semua kejohanan yang dianjurkan di MY Chess Tour tertakluk kepada
          Undang-Undang Catur yang diterbitkan oleh FIDE, melainkan dinyatakan
          sebaliknya oleh pengadil kejohanan. Dengan mendaftar untuk sesuatu
          kejohanan, anda bersetuju untuk:
        </p>
        <ul>
          <li>Mematuhi semua peraturan dan keputusan ketua pengadil.</li>
          <li>
            Bertanding dengan penuh integriti dan tanpa bantuan komputer atau
            alat bantuan lain yang dilarang semasa permainan.
          </li>
          <li>
            Memberikan ID FIDE dan/atau ID MCF yang tepat jika diperlukan untuk
            acara bertaraf (rated).
          </li>
          <li>
            Menerima bahawa keputusan adalah muktamad melainkan rayuan rasmi
            dikemukakan dalam tempoh yang ditetapkan oleh pengadil.
          </li>
        </ul>
      </section>

      <section>
        <Heading>4. Dasar Bayaran &amp; Bayaran Balik</Heading>
        <p>
          Yuran penyertaan kejohanan dinyatakan di halaman acara dan dikutip
          oleh MY Chess Tour bagi pihak penganjur, kemudian dibayar kepada
          mereka di bawah Perjanjian Penganjur kami. Kelayakan bayaran balik
          ditentukan oleh dasar penganjur bagi acara tersebut, yang dipaparkan
          semasa pendaftaran.
        </p>
        <ul>
          <li>
            Yuran penyertaan anda membiayai penganjuran acara — tempat,
            pengadil, peralatan dan yuran penarafan. Ia bukan taruhan, dan tiada
            sebahagian daripadanya dibayar kepada pemain lain sebagai wang
            hadiah.
          </li>
          <li>
            Anda membayar yuran penyertaan yang ditetapkan oleh penganjur dan
            tidak lebih daripada itu. Jumlah yang anda bayar sentiasa dipaparkan
            sepenuhnya sebelum anda membayar.
          </li>
          <li>
            Jika sesuatu acara dibatalkan dengan kelulusan kami, setiap pemain
            yang disahkan akan menerima bayaran balik sepenuhnya.
          </li>
          <li>
            Semua yuran adalah dalam Ringgit Malaysia (MYR) melainkan dinyatakan
            sebaliknya.
          </li>
        </ul>
      </section>

      <section>
        <Heading>5. Hadiah</Heading>
        <p>
          Hadiah bagi setiap acara, dan pihak yang membiayainya, ditetapkan oleh
          penganjur dan dipaparkan di halaman acara. Wang hadiah datang daripada
          penganjur, penaja atau geran — tidak sekali-kali daripada yuran
          penyertaan.
        </p>
        <ul>
          <li>
            Hadiah diberikan berdasarkan keputusan akhir yang disahkan oleh
            ketua pengadil, mengikut peraturan hadiah yang diterbitkan bagi
            acara itu, termasuk peraturan pemecah seri dan kategorinya.
          </li>
          <li>
            Pemain yang dibatalkan penyertaannya, atau yang menyertai kategori
            umur, jantina atau OKU berdasarkan butiran profil yang tidak tepat,
            tidak berhak menerima hadiah daripada kategori tersebut.
          </li>
          <li>
            Secara lalai, penganjur membayar hadiah terus kepada pemenang dan
            bertanggungjawab berbuat demikian. Pertanyaan tentang hadiah yang
            dibayar oleh penganjur hendaklah diajukan kepada penganjur.
          </li>
          <li>
            Jika penganjur telah melantik MY Chess Tour untuk mengagihkan
            hadiah, keseluruhan kumpulan wang hadiah dibayar kepada kami sebelum
            acara disenaraikan, supaya hadiah yang diiklankan telah pun
            dibiayai. Kami menyemak setiap pemenang berdasarkan keputusan yang
            disahkan dan membayar hadiah melalui pindahan bank ke akaun bank
            yang anda daftarkan dengan kami. Kami tidak sekali-kali membayar
            lebih daripada jumlah yang kami kutip bagi acara itu.
          </li>
          <li>
            Hadiah yang dimenangi oleh pemain bawah 18 tahun dibayar kepada ibu
            bapa atau penjaga yang sah di sisi undang-undang. Hadiah yang
            dimenangi oleh orang dewasa dibayar ke akaun bank pemain itu
            sendiri, walaupun pembantu atau penjaga bertindak bagi pihaknya.
          </li>
          <li>
            Hadiah yang kami agihkan dan masih belum dituntut dua belas bulan
            selepas acara tamat — contohnya kerana tiada akaun bank yang sah
            diberikan — akan dilucut hak dan dikembalikan kepada pihak yang
            membiayainya.
          </li>
          <li>
            Hadiah dibayar dalam Ringgit Malaysia (MYR). Anda bertanggungjawab
            atas sebarang cukai yang perlu dibayar ke atas wang hadiah yang anda
            terima.
          </li>
        </ul>
      </section>

      <section>
        <Heading>6. Penganjur</Heading>
        <p>
          Penganjuran kejohanan di MY Chess Tour memerlukan organisasi yang
          diluluskan dan penerimaan{" "}
          <Link
            href="/organizer-agreement"
            className="modal-trigger-link"
            {...linkTarget(variant)}
          >
            Perjanjian Penganjur
          </Link>{" "}
          kami, yang mengawal komisen, masa pembayaran, bayaran balik,
          pembiayaan hadiah dan liabiliti. Perjanjian itu mempunyai versi;
          apabila versi baharu diterbitkan, penganjur mesti menerimanya sebelum
          pembayaran seterusnya dilepaskan.
        </p>
        <p>
          Tiada apa-apa dalam Perjanjian Penganjur yang mengurangkan obligasi
          kami kepada pemain di bawah Terma ini. Jika kedua-duanya bercanggah
          setakat yang terpakai kepada pemain, Terma ini hendaklah diguna pakai.
        </p>
      </section>

      <section>
        <Heading>7. Tatakelakuan</Heading>
        <p>
          Kami komited untuk mewujudkan persekitaran yang saling menghormati dan
          inklusif. Semua pengguna mesti:
        </p>
        <ul>
          <li>Menghormati rakan pemain, penganjur dan pengadil.</li>
          <li>
            Tidak melakukan gangguan, diskriminasi atau menggunakan bahasa kesat
            di platform atau di acara.
          </li>
          <li>
            Tidak menipu, sengaja merendahkan prestasi (sandbagging) atau
            memanipulasi penarafan.
          </li>
          <li>
            Mematuhi sebarang keperluan anti-doping yang terpakai bagi acara
            tersebut.
          </li>
        </ul>
        <p>
          Pelanggaran boleh mengakibatkan penggantungan akaun, pembatalan
          penyertaan dalam acara, atau laporan kepada Persekutuan Catur Malaysia
          (MCF) dan FIDE.
        </p>
      </section>

      <section>
        <Heading>8. Harta Intelek</Heading>
        <p>
          Semua kandungan di platform MY Chess Tour — termasuk logo, grafik,
          perisian dan data kejohanan — dimiliki oleh atau dilesenkan kepada
          MCT. Anda tidak boleh menghasilkan semula, mengedarkan atau mencipta
          karya terbitan tanpa kebenaran bertulis daripada kami.
        </p>
      </section>

      <section>
        <Heading>9. Had Liabiliti</Heading>
        <p>
          MY Chess Tour menyediakan platformnya atas dasar &quot;sebagaimana
          adanya&quot;. Setakat yang dibenarkan sepenuhnya oleh undang-undang
          Malaysia, kami tidak bertanggungan atas sebarang kerosakan tidak
          langsung, sampingan atau berbangkit yang timbul daripada penggunaan
          platform oleh anda atau penyertaan anda dalam mana-mana acara.
        </p>
      </section>

      <section>
        <Heading>10. Pindaan</Heading>
        <p>
          Kami boleh mengemas kini Terma ini dari semasa ke semasa. Kami akan
          memaklumkan anda tentang perubahan penting melalui e-mel atau notis
          yang jelas di platform. Penggunaan platform yang berterusan selepas
          perubahan dibuat merupakan penerimaan Terma yang telah disemak.
        </p>
      </section>

      <section>
        <Heading>11. Undang-Undang Yang Mentadbir</Heading>
        <p>
          Terma ini ditadbir oleh undang-undang Malaysia. Sebarang pertikaian
          yang timbul daripadanya adalah tertakluk kepada bidang kuasa eksklusif
          mahkamah Malaysia.
        </p>
      </section>

      <section>
        <Heading>12. Bahasa</Heading>
        <p>
          Terma ini disediakan dalam bahasa Inggeris dan Bahasa Malaysia. Jika
          terdapat perbezaan antara kedua-dua versi, versi bahasa Inggeris
          hendaklah diguna pakai.
        </p>
      </section>

      <section>
        <Heading>13. Hubungi Kami</Heading>
        <p>
          Untuk sebarang pertanyaan tentang Terma ini, sila hubungi kami di{" "}
          <strong>{SUPPORT_EMAIL}</strong>.
        </p>
      </section>
    </>
  );
}
