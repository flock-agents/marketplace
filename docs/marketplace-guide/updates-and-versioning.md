# Updates & Versioning

## How Updates Work

Flock checks for updates by comparing the installed version against the `latestVersion` in `catalog.json` using semver comparison.

1. Flock fetches `catalog.json` periodically
2. For each installed package, it compares the local version with `latestVersion`
3. If a newer version is available, the user sees an update prompt
4. On update, Flock fetches the tagged version and replaces the local copy

## Version Numbering

Follow [Semantic Versioning](https://semver.org/):

- **Major** (2.0.0): Breaking changes — different manifest schema, removed functions, changed behavior
- **Minor** (1.1.0): New features — added functions, new capabilities, expanded config options
- **Patch** (1.0.1): Bug fixes — fixed scripts, corrected instructions, typo fixes

### Examples

| Change | Version Bump |
|--------|-------------|
| Fix a typo in instructions.md | Patch (1.0.0 → 1.0.1) |
| Add a new function to a skill | Minor (1.0.1 → 1.1.0) |
| Rename a function or change params | Major (1.1.0 → 2.0.0) |
| Update a script to handle edge cases | Patch |
| Add a new connection method | Minor |
| Change the manifest schema | Major |

## Beta Until Production

Every package is a beta until it is released to production:

- Stage and test builds use `x.y.z-beta.N` in the manifests and the tag `<name>-vx.y.z-beta.N` (`planner-v5.0.0-beta.1`).
  The next stage build of the same version is `-beta.2`, and so on. The `stage` catalog names these betas.
- A production release is the plain version `x.y.z` (tag `<name>-vx.y.z`). The production catalog only ever names plain
  release versions, for every item: production never launches on a beta.
- `minFlockVersion` names a Flock version that exists and has what the package needs (a Flock beta for a stage build).

Older stage tags used `-rcN`; new stage builds use `-beta.N`.

## Branches: `stage` and `v2`

| Branch | Who reads it | Versions in its catalog |
|---|---|---|
| `stage` | Staging builds and test Flocks (`FLOCK_MARKETPLACE_BRANCH=stage`) | Betas while testing; plain versions once prepared for a release |
| `v2` | Every production Flock (the default) | Plain release versions only |

Work goes into `stage` by pull request, never straight into `v2`. Tags go on the `stage` merge commit that
carries the version. Use merge commits for every merge between the two branches, so every tag stays in
both histories.

A production release of these packages goes with a Flock production release. Its full checklist is
`docs/guides/RELEASES.md` in the Flock repo; the marketplace part, in order:

1. **Prepare on `stage`**: one PR sets every item to its plain version (manifests, `latestVersion`,
   `latestTag`, `updatedAt`, top-level `updatedAt`) and an honest `minFlockVersion`. Merge it, then tag the
   merge commit `<name>-vx.y.z` for each item that changed and push the tags.
2. **Promote**: a PR from `stage` to `v2`, merged with a merge commit, with the owner's yes. This comes
   before the production Flock build: the build checks its bundled skills against `v2`, byte for byte.
3. **Back-merge**: after the Flock release is published, a PR from `v2` to `stage` (merge commit).

Checks:

```bash
curl -s https://raw.githubusercontent.com/flock-agents/marketplace/v2/catalog.json | jq -r '.items[] | select(.latestVersion | test("-")) | .slug'
curl -s https://raw.githubusercontent.com/flock-agents/marketplace/v2/catalog.json | jq -r '.items[].latestTag' | while read -r t; do git ls-remote --exit-code --tags https://github.com/flock-agents/marketplace "refs/tags/$t" >/dev/null || echo "missing $t"; done
```

Both print nothing. A tag that was pushed never moves: fix a mistake with the next version.

## Publishing an Update

1. Make your changes on a branch off `stage`.
2. Update the version in `flock.skill.json` / `flock.app.json` (a `-beta.N` while testing).
3. Update `catalog.json`: `latestVersion`, `latestTag`, `updatedAt` and the top-level `updatedAt`.
4. Open a PR into `stage` and merge it.
5. Tag the merge commit and push the tag:

```bash
git fetch origin stage
git tag my-skill-v1.1.0-beta.1 origin/stage
git push origin my-skill-v1.1.0-beta.1
```

The item reaches production Flocks only when `stage` is promoted to `v2` with a plain version (above).

## Checksum-Based Modification Detection

Flock computes a checksum of each installed package's files at install time. On update:

1. Flock computes the current checksum of the installed files
2. If the checksum matches the install-time checksum, the update proceeds normally
3. If the checksum differs (user modified files locally), Flock warns the user

### Force Update

If the user has modified files locally and wants the marketplace version:

- Flock prompts: "This skill has been modified locally. Update anyway? Local changes will be lost."
- Force update replaces all files with the marketplace version
- There is no merge — it's a full replacement

### Preserving Local Modifications

If the user wants to keep their changes:

- Skip the update — local modifications are preserved
- Or: back up the modified files, update, then re-apply changes manually

## Data-Safe Uninstall

When a skill or app is uninstalled:

- **Code files are removed** — scripts, instructions, manifest
- **Data is preserved** — anything in `$APP_DATA_DIR` stays
- **Connections are not deleted** — browser sessions and API keys remain configured
- **Re-installing restores access** to preserved data

## Backward Compatibility Guidelines

When publishing updates:

1. **Don't remove functions** in minor/patch versions — deprecate first, remove in the next major
2. **Don't change function signatures** in minor/patch — add new optional params instead
3. **Don't rename the slug** — this breaks existing installations
4. **Keep the manifest schema stable** — add new fields, don't remove or rename existing ones
5. **Test with the minimum Flock version** you declare — don't use features from newer versions

## Catalog Update Checklist

When bumping a version, update these fields in `catalog.json`:

- `latestVersion`: new version string
- `latestTag`: new tag name (e.g., `my-skill-v1.1.0`)
- `updatedAt`: current UTC timestamp
- Top-level `updatedAt`: current UTC timestamp (so Flock knows the catalog changed)
