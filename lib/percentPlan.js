import { supabase } from "@/lib/supabaseClient";

// The monthly 12% plan: for N months (usually 24) the patient owes a fixed
// 12% amount every month, on top of the regular charges.
//
// No schema change — the plan lives in its own rows in `tasks`:
//   task_definition "12% — דצמבר 2026 (1/24)", meeting_type "תשלום 12%",
//   date_gregorian = the 1st of that month.
// The plan (start month, length, monthly amount) is read back from those
// numbered rows. A month's row is created only once that month arrives, so
// future months never inflate the open balance, the patients list or the
// printed sheet. Once created, a row is a regular charge: it joins the open
// balance, the payment allocation and the payments sheet.

export const PERCENT_TYPE = "תשלום 12%";
export const PERCENT_PREFIX = "12% —";
const NUMBERED = /\((\d+)\/(\d+)\)\s*$/;

export function todayYm() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function addMonths(ym, n) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function monthLabel(ym) {
  const [y, m] = String(ym || "").split("-").map(Number);
  if (!y || !m) return "";
  return new Date(y, m - 1, 1).toLocaleDateString("he-IL", { month: "long", year: "numeric" });
}

export function planRowLabel(ym, index, months) {
  return `${PERCENT_PREFIX} ${monthLabel(ym)} (${index}/${months})`;
}

export function isPercentRow(t) {
  return t?.meeting_type === PERCENT_TYPE || (t?.task_definition || "").startsWith(PERCENT_PREFIX);
}

// Reads the plan back from the patient's numbered 12% rows, or null.
export function findPlan(tasks) {
  let best = null;
  for (const t of tasks || []) {
    if (!isPercentRow(t) || !t.date_gregorian) continue;
    const m = (t.task_definition || "").match(NUMBERED);
    if (!m) continue;
    const index = Number(m[1]);
    const months = Number(m[2]);
    if (!(index >= 1 && months >= 1 && index <= months)) continue;
    if (!best || index < best.index) {
      best = {
        index,
        months,
        start: addMonths(t.date_gregorian.slice(0, 7), -(index - 1)),
        amount: Number(t.total_after_discount) || 0,
      };
    }
  }
  if (!best) return null;
  return { start: best.start, months: best.months, amount: best.amount };
}

// Every month of the plan with its row (if created yet) and status.
export function planMonths(plan, tasks) {
  if (!plan) return [];
  const now = todayYm();
  const rows = (tasks || []).filter((t) => isPercentRow(t) && NUMBERED.test(t.task_definition || ""));
  const out = [];
  for (let i = 1; i <= plan.months; i++) {
    const ym = addMonths(plan.start, i - 1);
    const row = rows.find((t) => {
      const m = t.task_definition.match(NUMBERED);
      return Number(m[1]) === i && Number(m[2]) === plan.months;
    });
    let status;
    if (row) {
      const total = Number(row.total_after_discount) || 0;
      const paid = row.payment_status === "שולם" ? total : Number(row.paid_amount) || 0;
      status = paid >= total - 0.009 ? "paid" : paid > 0.009 ? "partial" : "due";
    } else {
      status = ym <= now ? "due" : "future";
    }
    out.push({ index: i, ym, label: monthLabel(ym), row, status });
  }
  return out;
}

export function planRowPayload(patientId, plan, index, extra = {}) {
  const ym = addMonths(plan.start, index - 1);
  return {
    patient_id: patientId,
    date_gregorian: `${ym}-01`,
    task_definition: planRowLabel(ym, index, plan.months),
    meeting_type: PERCENT_TYPE,
    hours: 0,
    total_before_discount: plan.amount,
    total_after_discount: plan.amount,
    status: "בוצע",
    payment_status: "לא שולם",
    ...extra,
  };
}

// Creates the rows for plan months that have arrived but have no row yet.
// Returns { created, error }. One run per patient at a time, so two loads
// of the page at once can't add the same month twice.
const inflight = new Map();
export function ensurePlanRows(patientId, tasks) {
  if (inflight.has(patientId)) return inflight.get(patientId);
  const run = ensurePlanRowsNow(patientId, tasks).finally(() => inflight.delete(patientId));
  inflight.set(patientId, run);
  return run;
}

async function ensurePlanRowsNow(patientId, tasks) {
  const plan = findPlan(tasks);
  if (!plan) return { created: 0, error: null };
  const missing = planMonths(plan, tasks).filter((m) => !m.row && m.status === "due");
  if (missing.length === 0) return { created: 0, error: null };
  const { error } = await supabase
    .from("tasks")
    .insert(missing.map((m) => planRowPayload(patientId, plan, m.index)));
  return { created: error ? 0 : missing.length, error };
}

// For the patients list: bring every patient's plan up to date at once.
export async function ensureAllPlanRows() {
  const PAGE = 1000;
  const byPatient = {};
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("tasks")
      .select("id, patient_id, date_gregorian, task_definition, meeting_type, total_after_discount, paid_amount, payment_status")
      .eq("meeting_type", PERCENT_TYPE)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) return { created: 0, error };
    for (const t of data || []) {
      if (!t.patient_id) continue;
      (byPatient[t.patient_id] ||= []).push(t);
    }
    if (!data || data.length < PAGE) break;
  }
  let created = 0;
  for (const [pid, rows] of Object.entries(byPatient)) {
    const res = await ensurePlanRows(pid, rows);
    if (res.error) return { created, error: res.error };
    created += res.created;
  }
  return { created, error: null };
}
