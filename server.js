const express = require('express');
const multer = require('multer');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const pdfParse = require('pdf-parse');
const ptp = require('pdf-to-printer');
const { exec } = require('child_process');
const sharp = require('sharp');
require('dotenv').config();

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Configuration
const config = {
  UPLOAD_DIR: './uploads',
  PREVIEW_DIR: './previews',
  DATABASE: './data/orders.db',
  PORT: process.env.PORT || 3000,
  UPI_ID: process.env.UPI_ID || 'shopowner@upi',
  SHOP_NAME: process.env.SHOP_NAME || 'SelfPrint Kiosk',
  BW_PRICE: parseFloat(process.env.BW_PRICE || '2'),
  COLOR_PRICE: parseFloat(process.env.COLOR_PRICE || '5'),
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'admin123'
};

// Create directories
[config.UPLOAD_DIR, config.PREVIEW_DIR, './data', './public'].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// Database Setup
const db = new sqlite3.Database(config.DATABASE);

db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      filename TEXT,
      filepath TEXT,
      original_pages INTEGER,
      selected_pages TEXT,
      selected_page_count INTEGER,
      color BOOLEAN,
      cost REAL,
      filters TEXT,
      crop_data TEXT,
      payment_status TEXT DEFAULT 'PENDING',
      print_status TEXT DEFAULT 'WAITING',
      created_at DATETIME
    )
  `);

  db.run(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`);
  db.run(`INSERT OR IGNORE INTO settings (key, value) VALUES ('bw_price', ?)`, [config.BW_PRICE]);
  db.run(`INSERT OR IGNORE INTO settings (key, value) VALUES ('color_price', ?)`, [config.COLOR_PRICE]);
});

// File Upload Configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.UPLOAD_DIR),
  filename: (req, file, cb) => cb(null, `${uuidv4()}${path.extname(file.originalname)}`)
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (['.pdf', '.jpg', '.jpeg', '.png'].includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Sirf PDF ya Image files supported hain.'));
    }
  }
});

// ==================== CUSTOMER ROUTES ====================

// Upload & Preview
app.post('/api/preview', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Koi file select nahi ki gayi.' });

  try {
    const ext = path.extname(req.file.originalname).toLowerCase();
    let totalPages = 1;
    const orderId = uuidv4().substring(0, 8).toUpperCase();

    if (ext === '.pdf') {
      const dataBuffer = fs.readFileSync(req.file.path);
      const pdfData = await pdfParse(dataBuffer);
      totalPages = pdfData.numpages || 1;
    }

    const previewDir = path.join(config.PREVIEW_DIR, orderId);
    if (!fs.existsSync(previewDir)) fs.mkdirSync(previewDir, { recursive: true });

    let previewImages = [];

    if (ext === '.pdf') {
      const previewPath = path.join(previewDir, 'preview.pdf');
      fs.copyFileSync(req.file.path, previewPath);
      previewImages.push(`/preview/${orderId}/preview.pdf`);
    } else {
      const previewPath = path.join(previewDir, `preview${ext}`);
      fs.copyFileSync(req.file.path, previewPath);
      previewImages.push(`/preview/${orderId}/preview${ext}`);
    }

    res.json({
      success: true,
      orderId,
      filename: req.file.originalname,
      filepath: req.file.path,
      totalPages,
      previewImages,
      fileType: ext
    });

  } catch (err) {
    res.status(500).json({ error: 'Preview generate karne mein error: ' + err.message });
  }
});

// Serve preview files
app.use('/preview', express.static(config.PREVIEW_DIR));

// Apply Filters
app.post('/api/apply-filters', async (req, res) => {
  const { orderId, filepath, filters, cropData } = req.body;

  try {
    const processDir = path.join(config.PREVIEW_DIR, orderId);
    if (!fs.existsSync(processDir)) fs.mkdirSync(processDir, { recursive: true });

    // Filters only apply to raster images; PDFs pass through unchanged.
    const ext = path.extname(filepath).toLowerCase();
    if (!['.jpg', '.jpeg', '.png'].includes(ext)) {
      return res.json({ success: true, processedImage: null, note: 'Filters apply to images only' });
    }

    let imageBuffer = await fs.promises.readFile(filepath);
    let processedImage = sharp(imageBuffer);

    if (filters) {
      if (filters.brightness !== 0) {
        processedImage = processedImage.modulate({
          brightness: 1 + (filters.brightness / 100)
        });
      }
      if (filters.contrast !== 0) {
        processedImage = processedImage.linear(1 + (filters.contrast / 100), 0);
      }
      if (filters.sharpness !== 0) {
        processedImage = processedImage.sharpen({
          sigma: 1 + (Math.max(0, filters.sharpness) / 100)
        });
      }
    }

    if (cropData && cropData.width > 0 && cropData.height > 0) {
      processedImage = processedImage.extract({
        left: Math.floor(cropData.x),
        top: Math.floor(cropData.y),
        width: Math.floor(cropData.width),
        height: Math.floor(cropData.height)
      });
    }

    const processedPath = path.join(processDir, 'processed.png');
    await processedImage.toFile(processedPath);

    res.json({
      success: true,
      processedImage: `/preview/${orderId}/processed.png`,
      filters,
      cropData
    });

  } catch (err) {
    res.status(500).json({ error: 'Filter apply karne mein error: ' + err.message });
  }
});

