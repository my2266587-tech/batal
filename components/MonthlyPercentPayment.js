"use client";

import { useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useUI } from "@/components/UIProvider";
import { formatCurrency } from "@/lib/format";
import { todayLocal, isReasonableDate, BAD_DATE_MESSAGE } from "@/components/PatientExpenses";
import { remainingAmount } from "@/components/PatientTasksList";
import {
  PERCENT_PREFIX,
  PERCENT_TYPE,
  findPlan,
  isPercentRow,
  monthLabel,
  planMonths,
  planRowPayload,
  todayYm,
} from "@/lib/percentPlan";

// "קיבלתי 12%" — records a monthly 12% payment in one step.
// - Month that is part of the 24-month plan (lib/percentPlan.js): pays that
//   month's row (creating it, if paid ahead of time).
// - Any other month: saves a 12% row that is already paid.
// Either way a record goes into "תשלומים שהתקבלו", and session debts are
// NOT touched (unlike the regular "קיבלתי תשלום", oldest debt first).

export default function MonthlyPercentPayment({ patientId, tasks, storedPlan, methods, initialMonth, onSaved, onClose }) {
  const ui = useUI();
  const plan = useMemo(() => findPlan(tasks, storedPlan), [tasks, storedPlan]);
  const months = useMemo(() => planMonths(plan, tasks), [plan, tasks]);

  const firstOpen = months.find((m) => m.status === "due" || m.status === "partial");
  const startMonth = initialMonth || firstOpen?.ym || todayYm();
  const planMonthFor = (ym) => months.find((m) => m.ym === ym) || null;
  const owedFor = (ym) => {
    const pm = planMonthFor(ym);
    if (!pm) return null;
    return pm.row ? remainingAmount(pm.row) : plan.amount;
  };

  const [month, setMonth] = useState(startMonth);
  const [amount, setAmount] = useState(() => {
    const owed = owedFor(startMonth);
    return owed ? String(owed) : "";
  });
  const [method, setMethod] = useState("");
  const [paidAt, setPaidAt] = useState(todayLocal());
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const planMonth = planMonthFor(month);
  const finalAmount = Number(amount) || 0;

  function changeMonth(ym) {
    setMonth(ym);
    const owed = owedFor(ym);
    if (owed !== null) setAmount(owed > 0 ? String(owed) : "");
  }

  async function logPayment(task, definition, date, fullyPaid) {
    const paymentRow = {
      patient_id: patientId,
      amount: finalAmount,
      paid_at: paidAt,
      allocations: [
        { task_id: task.id, task_definition: definition, date_gregorian: date, amount: finalAmount, fully_paid: fullyPaid },
      ],
    };
    const extras = { method: method || null, note: note.trim() || null };
    let { error: payErr } = await supabase.from("payments").insert([{ ...paymentRow, ...extras }]);
    // method/note are additive (migrations/20261028_payment_method.sql).
    if (
      payErr &&
      (payErr.code === "PGRST204" || payErr.code === "42703" || /\b(method|note)\b/i.test(payErr.message || ""))
    ) {
      ({ error: payErr } = await supabase.from("payments").insert([paymentRow]));
    }
    return payErr;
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

    // Plan month that already has a row and nothing left to pay, or a
    // non-plan month that already has a 12% row → ask before adding more.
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

    setSaving(true);

    // Case 1: pay down the existing (unpaid / partly paid) plan row.
    if (planMonth?.row && planMonth.status !== "paid") {
      const row = planMonth.row;
      const total = Number(row.total_after_discount) || 0;
      const newPaid = (Number(row.paid_amount) || 0) + finalAmount;
      const fully = newPaid >= total - 0.009;
      const update = fully
        ? { paid_amount: newPaid, payment_status: "שולם" }
        : { paid_amount: newPaid, payment_status: "שולם חלקית" };
      // Paid more than the month's 12% → the row grows to what was paid.
      if (newPaid > total + 0.009) {
        update.total_before_discount = newPaid;
        update.total_after_discount = newPaid;
      }
      const { error: updErr } = await supabase.from("tasks").update(update).eq("id", row.id);
      if (updErr) {
        setSaving(false);
        setError("התשלום לא נשמר. נסי שוב." + (updErr.message ? ` (${updErr.message})` : ""));
        return;
      }
      const payErr = await logPayment(row, row.task_definition, row.date_gregorian, fully);
      if (payErr) {
        // Undo the row update so nothing is left half-saved.
        const { error: rbErr } = await supabase
          .from("tasks")
          .update({
            paid_amount: Number(row.paid_amount) || 0,
            payment_status: row.payment_status,
            total_before_discount: row.total_before_discount,
            total_after_discount: row.total_after_discount,
          })
          .eq("id", row.id);
        setSaving(false);
        setError(
          rbErr
            ? "התשלום נשמר רק חלקית — יש לבדוק את השורה \"" + row.task_definition + "\"."
            : "התשלום לא נשמר. נסי שוב." + (payErr.message ? ` (${payErr.message})` : ""),
        );
        onSaved?.();
        return;
      }
      finish();
      return;
    }

    // Case 2: create a new, already-paid row (plan month paid ahead of time,
    // an extra payment, or a month outside the plan).
    const payload = planMonth && !planMonth.row
      ? planRowPayload(patientId, plan, planMonth.index, {
          total_before_discount: finalAmount,
          total_after_discount: finalAmount,
        })
      : {
          patient_id: patientId,
          date_gregorian: paidAt,
          task_definition: genericLabel,
          meeting_type: PERCENT_TYPE,
          hours: 0,
          total_before_discount: finalAmount,
          total_after_discount: finalAmount,
          status: "בוצע",
        };
    payload.paid_amount = finalAmount;
    payload.payment_status = "שולם";
    const { data: task, error: taskErr } = await supabase.from("tasks").insert([payload]).select("id").single();
    if (taskErr || !task) {
      setSaving(false);
      setError("התשלום לא נשמר. נסי שוב." + (taskErr?.message ? ` (${taskErr.message})` : ""));
      return;
    }
    const payErr = await logPayment(task, payload.task_definition, payload.date_gregorian, true);
    if (payErr) {
      const { error: rbErr } = await supabase.from("tasks").delete().eq("id", task.id);
      setSaving(false);
      console.warn("[monthly percent] payment insert failed:", payErr.code);
      setError(
        rbErr
          ? "התשלום נשמר רק חלקית — יש למחוק ידנית את השורה \"" + payload.task_definition + "\" ולנסות שוב."
          : "התשלום לא נשמר. נסי שוב." + (payErr.message ? ` (${payErr.message})` : ""),
      );
      onSaved?.();
      return;
    }
    finish();
  }

  function finish() {
    setSaving(false);
    ui.toast(`נרשם תשלום 12% ל${monthLabel(month)}: ${formatCurrency(finalAmount)}`);
    onSaved?.();
    onClose?.();
  }

  return (
    <section className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
      <h2 className="text-xl font-bold text-ink-900">קיבלתי תשלום 12%</h2>
      <p className="text-sm text-ink-500 mt-1">
        התשלום נכנס לרשימת &quot;תשלומים שהתקבלו&quot; ולדף התשלומים — בלי לגעת בחובות של הפגישות.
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
                {planMonth.status === "paid" ? " · כבר שולם" : ""}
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
            {saving ? "שומר..." : `שמירה — ${formatCurrency(finalAmount)}`}
          </button>
          <button type="button" className="btn-ghost min-h-[44px]" onClick={onClose} disabled={saving}>
            ביטול
          </button>
        </div>
      </form>
    </section>
  );
}
