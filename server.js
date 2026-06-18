require('dotenv').config();
const express = require('express');
const mysql = require('mysql2');
const bodyParser = require('body-parser');
const session = require('express-session');
const path = require('path');

const app = express();

// Konfigurasi Template Engine (EJS)
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Middleware
app.use(bodyParser.urlencoded({ extended: true }));
app.use(session({
    secret: process.env.SESSION_SECRET || 'supersecretposyandu',
    resave: false,
    saveUninitialized: true
}));

// Koneksi ke Database TiDB Cloud (Wajib SSL Aman)
const db = mysql.createConnection({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'posyandu_terintegrasi',
    ssl: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true
    }
});

db.connect((err) => {
    if (err) {
        console.error('Koneksi ke TiDB gagal:', err.message);
        return;
    }
    console.log('Berhasil terhubung ke Database TiDB Cloud dengan Aman (SSL)!');
});

// ================= ROUTING SYSTEM =================

// 1. Halaman Login
app.get('/', (req, res) => {
    res.render('login', { error: null });
});

// 2. Proses Login
app.post('/login', (req, res) => {
    const { username, password } = req.body;
    const query = 'SELECT * FROM pengguna WHERE username = ? AND password = ?';
    
    db.query(query, [username, password], (err, results) => {
        if (err) throw err;
        if (results.length > 0) {
            req.session.loggedin = true;
            req.session.username = username;
            req.session.id_user = results[0].id_user;
            req.session.nama = results[0].nama_lengkap;
            res.redirect('/dashboard');
        } else {
            res.render('login', { error: 'Username atau Password salah!' });
        }
    });
});

// 3. Halaman Dashboard Utama dengan Rangkuman Statistik
app.get('/dashboard', (req, res) => {
    if (!req.session.loggedin) return res.redirect('/');

    // Ambil daftar anak untuk dropdown form
    db.query('SELECT id_anak, nama_anak FROM anak ORDER BY nama_anak ASC', (err, anakList) => {
        if (err) throw err;
        
        // Ambil riwayat tumbuh kembang lengkap untuk tabel (Join tabel anak)
        const queryPemeriksaan = `
            SELECT p.*, a.nama_anak 
            FROM pemeriksaan_bulanan p 
            JOIN anak a ON p.id_anak = a.id_anak 
            ORDER BY p.tanggal_periksa DESC, p.id_periksa DESC`;
            
        db.query(queryPemeriksaan, (err, riwayatPemeriksaan) => {
            if (err) throw err;

            // Hitung statistik otomatis dari database
            const queryStats = `
                SELECT 
                    (SELECT COUNT(*) FROM anak) AS total_anak,
                    (SELECT COUNT(*) FROM pemeriksaan_bulanan) AS total_periksa,
                    (SELECT COUNT(*) FROM pemeriksaan_bulanan WHERE status_gizi_tb_u LIKE '%Stunting%' OR status_gizi_tb_u LIKE '%Pendek%') AS total_stunting
            `;

            db.query(queryStats, (err, statsResults) => {
                if (err) throw err;

                res.render('dashboard', { 
                    namaKader: req.session.nama, 
                    anakList: anakList,
                    riwayat: riwayatPemeriksaan,
                    stats: statsResults[0]
                });
            });
        });
    });
});

// 4. Proses Registrasi Anak Baru (Form Ungu)
app.post('/tambah-anak', (req, res) => {
    if (!req.session.loggedin) return res.redirect('/');

    const { nama_anak, nik_anak, jenis_kelamin, tanggal_lahir, nama_ibu } = req.body;
    const id_posyandu = 1; 

    const queryInsertAnak = `
        INSERT INTO anak (id_posyandu, id_user_ortu, nama_anak, nik_anak, jenis_kelamin, tanggal_lahir, nama_ibu) 
        VALUES (?, NULL, ?, ?, ?, ?, ?)`;

    db.query(queryInsertAnak, [id_posyandu, nama_anak, nik_anak, jenis_kelamin, tanggal_lahir, nama_ibu], (err) => {
        if (err) {
            console.error('Gagal registrasi anak baru:', err.message);
            throw err;
        }
        res.redirect('/dashboard');
    });
});

// 5. Proses Simpan Tumbuh Kembang & Automasi Status Gizi (Form Hijau)
app.post('/simpan-tumbuh-kembang', (req, res) => {
    if (!req.session.loggedin) return res.redirect('/');
    
    const { id_anak, tanggal_periksa, umur_bulan, berat_badan, tinggi_badan, lingkar_kepala, catatan } = req.body;
    const id_kader = req.session.id_user || 1; 
    
    // Logika Otomatisasi Status Gizi Sederhana
    let statusGiziBB = 'Normal';
    if (parseFloat(berat_badan) < 7.0 && parseInt(umur_bulan) > 12) {
        statusGiziBB = 'Gizi Kurang (Wasting)';
    } else if (parseFloat(berat_badan) > 15.0 && parseInt(umur_bulan) < 24) {
        statusGiziBB = 'Gizi Lebih';
    }

    let statusGiziTB = 'Normal';
    if (parseFloat(tinggi_badan) < 75.0 && parseInt(umur_bulan) > 18) {
        statusGiziTB = 'Sangat Pendek (Indikasi Stunting)';
    }

    const queryInsertPemeriksaan = `
        INSERT INTO pemeriksaan_bulanan 
        (id_anak, id_kader, tanggal_periksa, umur_bulan, berat_badan, tinggi_badan, lingkar_kepala, status_gizi_bb_u, status_gizi_tb_u, catatan) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    db.query(queryInsertPemeriksaan, [
        id_anak, 
        id_kader, 
        tanggal_periksa, 
        umur_bulan, 
        berat_badan, 
        tinggi_badan, 
        lingkar_kepala || null, 
        statusGiziBB, 
        statusGiziTB, 
        catatan
    ], (err) => {
        if (err) {
            console.error('Gagal menyimpan data pemeriksaan:', err.message);
            throw err;
        }
        res.redirect('/dashboard');
    });
});

// 6. Proses Logout
app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n======================================================`);
    console.log(`Sistem Posyandu Siap! http://127.0.0.1:${PORT}`);
    console.log(`======================================================\n`);
});