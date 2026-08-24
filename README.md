# 🖨️ Print Kiosk Advanced

Advanced open-source, zero-cost, self-hosted **print-on-demand kiosk** for cyber cafés and print shops.

## Features
- **Selective page printing** — print only the pages you need
- **Image quality filters** — brightness / contrast / sharpness (applied to JPG/PNG)
- **Crop tool** — trim unwanted margins
- **Zero-fee UPI QR** — direct `upi://pay?...` to the shopkeeper's own bank account
- **Earnings report** — today's orders & revenue on the admin page
- **Cross-platform printing** — `pdf-to-printer` on Windows, `lp` on Linux/macOS
- **Cloudflare Tunnel** — free public URL, no port forwarding

## Quick Start
```bash
npm install
cp .env.example .env   # edit UPI_ID, prices
npm start
# Customer UI:  http://localhost:3000/
# Admin:        http://localhost:3000/admin
```

## Expose to customers (free public URL)
```bash
npx cloudflared tunnel --url http://localhost:3000
```

## API
| Endpoint | Method | Purpose |
|---|---|---|
| `/api/preview` | POST | Upload + page count |
| `/api/apply-filters` | POST | brightness/contrast/sharpness/crop (images) |
| `/api/order` | POST | create order + UPI QR |
| `/api/order/confirm-print` | POST | mark paid + send to printer |
| `/api/admin/orders` | GET | order list |
| `/api/admin/stats` | GET | today's totals |

## License
MIT
