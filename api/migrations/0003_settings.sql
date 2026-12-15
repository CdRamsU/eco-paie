-- A password handed over by an administrator must be replaced by its owner, so the log names the right person.
ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;
GRANT DELETE ON departments TO eco_paie_app; -- only unused ones: staff references them
