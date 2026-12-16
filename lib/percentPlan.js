import { supabase } from "@/lib/supabaseClient";

// The monthly 12% plan: for N months (usually 24) the patient owes a fixed
// 12% amount every month, on top of the regular charges.
//
// - The plan itself (start month, length, monthly amount) is saved on the
//   patient: patients.percent_plan (migrations/20261216_percent_plan.sql).
//   Until that migration runs, the plan is read back from its numbered rows
//   (see derivePlan), and only editing needs the column.
// - Each month is a row in `tasks`:
//   task_definition "12% — דצמבר 2026 (1/24)", meeting_type "תשלום 12%",
//   date_gregorian = the 1st of that month.
//   A month's row is created only once that month arrives, so future months
//   never inflate the open balance, the patients list or the printed sheet.
//   Once created it is a regular charge (balance, payment allocation, sheet).

export const PERCENT_TYPE = "תשלום 12%";
export const PERCENT_PREFIX = "12% —";
const NUMBERED = /\s*\((\d+)\/(\d+)\)\s*$/;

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

function rowIndex(t) {
  if (!isPercentRow(t)) return null;
  const m = (t.task_definition || "").match(NUMBERED);
  return m ? { index: Number(m[1]), months: Number(m[2]) } : null;
}

// A plan row with any money already recorded against it.
export function rowHasPayment(t) {
  return (Number(t?.paid_amount) || 0) > 0.009 || t?.payment_status === "שולם";
}

export function isMissingPlanColumn(err) {
  return Boolean(
    err && (err.code === "42703" || err.code === "PGRST204" || /percent_plan/i.test(err.message || "")),
  );
}

function normalizePlan(p) {
  if (!p || typeof p !== "object") return null;
  const start = String(p.start || "");
  const months = Math.floor(Number(p.months));
  const amount = Number(p.amount);
  if (!/^\d{4}-\d{2}$/.test(start) || !(months >= 1) || !(amount >= 0)) return null;
  return { ...p, start, months, amount };
}

// Fallback for plans saved before patients.percent_plan existed: read the
// plan back from its numbered rows (amount = the latest month's row).
function derivePlan(tasks) {
  let first = null;
  let last = null;
  for (const t of tasks || []) {
    const ri = rowIndex(t);
    if (!ri || !t.date_gregorian || !(ri.index >= 1 && ri.index <= ri.months)) continue;
    if (!first || ri.index < first.index) {
      first = { ...ri, start: addMonths(t.date_gregorian.slice(0, 7), -(ri.index - 1)) };
    }
    if (!last || ri.index > last.index) last = { ...ri, amount: Number(t.total_after_discount) || 0 };
  }
  if (!first) return null;
  return { start: first.start, months: first.months, amount: last.amount };
}

export function findPlan(tasks, stored) {
  return normalizePlan(stored) || derivePlan(tasks);
}

