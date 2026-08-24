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
  COLOR_PRICE: parseFloat(process.env.COLOR_PRICE || '10.0')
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
      payment_status TEXT DEFAULT 'PENDING',
      print_status TEXT DEFAULT 'WAITING',
      created_at DATETIME
    )
  `);
  db.run(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`);
  db.run(`INSERT OR IGNORE INTO settings (key, value) VALUES ('bw_price', ?)`, [config.BW_PRICE]);
  db.run(`INSERT OR IGNORE INTO settings (key, value) VALUES ('color_price', ?)`, [config.COLOR_PRICE]);
  db.run(`INSERT OR IGNORE INTO settings (key, value) VALUES ('upi_id', ?)`, [config.UPI_ID]);
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.UPLOAD_DIR),
  filename: (req, file, cb) => cb(null, `${uuidv4()}${path.extname(file.originalname)}`)
});

const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB
});

// Upload multiple files & compile into a temporary workfile
app.post('/api/upload-multi', upload.array('files', 20), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: 'Koi file upload nahi ki gayi.' });
    }

    const mergedPdf = await PDFDocument.create();

    for (const file of req.files) {
      const ext = path.extname(file.originalname).toLowerCase();
      const fileBytes = fs.readFileSync(file.path);

      if (ext === '.pdf') {
        const srcPdf = await PDFDocument.load(fileBytes, { ignoreEncryption: true });
        const copiedPages = await mergedPdf.copyPages(srcPdf, srcPdf.getPageIndices());
        copiedPages.forEach((page) => mergedPdf.addPage(page));
      } else if (['.jpg', '.jpeg', '.png'].includes(ext)) {
        let embeddedImage;
        if (ext === '.png') {
          embeddedImage = await mergedPdf.embedPng(fileBytes);
        } else {
          embeddedImage = await mergedPdf.embedJpg(fileBytes);
        }
        const imgDims = embeddedImage.scale(1);
        const page = mergedPdf.addPage([imgDims.width, imgDims.height]);
        page.drawImage(embeddedImage, {
          x: 0,
          y: 0,
          width: imgDims.width,
          height: imgDims.height,
        });
      }
      fs.unlinkSync(file.path); // cleanup raw fragments
    }

    const finalPdfBytes = await mergedPdf.save();
    const batchId = uuidv4().substring(0, 8).toUpperCase();
    const sessionFilePath = path.join(config.UPLOAD_DIR, `${batchId}_merged.pdf`);
    fs.writeFileSync(sessionFilePath, finalPdfBytes);

    res.json({
      success: true,
      batchId,
      pdfUrl: `/api/download/${batchId}_merged.pdf`,
      totalPages: mergedPdf.getPageCount()
    });
  } catch (err) {
    res.status(500).json({ error: 'File processing error: ' + err.message });
  }
});

app.get('/api/download/:filename', (req, res) => {
  const filePath = path.join(config.UPLOAD_DIR, req.params.filename);
  if (fs.existsSync(filePath)) {
    res.sendFile(path.resolve(filePath));
  } else {
    res.status(404).send('File nahi mili.');
  }
});

// Final Order placement with extracted user-selected pages
app.post('/api/order', async (req, res) => {
  const { batchId, color, selectedPages } = req.body;

  if (!selectedPages || selectedPages.length === 0) {
    return res.status(400).json({ error: 'Atleast 1 page select karein!' });
  }

  try {
    const rawPdfPath = path.join(config.UPLOAD_DIR, `${batchId}_merged.pdf`);
    const rawPdfBytes = fs.readFileSync(rawPdfPath);
    const srcDoc = await PDFDocument.load(rawPdfBytes);

    const printDoc = await PDFDocument.create();
    // 0-indexed page indexes
    const indicesToExtract = selectedPages.map(p => p - 1);
    const copiedPages = await printDoc.copyPages(srcDoc, indicesToExtract);
    copiedPages.forEach((page) => printDoc.addPage(page));

    const finalPrintBytes = await printDoc.save();
    const finalPrintPath = path.join(config.UPLOAD_DIR, `FINAL_${batchId}.pdf`);
    fs.writeFileSync(finalPrintPath, finalPrintBytes);

    // Get live price from DB
    db.get('SELECT value FROM settings WHERE key = ?', [color ? 'color_price' : 'bw_price'], async (err, row) => {
      const unitPrice = parseFloat(row?.value || (color ? config.COLOR_PRICE : config.BW_PRICE));
      const pagesCount = selectedPages.length;
      const cost = pagesCount * unitPrice;

      const upiString = `upi://pay?pa=${config.UPI_ID}&pn=${encodeURIComponent(config.SHOP_NAME)}&am=${cost.toFixed(2)}&cu=INR&tn=Print-${batchId}`;
      const upiQrCode = await QRCode.toDataURL(upiString);

      db.run(
        `INSERT INTO orders (id, filepath, pages_count, color, cost, payment_status, print_status, created_at)
         VALUES (?, ?, ?, ?, ?, 'PENDING', 'WAITING', ?)`,
        [batchId, finalPrintPath, pagesCount, color ? 1 : 0, cost, new Date().toISOString()],
        (dbErr) => {
          if (dbErr) return res.status(500).json({ error: dbErr.message });

          res.json({
            success: true,
            orderId: batchId,
            pagesCount,
            cost,
            upiQrCode,
            upiString
          });
        }
      );
    });
  } catch (err) {
    res.status(500).json({ error: 'Order error: ' + err.message });
  }
});

// Printing Engine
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
      res.json({ success: true, message: 'Print command successfully sent.' });
    }
  );
});

app.get('/api/orders', (req, res) => {
  db.all('SELECT * FROM orders ORDER BY created_at DESC LIMIT 50', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows || []);
  });
});

// Minimal admin page (order list + earnings)
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});
app.get('/api/admin/stats', (req, res) => {
  const today = new Date().toISOString().split('T')[0];
  db.all(
    `SELECT COUNT(*) as total, SUM(cost) as earnings FROM orders WHERE DATE(created_at) = ? AND payment_status = 'PAID'`,
    [today],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows[0] || { total: 0, earnings: 0 });
    }
  );
});

app.listen(config.PORT, () => {
  console.log(`🚀 Unified Print Kiosk Server on http://localhost:${config.PORT}`);
});
