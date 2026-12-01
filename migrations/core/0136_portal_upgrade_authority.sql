-- A live merchant approval enables upgrades for one policy revision.
CREATE TABLE nc_portal_upgrade_authority (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 revision INTEGER NOT NULL
);