// Every month of the plan with its row (if created yet) and status.
export function planMonths(plan, tasks) {
  if (!plan) return [];
  const now = todayYm();
  const out = [];
  for (let i = 1; i <= plan.months; i++) {
    const ym = addMonths(plan.start, i - 1);
    const row = (tasks || []).find((t) => {
      const ri = rowIndex(t);
      return ri && ri.index === i && ri.months === plan.months;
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

// Status that matches a row's amount and what was paid on it.
function statusFor(total, paid) {
  if (paid >= total - 0.009) return "שולם";
  return paid > 0.009 ? "שולם חלקית" : "לא שולם";
}

// Creates the rows for plan months that have arrived but have no row yet.
// Returns { created, error }. One run per patient at a time, so two loads
// of the page at once can't add the same month twice.
const inflight = new Map();
export function ensurePlanRows(patientId, tasks, stored) {
  if (inflight.has(patientId)) return inflight.get(patientId);
  const run = ensurePlanRowsNow(patientId, tasks, stored).finally(() => inflight.delete(patientId));
  inflight.set(patientId, run);
  return run;
}

async function ensurePlanRowsNow(patientId, tasks, stored) {
  const plan = findPlan(tasks, stored);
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
  const stored = {};
  // Plans saved on the patient (column may not exist yet — then skip).
  const pRes = await supabase.from("patients").select("id, percent_plan").not("percent_plan", "is", null);
  if (pRes.error && !isMissingPlanColumn(pRes.error)) return { created: 0, error: pRes.error };
  for (const p of pRes.data || []) {
    stored[p.id] = p.percent_plan;
    byPatient[p.id] ||= [];
  }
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
    const res = await ensurePlanRows(pid, rows, stored[pid]);
    if (res.error) return { created, error: res.error };
    created += res.created;
  }
  return { created, error: null };
}

export async function savePlan(patientId, plan) {
  const { error } = await supabase.from("patients").update({ percent_plan: plan }).eq("id", patientId);
  return error;
}

// Applies an edited plan to the existing rows:
// - start month / number of months changed → every row is renamed and
//   moved to its new month;
// - rows that fall outside the new plan (or into the future) and have no
//   payment are removed; such rows WITH a payment block the change;
// - updateOpen → months that arrived and aren't fully paid get the new
//   monthly amount (a partly paid month keeps what was paid on it).
// Returns { error, blocked } (blocked = text to show, nothing was changed).
export async function applyPlanEdit(patientId, tasks, oldPlan, newPlan, { updateOpen }) {
  const now = todayYm();
  const rows = (tasks || []).filter((t) => {
    const ri = rowIndex(t);
    return ri && ri.months === oldPlan.months;
  });
  const toDelete = [];
  const toUpdate = [];
  for (const t of rows) {
    const { index } = rowIndex(t);
    const ym = addMonths(newPlan.start, index - 1);
    const outside = index > newPlan.months || ym > now;
    if (outside && !rowHasPayment(t)) {
      toDelete.push(t.id);
      continue;
    }
    if (index > newPlan.months) {
      return {
        error: null,
        blocked: `ל"${t.task_definition}" כבר נרשם תשלום, ולכן אי אפשר לקצר את התוכנית לפחות מ-${index} חודשים.`,
      };
    }
    const patch = {};
    const label = planRowLabel(ym, index, newPlan.months);
    if (label !== t.task_definition) patch.task_definition = label;
    if (`${ym}-01` !== t.date_gregorian) patch.date_gregorian = `${ym}-01`;
    if (updateOpen && t.payment_status !== "שולם" && Math.abs((Number(t.total_after_discount) || 0) - newPlan.amount) > 0.009) {
      const paid = Number(t.paid_amount) || 0;
      patch.total_before_discount = newPlan.amount;
      patch.total_after_discount = newPlan.amount;
      patch.payment_status = statusFor(newPlan.amount, paid);
    }
    if (Object.keys(patch).length) toUpdate.push({ id: t.id, patch });
  }

  const saveErr = await savePlan(patientId, newPlan);
  if (saveErr) return { error: saveErr, blocked: null };
  if (toDelete.length) {
    const { error } = await supabase.from("tasks").delete().in("id", toDelete);
    if (error) return { error, blocked: null };
  }
  for (const u of toUpdate) {
    const { error } = await supabase.from("tasks").update(u.patch).eq("id", u.id);
    if (error) return { error, blocked: null };
  }
  return { error: null, blocked: null };
}

// Manually sets one month's amount (keeps what was already paid on it).
export async function setMonthAmount(row, amount) {
  const paid = Number(row.paid_amount) || 0;
  const { error } = await supabase
    .from("tasks")
    .update({
      total_before_discount: amount,
      total_after_discount: amount,
      payment_status: statusFor(amount, paid),
    })
    .eq("id", row.id);
  return error;
}

// Ends the plan: months with no payment are removed; months with a payment
// stay as regular paid 12% rows (the "(n/24)" numbering is dropped).
export async function deletePlan(patientId, tasks) {
  const rows = (tasks || []).filter((t) => rowIndex(t));
  const toDelete = rows.filter((t) => !rowHasPayment(t)).map((t) => t.id);
  const toKeep = rows.filter((t) => rowHasPayment(t));
  const saveErr = await savePlan(patientId, null);
  if (saveErr && !isMissingPlanColumn(saveErr)) return saveErr;
  if (toDelete.length) {
    const { error } = await supabase.from("tasks").delete().in("id", toDelete);
    if (error) return error;
  }
  for (const t of toKeep) {
    const { error } = await supabase
      .from("tasks")
      .update({ task_definition: t.task_definition.replace(NUMBERED, "") })
      .eq("id", t.id);
    if (error) return error;
  }
  return null;
}
