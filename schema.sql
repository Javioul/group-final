-- D1 database bound as DB. Holds the locked /scuba page.
-- Everything here is a hash or encrypted text. Deleting the row puts the page
-- back to its starting password, with the old checks gone.
CREATE TABLE IF NOT EXISTS vault (
  page  TEXT PRIMARY KEY,
  salt  TEXT NOT NULL,
  auth  TEXT NOT NULL,  -- hash of the sign in proof made from the password
  key   TEXT NOT NULL,  -- data key, encrypted with the password
  rauth TEXT NOT NULL,  -- same two for the recovery code
  rkey  TEXT NOT NULL,
  data  TEXT NOT NULL,  -- checks and dates, encrypted with the data key
  rev   INTEGER NOT NULL
);
