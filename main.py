import sys
import os
import subprocess
import requests

BACKEND_HOST = os.getenv("BACKEND_HOST", "127.0.0.1")
BACKEND_PORT = int(os.getenv("PORT", "3000"))
BACKEND_URL = f"http://{BACKEND_HOST}:{BACKEND_PORT}"


def launch_gui():
    from PySide6.QtWidgets import (
        QApplication, QMainWindow, QWidget, QVBoxLayout, QHBoxLayout,
        QLabel, QPushButton, QTableWidget, QTableWidgetItem, QHeaderView,
        QLineEdit, QGroupBox, QMessageBox, QComboBox
    )
    from PySide6.QtCore import QTimer
    from PySide6.QtGui import QColor

    class KioskAdminGUI(QMainWindow):
        def __init__(self):
            super().__init__()
            self.setWindowTitle("Smart Print Hub - Shop Controller & Printer Router")
            self.resize(1150, 700)
            self.tunnel_process = None
            self.init_ui()

            self.timer = QTimer()
            self.timer.timeout.connect(self.load_orders)
            self.timer.start(2500)

        def init_ui(self):
            main_widget = QWidget()
            layout = QVBoxLayout()

            settings_group = QGroupBox("⚙️ Shop Config, Printer Routing & Promo Controls")
            settings_layout = QVBoxLayout()

            row1 = QHBoxLayout()
            self.bw_input = QLineEdit("2.0")
            self.color_input = QLineEdit("10.0")
            self.bw_printer_cb = QComboBox()
            self.color_printer_cb = QComboBox()

            row1.addWidget(QLabel("B&W Rate (₹):"))
            row1.addWidget(self.bw_input)
            row1.addWidget(QLabel("Color Rate (₹):"))
            row1.addWidget(self.color_input)
            row1.addWidget(QLabel("B&W Printer:"))
            row1.addWidget(self.bw_printer_cb)
            row1.addWidget(QLabel("Color Printer:"))
            row1.addWidget(self.color_printer_cb)
            settings_layout.addLayout(row1)

            row2 = QHBoxLayout()
            self.promo_code_input = QLineEdit("TESTPRINT")
            self.promo_discount_input = QLineEdit("100")
            self.upi_input = QLineEdit("shopowner@upi")

            save_btn = QPushButton("💾 Save Config")
            save_btn.setStyleSheet("background-color: #4f46e5; color: white; font-weight: bold; padding: 6px 12px;")
            save_btn.clicked.connect(self.save_settings)

            self.tunnel_btn = QPushButton("🚀 Start Free Cloudflare Tunnel")
            self.tunnel_btn.clicked.connect(self.toggle_tunnel)

            row2.addWidget(QLabel("Promo Code:"))
            row2.addWidget(self.promo_code_input)
            row2.addWidget(QLabel("Promo Cut (₹):"))
            row2.addWidget(self.promo_discount_input)
            row2.addWidget(QLabel("UPI VPA:"))
            row2.addWidget(self.upi_input)
            row2.addWidget(save_btn)
            row2.addWidget(self.tunnel_btn)
            settings_layout.addLayout(row2)

            settings_group.setLayout(settings_layout)
            layout.addWidget(settings_group)

            self.table = QTableWidget()
            self.table.setColumnCount(9)
            self.table.setHorizontalHeaderLabels([
                "Order ID", "Pages", "Amount", "Pay Mode", "Promo", "Pay Status", "Print Status", "Approve", "Deny"
            ])
            self.table.horizontalHeader().setSectionResizeMode(QHeaderView.Stretch)
            layout.addWidget(self.table)

            main_widget.setLayout(layout)
            self.setCentralWidget(main_widget)

            self.load_printers()
            self.load_settings()
            self.load_orders()

        def toggle_tunnel(self):
            if self.tunnel_process is None:
                try:
                    self.tunnel_process = subprocess.Popen(
                        ["npx", "cloudflared", "tunnel", "--url", f"http://localhost:{BACKEND_PORT}"],
                        stdout=subprocess.PIPE,
                        stderr=subprocess.STDOUT,
                        text=True
                    )
                    self.tunnel_btn.setText("🛑 Stop Cloudflare Tunnel")
                    QMessageBox.information(self, "Tunnel", "Cloudflare tunnel started! Check terminal for URL.")
                except Exception as e:
                    QMessageBox.critical(self, "Error", f"Tunnel failed: {e}")
            else:
                self.tunnel_process.terminate()
                self.tunnel_process = None
                self.tunnel_btn.setText("🚀 Start Free Cloudflare Tunnel")

        def load_printers(self):
            try:
                r = requests.get(f"{BACKEND_URL}/api/system/printers", timeout=2)
                if r.status_code == 200:
                    printers = r.json()
                    self.bw_printer_cb.clear()
                    self.color_printer_cb.clear()
                    self.bw_printer_cb.addItem("(System Default)")
                    self.color_printer_cb.addItem("(System Default)")
                    for p in printers:
                        self.bw_printer_cb.addItem(p)
                        self.color_printer_cb.addItem(p)
            except Exception:
                pass

        def load_settings(self):
            try:
                r = requests.get(f"{BACKEND_URL}/api/settings", timeout=2)
                if r.status_code == 200:
                    data = r.json()
                    self.bw_input.setText(str(data.get("bw_price", "2.0")))
                    self.color_input.setText(str(data.get("color_price", "10.0")))
                    self.promo_code_input.setText(str(data.get("promo_code", "TESTPRINT")))
                    self.promo_discount_input.setText(str(data.get("promo_discount", "100")))
                    self.upi_input.setText(str(data.get("upi_id", "shopowner@upi")))
                    if data.get("bw_printer"):
                        self.bw_printer_cb.setCurrentText(data.get("bw_printer"))
                    if data.get("color_printer"):
                        self.color_printer_cb.setCurrentText(data.get("color_printer"))
            except Exception:
                pass

        def save_settings(self):
            payload = {
                "bw_price": self.bw_input.text().strip(),
                "color_price": self.color_input.text().strip(),
                "bw_printer": "" if self.bw_printer_cb.currentText() == "(System Default)" else self.bw_printer_cb.currentText(),
                "color_printer": "" if self.color_printer_cb.currentText() == "(System Default)" else self.color_printer_cb.currentText(),
                "promo_code": self.promo_code_input.text().strip().upper(),
                "promo_discount": self.promo_discount_input.text().strip(),
                "upi_id": self.upi_input.text().strip()
            }
            try:
                requests.post(f"{BACKEND_URL}/api/settings", json=payload, timeout=2)
                QMessageBox.information(self, "Saved", "Settings successfully updated!")
            except Exception as e:
                QMessageBox.critical(self, "Error", str(e))

        def load_orders(self):
            try:
                r = requests.get(f"{BACKEND_URL}/api/orders", timeout=2)
                if r.status_code == 200:
                    orders = r.json()
                    self.table.setRowCount(len(orders))
                    for row, order in enumerate(orders):
                        self.table.setItem(row, 0, QTableWidgetItem(order["id"]))
                        self.table.setItem(row, 1, QTableWidgetItem(str(order["pages_count"])))
                        self.table.setItem(row, 2, QTableWidgetItem(f"₹ {order['cost']}"))
                        self.table.setItem(row, 3, QTableWidgetItem(order.get("payment_method", "UPI")))
                        self.table.setItem(row, 4, QTableWidgetItem(order.get("promo_applied") or "-"))

                        pay_item = QTableWidgetItem(order["payment_status"])
                        if order["payment_method"] == "COUNTER" and order["payment_status"] == "PENDING":
                            pay_item.setBackground(QColor(255, 193, 7, 120))
                        elif order["payment_status"] in ["PAID", "PROMO_FREE"]:
                            pay_item.setBackground(QColor(16, 185, 129, 100))
                        self.table.setItem(row, 5, pay_item)

                        self.table.setItem(row, 6, QTableWidgetItem(order["print_status"]))

                        approve_btn = QPushButton("✅ Approve")
                        approve_btn.setStyleSheet("background-color: #10b981; color: white; font-weight: bold;")
                        approve_btn.clicked.connect(lambda _, oid=order["id"]: self.approve_order(oid))
                        self.table.setCellWidget(row, 7, approve_btn)

                        deny_btn = QPushButton("❌ Deny")
                        deny_btn.setStyleSheet("background-color: #ef4444; color: white; font-weight: bold;")
                        deny_btn.clicked.connect(lambda _, oid=order["id"]: self.deny_order(oid))
                        self.table.setCellWidget(row, 8, deny_btn)
            except Exception:
                pass

        def approve_order(self, order_id):
            try:
                r = requests.post(f"{BACKEND_URL}/api/admin/orders/{order_id}/approve", timeout=5)
                if r.json().get("success"):
                    QMessageBox.information(self, "Success", f"Order {order_id} approved & dispatched to printer.")
                    self.load_orders()
            except Exception as e:
                QMessageBox.critical(self, "Error", str(e))

        def deny_order(self, order_id):
            try:
                r = requests.post(f"{BACKEND_URL}/api/admin/orders/{order_id}/deny", timeout=5)
                if r.json().get("success"):
                    QMessageBox.warning(self, "Cancelled", f"Order {order_id} cancelled.")
                    self.load_orders()
            except Exception as e:
                QMessageBox.critical(self, "Error", str(e))

    app = QApplication(sys.argv)
    window = KioskAdminGUI()
    window.show()
    sys.exit(app.exec())


if __name__ == "__main__":
    # Talks to the Node backend (server.js). Start that first:
    #   node server.js
    # then:  python main.py
    try:
        launch_gui()
    except Exception as e:
        print(f"[GUI] Could not launch desktop UI ({e}). Backend API available at {BACKEND_URL}.")
        print("Start the Node backend with: node server.js")
        try:
            while True:
                import time
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
