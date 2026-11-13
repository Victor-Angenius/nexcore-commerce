const fs = require('fs');
require('dotenv').config();
const path = require('path');
const express = require('express');
const redis = require('redis');
const oracledb = require('oracledb');
const jwt = require('jsonwebtoken');
const multer = require('multer');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'rahasia_enterprise_2026_super_aman';

// ==========================================
// 1. KONFIGURASI MULTER (UPLOAD GAMBAR)
// ==========================================
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, path.join(__dirname, 'public', 'uploads'));
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `produk-${Date.now()}${ext}`);
  }
});
const upload = multer({ storage });

// ==========================================
// 2. KONEKSI REDIS & ORACLE
// ==========================================
const redisClient = redis.createClient({
  url: `redis://${process.env.REDIS_HOST || 'redis-service'}:${process.env.REDIS_PORT || 6379}`
});

redisClient.on('error', (err) => console.error('Redis Error:', err));
(async () => {
  await redisClient.connect();
  console.log('Connected to Redis service');
})();

const dbConfig = {
  user: process.env.ORACLE_USER || 'admin_toko',
  password: process.env.ORACLE_PASSWORD || 'toko123',
  connectString: process.env.ORACLE_CONNECT_STRING || 'host.docker.internal:1521/XEPDB1'
};

// ==========================================
// 3. MIDDLEWARE KEAMANAN (JWT + REDIS SESSION)
// ==========================================
async function verifikasiToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Akses ditolak. Token autentikasi tidak ditemukan.' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const sesiAktif = await redisClient.get(`sesi:${decoded.username}`);

    if (!sesiAktif || sesiAktif !== token) {
      return res.status(403).json({ error: 'Sesi tidak valid atau sudah logout. Silakan login kembali.' });
    }

    req.user = decoded;
    next();
  } catch (err) {
    return res.status(403).json({ error: 'Token kadaluwarsa atau tidak valid.' });
  }
}

// ==========================================
// 4. ENDPOINT AUTENTIKASI (LOGIN & LOGOUT)
// ==========================================
const AKUN_TERDAFTAR = {
  admin: { password: 'admin123', role: 'ADMIN' },
  pelanggan: { password: 'user123', role: 'CUSTOMER' }
};

app.post('/login', async (req, res) => {
  const { username, password } = req.body;
  const akun = AKUN_TERDAFTAR[username];

  if (!akun || akun.password !== password) {
    return res.status(401).json({ error: 'Username atau password salah.' });
  }

  const payload = { username, role: akun.role };
  const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '24h' });

  await redisClient.setEx(`sesi:${username}`, 86400, token);

  res.json({
    message: 'Login berhasil',
    token,
    user: payload
  });
});

app.post('/logout', verifikasiToken, async (req, res) => {
  await redisClient.del(`sesi:${req.user.username}`);
  res.json({ message: 'Logout berhasil. Sesi dihapus dari Redis.' });
});

