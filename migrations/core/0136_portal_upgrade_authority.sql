-- Request-only policies and restored policy history do not authorize upgrades.
CREATE TABLE nc_portal_upgrade_authority (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 revision INTEGER NOT NULL
);
