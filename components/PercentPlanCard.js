"use client";

import { useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useUI } from "@/components/UIProvider";
import Collapsible from "@/components/Collapsible";
import { remainingAmount } from "@/components/PatientTasksList";
import { formatCurrency } from "@/lib/format";
import {
  addMonths,
  findPlan,
  monthLabel,
  planMonths,
  planRowPayload,
  todayYm,
} from "@/lib/percentPlan";

// The 24-month 12% plan on the patient card: set it up once (start month +
// fixed monthly income), then see month by month what was paid, what is
// owed and what is still ahead. Rows for months that arrive are added
// automatically (lib/percentPlan.js → ensurePlanRows).

const STATUS = {
  paid: { text: "שולם", cls: "badge-success" },
  partial: { text: "שולם חלקית", cls: "badge-warning" },
  due: { text: "לא שולם", cls: "badge-danger" },
  future: { text: "עתידי", cls: "badge-neutral" },
};

export default function PercentPlanCard({ patientId, tasks, onSaved, onPay }) {
  const ui = useUI();
  const plan = useMemo(() => findPlan(tasks), [tasks]);
  const months = useMemo(() => planMonths(plan, tasks), [plan, tasks]);

  const [formOpen, setFormOpen] = useState(false);
  const [start, setStart] = useState(todayYm());
  const [income, setIncome] = useState("");
  const [percent, setPercent] = useState("12");
  const [count, setCount] = useState("24");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const monthly = Math.round((Number(income) || 0) * (Number(percent) || 0)) / 100;
  const nMonths = Math.floor(Number(count) || 0);

  const summary = useMemo(() => {
    let paidCount = 0,
      paidSum = 0,
      owedNow = 0,
      future = 0;
    for (const m of months) {
      if (m.status === "paid") paidCount += 1;
      if (m.row) {
        const total = Number(m.row.total_after_discount) || 0;
        paidSum += total - remainingAmount(m.row);
        owedNow += remainingAmount(m.row);
      } else if (m.status === "due") {
        owedNow += plan.amount;
      } else {
        future += plan.amount;
      }
    }
    return { paidCount, paidSum, owedNow, future };
  }, [months, plan]);

  async function createPlan(e) {
    e.preventDefault();
    setError("");
    if (!/^\d{4}-\d{2}$/.test(start) || start < "2000-01") {
      setError("יש לבחור חודש התחלה.");
      return;
    }
    if (start > todayYm()) {
      setError("חודש ההתחלה לא יכול להיות בעתיד. אפשר להגדיר את התוכנית כשהחודש מגיע.");
      return;
    }
    if (!(monthly > 0)) {
      setError("יש להזין את ההכנסה החודשית.");
      return;
    }
    if (!(nMonths >= 1 && nMonths <= 120)) {
      setError("מספר החודשים צריך להיות בין 1 ל-120.");
      return;
    }
    const newPlan = { start, months: nMonths, amount: monthly };
    const now = todayYm();
    const rows = [];
    for (let i = 1; i <= nMonths && addMonths(start, i - 1) <= now; i++) {
      rows.push(planRowPayload(patientId, newPlan, i));
    }
    const ok = await ui.confirm({
      title: "להגדיר תוכנית 12%?",
      message:
        `${nMonths} חודשים, ${formatCurrency(monthly)} בכל חודש, מ${monthLabel(start)} עד ${monthLabel(addMonths(start, nMonths - 1))}.\n` +
        `עכשיו ייווספו ${rows.length} חיובים (לחודשים שכבר הגיעו), והשאר יתווספו לבד כשכל חודש מגיע.`,
      confirmText: "הגדרה",
    });
    if (!ok) return;
    setSaving(true);
    const { error: insErr } = await supabase.from("tasks").insert(rows);
    setSaving(false);
    if (insErr) {
      setError("התוכנית לא נשמרה. נסי שוב." + (insErr.message ? ` (${insErr.message})` : ""));
      return;
    }
    ui.toast("תוכנית ה-12% נשמרה");
    setFormOpen(false);
    onSaved?.();
  }

  if (!plan) {
    return (
      <Collapsible title="תוכנית 12% חודשית">
        <div className="p-5 space-y-4">
          {!formOpen ? (
            <>
              <p className="text-base text-ink-700">
                עדיין לא הוגדרה תוכנית. בתוכנית המטופל משלם 12% מההכנסה בכל חודש, למשך מספר חודשים
                קבוע (בדרך כלל 24).
              </p>
              <button type="button" className="btn-primary min-h-[44px] px-6" onClick={() => setFormOpen(true)}>
                הגדרת תוכנית 12%
              </button>
            </>
          ) : (
            <form onSubmit={createPlan} className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 items-end">
                <div>
                  <label className="label" htmlFor="pp-start">
                    חודש התחלה
                  </label>
                  <input
                    id="pp-start"
                    type="month"
                    className="input"
                    min="2000-01"
                    max={todayYm()}
                    value={start}
                    onChange={(e) => setStart(e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="pp-count">
                    כמה חודשים?
                  </label>
                  <input
                    id="pp-count"
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max="120"
                    className="input"
                    value={count}
                    onChange={(e) => setCount(e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="pp-income">
                    הכנסה חודשית (₪)
                  </label>
                  <input
                    id="pp-income"
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    className="input"
                    value={income}
                    onChange={(e) => setIncome(e.target.value)}
                    autoFocus
                  />
                </div>
                <div>
                  <label className="label" htmlFor="pp-percent">
                    אחוז (%)
                  </label>
                  <input
                    id="pp-percent"
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    className="input"
                    value={percent}
                    onChange={(e) => setPercent(e.target.value)}
                  />
                </div>
              </div>
              <p className="text-base">
                בכל חודש: <span className="font-bold text-accent-700">{formatCurrency(monthly)}</span>
                {nMonths > 0 && monthly > 0 && (
                  <span className="text-ink-500"> · סה״כ {formatCurrency(monthly * nMonths)} ל-{nMonths} חודשים</span>
                )}
              </p>
              {error && <p className="text-red-700 text-sm">{error}</p>}
              <div className="flex gap-3 flex-wrap">
                <button type="submit" className="btn-primary min-h-[44px] px-8" disabled={saving}>
                  {saving ? "שומר..." : "שמירה"}
                </button>
                <button
                  type="button"
                  className="btn-ghost min-h-[44px]"
                  onClick={() => setFormOpen(false)}
                  disabled={saving}
                >
                  ביטול
                </button>
              </div>
            </form>
          )}
        </div>
      </Collapsible>
    );
  }

  return (
    <Collapsible title={`תוכנית 12% — שולמו ${summary.paidCount} מתוך ${plan.months} חודשים`} defaultOpen>
      <div className="p-5 space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
          <div>
            <div className="text-ink-500">בכל חודש</div>
            <div className="text-lg font-bold">{formatCurrency(plan.amount)}</div>
          </div>
          <div>
            <div className="text-ink-500">שולם עד עכשיו</div>
            <div className="text-lg font-bold text-emerald-700">{formatCurrency(summary.paidSum)}</div>
          </div>
          <div>
            <div className="text-ink-500">חוב 12% עכשיו</div>
            <div className={"text-lg font-bold " + (summary.owedNow > 0.009 ? "text-red-700" : "text-emerald-700")}>
              {formatCurrency(summary.owedNow)}
            </div>
          </div>
          <div>
            <div className="text-ink-500">עוד לפנינו</div>
            <div className="text-lg font-bold text-ink-700">{formatCurrency(summary.future)}</div>
          </div>
        </div>
        <p className="text-sm text-ink-500">
          {monthLabel(plan.start)} עד {monthLabel(addMonths(plan.start, plan.months - 1))}. כל חודש שמגיע נוסף
          לבד כחיוב. לחיצה על חודש שלא שולם — לרישום התשלום שלו.
        </p>
        <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
          {months.map((m) => {
            const st = STATUS[m.status];
            const clickable = m.status !== "paid";
            const content = (
              <>
                <span className="text-xs text-ink-500">{m.index}/{plan.months}</span>
                <span className="text-sm font-medium text-ink-900">{m.label}</span>
                <span className={st.cls}>{st.text}</span>
              </>
            );
            return (
              <li key={m.index}>
                {clickable ? (
                  <button
                    type="button"
                    className="w-full min-h-[44px] rounded-xl border border-line p-2 flex flex-col items-start gap-1 text-right hover:bg-surface-subtle"
                    onClick={() => onPay?.(m.ym)}
                  >
                    {content}
                  </button>
                ) : (
                  <div className="w-full rounded-xl border border-line p-2 flex flex-col items-start gap-1">
                    {content}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Collapsible>
  );
}
