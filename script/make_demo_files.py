"""Generates the demo company's messy, multi-system source files.

Northwind Trading Co. sells office and workplace products through:
  * a Shopify store (US/CA, USD, ISO timestamps, line-level rows),
  * an SAP ERP in Germany (EUR, semicolons, dd.mm.yyyy, 1.234,56 numbers),
  * a UK wholesale team using Excel (GBP, no currency column),
  * a CRM customer export (US date format),
  * an ads platform JSON export (nested objects),
and receives supplier invoices as photos, scanned PDFs, text PDFs and Word files.
Customer names are spelled differently in every system on purpose.
"""
import csv, json, random, os, datetime as dt
from PIL import Image, ImageDraw, ImageFont, ImageFilter
from openpyxl import Workbook
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
import docx

random.seed(42)
OUT = os.path.join(os.path.dirname(__file__), "..", "seed")
os.makedirs(OUT, exist_ok=True)

PRODUCTS = [
    ("Ergo Office Chair", "Furniture", 289.0), ("Standing Desk Frame", "Furniture", 449.0), ("Oak Desktop 160cm", "Furniture", 199.0),
    ("Monitor Arm Dual", "Accessories", 129.0), ("USB-C Dock Pro", "Electronics", 179.0), ("Noise-Cancel Headset", "Electronics", 149.0),
    ("Wireless Keyboard", "Electronics", 69.0), ("Laser Printer M2", "Electronics", 329.0), ("Recycled Paper A4 (5 reams)", "Supplies", 24.0),
    ("Gel Pens (12)", "Supplies", 9.5), ("Whiteboard 120x90", "Supplies", 89.0), ("Desk Lamp LED", "Accessories", 45.0),
    ("Cable Tray", "Accessories", 29.0), ("Filing Cabinet 3-Drawer", "Furniture", 239.0), ("Webcam 4K", "Electronics", 119.0),
]
# (golden name, variants per system)
B2B = [
    ("Acme Corporation", ["ACME Corp", "Acme Corporation Inc.", "Acme Corp."]),
    ("Globex Industries", ["Globex Industries Ltd", "GLOBEX INDUSTRIES", "Globex Industries"]),
    ("Initech LLC", ["Initech", "Initech, LLC", "INITECH LLC"]),
    ("Umbrella Retail Group", ["Umbrella Retail Grp", "Umbrella Retail Group", "Umbrella Retail Group Plc"]),
    ("Stark Supplies", ["Stark Supplies Co", "Stark Supplies", "STARK SUPPLIES"]),
    ("Vandelay Imports", ["Vandelay Imports", "Vandelay Import", "Vandelay Imports Inc"]),
    ("Cyberdyne Systems", ["Cyberdyne Systems Corp", "Cyberdyne Systems", "CyberDyne Systems"]),
    ("Blue Harbor Cafe", ["Blue Harbor Café", "Blue Harbour Cafe", "Blue Harbor Cafe"]),
]
EU_B2B = [
    ("Müller Handels GmbH", ["Mueller Handels GmbH", "Müller Handels GmbH", "Muller Handels"]),
    ("Dupont & Fils SARL", ["Dupont et Fils", "Dupont & Fils SARL", "DUPONT & FILS"]),
    ("Van der Berg Kantoor BV", ["Van der Berg Kantoor B.V.", "VanderBerg Kantoor", "Van der Berg Kantoor BV"]),
    ("Rossi Ufficio SpA", ["Rossi Ufficio S.p.A.", "Rossi Ufficio", "ROSSI UFFICIO SPA"]),
    ("Alpen Büro AG", ["Alpen Buero AG", "Alpen Büro AG", "Alpen Buro"]),
]
UK_B2B = [
    ("Pemberton & Co", ["Pemberton and Co", "Pemberton & Co Ltd", "PEMBERTON & CO"]),
    ("Oakridge Hardware Ltd", ["Oakridge Hardware", "Oakridge Hardware Limited", "Oak Ridge Hardware Ltd"]),
    ("Thistle Workspace", ["Thistle Workspace Ltd", "Thistle Workspaces", "Thistle Workspace"]),
    ("Kilkenny Office Supply", ["Kilkenny Office Supplies", "Kilkenny Office Supply Ltd", "Kilkenny Office Supply"]),
]
FIRST = "James Mary Robert Patricia John Jennifer Michael Linda David Elizabeth William Barbara Richard Susan Joseph Jessica Thomas Sarah Charles Karen Priya Wei Carlos Aisha Kenji".split()
LAST = "Smith Johnson Williams Brown Jones Garcia Miller Davis Rodriguez Martinez Patel Chen Nguyen Kim Okafor Silva Tanaka Rossi Cohen Murphy".split()
B2C = [f"{random.choice(FIRST)} {random.choice(LAST)}" for _ in range(140)]
B2C = list(dict.fromkeys(B2C))

