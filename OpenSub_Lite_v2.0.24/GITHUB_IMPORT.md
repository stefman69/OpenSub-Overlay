# Import this source candidate into GitHub

This ZIP is source, **not** a GitHub branch. Extract its single top-level folder.

## GitHub Desktop (recommended if you prefer Windows)

1. Clone your existing OpenSub repository in GitHub Desktop.
2. Create a new branch named `lite-v2.0.24`.
3. Make sure the branch is checked out, and remove obsolete tracked extension files
   from the worktree (do not delete the `.git` directory).
4. Copy the **contents** of the extracted candidate folder into the cloned repository root.
   `manifest.json` should be directly in the repository root.
5. Inspect changes; commit as `OpenSub Lite 2.0.24 source candidate`, then Publish/Push branch.
6. Do not use the Chrome Web Store Publish button until playback testing is complete.

## Git Bash / terminal (one repo, two separate branches)

In an already cloned repository, begin from a clean status (`git status`).
For a new, independent branch use `git switch --orphan lite-v2.0.24`;
remove old working-tree files, preserving `.git`, then copy the extracted folder
contents to the repository root and run:

```sh
git add -A
git commit -m 'OpenSub Lite 2.0.24 full source candidate'
git push -u origin lite-v2.0.24
```

If your target branch already exists, check it out instead of creating an orphan.
Large dictionary assets make the Overlay branch a substantial Git push.

## What not to do

- Do not extract both editions into one branch.
- Do not include old build folders, ZIPs or backups outside this extracted source tree.
- Do not run Cloudflare deployment scripts to install a Chrome extension.
