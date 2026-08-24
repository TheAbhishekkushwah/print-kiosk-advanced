const express = require('express');
const multer = require('multer');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const { PDFDocument } = require('pdf-lib');
const ptp = require('pdf-to-printer');
const { exec } = require('child_process');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));
app.use(express.static('public'));

const config = {
  UPLOAD_DIR: './uploads',
  DATA_DIR: './data',
  PORT: process.env.PORT || 3000,
  UPI_ID: process.env.UPI_ID || 'shopowner@upi',
  SHOP_NAME: process.env.SHOP_NAME || 'SelfPrint Kiosk',
  BW_PRICE: parseFloat(process.env.BW_PRICE || '2.0'),
  COLOR_PRICE: parseFloat(process.env.COLOR_PRICE || '10.0'),
  PROMO_CODE: 'TESTPRINT',
  PROMO_DISCOUNT: '100' // Discount in ₹ (flat cut)
};

[config.UPLOAD_DIR, config.DATA_DIR, './public'].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

const db = new sqlite3.Database(path.join(config.DATA_DIR, 'orders.db'));

db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      filepath TEXT,
      pages_count INTEGER,
      color BOOLEAN,
      cost REAL,
      payment_method TEXT DEFAULT 'UPI',
      payment_status TEXT DEFAULT 'PENDING',
      print_status TEXT DEFAULT 'WAITING',
      promo_applied TEXT,
      created_at DATETIME
    )
  `);
  db.run(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`);
  db.run(`INSERT OR IGNORE INTO settings (key, value) VALUES ('bw_price', ?)`, [config.BW_PRICE]);
  db.run(`INSERT OR IGNORE INTO settings (key, value) VALUES ('color_price', ?)`, [config.COLOR_PRICE]);
  db.run(`INSERT OR IGNORE INTO settings (key, value) VALUES ('upi_id', ?)`, [config.UPI_ID]);
  db.run(`INSERT OR IGNORE INTO settings (key, value) VALUES ('promo_code', ?)`, [config.PROMO_CODE]);
  db.run(`INSERT OR IGNORE INTO settings (key, value) VALUES ('promo_discount', ?)`, [config.PROMO_DISCOUNT]);
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.UPLOAD_DIR),
  filename: (req, file, cb) => cb(null, `${uuidv4()}${path.extname(file.originalname)}`)
});

const upload = multer({ storage, limits: { fileSize: 100 * 1024 * 1024 } });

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

// Upload & merge files
app.post('/api/upload-multi', upload.array('files', 20), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) return res.status(400).json({ error: 'No files uploaded' });

    const mergedPdf = await PDFDocument.create();

    for (const file of req.files) {
      const ext = path.extname(file.originalname).toLowerCase();
      const fileBytes = fs.readFileSync(file.path);

      if (ext === '.pdf') {
        const srcPdf = await PDFDocument.load(fileBytes, { ignoreEncryption: true });
        const copiedPages = await mergedPdf.copyPages(srcPdf, srcPdf.getPageIndices());
        copiedPages.forEach((page) => mergedPdf.addPage(page));
      } else if (['.jpg', '.jpeg', '.png'].includes(ext)) {
        let embeddedImage = ext === '.png' ? await mergedPdf.embedPng(fileBytes) : await mergedPdf.embedJpg(fileBytes);
        const imgDims = embeddedImage.scale(1);
        const page = mergedPdf.addPage([imgDims.width, imgDims.height]);
        page.drawImage(embeddedImage, { x: 0, y: 0, width: imgDims.width, height: imgDims.height });
      }
      fs.unlinkSync(file.path);
    }

    const batchId = uuidv4().substring(0, 8).toUpperCase();
    const sessionFilePath = path.join(config.UPLOAD_DIR, `${batchId}_merged.pdf`);
    fs.writeFileSync(sessionFilePath, await mergedPdf.save());

    res.json({
      success: true,
      batchId,
      pdfUrl: `/api/download/${batchId}_merged.pdf`,
      totalPages: mergedPdf.getPageCount()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/download/:filename', (req, res) => {
  const filePath = path.join(config.UPLOAD_DIR, req.params.filename);
  if (fs.existsSync(filePath)) res.sendFile(path.resolve(filePath));
  else res.status(404).send('File not found');
});

