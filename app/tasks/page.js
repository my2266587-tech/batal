"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase, supabaseReady } from "@/lib/supabaseClient";
import SetupNotice from "@/components/SetupNotice";
import {
  ChevronDownIcon,
  DeleteIcon,
  DocumentIcon,
  EditIcon,
  IconButton,
} from "@/components/Icons";
import {
  formatCurrency,
  formatDate,
  parseDurationInputToMinutes,
  minutesToInputString,
  decimalHoursToInputString,
  formatMinutesHebrew,
  formatDecimalHoursAsHHMM,
} from "@/lib/format";
import VoiceButton from "@/components/VoiceButton";
import { storageSafeName } from "@/lib/patientDocuments";
import Collapsible from "@/components/Collapsible";
import { useUI } from "@/components/UIProvider";
import {
  todayLocal,
  isReasonableDate,
  BAD_DATE_MESSAGE,
  MIN_DATE,
  MAX_DATE,
} from "@/components/PatientExpenses";
import * as XLSX from "xlsx";

const MEETING_TYPES = ["פרונטלית", "טלפונית", "וידאו", "ביקור בית", "אחר"];
const STATUSES = ["פתוח", "בוצע", "בוטל"];
const PRIORITIES = ["רגילה", "גבוהה", "דחופה"];
const ATTENDANCE = ["נוכח", "לא נוכח", "ביטל", "דחה"];
const PAYMENT_STATUSES = ["לא שולם", "שולם חלקית", "שולם", "לא לחיוב"];
const REMINDER_OPTIONS = [
  { value: 1440, label: "יום לפני" },
  { value: 120, label: "שעתיים לפני" },
  { value: 60, label: "שעה לפני" },
  { value: 30, label: "30 דקות לפני" },
];

const emptyForm = {
  patient_id: "",
  date_gregorian: "",
  date_hebrew: "",
  start_time: "",
  end_time: "",
  hours: "",
  task_definition: "",
  meeting_details: "",
  meeting_type: "",
  travel: "",
  travel_payment: "",
  call_details: "",
  email_details: "",
  other_details: "",
  attendance: "",
  documents_url: "",
  total_before_discount: "",
  total_after_discount: "",
  priority: "רגילה",
  status: "פתוח",
  payment_status: "לא שולם",
  is_future: false,
  send_reminder: false,
  reminder_offset_minutes: "",
  rate_label: "", // empty = default rate
};

function calcHoursFromTimes(start, end) {
  if (!start || !end) return null;
  const sp = String(start).split(":").map(Number);
  const ep = String(end).split(":").map(Number);
  if (sp.length < 2 || ep.length < 2) return null;
  const [sh, sm] = sp;
  const [eh, em] = ep;
  if (![sh, sm, eh, em].every((n) => Number.isFinite(n))) return null;
  let startMin = sh * 60 + sm;
  let endMin = eh * 60 + em;
  if (endMin < startMin) endMin += 24 * 60; // overnight handling
  return (endMin - startMin) / 60;
}

// Convert a number to Hebrew gematria letters (e.g. 22 -> "כב", 786 -> "תשפו").
// For numbers >= 1000, the thousand is dropped (Hebrew years are millennium 6).
function _hebrewLetters(n) {
  if (n <= 0) return "";
  const ONES = ["", "א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט"];
  const TENS = ["", "י", "כ", "ל", "מ", "נ", "ס", "ע", "פ", "צ"];
  const HUNDREDS = ["", "ק", "ר", "ש", "ת", "תק", "תר", "תש", "תת", "תתק"];

  const num = n >= 1000 ? n % 1000 : n;
  let out = "";
  const h = Math.floor(num / 100);
  const remaining = num % 100;
  out += HUNDREDS[h] || "";

  if (remaining === 15) {
    out += "טו"; // avoid יה
  } else if (remaining === 16) {
    out += "טז"; // avoid יו
  } else {
    const t = Math.floor(remaining / 10);
    const o = remaining % 10;
    out += TENS[t] + ONES[o];
  }
  return out;
}

// Wrap letters with geresh (single letter) or gershayim (multi-letter).
function formatHebrewGematria(n) {
  const letters = _hebrewLetters(n);
  if (!letters) return "";
  if (letters.length === 1) return letters + "'";
  return letters.slice(0, -1) + '"' + letters.slice(-1);
}

function toHebrewDate(gregStr) {
  if (!gregStr) return "";
  const d = new Date(gregStr);
  if (isNaN(d.getTime())) return "";
  try {
    // Force Latin numerals so we can parse day/year as integers.
    const parts = new Intl.DateTimeFormat("he-u-ca-hebrew-nu-latn", {
      day: "numeric",
      month: "long",
      year: "numeric",
    }).formatToParts(d);

    let day = 0;
    let month = "";
    let year = 0;
    for (const p of parts) {
      if (p.type === "day") day = parseInt(p.value, 10);
      else if (p.type === "month") {
        let m = p.value;
        // Some Intl implementations prefix the month with "ב" (e.g., "באייר").
        if (m.startsWith("ב") && m.length > 2) m = m.slice(1);
        month = m;
      } else if (p.type === "year") year = parseInt(p.value, 10);
    }

    if (!day || !month || !year) return "";

    return `${formatHebrewGematria(day)} ${month} ${formatHebrewGematria(year)}`;
  } catch {
    return "";
  }
}

// formatHoursFriendly removed — using formatMinutesHebrew + formatDecimalHoursAsHHMM
// from @/lib/format for consistency with the new duration interpretation.

