# Categories

Every category is a full approach, not a label. A profile — a JSON file in [`server/profiles/`](../server/profiles/) or a built-in domain in [`server/domains.ts`](../server/domains.ts) — states six things:

1. **Detection.** Keywords, phrases and negative clues. The user's hint and the file name count more than a stray word in the body.
2. **Cleaning.** Whitespace, number and date locales, and per-field transforms (trim, person names, countries).
3. **Extraction.** The fields or statement kinds that are pulled out, and nothing else.
4. **Semantic model.** Entities, dimensions, measures and their units, the time grain, the keys, and which entity kind a field shares with other categories.
5. **Analyses.** KPIs, trends, ratios, anomaly checks and category-specific checks. Numbers are computed from the rows.
6. **Visuals.** The dashboard widgets (KPI, trend, bar, pie, table) the category asks for.

Drop a new `*.json` file in `server/profiles/` or point `ATLAS_PROFILES_DIR` at a folder. No code change is required. The loader turns a table profile into a domain: mapping, model, metrics and a dashboard. A text profile feeds the shared Document insights model, keeping only the statement kinds it lists.

When a project mixes categories, fields that declare the same relationship kind (`person`, `org`, `product`) are linked. A marksheet's student and a roster's employee name are both `person`, so they can match. An unknown table does not need a profile: the generic fallback reads each column and decides whether it is a date, a measure (and a unit, when the header says money, percent or a count), an identifier, or a dimension, then builds KPIs, a trend when there is a date, and links any entity-like column to the other models.

## Built-in table categories

These live in code because they carry derived fields and cross-checks (for example sales revenue that must not double-count an order total).

| Category | Detection | Cleaning | Extraction | Semantic model | Analyses | Dashboards |
|---|---|---|---|---|---|---|
| Sales | Order, invoice-to-customer, revenue, product columns | European or US numbers, day/month order, currency from the header or symbol, repeating order totals replaced by price × quantity | date, order, customer, product, category, region, channel, quantity, amount, currency | Customer and product are entities. Grain is the order line. Keys: order + product. Links to customers, inventory | Revenue, orders, units, active customers, average order value, monthly trend, concentration | Sales performance; Customers & products |
| Customers | Customer, account, client columns | Country names normalised, names trimmed | name, segment, country, email, since | Customer is the entity and the key. Links to sales and pipeline | Customer count | Customer list |
| Pipeline | Opportunity, stage, amount, close date | Stage values trimmed | opportunity, account, stage, owner, amount, close date, probability | Account links to customers; owner links to employees | Pipeline value, weighted value, win rate | Pipeline |
| Expenses | Invoice, receipt, credit note, purchase order text or columns | Currency and dates; arithmetic check of subtotal + tax | vendor, date, document number, type, amount, tax, currency | Vendor links to other organisations | Spend, invoice count, tax, duplicate-amount watch | Spend |
| Marketing | Campaign, impressions, clicks, spend | Numbers; channel trimmed | date, campaign, channel, spend, clicks, impressions, conversions | Campaign is the entity | Spend, clicks, conversions, cost ratios | Marketing |
| Cash | Bank statement columns or opening/closing balance | Debit and credit kept separate from a generic amount | date, description, money in, money out, balance | Counterparty links to vendors and customers | Net cash, inflows, outflows, runway | Cash flow |
| Employees | Roster, department, hire date | Person names reordered from "Last, First" | name, id, department, title, location, hire, status, skills | Person and person id. Links to timesheets and payroll | Headcount, joiners, leavers | Workforce |
| Skills | Exploded from a roster skills column | Split on `;` `,` `/` and trimmed | employee, skill, department | Employee links back to the roster | Skills held by one person | Skills |
| Timesheets | Hours, billable, client, employee | Hours as numbers | date, employee, client, hours, billable | Employee links to the roster; client links to customers | Hours, utilisation | Utilisation |
| Payroll | Gross pay, net pay, overtime | Period as a month | period, employee, gross, net, overtime | Employee id links to the roster | Gross pay, overtime share | Payroll |
| Inventory | SKU, on hand, warehouse | Quantities as integers | sku, warehouse, on hand, value | SKU links to sales products | Units on hand, stock value | Inventory |
| Document insights | Any text that is not a supplier document | Whitespace collapsed; text capped | kind, detail, who, when, amount | "Who" is a person and can link to a roster | Counts of decisions, actions, risks, deadlines | Document insights |

