"use client";

import { useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useUI } from "@/components/UIProvider";
import { formatCurrency } from "@/lib/format";
import { todayLocal, isReasonableDate, BAD_DATE_MESSAGE } from "@/components/PatientExpenses";

// The monthly 12% the patient pays on top of all the regular charges.
// One step: the money she received is saved as a 12% charge row for that
// month that is already paid in full, plus a record in "תשלומים שהתקבלו"
// pointing at that row. Existing session debts are NOT touched — unlike the
// regular "קיבלתי תשלום", which pays down the oldest debt first.
// No schema change: it uses the same tasks + payments tables.

export const MONTHLY_PERCENT_PREFIX = "12% —";

function currentMonth() {
  return todayLocal().slice(0, 7);
}

export function monthLabel(ym) {
  const [y, m] = String(ym || "").split("-").map(Number);
  if (!y || !m) return "";
  return new Date(y, m - 1, 1).toLocaleDateString("he-IL", { month: "long", year: "numeric" });
}

export default function MonthlyPercentPayment({ patientId, tasks, methods, onSaved, onClose }) {
  const ui = useUI();
  const [month, setMonth] = useState(currentMonth());
  const [amount, setAmount] = useState("");
  const [byIncome, setByIncome] = useState(false);
  const [income, setIncome] = useState("");
  const [percent, setPercent] = useState("12");
  const [method, setMethod] = useState("");
  const [paidAt, setPaidAt] = useState(todayLocal());
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const computed = useMemo(
    () => Math.round((Number(income) || 0) * (Number(percent) || 0)) / 100,
    [income, percent],
  );
  const finalAmount = byIncome ? computed : Number(amount) || 0;
  const label = `${MONTHLY_PERCENT_PREFIX} ${monthLabel(month)}`;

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
    const already = (tasks || []).some((t) => (t.task_definition || "").startsWith(label));
    if (already) {
      const ok = await ui.confirm({
        title: "כבר נרשם תשלום 12% לחודש הזה",
        message: `ל${monthLabel(month)} כבר יש רישום של 12%. לרשום עוד תשלום?`,
        confirmText: "כן, לרשום",
      });
      if (!ok) return;
    }

    setSaving(true);
    const definition =
      label + (byIncome && Number(income) > 0 ? ` (מתוך ${formatCurrency(Number(income))})` : "");
    const { data: task, error: taskErr } = await supabase
      .from("tasks")
      .insert([
        {
          patient_id: patientId,
          date_gregorian: paidAt,
          task_definition: definition,
          // Shown in the "סוג" column of the printed payments sheet / Excel.
          meeting_type: "תשלום 12%",
          hours: 0,
          total_before_discount: finalAmount,
          total_after_discount: finalAmount,
          paid_amount: finalAmount,
          status: "בוצע",
          payment_status: "שולם",
        },
      ])
      .select("id")
      .single();
    if (taskErr || !task) {
      setSaving(false);
      setError("התשלום לא נשמר. נסי שוב." + (taskErr?.message ? ` (${taskErr.message})` : ""));
      return;
    }

    const paymentRow = {
      patient_id: patientId,
      amount: finalAmount,
      paid_at: paidAt,
      allocations: [
        {
          task_id: task.id,
          task_definition: definition,
          date_gregorian: paidAt,
          amount: finalAmount,
          fully_paid: true,
        },
      ],
    };
    const extras = { method: method || null, note: note.trim() || null };
    let { error: payErr } = await supabase.from("payments").insert([{ ...paymentRow, ...extras }]);
    // method/note are additive (migrations/20261028_payment_method.sql).
    if (
      payErr &&
      (payErr.code === "PGRST204" ||
        payErr.code === "42703" ||
        /\b(method|note)\b/i.test(payErr.message || ""))
    ) {
      ({ error: payErr } = await supabase.from("payments").insert([paymentRow]));
    }
    if (payErr) {
      // Roll back the charge row so nothing is left half-saved.
      const { error: rbErr } = await supabase.from("tasks").delete().eq("id", task.id);
      setSaving(false);
      console.warn("[monthly percent] payment insert failed:", payErr.code);
      setError(
        rbErr
          ? "התשלום נשמר רק חלקית — יש למחוק ידנית את השורה \"" + definition + "\" ולנסות שוב."
          : "התשלום לא נשמר. נסי שוב." + (payErr.message ? ` (${payErr.message})` : ""),
      );
      onSaved?.();
      return;
    }

    setSaving(false);
    ui.toast(`נרשם תשלום 12% ל${monthLabel(month)}: ${formatCurrency(finalAmount)}`);
    onSaved?.();
    onClose?.();
  }

  return (
    <section className="card p-5 border-emerald-200">
      <h2 className="text-xl font-bold text-ink-900">קיבלתי תשלום 12%</h2>
      <p className="text-sm text-ink-500 mt-1">
        התשלום החודשי של 12%, בנוסף לחשבונות. הוא נרשם כשולם ונכנס לרשימת &quot;תשלומים
        שהתקבלו&quot; — בלי לגעת בחובות של הפגישות.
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
              onChange={(e) => setMonth(e.target.value)}
            />
          </div>
          {!byIncome && (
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
          )}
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

        <label className="flex items-center gap-2 text-base text-ink-900 cursor-pointer w-fit min-h-[44px]">
          <input
            type="checkbox"
            className="w-5 h-5 accent-accent-600"
            checked={byIncome}
            onChange={(e) => setByIncome(e.target.checked)}
          />
          לחשב לי את ה-12% מתוך ההכנסה החודשית
        </label>
        {byIncome && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 items-end">
            <div>
              <label className="label" htmlFor="mp-income">
                ההכנסה החודשית (₪)
              </label>
              <input
                id="mp-income"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                className="input"
                value={income}
                onChange={(e) => setIncome(e.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor="mp-percent">
                אחוז (%)
              </label>
              <input
                id="mp-percent"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                className="input"
                value={percent}
                onChange={(e) => setPercent(e.target.value)}
              />
            </div>
            <div className="col-span-2 text-base pb-2">
              התקבל: <span className="font-bold text-emerald-700">{formatCurrency(computed)}</span>
            </div>
          </div>
        )}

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
