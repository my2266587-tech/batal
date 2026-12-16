"use client";

import { useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { useUI } from "@/components/UIProvider";
import Collapsible from "@/components/Collapsible";
import { EditIcon, IconButton } from "@/components/Icons";
import { remainingAmount } from "@/components/PatientTasksList";
import { formatCurrency } from "@/lib/format";
import {
  addMonths,
  applyPlanEdit,
  deletePlan,
  findPlan,
  isMissingPlanColumn,
  monthLabel,
  planMonths,
  planRowPayload,
  savePlan,
  setMonthAmount,
  todayYm,
} from "@/lib/percentPlan";

// The 24-month 12% plan on the patient card: set it up once (start month +
// fixed monthly amount), edit it later, and see month by month what was
// paid, what is owed and what is still ahead. Rows for months that arrive
// are added automatically (lib/percentPlan.js → ensurePlanRows).

const STATUS = {
  paid: { text: "שולם", cls: "badge-success" },
  partial: { text: "שולם חלקית", cls: "badge-warning" },
  due: { text: "לא שולם", cls: "badge-danger" },
  future: { text: "עתידי", cls: "badge-neutral" },
};

const MISSING_COLUMN_MESSAGE =
  "כדי לשמור שינויים בתוכנית צריך להריץ פעם אחת את הקובץ migrations/20261216_percent_plan.sql ב-Supabase (SQL Editor).";

export default function PercentPlanCard({ patientId, tasks, storedPlan, onSaved, onPay }) {
  const ui = useUI();
  const plan = useMemo(() => findPlan(tasks, storedPlan), [tasks, storedPlan]);
  const months = useMemo(() => planMonths(plan, tasks), [plan, tasks]);

  const [formMode, setFormMode] = useState(null); // null | "create" | "edit"
  const [start, setStart] = useState(todayYm());
  const [count, setCount] = useState("24");
  const [byIncome, setByIncome] = useState(true);
  const [income, setIncome] = useState("");
  const [percent, setPercent] = useState("12");
  const [amount, setAmount] = useState("");
  const [updateOpen, setUpdateOpen] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const monthly = byIncome
    ? Math.round((Number(income) || 0) * (Number(percent) || 0)) / 100
    : Math.round((Number(amount) || 0) * 100) / 100;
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

  function openCreate() {
    setStart(todayYm());
    setCount("24");
    setByIncome(true);
    setIncome("");
    setPercent("12");
    setAmount("");
    setError("");
    setFormMode("create");
  }

  function openEdit() {
    setStart(plan.start);
    setCount(String(plan.months));
    const hasIncome = Number(plan.income) > 0;
    setByIncome(hasIncome);
    setIncome(hasIncome ? String(plan.income) : "");
    setPercent(plan.percent ? String(plan.percent) : "12");
    setAmount(String(plan.amount));
    setUpdateOpen(true);
    setError("");
    setFormMode("edit");
  }

  function validate() {
    if (!/^\d{4}-\d{2}$/.test(start) || start < "2000-01") return "יש לבחור חודש התחלה.";
    if (start > todayYm()) return "חודש ההתחלה לא יכול להיות בעתיד. אפשר להגדיר את התוכנית כשהחודש מגיע.";
    if (!(monthly > 0)) return byIncome ? "יש להזין את ההכנסה החודשית." : "יש להזין את הסכום החודשי.";
    if (!(nMonths >= 1 && nMonths <= 120)) return "מספר החודשים צריך להיות בין 1 ל-120.";
    return "";
  }

  function formPlan() {
    return {
      start,
      months: nMonths,
      amount: monthly,
      percent: byIncome ? Number(percent) || null : null,
      income: byIncome ? Number(income) || null : null,
    };
  }

  async function submit(e) {
    e.preventDefault();
    const v = validate();
    setError(v);
    if (v) return;
    if (formMode === "create") await createPlan();
    else await editPlan();
  }

  async function createPlan() {
    const newPlan = formPlan();
    const now = todayYm();
    const rows = [];
    for (let i = 1; i <= newPlan.months && addMonths(newPlan.start, i - 1) <= now; i++) {
      rows.push(planRowPayload(patientId, newPlan, i));
    }
    const ok = await ui.confirm({
      title: "להגדיר תוכנית 12%?",
      message:
        `${newPlan.months} חודשים, ${formatCurrency(newPlan.amount)} בכל חודש, מ${monthLabel(newPlan.start)} עד ${monthLabel(addMonths(newPlan.start, newPlan.months - 1))}.\n` +
        `עכשיו ייווספו ${rows.length} חיובים (לחודשים שכבר הגיעו), והשאר יתווספו לבד כשכל חודש מגיע.`,
      confirmText: "הגדרה",
    });
    if (!ok) return;
    setSaving(true);
    // The plan settings are saved on the patient; before that migration runs
    // the plan still works (read back from its rows), so a missing column
    // is not an error here.
    const saveErr = await savePlan(patientId, newPlan);
    if (saveErr && !isMissingPlanColumn(saveErr)) {
      setSaving(false);
      setError("התוכנית לא נשמרה. נסי שוב." + (saveErr.message ? ` (${saveErr.message})` : ""));
      return;
    }
    const { error: insErr } = await supabase.from("tasks").insert(rows);
    setSaving(false);
    if (insErr) {
      if (!saveErr) await savePlan(patientId, null);
      setError("התוכנית לא נשמרה. נסי שוב." + (insErr.message ? ` (${insErr.message})` : ""));
      return;
    }
    ui.toast("תוכנית ה-12% נשמרה");
    setFormMode(null);
    onSaved?.();
  }

  async function editPlan() {
    const newPlan = formPlan();
    const changes = [];
    if (newPlan.start !== plan.start) changes.push(`חודש התחלה: ${monthLabel(newPlan.start)}`);
    if (newPlan.months !== plan.months) changes.push(`מספר חודשים: ${newPlan.months}`);
    if (Math.abs(newPlan.amount - plan.amount) > 0.009) {
      changes.push(
        `סכום חודשי: ${formatCurrency(newPlan.amount)}` +
          (updateOpen ? " (גם בחודשים שהגיעו ועוד לא שולמו)" : " (רק בחודשים הבאים)"),
      );
    }
    if (changes.length === 0 && newPlan.income === (plan.income ?? null)) {
      setFormMode(null);
      return;
    }
    if (changes.length) {
      const ok = await ui.confirm({
        title: "לשמור את השינויים בתוכנית?",
        message: changes.join("\n") + "\n\nחודשים ששולמו נשארים עם הסכום ששולם.",
        confirmText: "שמירה",
      });
      if (!ok) return;
    }
    setSaving(true);
    const res = await applyPlanEdit(patientId, tasks, plan, newPlan, { updateOpen });
    setSaving(false);
    if (res.blocked) {
      setError(res.blocked);
      return;
    }
    if (res.error) {
      setError(
        isMissingPlanColumn(res.error)
          ? MISSING_COLUMN_MESSAGE
          : "השינוי לא נשמר. נסי שוב." + (res.error.message ? ` (${res.error.message})` : ""),
      );
      onSaved?.();
      return;
    }
    ui.toast("התוכנית עודכנה");
    setFormMode(null);
    onSaved?.();
  }

  async function editMonth(m) {
    const text = await ui.prompt({
      title: `סכום ל${m.label}`,
      message: "שינוי לחודש הזה בלבד. מה שכבר שולם עליו נשאר.",
      defaultValue: String(Number(m.row.total_after_discount) || 0),
    });
    if (text === null) return;
    const value = Math.round(Number(String(text).replace(/[₪,\s]/g, "")) * 100) / 100;
    if (!(value >= 0) || String(text).trim() === "") {
      ui.toast("יש להזין סכום תקין", "error");
      return;
    }
    const err = await setMonthAmount(m.row, value);
    if (err) {
      ui.toast("השינוי לא נשמר: " + (err.message || ""), "error");
      return;
    }
    ui.toast(`הסכום ל${m.label} עודכן: ${formatCurrency(value)}`);
    onSaved?.();
  }

  async function removePlan() {
    const ok = await ui.confirm({
      title: "למחוק את תוכנית ה-12%?",
      message:
        "חודשים שלא שולם עליהם כלום יימחקו. חודשים ששולמו יישארו ברשימת \"שולם\" ובתשלומים שהתקבלו.",
      confirmText: "מחיקה",
      danger: true,
    });
    if (!ok) return;
    setSaving(true);
    const err = await deletePlan(patientId, tasks);
    setSaving(false);
    if (err) {
      ui.toast("המחיקה לא הושלמה: " + (err.message || ""), "error");
      onSaved?.();
      return;
    }
    ui.toast("התוכנית נמחקה");
    setFormMode(null);
    onSaved?.();
  }

  const form = (
    <form onSubmit={submit} className="space-y-4">
      <h3 className="text-lg font-bold text-ink-900">
        {formMode === "edit" ? "עריכת תוכנית 12%" : "הגדרת תוכנית 12%"}
      </h3>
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
        {byIncome ? (
          <>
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
          </>
        ) : (
          <div className="col-span-2">
            <label className="label" htmlFor="pp-amount">
              סכום חודשי (₪)
            </label>
            <input
              id="pp-amount"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              className="input"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
        )}
      </div>
      <label className="flex items-center gap-2 text-base text-ink-900 cursor-pointer w-fit min-h-[44px]">
        <input
          type="checkbox"
          className="w-5 h-5 accent-accent-600"
          checked={!byIncome}
          onChange={(e) => {
            setByIncome(!e.target.checked);
            if (e.target.checked && !amount && monthly > 0) setAmount(String(monthly));
          }}
        />
        להזין סכום חודשי ידנית (בלי חישוב אחוז)
      </label>
      {formMode === "edit" && (
        <label className="flex items-center gap-2 text-base text-ink-900 cursor-pointer w-fit min-h-[44px]">
          <input
            type="checkbox"
            className="w-5 h-5 accent-accent-600"
            checked={updateOpen}
            onChange={(e) => setUpdateOpen(e.target.checked)}
          />
          לעדכן את הסכום גם בחודשים שכבר הגיעו ועוד לא שולמו
        </label>
      )}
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
        <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setFormMode(null)} disabled={saving}>
          ביטול
        </button>
        {formMode === "edit" && (
          <button
            type="button"
            className="btn-ghost min-h-[44px] text-red-700 ms-auto"
            onClick={removePlan}
            disabled={saving}
          >
            מחיקת התוכנית
          </button>
        )}
      </div>
    </form>
  );

  if (!plan) {
    return (
      <Collapsible title="תוכנית 12% חודשית">
        <div className="p-5 space-y-4">
          {formMode ? (
            form
          ) : (
            <>
              <p className="text-base text-ink-700">
                עדיין לא הוגדרה תוכנית. בתוכנית המטופל משלם 12% מההכנסה בכל חודש, למשך מספר חודשים
                קבוע (בדרך כלל 24).
              </p>
              <button type="button" className="btn-primary min-h-[44px] px-6" onClick={openCreate}>
                הגדרת תוכנית 12%
              </button>
            </>
          )}
        </div>
      </Collapsible>
    );
  }

  return (
    <Collapsible title={`תוכנית 12% — שולמו ${summary.paidCount} מתוך ${plan.months} חודשים`} defaultOpen>
      <div className="p-5 space-y-4">
        {formMode ? (
          <div className="rounded-xl border border-accent-200 p-4">{form}</div>
        ) : (
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm flex-1 min-w-0">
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
            <button type="button" className="btn-ghost min-h-[44px]" onClick={openEdit}>
              ✎ עריכת התוכנית
            </button>
          </div>
        )}
        <p className="text-sm text-ink-500">
          {monthLabel(plan.start)} עד {monthLabel(addMonths(plan.start, plan.months - 1))}. כל חודש שמגיע נוסף
          לבד כחיוב. לחיצה על חודש שלא שולם — לרישום התשלום שלו; ✎ — לשינוי הסכום של אותו חודש.
        </p>
        <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
          {months.map((m) => {
            const st = STATUS[m.status];
            const clickable = m.status !== "paid";
            const content = (
              <>
                <span className="text-xs text-ink-500">{m.index}/{plan.months}</span>
                <span className="text-sm font-medium text-ink-900">{m.label}</span>
                {m.row && (
                  <span className="text-xs text-ink-700 tabular-nums">
                    {formatCurrency(Number(m.row.total_after_discount) || 0)}
                  </span>
                )}
                <span className={st.cls}>{st.text}</span>
              </>
            );
            return (
              <li key={m.index} className="relative">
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
                {m.row && (
                  <div className="absolute top-1 left-1">
                    <IconButton title={`שינוי הסכום ל${m.label}`} onClick={() => editMonth(m)}>
                      <EditIcon />
                    </IconButton>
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