START = dt.date(2025, 1, 1)
END = dt.date(2026, 10, 31)
DAYS = (END - START).days


def seasonal_day():
    while True:
        d = START + dt.timedelta(days=random.randint(0, DAYS))
        growth = 0.7 + 0.6 * ((d - START).days / DAYS)
        season = 1.35 if d.month in (9, 10, 11) else 0.8 if d.month in (7, 8) else 1.0
        if random.random() < growth * season / 1.8:
            return d


# ---------- Shopify (USD) ----------
rows = []
order_no = 1001
for _ in range(620):
    d = seasonal_day()
    is_b2b = random.random() < 0.3
    cust = random.choice(random.choice(B2B)[1]) if is_b2b else random.choice(B2C)
    country = random.choices(["United States", "Canada", "US", "USA"], [6, 2, 1, 1])[0]
    ts = dt.datetime(d.year, d.month, d.day, random.randint(0, 23), random.randint(0, 59), tzinfo=dt.timezone.utc)
    n_lines = random.choices([1, 2, 3], [5, 3, 1])[0]
    lines = random.sample(PRODUCTS, n_lines)
    qtys = [random.choices([1, 2, 3, 5, 10], [6, 3, 2, 1, 1 if is_b2b else 0])[0] for _ in lines]
    subtotal = sum(p[2] * q for p, q in zip(lines, qtys))
    for (pname, cat, price), q in zip(lines, qtys):
        rows.append({
            "Name": f"#{order_no}", "Created at": ts.isoformat().replace("+00:00", "Z"), "Billing Name": cust,
            "Lineitem name": pname, "Lineitem quantity": q, "Lineitem price": f"{price:.2f}",
            "Subtotal": f"{subtotal:.2f}", "Currency": "USD", "Billing Country": country,
            "Source": random.choice(["web", "web", "shopify_draft_order", "pos"]), "Financial Status": random.choice(["paid"] * 9 + ["refunded"]),
        })
    order_no += 1
