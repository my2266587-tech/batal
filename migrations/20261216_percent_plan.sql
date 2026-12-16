-- תוכנית 12% חודשית (24 חודשים) — הגדרות התוכנית נשמרות על המטופל:
-- { "start": "2026-12", "months": 24, "amount": 960, "percent": 12, "income": 8000 }
-- (ראו lib/percentPlan.js). בטוח להרצה חוזרת.
alter table patients add column if not exists percent_plan jsonb;
