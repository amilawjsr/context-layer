# Contributing & Branching Workflow

This repository follows a strict **Pull Request–only GitFlow** model. Direct commits to `main`, `testing`, or `develop` are prohibited.

## Branch Hierarchy

1. `feat/<name>` or `fix/<name>` — Short-lived working branches cut from `develop`.
2. `develop` — Integration branch receiving feature/fix Pull Requests.
3. `testing` — Pre-release staging & verification branch promoted via PR from `develop`.
4. `main` — Production branch promoted via PR from `testing`; triggers releases and Cloudflare deployment.

## Standard Flow

```bash
git checkout develop && git pull
git checkout -b feat/my-feature
# make changes, run typecheck & tests
git push -u origin feat/my-feature
gh pr create --base develop --fill
```

Once verified on `develop`, open a PR `develop -> testing`, verify tests/preview, then open a release PR `testing -> main` and tag `vX.Y.Z`.
