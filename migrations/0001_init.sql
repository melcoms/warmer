-- One row per confirmed game. No IP address, exact time, exact location or player id.
CREATE TABLE games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week INTEGER NOT NULL, -- whole weeks since 1970
  city TEXT NOT NULL,
  isp INTEGER NOT NULL, -- internet provider's network number, 0 if unknown
  isp_name TEXT NOT NULL,
  miss_km INTEGER NOT NULL, -- how far the guess was from the city
  from_device INTEGER NOT NULL -- 1 if the device gave the city, 0 if it was typed or clicked
);
CREATE INDEX games_week ON games (week);

CREATE TABLE times (
  game INTEGER NOT NULL REFERENCES games (id) ON DELETE CASCADE,
  server TEXT NOT NULL,
  rtt_ms REAL NOT NULL,
  extra_km REAL NOT NULL,
  PRIMARY KEY (game, server)
) WITHOUT ROWID;

-- What the games taught us. isp 0 means all providers together.
CREATE TABLE learned (
  city TEXT NOT NULL,
  isp INTEGER NOT NULL,
  server TEXT NOT NULL,
  extra_km REAL NOT NULL,
  games INTEGER NOT NULL,
  PRIMARY KEY (city, isp, server)
) WITHOUT ROWID;
CREATE INDEX learned_isp ON learned (isp);