// Create Order
app.post('/api/order', async (req, res) => {
  const { orderId: previewOrderId, filepath, color, selectedPages = [], filters = {}, cropData = {} } = req.body;

  try {
    const ext = path.extname(filepath).toLowerCase();
    let totalPages = 1;
    if (ext === '.pdf') {
      const dataBuffer = fs.readFileSync(filepath);
      const pdfData = await pdfParse(dataBuffer);
      totalPages = pdfData.numpages || 1;
    }

    const pagesToPrint = selectedPages.length > 0 ? selectedPages : Array.from({ length: totalPages }, (_, i) => i + 1);
    const selectedPageCount = pagesToPrint.length;

    const orderId = uuidv4().substring(0, 8).toUpperCase();
    const cost = selectedPageCount * (color ? config.COLOR_PRICE : config.BW_PRICE);

    const upiString = `upi://pay?pa=${config.UPI_ID}&pn=${encodeURIComponent(config.SHOP_NAME)}&am=${cost.toFixed(2)}&cu=INR&tn=Order-${orderId}`;
    const upiQrCode = await QRCode.toDataURL(upiString);

    db.run(
      `INSERT INTO orders (
        id, filename, filepath, original_pages, selected_pages, selected_page_count,
        color, cost, filters, crop_data, payment_status, print_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 'WAITING', ?)`,
      [
        orderId,
        path.basename(filepath),
        filepath,
        totalPages,
        JSON.stringify(pagesToPrint),
        selectedPageCount,
        color,
        cost,
        JSON.stringify(filters),
        JSON.stringify(cropData),
        new Date().toISOString()
      ],
      (dbErr) => {
        if (dbErr) return res.status(500).json({ error: dbErr.message });

        res.json({
          success: true,
          orderId,
          totalPages,
          selectedPageCount,
          selectedPages: pagesToPrint,
          cost,
          upiQrCode,
          message: `${selectedPageCount} page(s) selected for printing`
        });
      }
    );

  } catch (err) {
    res.status(500).json({ error: 'Order create karne mein error: ' + err.message });
  }
});

// Confirm & Print
function triggerPrint(orderId) {
  db.get('SELECT * FROM orders WHERE id = ?', [orderId], (err, row) => {
    if (!row || row.print_status === 'COMPLETED') return;

    if (process.platform === 'win32') {
      ptp.print(row.filepath)
        .then(() => {
          db.run(`UPDATE orders SET print_status = 'COMPLETED' WHERE id = ?`, [orderId]);
        })
        .catch(() => {
          db.run(`UPDATE orders SET print_status = 'FAILED' WHERE id = ?`, [orderId]);
        });
    } else {
      exec(`lp "${row.filepath}"`, (error) => {
        const status = error ? 'FAILED' : 'COMPLETED';
        db.run(`UPDATE orders SET print_status = ? WHERE id = ?`, [status, orderId]);
      });
    }
  });
}

app.post('/api/order/confirm-print', (req, res) => {
  const { orderId } = req.body;
  db.run(
    `UPDATE orders SET payment_status = 'PAID' WHERE id = ?`,
    [orderId],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      triggerPrint(orderId);
      res.json({ success: true, message: 'Print job sent successfully!' });
    }
  );
});

// ==================== ADMIN ROUTES ====================

app.get('/api/admin/orders', (req, res) => {
  db.all('SELECT * FROM orders ORDER BY created_at DESC LIMIT 100', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows || []);
  });
});

app.get('/api/admin/stats', (req, res) => {
  const today = new Date().toISOString().split('T')[0];

  db.all(
    `SELECT COUNT(*) as total, SUM(cost) as earnings
     FROM orders WHERE DATE(created_at) = ? AND payment_status = 'PAID'`,
    [today],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows[0] || { total: 0, earnings: 0 });
    }
  );
});

// ==================== STATIC PAGES ====================
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// ==================== START SERVER ====================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🖨️  Print Kiosk Server running on http://localhost:${PORT}`);
  console.log(`📱 Customer: http://localhost:${PORT}`);
  console.log(`👨‍💼 Admin: http://localhost:${PORT}/admin`);
});

module.exports = app;
