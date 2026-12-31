import type { LegalContentProps } from "@/components/legal/shared";

export default function PrivacyMs({ variant }: LegalContentProps) {
  const Heading = variant === "page" ? "h2" : "h3";
  return (
    <>
      <p>
        MY Chess Tour (&quot;MCT&quot;, &quot;kami&quot; atau &quot;pihak
        kami&quot;) komited untuk melindungi data peribadi anda selaras dengan{" "}
        <strong>Akta Perlindungan Data Peribadi 2010 (PDPA)</strong> Malaysia.
        Dasar Privasi ini menerangkan data yang kami kumpul, cara kami
        menggunakannya dan hak-hak anda.
      </p>

      <section>
        <Heading>1. Data Yang Kami Kumpul</Heading>
        <p className="legal-label">Data Akaun</p>
        <ul>
          <li>Nama pertama, nama akhir</li>
          <li>Alamat e-mel</li>
          <li>Avatar profil</li>
        </ul>

        <p className="legal-label">Data Profil Pemain</p>
        <ul>
          <li>Kewarganegaraan</li>
          <li>ID FIDE dan ID MCF</li>
          <li>
            Tarikh lahir, jantina — dikumpul untuk kelayakan kategori umur dan
            pendaftaran FIDE. Kami meminta tarikh lahir anda semasa anda
            mendaftar, untuk mengesahkan bahawa anda berumur 18 tahun ke atas
          </li>
          <li>
            Dokumen pengenalan (MyKad, MyKid atau pasport) — jenisnya dan
            nombornya, dikumpul supaya setiap orang mempunyai satu rekod pemain
            sahaja. Kami hanya meminta nombornya, tidak sekali-kali salinan
            dokumen itu, dan kami menyimpan nombor itu dalam bentuk yang diacak
            dan 4 digit terakhirnya, tidak sekali-kali nombor penuh
          </li>
          <li>
            Status OKU (orang kurang upaya) — dikumpul untuk memudahkan
            keperluan aksesibiliti di acara serta untuk kategori dan hadiah OKU
          </li>
        </ul>

        <p className="legal-label">Data Penjaga dan Pembantu</p>
        <ul>
          <li>
            Siapa bertindak bagi pihak siapa, hubungan anda (contohnya ibu bapa
            atau penjaga peribadi) dan asas tindakan anda: ibu bapa atau penjaga
            yang sah bagi kanak-kanak, pembantu yang diberi kuasa oleh pemain
            dewasa, atau penjaga yang dilantik di sisi undang-undang
          </li>
          <li>
            Cara kebenaran pemain dewasa diberikan, dan bila anda menerima Terma
            kami bagi pihak orang yang anda wakili
          </li>
          <li>Pendaftaran dan bayaran yang anda buat bagi pihak orang lain</li>
        </ul>

        <p className="legal-label">
          Data Pengesahan Perniagaan (penganjur sahaja)
        </p>
        <ul>
          <li>
            Dokumen pendaftaran SSM atau ROS, dan bukti sokongan tentang
            kedudukan organisasi
          </li>
          <li>Alamat perniagaan berdaftar dan butiran hubungan</li>
          <li>
            Nama dan jawatan wakil yang diberi kuasa yang menerima Perjanjian
            Penganjur
          </li>
          <li>
            Butiran akaun bank yang digunakan untuk menerima pembayaran
            kejohanan
          </li>
        </ul>

        <p className="legal-label">Data Kejohanan &amp; Pendaftaran</p>
        <ul>
          <li>Rekod pendaftaran kejohanan</li>
          <li>Rekod bayaran (amaun, tarikh, ID transaksi)</li>
        </ul>
      </section>

      <section>
        <Heading>2. Data Peribadi Sensitif dan Persetujuan Berasingan</Heading>
        <p>
          Sesetengah data peribadi memerlukan lebih daripada persetujuan anda
          terhadap dasar ini. Data kesihatan (kad OKU anda dan status kurang
          upaya yang dibuktikannya) hanya dikumpul dengan persetujuan nyata
          tersendiri: kotak semak berasingan yang dipaparkan apabila anda
          memberikan data tersebut, tidak sekali-kali ditanda terlebih dahulu
          dan tidak sekali-kali digabungkan dengan penerimaan terma ini. Kami
          merekodkan bila anda memberikan persetujuan dan bagi teks yang mana.
          Jadual di bawah menyenaraikan data yang memerlukan penjagaan sebegini,
          dan data yang memerlukan persetujuan berasingan anda:
        </p>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>Medan Data</th>
                <th>Persetujuan Berasingan</th>
                <th>Sebab Pengumpulan</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Status OKU (orang kurang upaya) dan kad OKU</td>
                <td>Diperlukan</td>
                <td>
                  Data kesihatan. Digunakan untuk aksesibiliti acara,
                  pendaftaran Keperluan Khas FIDE, serta kategori OKU dan hadiah
                  khas. Kad anda hanya dilihat oleh penyemak kami. Sama ada anda
                  OKU yang disahkan dikongsi dengan penganjur kejohanan yang
                  anda sertai, tetapi tidak sekali-kali kad anda atau keputusan
                  permohonan yang belum selesai atau ditolak. Ia tidak
                  dipaparkan kepada orang awam, kecuali jika anda memenangi
                  hadiah OKU, nama anda dipaparkan bersama hadiah itu
                </td>
              </tr>
              <tr>
                <td>Tarikh lahir</td>
                <td>Tidak diperlukan</td>
                <td>
                  Mengesahkan anda berumur 18 tahun ke atas semasa pendaftaran;
                  kelayakan kategori umur; pengesahan identiti; dikongsi dengan
                  penganjur kejohanan yang anda sertai. Profil awam anda
                  memaparkan umur anda, tidak sekali-kali tarikh lahir anda
                </td>
              </tr>
              <tr>
                <td>Jantina</td>
                <td>Tidak diperlukan</td>
                <td>
                  Kategori acara terhad mengikut jantina (cth. Terbuka Wanita);
                  dikongsi dengan penganjur kejohanan yang anda sertai
                </td>
              </tr>
              <tr>
                <td>Nombor MyKad, MyKid atau pasport</td>
                <td>Tidak diperlukan</td>
                <td>
                  Memastikan setiap orang mempunyai satu rekod pemain sahaja.
                  Hanya nombor dalam bentuk yang diacak dan 4 digit terakhirnya
                  disimpan. Tidak sekali-kali dikongsi dengan penganjur
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          Anda boleh menarik balik persetujuan berasingan ini pada bila-bila
          masa di Tetapan. Menarik baliknya akan memadamkan kad OKU anda,
          membatalkan pengesahan OKU anda dan menyembunyikan nama anda pada
          sebarang hadiah OKU yang telah anda menangi. Tarikh lahir anda
          digunakan seperti yang diterangkan di atas sejak anda mendaftar, dan
          jantina anda sebaik sahaja anda menambahkannya ke profil anda.
        </p>

        <p className="legal-label">Data Yang Anda Berikan Tentang Orang Lain</p>
        <p>
          Penjaga atau pembantu boleh memberikan data orang lain kepada kami,
          seperti tarikh lahir, nombor dokumen pengenalan, status kurang upaya
          atau kad OKU orang itu. Dengan berbuat demikian, mereka mengesahkan
          bahawa mereka mempunyai kuasa untuk memberikannya: sebagai ibu bapa
          atau penjaga yang sah bagi kanak-kanak, sebagai pembantu yang diberi
          kuasa oleh pemain, atau sebagai seseorang yang dilantik di sisi
          undang-undang untuk bertindak bagi pihak orang dewasa yang tidak
          berupaya. Persetujuan berasingan bagi kad OKU diberikan oleh orang
          yang mempunyai kuasa tersebut. Ia direkodkan dan boleh ditarik balik
          dengan cara yang sama seperti persetujuan anda sendiri.
        </p>

        <p className="legal-label">Data Kanak-Kanak</p>
        <p>
          Kanak-kanak bawah 18 tahun tidak boleh memegang akaun sendiri dan
          tidak mempunyai log masuk sendiri. Ibu bapa atau penjaga yang sah
          menambah mereka sebagai tanggungan, memberikan data mereka dan
          memberikan sebarang persetujuan berasingan bagi pihak mereka. Ibu bapa
          atau penjaga yang sah juga menjalankan hak kanak-kanak itu di bawah
          PDPA, termasuk akses, pembetulan dan pemadaman. Kami hanya mengumpul
          apa yang diperlukan untuk penyertaan kejohanan, dan berkongsi data
          kanak-kanak hanya seperti yang diterangkan di bawah Perkongsian Data,
          sama seperti bagi mana-mana pemain.
        </p>
      </section>

      <section>
        <Heading>3. Cara Kami Menggunakan Data Anda</Heading>
        <ul>
          <li>Untuk membuat dan mengurus akaun MCT anda.</li>
          <li>
            Untuk mendaftarkan anda bagi kejohanan dan mengesahkan kelayakan.
          </li>
          <li>
            Untuk menghantar penarafan kepada FIDE dan MCF bagi pihak anda.
          </li>
          <li>
            Untuk menghantar kemas kini kejohanan, keputusan dan pemberitahuan
            penting kepada anda.
          </li>
          <li>
            Untuk mematuhi obligasi undang-undang di bawah undang-undang
            Malaysia.
          </li>
        </ul>
        <p>
          Kami tidak menjual, menyewakan atau memperdagangkan data peribadi anda
          kepada pihak ketiga untuk tujuan pemasaran.
        </p>
      </section>

      <section>
        <Heading>4. Penyimpanan Data</Heading>
        <p>Kami menyimpan data anda hanya selama yang perlu:</p>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>Jenis Data</th>
                <th>Tempoh Penyimpanan</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Data profil peribadi</td>
                <td>
                  Disimpan selama 30 hari selepas anda meminta akaun anda
                  dipadamkan, kemudian dipadamkan dalam pemadaman berjadual kami
                  yang seterusnya, yang dijalankan setiap dua minggu. Untuk
                  membatalkan pemadaman itu, log masuk dalam tempoh 30 hari
                  tersebut
                </td>
              </tr>
              <tr>
                <td>Profil pemain awam</td>
                <td>
                  Dipadamkan bersama akaun anda, walaupun anda mempunyai ID FIDE
                  atau ID penarafan kebangsaan
                </td>
              </tr>
              <tr>
                <td>Penarafan yang diterbitkan oleh FIDE dan MCF</td>
                <td>
                  Disimpan, termasuk selepas akaun anda dipadamkan. Kami
                  menyimpan salinan senarai penarafan yang diterbitkan oleh MCF,
                  dan rekod FIDE bagi setiap pemain yang menambah ID FIDE: nama,
                  ID, gelaran, status dan penarafan, tanpa apa-apa yang
                  mengaitkannya dengan sesuatu akaun. Untuk memadamkan salinan
                  rekod anda yang kami simpan, e-mel{" "}
                  <strong>privacy@mychesstour.com</strong>. Kami menyalin
                  senarai MCF semula setiap bulan, jadi minta MCF mengeluarkan
                  nama anda juga, jika tidak rekod anda akan kembali. Kami tidak
                  dapat memadamkan rekod yang diterbitkan sendiri oleh FIDE dan
                  MCF
                </td>
              </tr>
              <tr>
                <td>Rekod kewangan / bayaran</td>
                <td>
                  Sekurang-kurangnya 7 tahun dari tarikh transaksi (keperluan
                  Akta Cukai Pendapatan)
                </td>
              </tr>
              <tr>
                <td>Keputusan, pasangan dan rekod pendaftaran kejohanan</td>
                <td>
                  Disimpan tanpa had masa. Selepas akaun dipadamkan, rekod ini
                  tidak lagi memaparkan nama anda
                </td>
              </tr>
              <tr>
                <td>Rekod audit dan sejarah perubahan</td>
                <td>
                  1 tahun, kemudian dipadamkan. Apabila akaun dipadamkan,
                  sejarah perubahannya dipadamkan bersamanya, kecuali sejarah
                  bayaran dan rekod kewangan lain serta pendaftaran yang
                  disahkan, yang kekal sehingga genap 1 tahun dengan medan
                  peribadi dianonimkan
                </td>
              </tr>
              <tr>
                <td>Laporan ralat, rakaman dan data masa (Sentry)</td>
                <td>30 hari, kemudian dipadamkan secara automatik</td>
              </tr>
              <tr>
                <td>Analitik penggunaan (PostHog)</td>
                <td>1 tahun, kemudian dipadamkan secara automatik</td>
              </tr>
              <tr>
                <td>Dokumen pengesahan perniagaan (penganjur)</td>
                <td>
                  6 bulan selepas organisasi dipadamkan (30 hari jika ia tidak
                  pernah menerbitkan kejohanan), atau 30 hari selepas
                  permohonannya ditolak, melainkan ia dihantar semula. Disimpan
                  lebih lama hanya selagi pembayaran, tuntutan balik, pertikaian
                  atau obligasi undang-undang masih memerlukannya
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <Heading>5. Keselamatan Data</Heading>
        <p>
          Kami melaksanakan langkah teknikal dan organisasi yang sewajarnya
          untuk melindungi data anda:
        </p>
        <ul>
          <li>
            Semua data disulitkan semasa penghantaran, melalui sambungan selamat
            (HTTPS/TLS).
          </li>
          <li>
            Semua data yang kami simpan, termasuk butiran bank penganjur dan
            sebarang dokumen yang anda muat naik, disulitkan semasa disimpan
            dalam pangkalan data dan storan fail kami.
          </li>
          <li>
            Setelah disimpan, nombor akaun bank penuh penganjur tidak akan
            dipaparkan lagi: platform dan e-mel kami hanya memaparkan 4 digit
            terakhirnya. Ia juga disembunyikan dalam log perubahan dalaman kami,
            jadi tiada salinan sejarahnya disimpan di sana.
          </li>
          <li>
            Nombor MyKad, MyKid atau pasport diacak dengan kunci rahsia sebelum
            disimpan. Kami tidak boleh menukar bentuk yang diacak itu kembali
            kepada nombor asal. Kami hanya memaparkan 4 digit terakhirnya,
            kepada anda dan sesiapa yang bertindak bagi pihak anda.
          </li>
          <li>
            Akses dikuatkuasakan di peringkat pangkalan data melalui keselamatan
            peringkat baris (row-level security), supaya rekod seseorang
            pengguna tidak boleh dibaca oleh pengguna lain.
          </li>
          <li>
            Data peribadi sensitif (status OKU, tarikh lahir, jantina) dan
            butiran bank penganjur dihadkan kepada ciri tertentu yang
            memerlukannya, dan kepada kakitangan yang diberi kuasa. Tarikh
            lahir, jantina dan status OKU yang disahkan juga dikongsi dengan
            penganjur kejohanan yang anda sertai, seperti yang diterangkan di
            bawah Perkongsian Data.
          </li>
          <li>
            Kad OKU dan dokumen pengesahan disimpan dalam storan persendirian
            yang tidak boleh dicapai oleh orang awam, hanya disemak oleh
            pentadbir platform, dan lokasi storannya disembunyikan dalam log
            perubahan dalaman kami.
          </li>
        </ul>
      </section>

      <section>
        <Heading>6. Hak Anda Di Bawah PDPA</Heading>
        <p>Sebagai subjek data di bawah PDPA, anda berhak untuk:</p>
        <ul>
          <li>
            <strong>Akses</strong> — meminta salinan data peribadi anda yang
            kami simpan.
          </li>
          <li>
            <strong>Pembetulan</strong> — meminta pembetulan data yang tidak
            tepat atau tidak lengkap.
          </li>
          <li>
            <strong>Penarikan balik persetujuan</strong> — menarik balik
            persetujuan bagi pemprosesan data kesihatan anda pada bila-bila
            masa, di Tetapan atau dengan menghubungi kami. Penarikan balik boleh
            menjejaskan keupayaan anda untuk menyertai kategori OKU.
          </li>
          <li>
            <strong>Pemadaman data</strong> — meminta pemadaman akaun anda dan
            data peribadi yang berkaitan, tertakluk kepada obligasi penyimpanan
            kami.
          </li>
        </ul>
        <p>
          Untuk menjalankan mana-mana hak ini, hubungi kami di{" "}
          <strong>privacy@mychesstour.com</strong>.
        </p>
      </section>

      <section>
        <Heading>7. Perkongsian Data</Heading>
        <p>
          Kami hanya boleh berkongsi data anda dengan pihak ketiga berikut jika
          perlu:
        </p>
        <ul>
          <li>
            <strong>FIDE</strong> — untuk penghantaran penarafan dan pendaftaran
            pemain.
          </li>
          <li>
            <strong>Persekutuan Catur Malaysia (MCF)</strong> — untuk
            pendaftaran acara bertaraf MCF.
          </li>
          <li>
            <strong>Penganjur kejohanan</strong> — bagi setiap kejohanan yang
            anda sertai, penganjurnya menerima nama, gelaran, ID dan penarafan
            FIDE dan MCF, jantina, tarikh lahir, kewarganegaraan anda dan sama
            ada anda OKU yang disahkan, dan boleh memuat turunnya sebagai
            senarai peserta. Mereka menggunakannya untuk pasangan, untuk
            kategori umur, jantina dan OKU serta hadiah khas, dan untuk
            pensijilan. Mereka boleh memuat turun senarai itu sehingga hari
            kedua selepas hari terakhir kejohanan, dan masih boleh melihatnya di
            platform selepas itu. Mereka mesti menggunakan data anda hanya untuk
            menjalankan kejohanan itu, dan kemudian memadamkan salinan mereka.
            Kad OKU anda, sebarang permohonan OKU yang belum selesai atau
            ditolak, dan butiran hubungan anda tidak dikongsi.
          </li>
          <li>
            <strong>CHIP (chip-in.asia)</strong> — pemproses pembayaran berlesen
            kami, yang menerima butiran yang diperlukan untuk mengutip yuran
            penyertaan dan untuk membuat pembayaran kepada penganjur, termasuk
            butiran akaun bank penganjur.
          </li>
          <li>
            <strong>Sentry (sentry.io)</strong> — perkhidmatan pemantauan ralat
            kami. Apabila berlaku masalah di platform, ia menerima laporan
            teknikal tentang ralat tersebut, yang mungkin mengandungi butiran
            daripada permintaan yang gagal, seperti pengecam akaun atau maklumat
            yang anda hantar. Jika ralat berlaku dalam pelayar anda, laporan itu
            juga mengandungi rakaman apa yang berlaku di halaman tersebut
            sejurus sebelumnya: tempat anda klik dan halaman yang anda lawati.
            Semua teks di halaman dan semua yang anda taip disembunyikan dalam
            rakaman, dan gambar serta video tidak dirakam. Bagi sebahagian
            halaman yang anda buka dan permintaan yang dibuatnya, Sentry juga
            menerima data masa: berapa lama setiap langkah mengambil masa dan
            halaman atau perkhidmatan yang terlibat, dengan kod log masuk dan
            butiran peribadi lain dibuang daripada alamatnya. Pelayan Sentry
            terletak di Amerika Syarikat, jadi data ini diproses di luar
            Malaysia. Kami tidak menghantar alamat IP atau kuki anda, dan
            laporan, rakaman serta data masa dipadamkan selepas 30 hari.
          </li>
          <li>
            <strong>PostHog (posthog.com)</strong> — perkhidmatan analitik
            penggunaan kami. Ia menerima halaman yang anda lawati dan apa yang
            anda klik padanya, jenis pelayar dan peranti anda, serta anggaran
            lokasi yang dikira daripada alamat IP anda, yang tidak disimpan oleh
            PostHog. Ia berfungsi tanpa kuki atau apa-apa yang disimpan pada
            peranti anda, ia tidak dikaitkan dengan akaun anda, dan kami
            membuang kod log masuk dan butiran peribadi lain daripada alamat
            halaman sebelum ia dihantar. Pelayan PostHog terletak di Amerika
            Syarikat, jadi data ini diproses di luar Malaysia.
          </li>
        </ul>
        <p>
          Dokumen pengesahan perniagaan tidak dikongsi dengan pihak ketiga.
          Dokumen itu disemak oleh pentadbir platform dan hanya didedahkan
          selanjutnya jika dikehendaki oleh undang-undang.
        </p>
      </section>

      <section>
        <Heading>8. Kuki</Heading>
        <p>
          Kami menggunakan kuki sesi yang penting untuk pengesahan log masuk dan
          kefungsian platform, serta kuki yang mengingati bahasa pilihan anda.
          Kami tidak menggunakan kuki pengiklanan atau penjejakan. Analitik
          penggunaan kami (PostHog, seksyen 7) berfungsi tanpa kuki atau
          sebarang storan lain pada peranti anda.
        </p>
      </section>

      <section>
        <Heading>9. Perubahan Pada Dasar Ini</Heading>
        <p>
          Kami boleh mengemas kini Dasar Privasi ini dari semasa ke semasa. Kami
          akan memaklumkan anda tentang perubahan penting melalui e-mel atau
          notis di platform sekurang-kurangnya 14 hari sebelum ia berkuat kuasa.
        </p>
      </section>

      <section>
        <Heading>10. Bahasa</Heading>
        <p>
          Dasar Privasi ini disediakan dalam bahasa Inggeris dan Bahasa
          Malaysia. Kedua-dua versi mempunyai kesan undang-undang yang sama.
        </p>
      </section>

      <section>
        <Heading>11. Hubungi Kami</Heading>
        <p>
          Untuk pertanyaan berkaitan privasi atau untuk menjalankan hak PDPA
          anda, e-mel kami di <strong>privacy@mychesstour.com</strong>.
        </p>
      </section>
    </>
  );
}