// Create Order + Dynamic Promo Deduction
app.post('/api/order', async (req, res) => {
  const { batchId, color, selectedPages, paymentMethod, promoCode } = req.body;
  if (!selectedPages || selectedPages.length === 0) return res.status(400).json({ error: 'Select at least 1 page' });

  try {
    const rawPdfPath = path.join(config.UPLOAD_DIR, `${batchId}_merged.pdf`);
    const srcDoc = await PDFDocument.load(fs.readFileSync(rawPdfPath));
    const printDoc = await PDFDocument.create();

    const indicesToExtract = selectedPages.map(p => p - 1);
    const copiedPages = await printDoc.copyPages(srcDoc, indicesToExtract);
    copiedPages.forEach((page) => printDoc.addPage(page));

    const finalPrintPath = path.join(config.UPLOAD_DIR, `FINAL_${batchId}.pdf`);
    fs.writeFileSync(finalPrintPath, await printDoc.save());

    db.all('SELECT key, value FROM settings', (err, rows) => {
      const settings = {};
      rows.forEach(r => settings[r.key] = r.value);

      const unitPrice = parseFloat(color ? settings.color_price : settings.bw_price);
      const pagesCount = selectedPages.length;
      let rawCost = pagesCount * unitPrice;
      let finalCost = rawCost;
      let discountGiven = 0;
      let isPromoValid = false;

      const activePromo = (settings.promo_code || '').trim().toUpperCase();
      const promoCut = parseFloat(settings.promo_discount || '0');

      if (promoCode && promoCode.trim().toUpperCase() === activePromo && activePromo !== '') {
        isPromoValid = true;
        discountGiven = promoCut;
        finalCost = Math.max(0, rawCost - discountGiven);
      }

      let paymentStatus = 'PENDING';
      if (isPromoValid && finalCost === 0) {
        paymentStatus = 'PROMO_FREE';
      } else if (paymentMethod === 'COUNTER') {
        paymentStatus = 'PENDING'; // shopkeeper approves at counter
      }

      const upiString = `upi://pay?pa=${settings.upi_id}&pn=${encodeURIComponent(config.SHOP_NAME)}&am=${finalCost.toFixed(2)}&cu=INR&tn=Print-${batchId}`;
      QRCode.toDataURL(upiString, (qrErr, upiQrCode) => {
        db.run(
          `INSERT INTO orders (id, filepath, pages_count, color, cost, payment_method, payment_status, print_status, promo_applied, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [batchId, finalPrintPath, pagesCount, color ? 1 : 0, finalCost, paymentMethod || 'UPI', paymentStatus, 'WAITING', isPromoValid ? activePromo : null, new Date().toISOString()],
          (dbErr) => {
            if (dbErr) return res.status(500).json({ error: dbErr.message });

            if (isPromoValid && finalCost === 0) {
              triggerPrint(batchId);
            }

            res.json({
              success: true,
              orderId: batchId,
              pagesCount,
              rawCost,
              discountGiven,
              finalCost,
              paymentMethod,
              isPromoValid,
              upiQrCode,
              upiString
            });
          }
        );
      });
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin APIs for Settings & Order Management
app.get('/api/settings', (req, res) => {
  db.all('SELECT key, value FROM settings', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    const settings = {};
    rows.forEach(r => settings[r.key] = r.value);
    res.json(settings);
  });
});

app.post('/api/settings', (req, res) => {
  const data = req.body;
  db.serialize(() => {
    for (const [key, value] of Object.entries(data)) {
      db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, String(value)]);
    }
    res.json({ success: true, message: 'Settings saved successfully' });
  });
});

app.post('/api/admin/orders/:id/approve', (req, res) => {
  const orderId = req.params.id;
  db.run(`UPDATE orders SET payment_status = 'PAID_COUNTER', print_status = 'PRINTING' WHERE id = ?`, [orderId], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    triggerPrint(orderId);
    res.json({ success: true, message: `Order ${orderId} approved & sent to printer.` });
  });
});

app.post('/api/admin/orders/:id/deny', (req, res) => {
  const orderId = req.params.id;
  db.run(`UPDATE orders SET payment_status = 'DENIED', print_status = 'CANCELLED' WHERE id = ?`, [orderId], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true, message: `Order ${orderId} denied.` });
  });
});

app.get('/api/orders', (req, res) => {
  db.all('SELECT * FROM orders ORDER BY created_at DESC LIMIT 50', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows || []);
  });
});

app.get('/api/admin/stats', (req, res) => {
  const today = new Date().toISOString().split('T')[0];
  db.all(
    `SELECT COUNT(*) as total, SUM(cost) as earnings FROM orders WHERE DATE(created_at) = ? AND payment_status IN ('PAID','PAID_COUNTER','PROMO_FREE')`,
    [today],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows[0] || { total: 0, earnings: 0 });
    }
  );
});

// Web admin page
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.listen(config.PORT, () => console.log(`🚀 Kiosk Backend running on http://localhost:${config.PORT}`));