function toNumber(v) {
  if (v === "" || v === null || v === undefined) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function StatusBadge({ status }) {
  const map = {
    "פתוח": "badge-warning",
    "בוצע": "badge-success",
    "בוטל": "badge-neutral",
  };
  const cls = map[status] || "badge-neutral";
  return <span className={cls}>{status || "—"}</span>;
}

function PaymentBadge({ status, onClick }) {
  const map = {
    "שולם": "badge-success",
    "שולם חלקית": "badge-warning",
    "לא שולם": "badge-danger",
    "לא לחיוב": "badge-neutral",
  };
  const cls = map[status] || "badge-neutral";
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cls + " cursor-pointer hover:opacity-80 transition-opacity"}
        title="לחיצה כדי להחליף בין שולם / לא שולם"
      >
        {status || "—"}
      </button>
    );
  }
  return <span className={cls}>{status || "—"}</span>;
}

function PriorityBadge({ priority }) {
  const map = {
    "דחופה": "badge-danger",
    "גבוהה": "badge-warning",
    "רגילה": "badge-neutral",
  };
  const cls = map[priority] || "badge-neutral";
  return <span className={cls}>{priority || "רגילה"}</span>;
}

// Small tag marking tasks that were created through the phone (Yemot IVR).
function PhoneTag() {
  return (
    <span
      className="badge-neutral inline-flex items-center gap-1"
      title="נוצר דרך הטלפון"
    >
      📞 מהטלפון
    </span>
  );
}

function DetailField({ label, value }) {
  return (
    <div>
      <div className="text-xs text-ink-500 mb-0.5">{label}</div>
      <div className="text-sm text-ink-900">{value || "—"}</div>
    </div>
  );
}

function DetailBlock({ label, text }) {
  if (!text) return null;
  return (
    <div className="md:col-span-4">
      <div className="text-xs text-ink-500 mb-1.5">{label}</div>
      <div className="bg-white border border-line rounded-md p-3 text-sm whitespace-pre-wrap leading-6">
        {text}
      </div>
    </div>
  );
}