## Profiles you can edit

Each row is one object in [`server/profiles/categories.json`](../server/profiles/categories.json). Detection phrases are the cues in that file. Cleaning, extraction, the model, the analyses and the visuals are the matching keys on the same object.

| Category | Family | Detection, in short | Cleaning | Extraction | Model | Analyses | Visuals |
|---|---|---|---|---|---|---|---|
| Supplier invoice | text | invoice, amount due, tax | Collapse whitespace | Facts, obligations, deadlines, parties | Amount in currency; party links to vendors | Total and a missing-total check | Statements, mix, detail table |
| Receipt | text | receipt, purchase thanks | Collapse whitespace | Facts and parties | Party is an organisation | Statements, risks, deadlines | Statements, mix, detail table |
| Credit note | text | credit note, gutschrift | Collapse whitespace | Facts and parties | Party links to vendors | Statements, risks, deadlines | Statements, mix, detail table |
| Purchase order | text | purchase order | Collapse whitespace | Facts, obligations, deadlines | Party is an organisation | Statements, risks, deadlines | Statements, mix, detail table |
| Meeting minutes | text | minutes of, attendees, resolved, action item | Collapse whitespace | Decisions, actions, deadlines | Owner is a person | Decisions and open actions | Statements, mix, detail table |
| Contract | text | hereinafter, this agreement, governing law | Collapse whitespace | Obligations, risks, deadlines, parties | Party is an organisation | Obligation and risk checks | Statements, mix, detail table |
| Policy | text | policy, employees must | Collapse whitespace | Obligations and risks | Owner is a person | Statements, risks, deadlines | Statements, mix, detail table |
| Research paper | text | abstract, doi, methodology | Collapse whitespace | Facts and authors | Author is a person | Statements, risks, deadlines | Statements, mix, detail table |
| Email | text | From and Subject headers | Collapse whitespace | Actions, deadlines, facts | Sender is a person | Statements, risks, deadlines | Statements, mix, detail table |
| Bank statement | text | opening balance, IBAN, statement | Collapse whitespace | Facts and counterparties | Counterparty links to cash | Statements, risks, deadlines | Statements, mix, detail table |
| Financial statement | text | balance sheet, income statement | Collapse whitespace | Facts | Amounts in currency | Statements, risks, deadlines | Statements, mix, detail table |
| Syllabus | text | syllabus, learning outcomes | Collapse whitespace | Facts and deadlines | Person | Statements, risks, deadlines | Statements, mix, detail table |
| Lab report | text | laboratory report, reference range | Collapse whitespace | Results as written | Values keep the unit written in the file | A check that quotes results. Not a diagnosis | Statements, mix, detail table |
| Government form | text | form number, ministry, declaration | Collapse whitespace | Facts, obligations, deadlines | Person or organisation named on the form | Statements, risks, deadlines | Statements, mix, detail table |
| Property document | text | lease, tenant, rent | Collapse whitespace | Obligations, deadlines, rent | Party is an organisation | Statements, risks, deadlines | Statements, mix, detail table |
| Project plan | text | milestone, deliverable, in scope | Collapse whitespace | Actions, deadlines, decisions | Owner links to employees | Statements, risks, deadlines | Statements, mix, detail table |
| Survey | text | survey, net promoter, strongly agree | Collapse whitespace | Facts | Respondent when named | Statements, risks, deadlines | Statements, mix, detail table |
| Log | text | ERROR, WARN, stack trace | Collapse whitespace | Risks and facts | No person link | Statements, risks, deadlines | Statements, mix, detail table |
| Presentation | text | Slide headings | Collapse whitespace | Facts and decisions | Person when a slide names one | Statements, risks, deadlines | Statements, mix, detail table |
| Attendance | table | student, status, date | Trim names; dates and numbers auto | student, date, status | Student is a person and links to employees. Grain is the day. Key is student + date | Row count, monthly trend, concentration | KPI, trend, bar by student, table |
| Marksheet | table | student, subject, score | Trim names; scores numeric | student, subject, score | Student links to employees. Subject is a place-like dimension. Score is a number | Results, total score, trend if dated, concentration | KPI, bar by student, table |
| Sensor log | table | timestamp, sensor, reading | Numbers auto; time parsed | timestamp, sensor, value | Sensor is the entity. Grain is the reading time. Value is a number | Readings, sum, monthly trend, spikes | KPI, trend, bar by sensor, table |
| Rent roll | table | unit, tenant, rent | Trim names; rent as money | unit, tenant, rent | Tenant links to customers. Rent is currency | Units, rent, concentration | KPI, bar by tenant, table |

