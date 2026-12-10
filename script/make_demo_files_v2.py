"""Second batch of demo documents for Northwind Trading Co.

Adds the files a non-technical user would typically have lying around:
  * crm_opportunities.csv     – sales pipeline export (Salesforce-style)
  * bank_statement_2025_2026.csv – operating account, debit/credit/balance
  * employees_roster.xlsx     – HR list with skills (multi-valued)
  * timesheets_jul_oct_2026.csv – hours by person / project / client
  * payroll_2026.xlsx         – monthly payroll register
Names are spelled inconsistently between files on purpose so the platform has
to connect the dots (e.g. "Sharma, Priya" in timesheets vs "Priya Sharma").
"""
import csv, os, random, datetime as dt
from openpyxl import Workbook

random.seed(7)
OUT = os.path.join(os.path.dirname(__file__), "..", "seed")

ACCOUNTS = ["ACME Corp", "Globex Industries Ltd", "Initech", "Umbrella Retail Grp", "Stark Supplies Co", "Vandelay Imports",
            "Cyberdyne Systems Corp", "Blue Harbor Café", "Mueller Handels GmbH", "Dupont et Fils", "Van der Berg Kantoor B.V.",
            "Rossi Ufficio S.p.A.", "Alpen Buero AG", "Pemberton and Co", "Oakridge Hardware", "Thistle Workspace Ltd",
            "Kilkenny Office Supplies", "Wayne Enterprises", "Soylent Foods", "Hooli Inc"]  # last three are new prospects

# ---------------- CRM opportunities ----------------
STAGES = [("Prospecting", 10), ("Qualification", 25), ("Proposal", 50), ("Negotiation", 75), ("Closed Won", 100), ("Closed Lost", 0)]
OWNERS = ["Maria Lopez", "Tom Becker", "Aisha Khan", "Ben Carter"]
SOURCES = ["Inbound web", "Referral", "Trade show", "Outbound", "Partner"]
rows = []
for i in range(1, 141):
    created = dt.date(2025, 1, 1) + dt.timedelta(days=random.randint(0, 640))
    stage, prob = random.choices(STAGES, weights=[14, 16, 18, 12, 24, 16])[0]
    close = created + dt.timedelta(days=random.randint(20, 150))
    if stage.startswith("Closed"):
        close = min(close, dt.date(2026, 10, 30))
    elif i % 7 == 0:
        close = dt.date(2026, random.randint(6, 9), random.randint(1, 28))  # stale: past close date, still open
    else:
        close = dt.date(2026, 11, 1) + dt.timedelta(days=random.randint(0, 150))
    amt = round(random.choice([4, 6, 8, 12, 18, 25, 40, 65]) * 1000 * random.uniform(0.8, 1.25), -2)
    rows.append([f"OPP-{2000+i}", f"{random.choice(['Office refit', 'Annual supplies', 'Furniture rollout', 'IT accessories', 'Print fleet'])} – {random.choice(ACCOUNTS)}",
                 random.choice(ACCOUNTS), stage, f"{prob}%", f"${amt:,.0f}", close.strftime("%m/%d/%Y"), created.strftime("%m/%d/%Y"),
                 random.choice(OWNERS), random.choice(SOURCES)])
# fix: account in name must equal account column
for r in rows:
    r[1] = r[1].split(" – ")[0] + " – " + r[2]
