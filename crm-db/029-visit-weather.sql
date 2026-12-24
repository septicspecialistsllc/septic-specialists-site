-- Weather notes in the job diary (worker/weather.js): the start time the forecast was recorded for, and when the check-in reading was taken.
ALTER TABLE crm_visits ADD COLUMN wx_forecast_for TEXT;
ALTER TABLE crm_visits ADD COLUMN wx_checkin_at TEXT;