## Generic fallback

A table that matches none of the above still gets a model:

- A column that parses as dates becomes the time field. Trends use months.
- A numeric column becomes a measure. The header supplies the unit when it looks like money, a percent, or a count (quantity, hours, units).
- A column named like an id, with mostly unique values, becomes a key.
- Anything else is a dimension.
- KPIs are the row count and the sum of each measure. A date adds a trend. A dimension adds a top-and-bottom breakdown. A value far from the monthly norm is reported as a watch, and the note says it is computed from the rows.
- If the dimension is a customer, vendor, employee, student, product or similar, it is given an entity kind and linked to any other model that uses the same kind.

## Adding a category

Create `server/profiles/my-category.json`:

```json
{
  "key": "attendance_club",
  "label": "Club attendance",
  "family": "table",
  "area": "Education",
  "keywords": ["club", "attendance"],
  "cues": [{ "pattern": "\\bclub attendance\\b", "weight": 4, "note": "club" }],
  "fields": [
    { "name": "member", "label": "Member", "type": "string", "role": "dimension", "synonyms": ["member", "name"] },
    { "name": "date", "label": "Date", "type": "date", "role": "time", "synonyms": ["date"] },
    { "name": "present", "label": "Present", "type": "integer", "role": "measure", "synonyms": ["present"], "unit": "count" }
  ],
  "signature": { "member": 2, "present": 2, "date": 1 },
  "timeField": "date",
  "primary": "present_total",
  "detection": { "keywords": ["club", "attendance"], "cues": [{ "pattern": "\\bclub attendance\\b", "weight": 4 }], "negative": [] },
  "cleaning": { "whitespace": "collapse", "numberLocale": "auto", "dateOrder": "auto", "transforms": { "member": "trim" } },
  "extraction": { "schema": ["member", "date", "present"] },
  "model": { "entities": ["member"], "grain": "day", "keys": ["member", "date"], "relationships": [{ "field": "member", "kind": "person", "links": "employees.name" }], "units": { "present": "count" } },
  "analyses": [
    { "kind": "kpi", "name": "present_total", "label": "Present marks", "field": "present" },
    { "kind": "trend", "name": "present_total", "grain": "month", "label": "Attendance over time" }
  ],
  "visuals": [
    { "type": "kpi", "title": "Present marks", "metrics": ["present_total"], "span": 1 },
    { "type": "area", "title": "Over time", "metrics": ["present_total"], "dim": "__time", "grain": "month", "span": 2 },
    { "type": "table", "title": "By member", "metrics": ["present_total"], "dim": "member", "span": 4 }
  ]
}
```

Restart the server. The next analysis picks the file up.