with open(os.path.join(OUT, "crm_opportunities.csv"), "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["Opportunity ID", "Opportunity Name", "Account Name", "Stage", "Probability (%)", "Amount", "Close Date", "Created Date", "Opportunity Owner", "Lead Source"])
    w.writerows(rows)

# ---------------- Bank statement ----------------
bal = 412_000.00
tx = []
d = dt.date(2025, 1, 1)
end = dt.date(2026, 10, 31)
cust = ACCOUNTS[:17]
while d <= end:
    if d.day == 1:
        tx.append((d, "WEWORK MEMBERSHIP RENT", -18_500.0))
        tx.append((d, "AWS EMEA SARL CLOUD", -round(random.uniform(2600, 4200), 2)))
    if d.day == 28:
        payroll = 205_000 + ((d.year - 2025) * 12 + d.month - 1) * 3600
        tx.append((d, "ADP PAYROLL NET SALARIES", -round(payroll * random.uniform(0.97, 1.03), 2)))
        tx.append((d, "IRS EFTPS PAYROLL TAX", -round(payroll * 0.25, 2)))
    if d.weekday() < 5 and random.random() < 0.8:
        c = random.choice(cust)
        tx.append((d, f"INCOMING WIRE {c.upper()} INV", round(random.uniform(8000, 30000), 2)))
    if d.weekday() == 1:
        tx.append((d, "SHOPIFY PAYOUT", round(random.uniform(9000, 21000), 2)))
    if d.weekday() == 3 and random.random() < 0.6:
        tx.append((d, random.choice(["DHL EXPRESS UK", "FEDEX FREIGHT", "STAPLES BUSINESS"]), -round(random.uniform(300, 2900), 2)))
    if d.day == 15 and d.month in (3, 6, 9, 12):
        tx.append((d, "SUPPLIER PAYMENT ERGOFORM GMBH", -round(random.uniform(60000, 95000), 2)))
    if d.day == 10 and random.random() < 0.5:
        tx.append((d, "GOOGLE ADS / META ADS", -round(random.uniform(4000, 9000), 2)))
    d += dt.timedelta(days=1)
with open(os.path.join(OUT, "bank_statement_2025_2026.csv"), "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["Transaction Date", "Description", "Debit", "Credit", "Balance"])
    for (td, desc, amt) in tx:
        bal = round(bal + amt, 2)
        w.writerow([td.strftime("%Y-%m-%d"), desc, f"{-amt:.2f}" if amt < 0 else "", f"{amt:.2f}" if amt > 0 else "", f"{bal:.2f}"])

# ---------------- HR roster ----------------
FIRST = ["Priya", "Daniel", "Sofia", "Marcus", "Elena", "Hiro", "Grace", "Omar", "Lena", "Victor", "Chloe", "Ravi", "Hannah", "Mateo", "Ingrid", "Samuel",
         "Nadia", "Felix", "Amara", "Lucas", "Zoe", "Ethan", "Mei", "Jonas", "Leila", "Oscar", "Ruth", "Kwame", "Isla", "Tariq", "Bianca", "Noah",
         "Freya", "Diego", "Yara", "Adam", "Clara", "Viktor", "Asha", "Leo", "Maya", "Henrik", "Rosa", "Arjun", "Emma", "Pavel", "Lucia", "Kofi"]
LAST = ["Sharma", "Okafor", "Rossi", "Weber", "Novak", "Tanaka", "Murphy", "Haddad", "Fischer", "Dubois", "Martin", "Iyer", "Schmidt", "Garcia", "Larsen", "Mensah",
        "Petrova", "Klein", "Nwosu", "Silva", "Evans", "Wright", "Chen", "Berg", "Farouk", "Lind", "Cohen", "Asante", "Reid", "Aziz", "Costa", "Walker",
        "Holm", "Ruiz", "Saleh", "Kowalski", "Meyer", "Ivanov", "Patel", "Moreau", "Singh", "Nilsen", "Lopez", "Rao", "Taylor", "Novotny", "Ferrari", "Boateng"]
DEPTS = {
    "Sales": (["Account Executive", "Sales Manager", "SDR"], ["Negotiation", "CRM", "Prospecting", "Excel"], 78_000),
    "Operations": (["Warehouse Lead", "Logistics Coordinator", "Ops Analyst"], ["Logistics", "SAP", "Excel", "Forklift"], 61_000),
    "Consulting": (["Workplace Consultant", "Senior Consultant", "Project Manager"], ["Space planning", "AutoCAD", "Project management", "Client workshops"], 92_000),
    "Finance": (["Accountant", "Financial Analyst", "Controller"], ["Excel", "SAP", "IFRS", "Power BI"], 84_000),
    "Technology": (["Software Engineer", "Data Analyst", "IT Support"], ["Python", "SQL", "Power BI", "AWS"], 105_000),
    "Customer Service": (["Support Agent", "Support Lead"], ["Zendesk", "CRM", "German", "French"], 52_000),
}
LOC = ["New York", "Toronto", "Berlin", "London"]
emps = []
n = 0
for dep, (titles, skills, base) in DEPTS.items():
    size = {"Sales": 9, "Operations": 8, "Consulting": 12, "Finance": 5, "Technology": 7, "Customer Service": 7}[dep]
    for k in range(size):
        fn, ln = FIRST[n % len(FIRST)], LAST[n % len(LAST)]
        n += 1
        title = titles[0] if k else titles[1] if len(titles) > 1 else titles[0]
        if k == 0:
            title = titles[1] if len(titles) > 1 else titles[0]
        sk = random.sample(skills, random.randint(1, 3))
        if dep == "Technology" and k == 0:
            sk = ["Python", "SQL", "Kubernetes"]  # Kubernetes held by one person only
        if dep == "Finance" and k == 1:
            sk = sk + ["Treasury"]
        hire = dt.date(2017, 1, 1) + dt.timedelta(days=random.randint(0, 3400))
        etype = "Contractor" if random.random() < 0.1 else ("Part-time" if random.random() < 0.08 else "Full-time")
        status = "Leaver" if random.random() < 0.06 else "Active"
        sal = round(base * random.uniform(0.82, 1.3) * (1.35 if k == 0 else 1), -2)
        emps.append([f"E{1000+n}", f"{fn} {ln}", dep, title, random.choice(LOC), hire.strftime("%d/%m/%Y"), etype, sal, "; ".join(sk), status])
wb = Workbook()
ws = wb.active
ws.title = "Employees"
ws.append(["Employee ID", "Full Name", "Department", "Job Title", "Office Location", "Hire Date", "Employment Type", "Annual Salary (USD)", "Skills", "Status"])
for e in emps:
    ws.append(e)
wb.save(os.path.join(OUT, "employees_roster.xlsx"))

active = [e for e in emps if e[9] == "Active"]

# ---------------- Timesheets ----------------
PROJECTS = [("Globex HQ refit", "Globex Industries Ltd"), ("ACME print fleet", "ACME Corp"), ("Umbrella store rollout", "Umbrella Retail Grp"),
            ("Initech hybrid office", "Initech"), ("Internal – ERP upgrade", "Northwind (internal)"), ("Internal – Training", "Northwind (internal)")]
ts = []
start = dt.date(2026, 7, 6)
for e in active:
    dep = e[2]
    if dep not in ("Consulting", "Technology", "Operations", "Customer Service"):
        continue
    util = random.uniform(0.45, 0.95) if dep == "Consulting" else random.uniform(0.2, 0.6)
    name = e[1]
    shown = f"{name.split()[1]}, {name.split()[0]}" if random.random() < 0.3 else name  # inconsistent formats
    for wk in range(17):
        week = start + dt.timedelta(weeks=wk)
        for day in range(5):
            d = week + dt.timedelta(days=day)
            if d > dt.date(2026, 10, 30):
                continue
            hours = random.choice([7.5, 8, 8, 8.5, 9, 10]) if random.random() > 0.05 else 0
            if not hours:
                continue
            billable = random.random() < util
            proj = random.choice(PROJECTS[:4]) if billable else random.choice(PROJECTS[4:])
            ts.append([d.isoformat(), shown, proj[0], proj[1], "Delivery" if billable else "Internal", hours, "Y" if billable else "N"])
# two contractors who are not on the HR roster
for who in ["Alex Turner", "Jordan Blake"]:
    for wk in range(10):
        for day in range(4):
            d = dt.date(2026, 8, 3) + dt.timedelta(weeks=wk, days=day)
            ts.append([d.isoformat(), who, "Globex HQ refit", "Globex Industries Ltd", "Delivery", 8, "Y"])
random.shuffle(ts)
with open(os.path.join(OUT, "timesheets_jul_oct_2026.csv"), "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["Work Date", "Employee", "Project", "Client", "Task Type", "Hours", "Billable"])
    w.writerows(sorted(ts))

# ---------------- Payroll register ----------------
wb = Workbook()
ws = wb.active
ws.title = "Payroll 2026"
ws.append(["Pay Period", "Employee ID", "Employee Name", "Gross Pay", "Overtime Hours", "Overtime Pay", "Bonus", "Tax Withheld", "Net Pay"])
for m in range(1, 11):
    for e in emps:
        if e[9] == "Leaver" and m > 6:
            continue
        monthly = e[7] / 12
        ot_h = random.choice([0, 0, 0, 0, 2, 4, 6, 10, 16]) if e[2] in ("Operations", "Customer Service") else random.choice([0, 0, 0, 0, 0, 2])
        ot_pay = round(ot_h * monthly / 160 * 1.5, 2)
        bonus = round(monthly * random.uniform(0.3, 0.8), 2) if (m in (3, 9) and e[2] == "Sales") else 0
        gross = round(monthly + ot_pay + bonus, 2)
        tax = round(gross * 0.24, 2)
        ws.append([f"2026-{m:02d}", e[0], e[1], gross, ot_h, ot_pay, bonus, tax, round(gross - tax, 2)])
wb.save(os.path.join(OUT, "payroll_2026.xlsx"))
print("ok", len(rows), len(tx), len(emps), len(ts))