// ==========================================
// 5. ENDPOINT KATALOG PRODUK (GET, POST, PUT)
// ==========================================
app.get('/produk', async (req, res) => {
  const cacheKey = 'katalog:produk';
  try {
    const cachedData = await redisClient.get(cacheKey);
    if (cachedData) {
      return res.json({
        sumber: 'REDIS CACHE',
        data: JSON.parse(cachedData)
      });
    }

    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(
      `SELECT ID_PRODUK, NAMA_PRODUK, HARGA, STOK, DESKRIPSI, GAMBAR FROM PRODUK ORDER BY ID_PRODUK`,
      [],
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    await connection.close();

    await redisClient.setEx(cacheKey, 30, JSON.stringify(result.rows));

    res.json({
      sumber: 'ORACLE DATABASE',
      data: result.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tambah produk baru beserta foto (Khusus ADMIN)
app.post('/produk', verifikasiToken, upload.single('gambar'), async (req, res) => {
  if (req.user.role !== 'ADMIN') {
    return res.status(403).json({ error: 'Akses ditolak. Hanya role ADMIN yang dapat menambah produk.' });
  }

  const nama_produk = req.body.nama_produk || req.body.nama;
  const { harga, stok, deskripsi } = req.body;
  const pathGambar = req.file ? `/uploads/${req.file.filename}` : null;
  let connection;

  try {
    connection = await oracledb.getConnection(dbConfig);

    // Hitung ID berikutnya secara otomatis
    const maxIdRes = await connection.execute(`SELECT NVL(MAX(ID_PRODUK), 0) + 1 AS NEXT_ID FROM PRODUK`);
    const nextId = maxIdRes.rows[0][0];

    await connection.execute(
      `INSERT INTO PRODUK (ID_PRODUK, NAMA_PRODUK, HARGA, STOK, DESKRIPSI, GAMBAR)
       VALUES (:id, :nama, :harga, :stok, :deskripsi, :gambar)`,
      {
        id: nextId,
        nama: nama_produk,
        harga: Number(harga),
        stok: Number(stok),
        deskripsi: deskripsi || '',
        gambar: pathGambar
      },
      { autoCommit: true }
    );

    await redisClient.del('katalog:produk');
    res.status(201).json({ message: 'Produk baru berhasil ditambahkan.', id_produk: nextId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    if (connection) await connection.close();
  }
});


// Helper hapus berkas gambar lama dari disk
function hapusBerkas(pathGambar) {
  if (!pathGambar) return;
  const fullPath = path.join(__dirname, "public", pathGambar);
  if (fs.existsSync(fullPath)) {
    fs.unlinkSync(fullPath);
  }
}

// Edit produk lengkap & ganti foto opsional (Khusus ADMIN)
app.patch("/produk/:id", verifikasiToken, upload.single("gambar"), async (req, res) => {
  if (req.user.role !== "ADMIN") {
    return res.status(403).json({ error: "Akses ditolak. Hanya role ADMIN yang dapat mengubah produk." });
  }

  const { id } = req.params;
  const { nama_produk, harga, stok, deskripsi } = req.body;
  let connection;

  try {
    connection = await oracledb.getConnection(dbConfig);
    const lama = await connection.execute(
      `SELECT NAMA_PRODUK, HARGA, STOK, DESKRIPSI, GAMBAR FROM PRODUK WHERE ID_PRODUK = :id`,
      { id: Number(id) },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    if (lama.rows.length === 0) {
      return res.status(404).json({ error: "Produk tidak ditemukan." });
    }

    const dataLama = lama.rows[0];
    let gambarBaru = dataLama.GAMBAR;

    if (req.file) {
      hapusBerkas(dataLama.GAMBAR);
      gambarBaru = `/uploads/${req.file.filename}`;
    }

    await connection.execute(
      `UPDATE PRODUK
       SET NAMA_PRODUK = :nama, HARGA = :harga, STOK = :stok, DESKRIPSI = :deskripsi, GAMBAR = :gambar
       WHERE ID_PRODUK = :id`,
      {
        nama: nama_produk !== undefined ? nama_produk : dataLama.NAMA_PRODUK,
        harga: harga !== undefined ? Number(harga) : dataLama.HARGA,
        stok: stok !== undefined ? Number(stok) : dataLama.STOK,
        deskripsi: deskripsi !== undefined ? deskripsi : dataLama.DESKRIPSI,
        gambar: gambarBaru,
        id: Number(id)
      },
      { autoCommit: true }
    );

    await redisClient.del("katalog:produk");
    res.json({ message: `Produk ID ${id} berhasil diperbarui.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    if (connection) await connection.close();
  }
});

// Hapus produk & berkas gambarnya (Khusus ADMIN)
app.delete("/produk/:id", verifikasiToken, async (req, res) => {
  if (req.user.role !== "ADMIN") {
    return res.status(403).json({ error: "Akses ditolak. Hanya role ADMIN yang dapat menghapus produk." });
  }

  const { id } = req.params;
  let connection;

  try {
    connection = await oracledb.getConnection(dbConfig);
    const cek = await connection.execute(
      `SELECT GAMBAR FROM PRODUK WHERE ID_PRODUK = :id`,
      { id: Number(id) },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    if (cek.rows.length === 0) {
      return res.status(404).json({ error: "Produk tidak ditemukan." });
    }

    await connection.execute(
      `DELETE FROM PRODUK WHERE ID_PRODUK = :id`,
      { id: Number(id) },
      { autoCommit: true }
    );

    hapusBerkas(cek.rows[0].GAMBAR);
    await redisClient.del("katalog:produk");
    res.json({ message: `Produk ID ${id} berhasil dihapus.` });
  } catch (err) {
    if (err.message && err.message.includes("ORA-02292")) {
      return res.status(400).json({ error: "Produk tidak bisa dihapus karena sudah memiliki riwayat transaksi." });
    }
    res.status(500).json({ error: err.message });
  } finally {
    if (connection) await connection.close();
  }
});

// Update stok produk (Khusus ADMIN)
app.put('/produk/:id', verifikasiToken, async (req, res) => {
  if (req.user.role !== 'ADMIN') {
    return res.status(403).json({ error: 'Akses ditolak. Hanya role ADMIN yang dapat mengubah stok.' });
  }

  const { id } = req.params;
  const { stok } = req.body;
  try {
    const connection = await oracledb.getConnection(dbConfig);
    await connection.execute(
      `UPDATE PRODUK SET STOK = :stok WHERE ID_PRODUK = :id`,
      { stok: Number(stok), id: Number(id) },
      { autoCommit: true }
    );
    await connection.close();

    await redisClient.del('katalog:produk');
    res.json({ message: `Stok produk ID ${id} berhasil diperbarui.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 6. ENDPOINT TRANSAKSI ACID & LAPORAN JOIN
// ==========================================
app.post('/beli', verifikasiToken, async (req, res) => {
  const { id_produk, jumlah } = req.body;
  let connection;

  try {
    connection = await oracledb.getConnection(dbConfig);

    const cekProduk = await connection.execute(
      `SELECT NAMA_PRODUK, HARGA, STOK FROM PRODUK WHERE ID_PRODUK = :id FOR UPDATE`,
      { id: Number(id_produk) },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    if (cekProduk.rows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'Produk tidak ditemukan.' });
    }

    const produk = cekProduk.rows[0];
    if (produk.STOK < Number(jumlah)) {
      await connection.rollback();
      return res.status(400).json({ error: `Stok tidak mencukupi. Tersedia: ${produk.STOK}` });
    }

    const totalHarga = produk.HARGA * Number(jumlah);

    await connection.execute(
      `UPDATE PRODUK SET STOK = STOK - :jumlah WHERE ID_PRODUK = :id`,
      { jumlah: Number(jumlah), id: Number(id_produk) }
    );

    await connection.execute(
      `INSERT INTO TRANSAKSI (ID_PRODUK, JUMLAH_BELI, TOTAL_HARGA) VALUES (:id, :jumlah, :total)`,
      { id: Number(id_produk), jumlah: Number(jumlah), total: totalHarga }
    );

    await connection.commit();
    await redisClient.del('katalog:produk');

    res.json({
      status: 'COMMITTED',
      detail: {
        pembeli: req.user.username,
        produk: produk.NAMA_PRODUK,
        jumlah_beli: Number(jumlah),
        total_bayar: totalHarga,
        sisa_stok_sekarang: produk.STOK - Number(jumlah)
      }
    });
  } catch (err) {
    if (connection) await connection.rollback();
    res.status(500).json({ error: err.message });
  } finally {
    if (connection) await connection.close();
  }
});

app.get('/transaksi', async (req, res) => {
  try {
    const connection = await oracledb.getConnection(dbConfig);
    const result = await connection.execute(
      `SELECT T.ID_TRANSAKSI, P.NAMA_PRODUK, T.JUMLAH_BELI, T.TOTAL_HARGA, T.TANGGAL_TRANSAKSI
       FROM TRANSAKSI T
       JOIN PRODUK P ON T.ID_PRODUK = P.ID_PRODUK
       ORDER BY T.ID_TRANSAKSI DESC`,
      [],
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    await connection.close();
    res.json({ total_transaksi: result.rows.length, riwayat: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
