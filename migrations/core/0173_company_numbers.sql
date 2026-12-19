-- Company numbers reported to the Business relay (MAIL_PROVIDER=rer). Reporting starts on its first run, so
-- history from before it is not sent as new; a fact gets a row only once the relay answered it for good.
CREATE TABLE nc_company_number_start(id INTEGER PRIMARY KEY CHECK(id=1),started_at INTEGER NOT NULL);
CREATE TABLE nc_company_number_reports(source TEXT PRIMARY KEY,http_status INTEGER NOT NULL,reported_at INTEGER NOT NULL);
