# Upgrade an adapted Nectar checkout

Keep a company branch and record the Nectar tag or commit it was based on.
Put reusable company files in a directory such as `examples/your-company/`
and use Settings or the native API for installation values. Those values live
in the database. Git preserves the recipe and any source changes. A `.rer`
archive preserves portable data.

## Rehearse on a copy

1. Commit the company source you want to keep. Record the exact running commit,
   the owner email and where private settings are kept. Stop the app and
   take a fresh backup before changing source or applying migrations.

   ```sh
   rer dev --stop
   rer export --output exports/before-upgrade.rer
   git rev-parse HEAD
   ```

2. Clone the company checkout into another directory. Check out the running
   commit, install and import **before** setup. Follow the fresh-checkout
   steps in [RUN-LOCALLY.md](RUN-LOCALLY.md#restore-into-a-fresh-checkout).
   A separate clone gives the rehearsal its own local state. Verify the restored
   copy before updating it. If your old version predates the archive comparison
   script, run it from a newer checkout with absolute paths to the two old-version
   archives. Once you upgrade, use **Restore sign-in** to reissue native team access.
3. Fetch the target from your upstream Nectar remote. The example assumes
   `upstream` points at Nectar and the fetched tag is the intended release.
   On the rehearsal branch, inspect the migration changes and merge the tag.

   ```sh
   git fetch upstream tag NEW_TAG
   git diff --name-status OLD_TAG NEW_TAG -- migrations/core
   git merge NEW_TAG
   ```

   A company-only directory normally merges cleanly when the release adds no
   files there. Settings saved in the database have no Git hunks. A company
   edit to an upstream form, route or theme can conflict. Use `git status` to
   list the files, keep the new upstream behaviour and reapply the company
   intent through settings where possible. Review dependency and generated
   files against the incoming pins. Run `rer install` with the new checkout's
   pins. If the migration inventory changed, run `rer build` and
   `rer run delivery:spec` to refresh the generated deployment specification.
   Regenerate the edition lock even after a clean merge, since it also covers
   the company files. Stage any resolved source files first. The lock tools and
   generated contract instructions are listed in [AGENTS.md](AGENTS.md). Commit
   generated updates with the upgraded company source.
   Keep the names and bytes of migrations already applied. Put company schema
   changes in new migrations. If two branches assigned the same name to
   different migrations and both have already run, stop and resolve the
   histories before starting the app.
4. Run setup with the same saved owner and origin. Run that checkout's quick
   checks before using the result.

   ```sh
   rer setup --owner-email owner@example.test
   rer check
   rer dev
   ```

   Compare the company name and invoice wording, representative record IDs,
   currencies and totals, searches and downloads, and what a restricted member
   can read or change. Confirm that each expected migration ran. Stop the app
   and export a new archive from the upgraded version. Rehearse restoring that
   archive separately before switching over.

When restoring an older backup, preserve any newer unexpired Business access denials from the source or keep Business access closed until those tokens expire. The erasure journal alone does not establish that a newer denial was restored.

Some migrations rewrite data. A newer checkout can return
`schema_mismatch:migration_data` if importing an older archive would skip those
changes. Keep the pre-upgrade source
and archive together. Restore on the matching old source, then run the upgrade
on that populated copy. Compare exports only within the same schema version.
To roll back a migrated installation, use a fresh checkout of the recorded old
company commit and the pre-upgrade backup. Writes after the backup need to be
reconciled before switching back.
