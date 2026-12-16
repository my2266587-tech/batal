"use client";

import { useMemo, useState } from "react";
import { useUI } from "@/components/UIProvider";
import { formatCurrency } from "@/lib/format";
import { todayLocal, isReasonableDate, BAD_DATE_MESSAGE } from "@/components/PatientExpenses";
import { remainingAmount } from "@/components/PatientTasksList";
import {
  PERCENT_PREFIX,
  findPlan,
  isPercentRow,
  monthLabel,
  planMonths,
  recordPercentPayment,
  reversePercentPayment,
  rowMonth,
  todayYm,
} from "@/lib/percentPlan";

// The 12% payment form inside the 12% plan card (components/PercentPlanCard.js).
// New payment: pays the chosen month (lib/percentPlan.js → recordPercentPayment).
// Editing (`editing` = { payment }): the old payment is undone and the
// corrected one recorded in its place — e.g. it was entered on the wrong month.
// Session debts are never touched.

export default function MonthlyPercentPayment({
  patientId,
  tasks,
  storedPlan,
  methods,
  initialMonth,
  editing,
  onSaved,
  onClose,
}) {
  const ui = useUI();
  const plan = useMemo(() => findPlan(tasks, storedPlan), [tasks, storedPlan]);
  const months = useMemo(() => planMonths(plan, tasks), [plan, tasks]);
  const editPayment = editing?.payment || null;

  // The month the edited payment was for.
  const editMonth = useMemo(() => {
    if (!editPayment) return null;
    const a = (editPayment.allocations || [])[0];
    const row = (tasks || []).find((t) => t.id === a?.task_id);
    return rowMonth(row || { task_definition: a?.task_definition, date_gregorian: a?.date_gregorian });
  }, [editPayment, tasks]);

  const firstOpen = months.find((m) => m.status === "due" || m.status === "partial");
  const startMonth = editMonth || initialMonth || firstOpen?.ym || todayYm();
  const planMonthFor = (ym) => months.find((m) => m.ym === ym) || null;
  const owedFor = (ym) => {
    const pm = planMonthFor(ym);
    if (!pm) return null;
    return pm.row ? remainingAmount(pm.row) : plan.amount;
  };

  const [month, setMonth] = useState(startMonth);
  const [amount, setAmount] = useState(() => {
    if (editPayment) return String(Number(editPayment.amount) || "");
    const owed = owedFor(startMonth);
    return owed ? String(owed) : "";
  });
  const [method, setMethod] = useState(editPayment?.method || "");
  const [paidAt, setPaidAt] = useState(editPayment?.paid_at || todayLocal());
  const [note, setNote] = useState(editPayment?.note || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const planMonth = planMonthFor(month);
  const finalAmount = Math.round((Number(amount) || 0) * 100) / 100;
  const sameAsEdited = Boolean(editPayment) && month === editMonth;

  function changeMonth(ym) {
    setMonth(ym);
    if (editPayment) return; // keep the amount that was actually paid
    const owed = owedFor(ym);
    if (owed !== null) setAmount(owed > 0 ? String(owed) : "");
  }

  async function save(e) {
    e.preventDefault();
    setError("");
    if (!/^\d{4}-\d{2}$/.test(month) || !isReasonableDate(`${month}-01`)) {
      setError("יש לבחור חודש.");
      return;
    }
    if (!(finalAmount > 0)) {
      setError("יש להזין את הסכום שהתקבל.");
      return;
    }
    if (paidAt > todayLocal() || !isReasonableDate(paidAt)) {
      setError(paidAt > todayLocal() ? "תאריך התשלום לא יכול להיות בעתיד" : BAD_DATE_MESSAGE);
      return;
    }

    // Month already paid → ask before adding more (not when the edited
    // payment itself is what paid it).
    if (!sameAsEdited) {
      const genericLabel = `${PERCENT_PREFIX} ${monthLabel(month)}`;
      const alreadyPaid = planMonth
        ? planMonth.status === "paid"
        : (tasks || []).some((t) => isPercentRow(t) && (t.task_definition || "").startsWith(genericLabel));
      if (alreadyPaid) {
        const ok = await ui.confirm({
          title: "כבר נרשם תשלום 12% לחודש הזה",
          message: `ל${monthLabel(month)} כבר יש תשלום 12%. לרשום עוד תשלום?`,
          confirmText: "כן, לרשום",
        });
        if (!ok) return;
      }
    }

    setSaving(true);
    if (editPayment) {
      const revErr = await reversePercentPayment(editPayment, storedPlan);
      if (revErr) {
        setSaving(false);
        setError("השינוי לא נשמר. נסי שוב." + (revErr.message ? ` (${revErr.message})` : ""));
        onSaved?.();
        return;
      }
    }
    const res = await recordPercentPayment({
      patientId,
      storedPlan,
      month,
      amount: finalAmount,
      paidAt,
      method,
      note,
    });
    setSaving(false);
    if (res.error) {
      console.warn("[12% payment] save failed:", res.error.code);
      setError(
        (editPayment
          ? "התשלום הישן בוטל, אבל התשלום המתוקן לא נשמר — יש לרשום אותו שוב בכפתור \"קיבלתי תשלום 12%\"."
          : res.partial
            ? "התשלום נשמר רק חלקית — יש לבדוק את חודש " + monthLabel(month) + "."
            : "התשלום לא נשמר. נסי שוב.") + (res.error.message ? ` (${res.error.message})` : ""),
      );
      onSaved?.();
      return;
    }
    ui.toast(
      editPayment
        ? `התשלום עודכן: ${monthLabel(month)}, ${formatCurrency(finalAmount)}`
        : `נרשם תשלום 12% ל${monthLabel(month)}: ${formatCurrency(finalAmount)}`,
    );
    onSaved?.();
    onClose?.();
  }

  return (
    <section className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
      <h2 className="text-xl font-bold text-ink-900">
        {editPayment ? "עריכת תשלום 12%" : "קיבלתי תשלום 12%"}
      </h2>
      <p className="text-sm text-ink-500 mt-1">
        {editPayment
          ? "אפשר לתקן חודש, סכום, תאריך, אופן תשלום והערה. החודש הקודם יחזור למצב שהיה בו לפני התשלום."
          : "התשלום נכנס לרשימת \"תשלומים שהתקבלו\" ולדף התשלומים — בלי לגעת בחובות של הפגישות."}
      </p>
      <form onSubmit={save} className="space-y-4 mt-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="label" htmlFor="mp-month">
              על איזה חודש?
            </label>
            <input
              id="mp-month"
              type="month"
              className="input"
              min="2000-01"
              value={month}
              onChange={(e) => changeMonth(e.target.value)}
            />
            {planMonth && (
              <div className="text-sm text-ink-500 mt-1">
                חודש {planMonth.index} מתוך {plan.months} בתוכנית
                {planMonth.status === "paid" && !sameAsEdited ? " · כבר שולם" : ""}
              </div>
            )}
          </div>
          <div>
            <label className="label" htmlFor="mp-amount">
              כמה התקבל? (₪)
            </label>
            <input
              id="mp-amount"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              className="input text-xl font-semibold"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              autoFocus
            />
          </div>
          <div>
            <label className="label" htmlFor="mp-date">
              תאריך התשלום
            </label>
            <input
              id="mp-date"
              type="date"
              className="input"
              max={todayLocal()}
              value={paidAt}
              onChange={(e) => setPaidAt(e.target.value)}
            />
          </div>
        </div>

        <div>
          <div className="label">איך שולם?</div>
          <div className="flex flex-wrap gap-2">
            {methods.map((m) => (
              <button
                key={m}
                type="button"
                className={"chip" + (method === m ? " chip-on" : "")}
                aria-pressed={method === m}
                onClick={() => setMethod(method === m ? "" : m)}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="label" htmlFor="mp-note">
            הערה (לא חובה)
          </label>
          <input id="mp-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>

        {error && <p className="text-red-700 text-sm whitespace-pre-line">{error}</p>}
        <div className="flex gap-3 flex-wrap">
          <button
            type="submit"
            className="btn-primary min-h-[44px] px-8 bg-emerald-600 hover:bg-emerald-700"
            disabled={saving || !(finalAmount > 0)}
          >
            {saving ? "שומר..." : `${editPayment ? "שמירת השינוי" : "שמירה"} — ${formatCurrency(finalAmount)}`}
          </button>
          <button type="button" className="btn-ghost min-h-[44px]" onClick={onClose} disabled={saving}>
            ביטול
          </button>
        </div>
      </form>
    </section>
  );
}