with open(os.path.join(OUT, "shopify_orders_export.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
    w.writeheader(); w.writerows(rows)

# ---------- SAP (EUR, German formats) ----------
def eu(n):
    s = f"{n:,.2f}"
    return s.replace(",", "X").replace(".", ",").replace("X", ".")

sap = []
beleg = 90000100
for _ in range(360):
    d = seasonal_day()
    cust_g, variants = random.choice(EU_B2B)
    land = {"Müller Handels GmbH": "DE", "Dupont & Fils SARL": "FR", "Van der Berg Kantoor BV": "NL", "Rossi Ufficio SpA": "IT", "Alpen Büro AG": "AT"}[cust_g]
    for pname, cat, price in random.sample(PRODUCTS, random.choice([1, 2, 2, 3])):
        q = random.choice([2, 5, 10, 20, 25])
        sap.append({
            "Belegnummer": str(beleg), "Buchungsdatum": d.strftime("%d.%m.%Y"), "Kunde": random.choice(variants), "Material": pname,
            "Warengruppe": cat, "Menge": str(q), "Nettowert": eu(price * 0.92 * q), "Währung": "EUR", "Land": land,
            "Vertriebsweg": random.choice(["Direktvertrieb", "Distributor", "Distributor"]),
        })
    beleg += 1
# deliberate duplicates (re-exported rows) and a few broken rows
sap += random.sample(sap, 6)
sap.append({**sap[3], "Belegnummer": "90099991", "Buchungsdatum": "31.02.2026"})
sap.append({**sap[4], "Belegnummer": "90099992", "Nettowert": "n/a"})
with open(os.path.join(OUT, "SAP_VBRP_export_DE.csv"), "w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=list(sap[0].keys()), delimiter=";")
    w.writeheader(); w.writerows(sap)

# ---------- UK wholesale (GBP, Excel) ----------
wb = Workbook(); ws = wb.active; ws.title = "Invoices FY25-26"
ws.append(["Northwind UK Wholesale — invoice register"])
ws.append([])
ws.append(["Invoice No", "Invoice Date", "Account Name", "Item", "Product Group", "Qty", "Line Total (GBP)", "Country", "Rep"])
inv = 5000
for _ in range(240):
    d = seasonal_day()
    g, variants = random.choice(UK_B2B)
    country = "IE" if "Kilkenny" in g else random.choice(["UK", "GB", "United Kingdom"])
    for pname, cat, price in random.sample(PRODUCTS, random.choice([1, 2])):
        q = random.choice([1, 3, 6, 12])
        ws.append([f"UKW-{inv}", dt.datetime(d.year, d.month, d.day), random.choice(variants), pname, cat, q, round(price * 0.8 * q, 2), country, random.choice(["Hannah", "Oliver", "Amelia"])])
    inv += 1
wb.save(os.path.join(OUT, "UK_wholesale_invoices.xlsx"))

# ---------- CRM customers (US date format) ----------
crm = []
for g, variants in B2B + EU_B2B + UK_B2B:
    crm.append({"Account Name": variants[0], "Industry Segment": random.choice(["Enterprise", "Mid-market", "SMB"]), "Billing Country": random.choice(["USA", "Germany", "France", "UK", "Netherlands", "Italy", "Austria", "Ireland"]), "Email": f"ap@{g.split()[0].lower().replace('ü','ue')}.example", "Created Date": (dt.date(2023, 1, 1) + dt.timedelta(days=random.randint(0, 900))).strftime("%m/%d/%Y")})
for n in B2C[:60]:
    crm.append({"Account Name": n, "Industry Segment": "Consumer", "Billing Country": random.choice(["USA", "Canada"]), "Email": f"{n.split()[0].lower()}.{n.split()[1].lower()}@mail.example", "Created Date": (dt.date(2024, 1, 1) + dt.timedelta(days=random.randint(0, 600))).strftime("%m/%d/%Y")})
with open(os.path.join(OUT, "crm_accounts.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(crm[0].keys())); w.writeheader(); w.writerows(crm)

# ---------- Ads platform JSON (nested) ----------
ads = []
d = START
while d <= END:
    for camp, ch in [("Back to Office", "Google Ads"), ("Ergo Week", "Meta"), ("B2B Retarget", "LinkedIn")]:
        if random.random() < 0.5:
            spend = round(random.uniform(80, 900) * (1.4 if d.month in (9, 10) else 1), 2)
            ads.append({"date": d.isoformat(), "campaign": {"name": camp, "channel": ch}, "metrics": {"spend": spend, "clicks": int(spend * random.uniform(0.8, 2.4)), "conversions": int(spend * random.uniform(0.01, 0.05))}})
    d += dt.timedelta(days=3)
with open(os.path.join(OUT, "ads_platform_export.json"), "w") as f:
    json.dump({"export": "ads", "data": ads}, f, indent=1)

# ---------- Supplier invoices: photo, scan, PDF, Word ----------
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FONTB = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
INVOICES = [
    dict(vendor="Staples Business Advantage", num="SBA-448120", date="2026-09-14", due="2026-10-14", cur="USD", sym="$", lines=[("Copy paper A4, 40 reams", 40, 6.10), ("Toner cartridge HP 59X", 6, 142.00), ("Desk organizers", 25, 12.40)], tax=0.08875, file="invoice_staples_photo.png", style="photo"),
    dict(vendor="FedEx Freight", num="FX-2026-77310", date="2026-10-02", due="2026-11-01", cur="USD", sym="$", lines=[("LTL freight Newark NJ to Chicago IL", 1, 1840.00), ("Liftgate service", 1, 95.00), ("Fuel surcharge", 1, 312.80)], tax=0.0, file="invoice_fedex_scan.png", style="scan"),
    dict(vendor="AWS EMEA SARL", num="EUINDE26-118204", date="2026-10-01", due="2026-10-31", cur="EUR", sym="€", lines=[("Amazon EC2 usage September 2026", 1, 2310.55), ("Amazon S3 storage", 1, 418.20), ("AWS Support Business", 1, 272.87)], tax=0.19, file="invoice_aws_scanned.pdf", style="scanpdf"),
    dict(vendor="DHL Express (UK) Ltd", num="DHL-UK-559871", date="2026-08-21", due="2026-09-20", cur="GBP", sym="£", lines=[("International express shipments (34)", 1, 1288.40), ("Customs clearance", 1, 145.00)], tax=0.20, file="invoice_dhl_uk.pdf", style="textpdf"),
    dict(vendor="Adobe Systems Software Ireland", num="IE-ADB-2026-0912", date="2026-09-12", due="2026-10-12", cur="EUR", sym="€", lines=[("Creative Cloud for Teams (8 seats)", 8, 89.99), ("Acrobat Pro (12 seats)", 12, 19.99)], tax=0.23, file="invoice_adobe.docx", style="docx"),
    dict(vendor="WeWork Coworking", num="WW-NYC-30021", date="2026-10-05", due="2026-10-20", cur="USD", sym="$", lines=[("Private office, 12 desks, October", 1, 9600.00), ("Conference room credits", 1, 420.00)], tax=0.0, file="invoice_wework_receipt.jpg", style="photo"),
]


def totals(inv):
    sub = round(sum(q * p for _, q, p in inv["lines"]), 2)
    tax = round(sub * inv["tax"], 2)
    return sub, tax, round(sub + tax, 2)


def money(sym, v):
    return f"{sym}{v:,.2f}"


def draw_invoice_image(inv, path, style):
    W, H = 1240, 1754
    img = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(img)
    big, f, fb = ImageFont.truetype(FONTB, 46), ImageFont.truetype(FONT, 28), ImageFont.truetype(FONTB, 28)
    d.text((90, 90), inv["vendor"], font=big, fill="black")
    d.text((90, 160), "1200 Commerce Blvd, Suite 400", font=f, fill="black")
    d.text((W - 420, 90), "INVOICE", font=big, fill="black")
    y = 300
    for lbl, val in [("Invoice Number:", inv["num"]), ("Invoice Date:", inv["date"]), ("Due Date:", inv["due"]), ("Bill To:", "Northwind Trading Co.")]:
        d.text((90, y), lbl, font=fb, fill="black"); d.text((420, y), val, font=f, fill="black"); y += 50
    y += 40
    d.line((90, y, W - 90, y), fill="black", width=3); y += 20
    d.text((90, y), "Description", font=fb, fill="black"); d.text((760, y), "Qty", font=fb, fill="black"); d.text((960, y), "Amount", font=fb, fill="black"); y += 50
    for desc, q, p in inv["lines"]:
        d.text((90, y), desc, font=f, fill="black"); d.text((760, y), str(q), font=f, fill="black"); d.text((960, y), money(inv["sym"], q * p), font=f, fill="black"); y += 46
    d.line((90, y + 10, W - 90, y + 10), fill="black", width=2); y += 40
    sub, tax, tot = totals(inv)
    for lbl, val in [("Subtotal:", sub), ("Tax:", tax), ("Total Due:", tot)]:
        d.text((700, y), lbl, font=fb, fill="black"); d.text((960, y), money(inv["sym"], val), font=fb if "Total" in lbl else f, fill="black"); y += 50
    d.text((90, H - 160), f"Currency: {inv['cur']}. Payment terms: Net 30.", font=f, fill="black")
    if style in ("photo",):
        img = img.rotate(1.2, expand=True, fillcolor=(235, 232, 225))
        img = img.filter(ImageFilter.GaussianBlur(0.8))
        px = img.load()
        for _ in range(9000):
            x, yy = random.randint(0, img.width - 1), random.randint(0, img.height - 1)
            px[x, yy] = (200, 200, 200)
    if style in ("scan", "scanpdf"):
        img = img.convert("L").rotate(-0.7, expand=True, fillcolor=255).filter(ImageFilter.GaussianBlur(0.6))
    return img


for inv in INVOICES:
    path = os.path.join(OUT, inv["file"])
    if inv["style"] in ("photo", "scan"):
        img = draw_invoice_image(inv, path, inv["style"])
        img.convert("RGB").save(path, quality=82)
    elif inv["style"] == "scanpdf":
        img = draw_invoice_image(inv, path, inv["style"])
        img.convert("RGB").save(path, "PDF", resolution=150)
    elif inv["style"] == "textpdf":
        c = canvas.Canvas(path, pagesize=A4)
        c.setFont("Helvetica-Bold", 18); c.drawString(60, 790, inv["vendor"])
        c.setFont("Helvetica", 11); c.drawString(60, 772, "Unit 4, Heathrow Logistics Park, Hounslow TW6 2DX")
        c.setFont("Helvetica-Bold", 16); c.drawString(420, 790, "TAX INVOICE")
        c.setFont("Helvetica", 11)
        y = 730
        for lbl, val in [("Invoice No:", inv["num"]), ("Invoice Date:", dt.date.fromisoformat(inv["date"]).strftime("%d %B %Y")), ("Due Date:", dt.date.fromisoformat(inv["due"]).strftime("%d %B %Y")), ("Customer:", "Northwind Trading UK Ltd")]:
            c.drawString(60, y, lbl); c.drawString(170, y, val); y -= 18
        y -= 20
        for desc, q, p in inv["lines"]:
            c.drawString(60, y, desc); c.drawRightString(530, y, money(inv["sym"], q * p)); y -= 18
        sub, tax, tot = totals(inv)
        y -= 10
        c.drawString(360, y, "Subtotal:"); c.drawRightString(530, y, money(inv["sym"], sub)); y -= 18
        c.drawString(360, y, "VAT 20%:"); c.drawRightString(530, y, money(inv["sym"], tax)); y -= 18
        c.setFont("Helvetica-Bold", 11); c.drawString(360, y, "Total Due:"); c.drawRightString(530, y, money(inv["sym"], tot))
        c.setFont("Helvetica", 9); c.drawString(60, 80, "All amounts in GBP. VAT Reg GB 123 4567 89.")
        c.save()
    elif inv["style"] == "docx":
        doc = docx.Document()
        doc.add_heading(inv["vendor"], 0)
        doc.add_paragraph("4-6 Riverwalk, Citywest Business Campus, Dublin 24, Ireland")
        doc.add_paragraph(f"Invoice Number: {inv['num']}")
        doc.add_paragraph(f"Invoice Date: {inv['date']}")
        doc.add_paragraph(f"Due Date: {inv['due']}")
        doc.add_paragraph("Bill To: Northwind Trading Co.")
        t = doc.add_table(rows=1, cols=4)
        for i, h in enumerate(["Description", "Seats", "Unit price (EUR)", "Line total (EUR)"]):
            t.rows[0].cells[i].text = h
        for desc, q, p in inv["lines"]:
            r = t.add_row().cells
            r[0].text, r[1].text, r[2].text, r[3].text = desc, str(q), f"{p:.2f}", f"{q * p:.2f}"
        sub, tax, tot = totals(inv)
        doc.add_paragraph(f"Subtotal: €{sub:,.2f}")
        doc.add_paragraph(f"VAT 23%: €{tax:,.2f}")
        doc.add_paragraph(f"Total Due: €{tot:,.2f}")
        doc.add_paragraph("Currency: EUR")
        doc.save(path)

print("demo files:", sorted(os.listdir(OUT)))
