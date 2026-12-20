# Submitting the IsItDown widget to glanceapp/community-widgets

`isitdown/` is a ready-to-copy widget folder (`README.md`, `meta.yml`, `preview.png`). The preview was taken from Glance v0.8.8 reading a real IsItDown instance.

1. Fork https://github.com/glanceapp/community-widgets and clone your fork.
2. Copy the folder in: `cp -r integrations/glance-community-widget/isitdown <fork>/widgets/isitdown`
3. Re-read the repo's `CONTRIBUTING.md` — its rules can change — and compare with `widgets/immich-stats/`.
4. Optionally paste the YAML from `README.md` into your own `glance.yml`, set `ISITDOWN_URL`, and check it still renders.
5. Commit, push a branch to your fork, and open a PR against `main` titled e.g. "Add IsItDown widget".
6. The PR is merged only after at least one community member vouches for it (a comment or 👍 after testing it). Ask in the PR, or on the Glance Discord, for someone running IsItDown or willing to try it.
7. As the author you maintain the widget: keep it working with new Glance versions and answer issues. If the IsItDown `/widget` `version` ever changes, update the template.
