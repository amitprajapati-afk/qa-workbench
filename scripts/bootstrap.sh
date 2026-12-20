#!/usr/bin/env bash
# First-time setup: create the private GitHub repo and push this folder to it.
# Requires GitHub CLI: https://cli.github.com  (gh auth login first)
set -euo pipefail
REPO="${1:-qa-workbench}"
OWNER="${GH_OWNER:-amitprajapati-afk}"

git init -b main
git add -A
git commit -m "M1: agent loop, live browser view, step tape"
gh repo create "$OWNER/$REPO" --private --source=. --remote=origin --push
echo "Pushed to https://github.com/$OWNER/$REPO"
echo "Next: cp .env.example .env && docker compose up --build"
