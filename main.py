import sys
import os
import threading
import requests

BACKEND_HOST = os.getenv("BACKEND_HOST", "127.0.0.1")
BACKEND_PORT = int(os.getenv("PORT", "3000"))
BACKEND_URL = f"http://{BACKEND_HOST}:{BACKEND_PORT}"


def start_backend():
    import uvicorn  # not used; node server is the real backend
    uvicorn.run("server:app", host=BACKEND_HOST, port=BACKEND_PORT, log_level="warning")


def launch_gui():
    from PySide6.QtWidgets import (
        QApplication, QMainWindow, QWidget, QVBoxLayout, QHBoxLayout,
        QLabel, QPushButton, QTableWidget, QTableWidgetItem, QHeaderView,
        QLineEdit, QGroupBox, QMessageBox,
    )
    from PySide6.QtCore import QTimer, Qt
    from PySide6.QtGui import QColor

    class KioskAdminGUI(QMainWindow):
        def __init__(self):
            super().__init__()
            self.setWindowTitle("Smart Kiosk - Admin, Pricing & Promo Controller")
            self.resize(1100, 650)
            self.init_ui()

            self.timer = QTimer()
            self.timer.timeout.connect(self.load_orders)
            self.timer.start(2500)

        def init_ui(self):
            main_widget = QWidget()
            layout = QVBoxLayout()

            # --- Settings Box (Pricing + Promo Management) ---
            settings_group = QGroupBox("⚙️ Shop Pricing & Promo Code Configuration")
            settings_layout = QHBoxLayout()

            self.bw_input = QLineEdit("2.0")
            self.color_input = QLineEdit("10.0")
            self.promo_code_input = QLineEdit("TESTPRINT")
            self.promo_discount_input = QLineEdit("100")
            self.upi_input = QLineEdit("shopowner@upi")

            save_btn = QPushButton("💾 Save Settings")
            save_btn.setStyleSheet("background-color: #4f46e5; color: white; font-weight: bold; padding: 6px 12px;")
            save_btn.clicked.connect(self.save_settings)

            settings_layout.addWidget(QLabel("B&W (₹):"))
            settings_layout.addWidget(self.bw_input)
            settings_layout.addWidget(QLabel("Color (₹):"))
            settings_layout.addWidget(self.color_input)
            settings_layout.addWidget(QLabel("Promo Code:"))
            settings_layout.addWidget(self.promo_code_input)
            settings_layout.addWidget(QLabel("Promo Cut (₹):"))
            settings_layout.addWidget(self.promo_discount_input)
            settings_layout.addWidget(QLabel("UPI VPA:"))
            settings_layout.addWidget(self.upi_input)
            settings_layout.addWidget(save_btn)

            settings_group.setLayout(settings_layout)
            layout.addWidget(settings_group)

            # --- Orders Table ---
            self.table = QTableWidget()
            self.table.setColumnCount(9)
            self.table.setHorizontalHeaderLabels([
                "Order ID", "Pages", "Amount", "Pay Mode", "Promo", "Pay Status", "Print Status", "Approve", "Deny"
            ])
            self.table.horizontalHeader().setSectionResizeMode(QHeaderView.Stretch)
            layout.addWidget(self.table)

            main_widget.setLayout(layout)
            self.setCentralWidget(main_widget)
            self.load_settings()
            self.load_orders()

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
            except Exception:
                pass

        def save_settings(self):
            payload = {
                "bw_price": self.bw_input.text().strip(),
                "color_price": self.color_input.text().strip(),
                "promo_code": self.promo_code_input.text().strip().upper(),
                "promo_discount": self.promo_discount_input.text().strip(),
                "upi_id": self.upi_input.text().strip(),
            }
            try:
                r = requests.post(f"{BACKEND_URL}/api/settings", json=payload, timeout=2)
                if r.status_code == 200:
                    QMessageBox.information(self, "Success", "Pricing aur Promo code update ho gaye!")
            except Exception as e:
                QMessageBox.critical(self, "Error", f"Failed to save: {e}")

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
                        elif order["payment_status"] == "PROMO_FREE":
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
                    QMessageBox.information(self, "Approved", f"Order {order_id} approved & sent to printer.")
                    self.load_orders()
            except Exception as e:
                QMessageBox.critical(self, "Error", str(e))

        def deny_order(self, order_id):
            try:
                r = requests.post(f"{BACKEND_URL}/api/admin/orders/{order_id}/deny", timeout=5)
                if r.json().get("success"):
                    QMessageBox.warning(self, "Denied", f"Order {order_id} has been denied.")
                    self.load_orders()
            except Exception as e:
                QMessageBox.critical(self, "Error", str(e))

    app = QApplication(sys.argv)
    window = KioskAdminGUI()
    window.show()
    sys.exit(app.exec())


if __name__ == "__main__":
    # This desktop GUI talks to the Node backend (server.js). Start that separately:
    #   node server.js
    # then run:  python main.py
    try:
        launch_gui()
    except Exception as e:
        print(f"[GUI] Could not launch desktop UI ({e}). Backend API still available at {BACKEND_URL}.")
        print("Start the Node backend with: node server.js")
        try:
            while True:
                import time
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
