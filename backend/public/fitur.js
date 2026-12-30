// Pagination dan filter katalog, ringkasan penjualan, restok, panduan
(() => {
  const PER = 8;
  let daftar = [], hal = 1, status = 'semua', urut = 'baru', kunci = '';
  const asliKatalog = renderCatalog, asliLedger = renderLedger;
  const grid = document.getElementById('catalog-grid');
  const buat = (tag, cls, html) => { const e = document.createElement(tag); e.className = cls; e.innerHTML = html; return e; };

  const filter = buat('div', 'saring', `<div>${[['semua','Semua'],['ada','Tersedia'],['tipis','Menipis'],['habis','Habis']].map(([v,t]) => `<button type="button" class="chip" data-s="${v}" aria-pressed="${v === 'semua'}">${t}</button>`).join('')}</div>
    <select class="input-field" aria-label="Urutkan"><option value="baru">Terbaru</option><option value="murah">Harga terendah</option><option value="mahal">Harga tertinggi</option><option value="stok">Stok tersedikit</option></select>`);
  const pager = buat('nav', 'halaman', '');
  grid.before(filter);
  grid.after(pager);

  function gambar() {
    const cocok = { semua: () => true, ada: (s) => s > 5, tipis: (s) => s > 0 && s <= 5, habis: (s) => s <= 0 };
    const banding = { baru: (a, b) => b.ID_PRODUK - a.ID_PRODUK, murah: (a, b) => a.HARGA - b.HARGA, mahal: (a, b) => b.HARGA - a.HARGA, stok: (a, b) => a.STOK - b.STOK };
    const hasil = daftar.filter((p) => cocok[status](Number(p.STOK))).sort(banding[urut]);
    const total = Math.max(1, Math.ceil(hasil.length / PER));
    hal = Math.min(hal, total);
    asliKatalog(hasil.slice((hal - 1) * PER, hal * PER));
    pager.innerHTML = total < 2 ? `<span>${hasil.length} produk</span>` :
      Array.from({ length: total }, (_, i) => `<button type="button" class="page-btn" data-h="${i + 1}" ${i + 1 === hal ? 'aria-current="page"' : ''}>${i + 1}</button>`).join('');
  }
  renderCatalog = (p) => {
    daftar = Array.isArray(p) ? p : [];
    const baru = document.getElementById('search-input').value;
    if (baru !== kunci) { kunci = baru; hal = 1; }
    gambar();
    restok();
  };
  filter.onclick = (e) => {
    if (!e.target.dataset.s) return;
    status = e.target.dataset.s; hal = 1;
    filter.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', c === e.target));
    gambar();
  };
  filter.onchange = (e) => { urut = e.target.value; hal = 1; gambar(); };
  pager.onclick = (e) => { if (e.target.dataset.h) { hal = Number(e.target.dataset.h); gambar(); filter.scrollIntoView({ block: 'center' }); } };

  const panel = buat('section', 'ringkas', `<div class="kotak"><h2>Produk terlaris</h2><div id="laris"></div></div><div class="kotak"><h2>Perlu restok</h2><div id="restok"></div></div>`);
  const panduan = buat('section', 'panduan', `<h2>Cara memesan</h2><ol><li><b>Masuk</b>Gunakan akun pelanggan atau admin.</li><li><b>Pilih produk</b>Cari, saring, lalu isi jumlahnya.</li><li><b>Pesan</b>Stok berkurang dan transaksi tercatat.</li></ol>
    <details><summary>Kenapa tombol pesan tidak aktif?</summary><p>Kamu belum masuk, atau stok produknya habis.</p></details>
    <details><summary>Di mana melihat pesanan?</summary><p>Di tabel Riwayat transaksi.</p></details>`);
  document.querySelector('footer.kaki').before(panel, panduan);

  function restok() {
    const tipis = allProducts.filter((p) => Number(p.STOK) <= 5).sort((a, b) => a.STOK - b.STOK).slice(0, 5);
    document.getElementById('restok').innerHTML = tipis.map((p) => `<p class="baris"><span>${escapeHTML(p.NAMA_PRODUK)}</span><b>sisa ${Number(p.STOK)}</b></p>`).join('') || '<p>Semua stok aman.</p>';
  }
  function laris(rows) {
    const jumlah = new Map();
    (rows || []).forEach((r) => jumlah.set(r.NAMA_PRODUK, (jumlah.get(r.NAMA_PRODUK) || 0) + Number(r.JUMLAH_BELI)));
    const atas = [...jumlah].sort((a, b) => b[1] - a[1]).slice(0, 5);
    document.getElementById('laris').innerHTML = atas.map(([n, j]) => `<p class="baris"><span>${escapeHTML(n)}</span><b>${j} unit</b></p><i style="width:${(j / atas[0][1]) * 100}%"></i>`).join('') || '<p>Belum ada penjualan.</p>';
  }
  renderLedger = (rows) => { asliLedger(rows); laris(rows); };
  laris(ledgerRows);
  if (allProducts.length) filterCatalog();
})();