function TaskDetails({ task }) {
  const before = Number(task.total_before_discount) || 0;
  const after = Number(task.total_after_discount) || 0;
  return (
    <div className="p-6 space-y-5 border-t border-line">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <DetailField
          label="תאריך לועזי"
          value={formatDate(task.date_gregorian)}
        />
        <DetailField label="תאריך עברי" value={task.date_hebrew} />
        <DetailField
          label="משך"
          value={
            Number(task.hours) > 0
              ? formatMinutesHebrew(Math.round(Number(task.hours) * 60))
              : "—"
          }
        />
        <DetailField label="סוג פגישה" value={task.meeting_type} />
        <DetailField
          label="שעת התחלה"
          value={task.start_time ? String(task.start_time).slice(0, 5) : null}
        />
        <DetailField
          label="שעת סיום"
          value={task.end_time ? String(task.end_time).slice(0, 5) : null}
        />
        <DetailField label="נוכחות" value={task.attendance} />
        <DetailField label="נסיעות" value={task.travel} />
        <DetailField
          label="תשלום נסיעה"
          value={formatCurrency(task.travel_payment)}
        />
        <DetailField
          label="עדיפות"
          value={<PriorityBadge priority={task.priority} />}
        />
        <DetailField
          label="סטטוס פגישה"
          value={<StatusBadge status={task.status} />}
        />
        <DetailField
          label="סטטוס תשלום"
          value={<PaymentBadge status={task.payment_status} />}
        />
        <DetailField
          label="סה״כ לפני הנחה"
          value={formatCurrency(before)}
        />
        <DetailField
          label="סה״כ אחרי הנחה"
          value={formatCurrency(after)}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <DetailBlock label="הגדרת משימה" text={task.task_definition} />
        <DetailBlock label="פירוט פגישה" text={task.meeting_details} />
        <DetailBlock label="פירוט שיחה" text={task.call_details} />
        <DetailBlock label="פירוט מייל" text={task.email_details} />
        <DetailBlock label="פירוט אחר" text={task.other_details} />
      </div>

      {task.source === "phone" && (
        <div className="card p-4 border-sky-200 bg-sky-50 text-sm space-y-3">
          <div className="font-semibold text-sky-900 flex items-center gap-2">
            📞 משימה שנוצרה דרך הטלפון
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
            <DetailField
              label="מספר מתקשר"
              value={
                task.caller_phone ? (
                  <a
                    href={`tel:${task.caller_phone}`}
                    className="text-accent-700 hover:underline"
                  >
                    {task.caller_phone}
                  </a>
                ) : null
              }
            />
            {task.recording_url && (
              <div>
                <div className="text-xs text-ink-500 mb-0.5">הקלטה</div>
                <a
                  href={task.recording_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm text-accent-700 hover:underline font-medium"
                >
                  🎧 האזנה להקלטה
                </a>
              </div>
            )}
          </div>
          {task.transcription && (
            <DetailBlock label="תמלול" text={task.transcription} />
          )}
        </div>
      )}

      {task.is_future && (
        <div className="card p-4 border-sky-200 bg-sky-50 text-sm">
          <div className="font-semibold text-sky-900 mb-1">פגישה עתידית</div>
          <div className="text-sky-900">
            {task.send_reminder
              ? `תזכורת מתוכננת ${
                  task.reminder_offset_minutes
                    ? task.reminder_offset_minutes >= 1440
                      ? `${Math.round(task.reminder_offset_minutes / 1440)} ימים לפני`
                      : task.reminder_offset_minutes >= 60
                        ? `${Math.round(task.reminder_offset_minutes / 60)} שעות לפני`
                        : `${task.reminder_offset_minutes} דקות לפני`
                    : "(זמן לא הוגדר)"
                }`
              : "ללא תזכורת"}
          </div>
        </div>
      )}

      {task.documents_url && (
        <a
          href={task.documents_url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 text-sm text-accent-700 hover:underline font-medium"
        >
          <DocumentIcon className="w-4 h-4" />
          פתיחת מסמך מצורף
        </a>
      )}
    </div>
  );
}

export default function TasksPage() {
  const ui = useUI();
  const router = useRouter();
  // Opened from a patient card ("+ פגישה / משימה"): /tasks?new=1&patient=<id>
  // — start the form with that patient and go back to the card after saving.
  const urlHandledRef = useRef(false);
  const [returnTo, setReturnTo] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [patients, setPatients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const [hebrewManual, setHebrewManual] = useState(false);
  // Old tasks that still carry travel / travel_payment keep those fields
  // editable; new travel goes through the patient card instead.
  const [legacyTravel, setLegacyTravel] = useState(false);

  // filters
  const [filterPatient, setFilterPatient] = useState("");
  const [filterMeetingType, setFilterMeetingType] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [filterDateFrom, setFilterDateFrom] = useState("");
  const [filterDateTo, setFilterDateTo] = useState("");
  const [searchTerm, setSearchTerm] = useState("");

  async function load() {
    if (!supabaseReady) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const [tRes, pRes] = await Promise.all([
      supabase
        .from("tasks")
        .select("*")
        // Primary sort: most recently CREATED task first — so a task just
        // added by the user always appears at the top of the list.
        // Secondary: by meeting date / start time, both desc.
        .order("created_at", { ascending: false })
        .order("date_gregorian", { ascending: false, nullsFirst: false })
        .order("start_time", { ascending: false, nullsFirst: false }),
      supabase
        .from("patients")
        .select(
          "id, full_name, status, treatment_type, hourly_rate, hourly_rate_discounted, extra_rates",
        )
        .order("full_name"),
    ]);
    if (tRes.error) setError(tRes.error.message);
    if (pRes.error) setError(pRes.error.message);
    setTasks(tRes.data || []);
    setPatients(pRes.data || []);
    setLoading(false);

    if (!urlHandledRef.current) {
      urlHandledRef.current = true;
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("new") === "1") {
        const pid = sp.get("patient") || "";
        const known = (pRes.data || []).some((x) => x.id === pid);
        const today = todayLocal();
        setForm({
          ...emptyForm,
          patient_id: known ? pid : "",
          date_gregorian: today,
          date_hebrew: toHebrewDate(today),
        });
        setEditingId(null);
        setHebrewManual(false);
        setFormOpen(true);
        if (known) setReturnTo(`/patients/${pid}`);
      }
    }
  }

  useEffect(() => {
    load();
  }, []);

  function getRateForPatient(patient, rateLabel) {
    if (!patient) return null;
    // Picked an explicit extra rate by label?
    if (rateLabel && rateLabel !== "__default__") {
      const found = (patient.extra_rates || []).find(
        (r) => String(r.label) === String(rateLabel),
      );
      if (found && Number.isFinite(Number(found.rate))) {
        const r = Number(found.rate);
        return { before: r, after: r }; // extra rates have no separate discount
      }
    }
    // Default: patient's hourly_rate (+ optional discount)
    const rate = Number(patient.hourly_rate);
    if (!Number.isFinite(rate)) return null;
    const rateDisc =
      patient.hourly_rate_discounted != null &&
      patient.hourly_rate_discounted !== ""
        ? Number(patient.hourly_rate_discounted)
        : rate;
    return { before: rate, after: Number.isFinite(rateDisc) ? rateDisc : rate };
  }

  function computeTotals(patientId, hoursVal, rateLabel) {
    const p = patients.find((x) => x.id === patientId);
    // Parse duration from the typed STRING using new rules + legacy 0.50.
    const minutes = parseDurationInputToMinutes(hoursVal);
    if (!p || minutes === null) return null;
    const h = minutes / 60;
    const r = getRateForPatient(p, rateLabel);
    if (!r) return null;
    return {
      before: (h * r.before).toFixed(2),
      after: (h * r.after).toFixed(2),
    };
  }

  function update(field, value) {
    setForm((f) => {
      const next = { ...f, [field]: value };

      // Auto-fill Hebrew date from gregorian (unless user edited it manually)
      if (field === "date_gregorian" && !hebrewManual) {
        next.date_hebrew = value ? toHebrewDate(value) : "";
      }

      // Auto-calc hours when start_time / end_time change. Result is a
      // STRING in the new canonical form (e.g. "0.30", "1.30") so it
      // parses correctly with the new rules.
      if (field === "start_time" || field === "end_time") {
        const calc = calcHoursFromTimes(
          field === "start_time" ? value : next.start_time,
          field === "end_time" ? value : next.end_time,
        );
        if (calc !== null) {
          const mins = Math.round(calc * 60);
          next.hours = minutesToInputString(mins);
        }
      }

      // When switching patient — reset rate_label to default
      if (field === "patient_id") {
        next.rate_label = "";
      }

      // Recompute totals when patient_id / hours / time / rate changes
      if (
        field === "patient_id" ||
        field === "hours" ||
        field === "start_time" ||
        field === "end_time" ||
        field === "rate_label"
      ) {
        const totals = computeTotals(
          field === "patient_id" ? value : next.patient_id,
          field === "hours" ? value : next.hours,
          field === "rate_label" ? value : next.rate_label,
        );
        if (totals) {
          next.total_before_discount = totals.before;
          next.total_after_discount = totals.after;
        }
      }

      return next;
    });
    if (field === "date_hebrew") {
      setHebrewManual(true);
    }
  }

  function resetForm() {
    setLegacyTravel(false);
    setForm(emptyForm);
    setEditingId(null);
  }

  function openAddForm() {
    resetForm();
    const today = todayLocal();
    setForm({ ...emptyForm, date_gregorian: today, date_hebrew: toHebrewDate(today) });
    setError("");
    setFormOpen(true);
    setHebrewManual(false);
  }

  function closeForm() {
    if (returnTo) {
      router.push(returnTo);
      return;
    }
    setFormOpen(false);
    resetForm();
    setError("");
    setHebrewManual(false);
  }

  function startEdit(t) {
    setEditingId(t.id);
    setLegacyTravel(Boolean(t.travel || Number(t.travel_payment) > 0));
    setForm({
      patient_id: t.patient_id || "",
      date_gregorian: t.date_gregorian || "",
      date_hebrew: t.date_hebrew || "",
      start_time: t.start_time ? String(t.start_time).slice(0, 5) : "",
      end_time: t.end_time ? String(t.end_time).slice(0, 5) : "",
      // Convert stored decimal hours to canonical input string. Existing 0.50
      // (legacy half hour) becomes "0.30" — same 30 minutes by the new rules.
      hours: t.hours != null && t.hours !== "" ? decimalHoursToInputString(t.hours) : "",
      task_definition: t.task_definition || "",
      meeting_details: t.meeting_details || "",
      meeting_type: t.meeting_type || "",
      travel: t.travel || "",
      travel_payment: t.travel_payment ?? "",
      call_details: t.call_details || "",
      email_details: t.email_details || "",
      other_details: t.other_details || "",
      attendance: t.attendance || "",
      documents_url: t.documents_url || "",
      total_before_discount: t.total_before_discount ?? "",
      total_after_discount: t.total_after_discount ?? "",
      priority: t.priority || "רגילה",
      status: t.status || "פתוח",
      payment_status: t.payment_status || "לא שולם",
      is_future: !!t.is_future,
      send_reminder: !!t.send_reminder,
      reminder_offset_minutes: t.reminder_offset_minutes ?? "",
      rate_label: t.rate_label || "",
    });
    setFormOpen(true);
    setHebrewManual(!!t.date_hebrew);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function handleUpload(file) {
    if (!file) return null;
    const path = `tasks/${Date.now()}_${storageSafeName(file.name)}`;
    const { data, error } = await supabase.storage
      .from("documents")
      .upload(path, file, { upsert: false });
    if (error) {
      setError("העלאת קובץ נכשלה: " + error.message);
      return null;
    }
    const { data: pub } = supabase.storage
      .from("documents")
      .getPublicUrl(data.path);
    return pub?.publicUrl || null;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    if (!isReasonableDate(form.date_gregorian)) {
      setError(BAD_DATE_MESSAGE);
      return;
    }
    setSaving(true);

    const payload = {
      patient_id: form.patient_id || null,
      date_gregorian: form.date_gregorian || null,
      date_hebrew: form.date_hebrew || null,
      start_time: form.start_time || null,
      end_time: form.end_time || null,
      // Parse the typed string with new rules (and 0.50 legacy exception),
      // then store as decimal hours (rounded to 2 decimal places to fit the
      // numeric(6,2) column). Existing behavior preserved for legacy values.
      hours: (function () {
        const mins = parseDurationInputToMinutes(form.hours);
        if (mins === null) return toNumber(form.hours);
        return Math.round((mins / 60) * 100) / 100;
      })(),
      task_definition: form.task_definition || null,
      meeting_details: form.meeting_details || null,
      meeting_type: form.meeting_type || null,
      travel: form.travel || null,
      travel_payment: toNumber(form.travel_payment),
      call_details: form.call_details || null,
      email_details: form.email_details || null,
      other_details: form.other_details || null,
      attendance: form.attendance || null,
      documents_url: form.documents_url || null,
      total_before_discount: toNumber(form.total_before_discount),
      total_after_discount: toNumber(form.total_after_discount),
      priority: form.priority || "רגילה",
      status: form.status || "פתוח",
      payment_status: form.payment_status || "לא שולם",
      is_future: !!form.is_future,
      send_reminder: !!form.send_reminder,
      reminder_offset_minutes:
        form.reminder_offset_minutes === ""
          ? null
          : Number(form.reminder_offset_minutes),
      rate_label: form.rate_label || null,
    };

    let res;
    if (editingId) {
      res = await supabase.from("tasks").update(payload).eq("id", editingId);
    } else {
      res = await supabase.from("tasks").insert([payload]);
    }
    if (res.error) setError("השמירה נכשלה: " + res.error.message);
    setSaving(false);
    if (!res.error) {
      ui.toast(editingId ? "המשימה עודכנה" : "המשימה נשמרה");
      if (returnTo) {
        router.push(returnTo);
        return;
      }
      closeForm();
      load();
    }
  }

  async function handleDelete(id) {
    const ok = await ui.confirm({ title: "למחוק את המשימה?", confirmText: "מחיקה", danger: true });
    if (!ok) return;
    const { data, error } = await supabase.from("tasks").delete().eq("id", id).select("id");
    if (error || !data?.length) {
      ui.toast("המחיקה נכשלה" + (error?.message ? ": " + error.message : ""), "error");
      return;
    }
    ui.toast("המשימה נמחקה");
    load();
  }

  async function togglePaymentStatus(task) {
    const current = task.payment_status || "לא שולם";
    const isPaid = current === "שולם" || current === "לא לחיוב";
    const newStatus = isPaid ? "לא שולם" : "שולם";
    const ok = await ui.confirm({
      title: newStatus === "שולם" ? "לסמן כשולם?" : "לסמן כלא שולם?",
      confirmText: newStatus === "שולם" ? "כן, שולם" : "כן, לא שולם",
    });
    if (!ok) return;
    // Keep paid_amount in step with the status (same as the patient card),
    // so the patient's "שולם" / "פתוח לתשלום" totals stay correct.
    const { error: updErr } = await supabase
      .from("tasks")
      .update({
        payment_status: newStatus,
        paid_amount: newStatus === "שולם" ? Number(task.total_after_discount) || 0 : 0,
      })
      .eq("id", task.id);
    if (updErr) {
      console.error("[toggle payment]", updErr.code);
      ui.toast("העדכון נכשל: " + (updErr.message || ""), "error");
      return;
    }
    ui.toast(newStatus === "שולם" ? "סומן כשולם" : "סומן כלא שולם");
    load();
  }

  function buildExportRows() {
    return filtered.map((t) => ({
      "תאריך לועזי": t.date_gregorian
        ? formatDate(t.date_gregorian)
        : "",
      "תאריך עברי": t.date_hebrew || "",
      "מטופל": patientNameById[t.patient_id] || "",
      "סוג פגישה": t.meeting_type || "",
      "שעת התחלה": t.start_time ? String(t.start_time).slice(0, 5) : "",
      "שעת סיום": t.end_time ? String(t.end_time).slice(0, 5) : "",
      "שעות": Number(t.hours || 0).toFixed(2),
      "סוג חיוב": t.rate_label || "ברירת מחדל",
      "הגדרת משימה": t.task_definition || "",
      "פירוט פגישה": t.meeting_details || "",
      "פירוט שיחה": t.call_details || "",
      "פירוט מייל": t.email_details || "",
      "פירוט אחר": t.other_details || "",
      "נסיעות": t.travel || "",
      "תשלום נסיעה": Number(t.travel_payment || 0).toFixed(2),
      "נוכחות": t.attendance || "",
      'סה"כ לפני הנחה': Number(t.total_before_discount || 0).toFixed(2),
      'סה"כ אחרי הנחה': Number(t.total_after_discount || 0).toFixed(2),
      "סטטוס פגישה": t.status || "",
      "סטטוס תשלום": t.payment_status || "",
    }));
  }

  function exportToExcel() {
    if (filtered.length === 0) {
      ui.alert("אין שורות לייצוא.");
      return;
    }
    const rows = buildExportRows();
    const ws = XLSX.utils.json_to_sheet(rows);
    // Set reasonable column widths
    const headers = Object.keys(rows[0] || {});
    ws["!cols"] = headers.map((h) => ({ wch: Math.max(12, Math.min(40, h.length + 8)) }));
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, "משימות");
    const today = formatDate(new Date()).replace(/\//g, "-");
    XLSX.writeFile(wb, `משימות_${today}.xlsx`);
  }

  function exportToPDF() {
    if (filtered.length === 0) {
      ui.alert("אין שורות לייצוא.");
      return;
    }
    const rows = buildExportRows();
    const today = formatDate(new Date());

    // Summary totals for the printed page
    let totalHours = 0,
      totalAfter = 0,
      totalBefore = 0;
    filtered.forEach((t) => {
      totalHours += Number(t.hours) || 0;
      totalAfter += Number(t.total_after_discount) || 0;
      totalBefore += Number(t.total_before_discount) || 0;
    });

    const headersForPdf = [
      "תאריך",
      "מטופל",
      "סוג פגישה",
      "שעות",
      "משימה",
      "תשלום",
      "סטטוס תשלום",
    ];

    const escape = (s) =>
      String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    const bodyHtml = filtered
      .map((t) => {
        const cells = [
          formatDate(t.date_gregorian) || "—",
          patientNameById[t.patient_id] || "—",
          t.meeting_type || "—",
          Number(t.hours || 0).toFixed(2),
          (t.task_definition || "").slice(0, 100),
          formatCurrency(t.total_after_discount),
          t.payment_status || "—",
        ];
        return `<tr>${cells.map((c) => `<td>${escape(c)}</td>`).join("")}</tr>`;
      })
      .join("");

    const html = `<!DOCTYPE html>
<html dir="rtl" lang="he">
<head>
  <meta charset="utf-8" />
  <title>משימות ${today}</title>
  <style>
    @page { size: A4 landscape; margin: 16mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Heebo", "Arial Hebrew", Arial, sans-serif;
      direction: rtl;
      color: #1f2937;
      font-size: 11pt;
      margin: 0;
      padding: 24px;
    }
    h1 { font-size: 18pt; margin: 0 0 4px 0; }
    .meta { color: #64748b; font-size: 10pt; margin-bottom: 16px; }
    .summary {
      display: flex;
      gap: 24px;
      padding: 12px 16px;
      background: #F8FAFC;
      border: 1px solid #E2E8F0;
      border-radius: 8px;
      margin-bottom: 16px;
      font-size: 10pt;
    }
    .summary div { display: flex; flex-direction: column; gap: 2px; }
    .summary .label { color: #64748b; }
    .summary .value { font-weight: bold; font-size: 12pt; }
    table { width: 100%; border-collapse: collapse; font-size: 10pt; }
    th, td {
      padding: 8px 10px;
      text-align: right;
      border-bottom: 1px solid #E2E8F0;
      vertical-align: top;
    }
    th { background: #F1F5F9; font-weight: 600; border-bottom: 2px solid #CBD5E1; }
    tr:nth-child(even) td { background: #FAFBFC; }
    .footer { margin-top: 20px; font-size: 9pt; color: #94a3b8; text-align: center; }
    @media print {
      body { padding: 0; }
      .no-print { display: none; }
    }
    .no-print {
      position: fixed;
      top: 12px;
      left: 12px;
      background: #E96A32;
      color: white;
      border: none;
      border-radius: 6px;
      padding: 8px 14px;
      cursor: pointer;
      font-family: inherit;
      font-size: 11pt;
    }
  </style>
</head>
<body>
  <button class="no-print" onclick="window.print()">הדפסה / שמירה כ-PDF</button>
  <h1>משימות ופגישות</h1>
  <div class="meta">הופק בתאריך ${today} · ${rows.length} משימות</div>
  <div class="summary">
    <div><span class="label">סך שעות</span><span class="value">${totalHours.toFixed(2)}</span></div>
    <div><span class="label">סה"כ לפני הנחה</span><span class="value">${escape(formatCurrency(totalBefore))}</span></div>
    <div><span class="label">סה"כ אחרי הנחה</span><span class="value">${escape(formatCurrency(totalAfter))}</span></div>
  </div>
  <table>
    <thead>
      <tr>${headersForPdf.map((h) => `<th>${escape(h)}</th>`).join("")}</tr>
    </thead>
    <tbody>${bodyHtml}</tbody>
  </table>
  <div class="footer">בט"ל — מערכת ניהול משימות</div>
  <script>setTimeout(() => window.print(), 300);</script>
</body>
</html>`;

    const win = window.open("", "_blank");
    if (!win) {
      ui.alert("הדפדפן חסם את פתיחת הדף. יש לאשר חלונות קופצים לאתר הזה ולנסות שוב.");
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
  }

  const patientNameById = useMemo(() => {
    const m = {};
    patients.forEach((p) => (m[p.id] = p.full_name));
    return m;
  }, [patients]);

  const hasExtraDetails = Boolean(
    form.meeting_details ||
      form.attendance ||
      form.travel ||
      Number(form.travel_payment) > 0 ||
      form.call_details ||
      form.email_details ||
      form.other_details ||
      form.documents_url ||
      form.is_future ||
      (form.priority && form.priority !== "רגילה") ||
      (form.status && form.status !== "פתוח") ||
      (form.payment_status && form.payment_status !== "לא שולם"),
  );

  const selectedPatient = useMemo(
    () => patients.find((p) => p.id === form.patient_id) || null,
    [patients, form.patient_id],
  );

  const activePatientsCount = useMemo(
    () => patients.filter((p) => (p.status || "פעיל") === "פעיל").length,
    [patients],
  );

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return tasks.filter((t) => {
      if (filterPatient && t.patient_id !== filterPatient) return false;
      if (filterMeetingType && t.meeting_type !== filterMeetingType)
        return false;
      if (filterStatus && t.status !== filterStatus) return false;
      if (filterDateFrom && (!t.date_gregorian || t.date_gregorian < filterDateFrom))
        return false;
      if (filterDateTo && (!t.date_gregorian || t.date_gregorian > filterDateTo))
        return false;
      if (q) {
        const patientName = patientNameById[t.patient_id] || "";
        const hay = [
          patientName,
          t.task_definition,
          t.meeting_type,
          t.meeting_details,
          t.call_details,
          t.email_details,
          t.other_details,
          t.attendance,
          t.travel,
          t.status,
          t.payment_status,
          t.date_hebrew,
          t.rate_label,
        ]
          .map((v) => String(v || "").toLowerCase())
          .join(" ");
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, filterPatient, filterMeetingType, filterStatus, filterDateFrom, filterDateTo, searchTerm, patientNameById]);

  const totals = useMemo(() => {
    let hours = 0,
      travel = 0,
      sumBefore = 0,
      sumAfter = 0;
    filtered.forEach((t) => {
      hours += Number(t.hours) || 0;
      travel += Number(t.travel_payment) || 0;
      sumBefore += Number(t.total_before_discount) || 0;
      sumAfter += Number(t.total_after_discount) || 0;
    });
    return { hours, travel, sumBefore, sumAfter };
  }, [filtered]);

  if (!supabaseReady) {
    return (
      <div className="space-y-6">
        <h1 className="page-title">משימות</h1>
        <SetupNotice />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">משימות</h1>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <input
            type="search"
            placeholder="חיפוש..."
            className="input md:max-w-xs"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
          <span className="text-sm text-ink-500">
            {searchTerm || filterPatient || filterStatus || filterMeetingType || filterDateFrom || filterDateTo
              ? `${filtered.length}/${tasks.length}`
              : `סה״כ: ${filtered.length}`}
          </span>
          {!formOpen && (
            <>
              <button
                type="button"
                className="btn-ghost"
                onClick={exportToExcel}
                title="ייצוא לקובץ Excel"
              >
                ⬇ Excel
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={exportToPDF}
                title="ייצוא ל-PDF / הדפסה"
              >
                ⬇ PDF
              </button>
              <button type="button" className="btn-primary min-h-[44px] px-6 text-base" onClick={openAddForm}>
                + משימה חדשה
              </button>
            </>
          )}
        </div>
      </header>

      {formOpen && (
      <form onSubmit={handleSubmit} className="card p-6 space-y-5">
        <h2 className="section-title">
          {editingId ? "עריכת משימה" : "משימה חדשה"}
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div>
            <label className="label">מטופל</label>
            <select
              className="input"
              value={form.patient_id}
              onChange={(e) => update("patient_id", e.target.value)}
            >
              <option value="">— בחר —</option>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">תאריך</label>
            <input
              type="date"
              className="input"
              min={MIN_DATE}
              max={MAX_DATE}
              value={form.date_gregorian}
              onChange={(e) => update("date_gregorian", e.target.value)}
            />
            {form.date_hebrew && (
              <p className="text-sm text-ink-500 mt-1">{form.date_hebrew}</p>
            )}
          </div>
          <div>
            <label className="label">סוג פגישה</label>
            <select
              className="input"
              value={form.meeting_type}
              onChange={(e) => update("meeting_type", e.target.value)}
            >
              <option value="">— בחר —</option>
              {MEETING_TYPES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">שעת התחלה</label>
            <input
              type="time"
              className="input"
              value={form.start_time}
              onChange={(e) => update("start_time", e.target.value)}
            />
          </div>
          <div>
            <label className="label">שעת סיום</label>
            <input
              type="time"
              className="input"
              value={form.end_time}
              onChange={(e) => update("end_time", e.target.value)}
            />
          </div>
          <div>
            <label className="label">משך (שעות)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              className="input"
              placeholder="לדוגמה: 1.5 או 0.33"
              value={form.hours}
              onChange={(e) => update("hours", e.target.value)}
            />
            {(() => {
              const mins = parseDurationInputToMinutes(form.hours);
              if (mins === null || mins <= 0) return null;
              return (
                <p className="text-xs text-ink-700 mt-1 font-medium">
                  {formatMinutesHebrew(mins)}
                </p>
              );
            })()}
            {selectedPatient && (
              <p className="text-xs text-ink-500 mt-1">
                {selectedPatient.treatment_type
                  ? `${selectedPatient.treatment_type} · `
                  : ""}
                תעריף: {selectedPatient.hourly_rate != null
                  ? formatCurrency(selectedPatient.hourly_rate)
                  : "—"}
                {selectedPatient.hourly_rate_discounted != null
                  ? ` · אחרי הנחה: ${formatCurrency(
                      selectedPatient.hourly_rate_discounted,
                    )}`
                  : ""}
              </p>
            )}
          </div>
          {(selectedPatient?.extra_rates || []).length > 0 && (
            <div>
              <label className="label">סוג חיוב</label>
              <select
                className="input"
                value={form.rate_label}
                onChange={(e) => update("rate_label", e.target.value)}
                disabled={!selectedPatient}
              >
                <option value="">
                  {selectedPatient
                    ? `ברירת מחדל${selectedPatient.hourly_rate != null ? ` (${formatCurrency(selectedPatient.hourly_rate)})` : ""}`
                    : "— בחרי מטופל קודם —"}
                </option>
                {(selectedPatient?.extra_rates || []).map((r, i) => (
                  <option key={i} value={r.label}>
                    {r.label} ({formatCurrency(r.rate)})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="label">סכום לתשלום (₪)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              className="input"
              value={form.total_after_discount}
              onChange={(e) => update("total_after_discount", e.target.value)}
            />
          </div>
          <div className="md:col-span-3">
            <div className="flex items-center gap-2 mb-1">
              <label className="label mb-0">מה נעשה?</label>
              <VoiceButton
                getBaseText={() => form.task_definition}
                onTranscript={(t) => update("task_definition", t)}
              />
            </div>
            <textarea
              className="input min-h-[100px] whitespace-pre-wrap"
              value={form.task_definition}
              onChange={(e) => update("task_definition", e.target.value)}
            />
          </div>
        </div>

        <details
          key={editingId || "new"}
          className="collapsible rounded-xl border border-line"
          open={Boolean(editingId && hasExtraDetails) || undefined}
        >
          <summary className="flex items-center justify-between gap-3 px-4 min-h-[52px] cursor-pointer select-none text-base font-semibold text-ink-700 hover:bg-surface-subtle rounded-xl">
            עוד פרטים (לא חובה)
            <ChevronDownIcon className="collapsible-chevron w-5 h-5 text-ink-500 transition-transform" />
          </summary>
          <div className="p-4 border-t border-line space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <div className="md:col-span-3">
                <div className="flex items-center gap-2 mb-1">
                  <label className="label mb-0">פירוט פגישה</label>
                  <VoiceButton
                    getBaseText={() => form.meeting_details}
                    onTranscript={(t) => update("meeting_details", t)}
                  />
                </div>
                <textarea
                  className="input min-h-[120px] whitespace-pre-wrap"
                  value={form.meeting_details}
                  onChange={(e) => update("meeting_details", e.target.value)}
                />
              </div>
              <div>
                <label className="label">נוכחות</label>
                <select
                  className="input"
                  value={form.attendance}
                  onChange={(e) => update("attendance", e.target.value)}
                >
                  <option value="">— בחר —</option>
                  {ATTENDANCE.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">סטטוס פגישה</label>
                <select
                  className="input"
                  value={form.status}
                  onChange={(e) => update("status", e.target.value)}
                >
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">סטטוס תשלום</label>
                <select
                  className="input"
                  value={form.payment_status}
                  onChange={(e) => update("payment_status", e.target.value)}
                >
                  {PAYMENT_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">עדיפות</label>
                <select
                  className="input"
                  value={form.priority}
                  onChange={(e) => update("priority", e.target.value)}
                >
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              {/* Travel is recorded from the patient card ("+ נסיעה / הוצאה").
                  These old fields only show on tasks that already have them. */}
              {legacyTravel && (
                <>
                <div>
                  <label className="label">נסיעות</label>
                  <input
                    className="input"
                    value={form.travel}
                    onChange={(e) => update("travel", e.target.value)}
                  />
                </div>
                <div>
                  <label className="label">תשלום נסיעה (₪)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className="input"
                    value={form.travel_payment}
                    onChange={(e) => update("travel_payment", e.target.value)}
                  />
                </div>
                </>
              )}
              <div>
                <label className="label">סכום לפני הנחה (₪)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="input"
                  value={form.total_before_discount}
                  onChange={(e) => update("total_before_discount", e.target.value)}
                />
              </div>
              <div>
                <label className="label">תאריך עברי (מתמלא לבד)</label>
                <input
                  className="input"
                  placeholder="לדוגמה: כ״ז ניסן ה׳תשפ״ה"
                  value={form.date_hebrew}
                  onChange={(e) => update("date_hebrew", e.target.value)}
                />
              </div>
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <label className="label mb-0">פירוט שיחה</label>
                  <VoiceButton
                    getBaseText={() => form.call_details}
                    onTranscript={(t) => update("call_details", t)}
                  />
                </div>
                <textarea
                  className="input min-h-[120px] whitespace-pre-wrap"
                  value={form.call_details}
                  onChange={(e) => update("call_details", e.target.value)}
                />
              </div>
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <label className="label mb-0">פירוט מייל</label>
                  <VoiceButton
                    getBaseText={() => form.email_details}
                    onTranscript={(t) => update("email_details", t)}
                  />
                </div>
                <textarea
                  className="input min-h-[120px] whitespace-pre-wrap"
                  value={form.email_details}
                  onChange={(e) => update("email_details", e.target.value)}
                />
              </div>
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <label className="label mb-0">פירוט אחר</label>
                  <VoiceButton
                    getBaseText={() => form.other_details}
                    onTranscript={(t) => update("other_details", t)}
                  />
                </div>
                <textarea
                  className="input min-h-[120px] whitespace-pre-wrap"
                  value={form.other_details}
                  onChange={(e) => update("other_details", e.target.value)}
                />
              </div>
              <div className="md:col-span-3">
                <label className="label">מסמך — קישור או קובץ</label>
                <div className="flex flex-col md:flex-row gap-3">
                  <input
                    className="input flex-1"
                    placeholder="קישור (לא חובה)"
                    value={form.documents_url}
                    onChange={(e) => update("documents_url", e.target.value)}
                  />
                  <input
                    type="file"
                    className="text-sm"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const url = await handleUpload(f);
                      if (url) update("documents_url", url);
                    }}
                  />
                </div>
              </div>
            </div>
            <div className="border-t border-line pt-5 space-y-3">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.is_future}
                  onChange={(e) => update("is_future", e.target.checked)}
                />
                <span className="text-sm font-medium text-ink-900">
                  פגישה עתידית
                </span>
              </label>

              {form.is_future && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pr-6">
                  <label className="flex items-center gap-2 md:col-span-1">
                    <input
                      type="checkbox"
                      checked={form.send_reminder}
                      onChange={(e) =>
                        update("send_reminder", e.target.checked)
                      }
                    />
                    <span className="text-sm text-ink-900">שלח תזכורת במייל</span>
                  </label>
                  {form.send_reminder && (
                    <div className="md:col-span-2">
                      <label className="label">מתי לשלוח</label>
                      <select
                        className="input"
                        value={form.reminder_offset_minutes}
                        onChange={(e) =>
                          update("reminder_offset_minutes", e.target.value)
                        }
                      >
                        <option value="">— בחרי —</option>
                        {REMINDER_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <p className="text-xs text-ink-500 mt-1">
                        שליחה אמיתית עוד לא מחוברת — הערכים נשמרים בלבד.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </details>

        {error && <p className="text-red-700 text-sm">{error}</p>}

        <div className="flex gap-3">
          <button type="submit" className="btn-primary min-h-[44px] px-8 text-base" disabled={saving}>
            {saving ? "שומר..." : "שמירה"}
          </button>
          <button type="button" className="btn-ghost min-h-[44px]" onClick={closeForm}>
            ביטול
          </button>
        </div>
      </form>
      )}

      <Collapsible title="סינון">
        <div className="p-5 grid grid-cols-2 md:grid-cols-5 gap-4">
          <div>
            <label className="label">מטופל</label>
            <select
              className="input"
              value={filterPatient}
              onChange={(e) => setFilterPatient(e.target.value)}
            >
              <option value="">הכל</option>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">סוג פגישה</label>
            <select
              className="input"
              value={filterMeetingType}
              onChange={(e) => setFilterMeetingType(e.target.value)}
            >
              <option value="">הכל</option>
              {MEETING_TYPES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">סטטוס</label>
            <select
              className="input"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
            >
              <option value="">הכל</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">מתאריך</label>
            <input
              type="date"
              className="input"
              value={filterDateFrom}
              onChange={(e) => setFilterDateFrom(e.target.value)}
            />
          </div>
          <div>
            <label className="label">עד תאריך</label>
            <input
              type="date"
              className="input"
              value={filterDateTo}
              onChange={(e) => setFilterDateTo(e.target.value)}
            />
          </div>
        </div>
      </Collapsible>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="stat-card">
          <div className="stat-label">סך שעות</div>
          <div className="stat-value">{formatDecimalHoursAsHHMM(totals.hours)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">משימות / פגישות</div>
          <div className="stat-value">{filtered.length}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">מטופלות פעילות</div>
          <div className="stat-value">{activePatientsCount}</div>
        </div>
      </div>

      <div className="card overflow-x-auto">
        <table className="table-base">
          <thead>
            <tr>
              <th className="w-8"></th>
              <th>תאריך</th>
              <th>מטופל</th>
              <th>משימה</th>
              <th>סוג פגישה</th>
              <th>שעות</th>
              <th>תשלום</th>
              <th>סטטוס תשלום</th>
              <th>סטטוס</th>
              <th className="w-24"></th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={10} className="text-center text-ink-500 py-6">
                  טוען...
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={10} className="text-center text-ink-500 py-6">
                  אין משימות להצגה
                </td>
              </tr>
            ) : (
              filtered.map((t) => {
                const isExpanded = expandedId === t.id;
                return (
                  <Fragment key={t.id}>
                    <tr
                      onClick={() =>
                        setExpandedId(isExpanded ? null : t.id)
                      }
                      className="cursor-pointer"
                    >
                      <td className="text-center">
                        <ChevronDownIcon
                          className={
                            "w-4 h-4 text-ink-400 transition-transform inline-block " +
                            (isExpanded ? "rotate-180" : "")
                          }
                        />
                      </td>
                      <td
                        className="whitespace-nowrap text-accent-700 hover:bg-accent-50 hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          startEdit(t);
                        }}
                        title="לחיצה לעריכת המשימה"
                      >
                        {formatDate(t.date_gregorian)}
                        {t.date_hebrew && (
                          <div className="text-xs text-ink-500">
                            {t.date_hebrew}
                          </div>
                        )}
                      </td>
                      <td className="font-medium">
                        <div className="flex flex-col gap-1 items-start">
                          <span>{patientNameById[t.patient_id] || "—"}</span>
                          {t.source === "phone" && <PhoneTag />}
                        </div>
                      </td>
                      <td className="max-w-xs">
                        <div className="line-clamp-2 text-sm whitespace-pre-wrap">
                          {t.task_definition || "—"}
                        </div>
                        {t.priority && t.priority !== "רגילה" && (
                          <div className="mt-1">
                            <PriorityBadge priority={t.priority} />
                          </div>
                        )}
                      </td>
                      <td>{t.meeting_type || "—"}</td>
                      <td>{formatDecimalHoursAsHHMM(t.hours)}</td>
                      <td className="font-semibold">
                        {formatCurrency(t.total_after_discount)}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <PaymentBadge
                          status={t.payment_status}
                          onClick={() => togglePaymentStatus(t)}
                        />
                      </td>
                      <td>
                        <StatusBadge status={t.status} />
                      </td>
                      <td>
                        <div
                          className="flex gap-1 justify-end"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <IconButton
                            variant="edit"
                            title="עריכה"
                            onClick={() => startEdit(t)}
                          >
                            <EditIcon />
                          </IconButton>
                          <IconButton
                            variant="delete"
                            title="מחיקה"
                            onClick={() => handleDelete(t.id)}
                          >
                            <DeleteIcon />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr>
                        <td colSpan={9} className="bg-surface-subtle p-0">
                          <TaskDetails task={t} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
