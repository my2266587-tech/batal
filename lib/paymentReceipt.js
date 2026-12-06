import { formatCurrency, formatDate } from "@/lib/format";

// A one-page "payment confirmation" for a single recorded payment — what came
// in, when, how, and which charges it went against. Opened in a new window
// from "תשלומים שהתקבלו" on the patient card, printed or saved as PDF and
// sent to the patient. Not a tax receipt (stated in the footer).
export function buildPaymentReceiptHtml({ patient, payment, openBalance }) {
  const escape = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const today = formatDate(new Date());
  const allocations = Array.isArray(payment.allocations) ? payment.allocations : [];

  const rows = allocations
    .map(
      (a) => `<tr>
        <td class="nowrap">${escape(a.date_gregorian ? formatDate(a.date_gregorian) : "—")}</td>
        <td>${escape((a.task_definition || "חיוב").slice(0, 90))}</td>
        <td class="nowrap num amount">${escape(formatCurrency(a.amount))}</td>
        <td class="nowrap">${a.fully_paid ? '<span class="pill done">שולם במלואו</span>' : '<span class="pill part">שולם חלקית</span>'}</td>
      </tr>`,
    )
    .join("");

  const details = [];
  details.push(["תאריך התשלום", formatDate(payment.paid_at)]);
  if (payment.method) details.push(["אופן התשלום", payment.method]);
  if (payment.note) details.push(["הערה", payment.note]);

  return `<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
  <meta charset="utf-8" />
  <title>אישור תשלום — ${escape(patient.full_name)} — ${escape(formatDate(payment.paid_at))}</title>
  <style>
  @page { size: A4 portrait; margin: 16mm; }
  * { box-sizing: border-box; }
  html, body { font-family: "Heebo", "Arial Hebrew", Arial, sans-serif; direction: rtl; color: #0F172A; background: #fff; }
  body { font-size: 11pt; margin: 0; padding: 28px; }
  .brandbar { display: flex; align-items: center; justify-content: space-between; padding-bottom: 14px; margin-bottom: 22px; border-bottom: 2px solid #0F172A; }
  .brand { display: flex; align-items: center; gap: 8px; }
  .brand-mark { width: 26px; height: 26px; border-radius: 7px; background: #EA580C; color: #fff; font-weight: 700; display: flex; align-items: center; justify-content: center; }
  .brand-name { font-weight: 700; font-size: 11.5pt; }
  .brand-doc { color: #64748B; font-size: 9.5pt; }
  .gen-date { color: #64748B; font-size: 9pt; }
  h1 { font-size: 20pt; margin: 0 0 4px; }
  .sub { color: #64748B; font-size: 11pt; margin-bottom: 22px; }
  .big { border: 1px solid #A7F3D0; background: #ECFDF5; border-radius: 14px; padding: 18px 20px; margin-bottom: 18px; }
  .big .label { color: #047857; font-weight: 600; font-size: 10pt; }
  .big .value { color: #047857; font-weight: 700; font-size: 26pt; font-variant-numeric: tabular-nums; }
  .details { display: grid; grid-template-columns: max-content 1fr; gap: 6px 18px; margin-bottom: 24px; font-size: 11pt; }
  .details .k { color: #64748B; }
  .details .v { font-weight: 600; }
  h2 { font-size: 12.5pt; margin: 0 0 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; }
  th, td { padding: 9px 10px; text-align: right; vertical-align: middle; }
  th { background: #0F172A; color: #fff; font-weight: 600; }
  td { border-bottom: 1px solid #EEF2F6; }
  .num { font-variant-numeric: tabular-nums; }
  .amount { font-weight: 700; }
  .nowrap { white-space: nowrap; }
  .pill { display: inline-block; padding: 3px 11px; border-radius: 999px; font-size: 9pt; font-weight: 600; border: 1px solid transparent; }
  .pill.done { background: #ECFDF5; color: #047857; border-color: #A7F3D0; }
  .pill.part { background: #FFFBEB; color: #92400E; border-color: #FDE68A; }
  .balance { margin-top: 20px; padding: 12px 16px; border-radius: 12px; background: #F8FAFC; border: 1px solid #E2E8F0; font-size: 11pt; }
  .balance b { font-variant-numeric: tabular-nums; }
  .footer { margin-top: 30px; padding-top: 14px; border-top: 1px solid #E2E8F0; font-size: 8.5pt; color: #94A3B8; text-align: center; line-height: 1.6; }
  .no-print { position: fixed; top: 14px; left: 14px; z-index: 10; }
  .no-print button { background: #EA580C; color: #fff; border: none; border-radius: 8px; padding: 10px 18px; cursor: pointer; font-family: inherit; font-size: 11pt; font-weight: 600; }
  @media print { body { padding: 0; } .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="no-print"><button onclick="window.print()">🖨 הדפסה / שמירה כ-PDF</button></div>

  <div class="brandbar">
    <div class="brand">
      <div class="brand-mark">ב</div>
      <div>
        <div class="brand-name">בט״ל</div>
        <div class="brand-doc">אישור תשלום</div>
      </div>
    </div>
    <div class="gen-date">הופק בתאריך ${today}</div>
  </div>

  <h1>אישור תשלום</h1>
  <div class="sub">עבור: <b>${escape(patient.full_name)}</b></div>

  <div class="big">
    <div class="label">סכום שהתקבל</div>
    <div class="value">${escape(formatCurrency(payment.amount))}</div>
  </div>

  <div class="details">
    ${details.map(([k, v]) => `<div class="k">${escape(k)}</div><div class="v">${escape(v)}</div>`).join("")}
  </div>

  ${
    rows
      ? `<h2>על מה התשלום נכנס</h2>
  <table>
    <thead><tr><th>תאריך</th><th>פירוט</th><th>סכום</th><th>מצב</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`
      : ""
  }

  <div class="balance">יתרה פתוחה נכון ל-${today}: <b>${escape(formatCurrency(openBalance))}</b></div>

  <div class="footer">
    מסמך זה הוא אישור על קבלת תשלום ואינו מהווה קבלה או חשבונית מס.<br />
    בט״ל — מערכת ניהול משימות
  </div>

  <script>setTimeout(() => window.print(), 300);</script>
</body>
</html>`;
}
